/**
 * ASIN 周度运营监控看板 · 本地代理
 * 零依赖 Node.js 服务：托管看板页面 + 通过 Chrome 从 SIF 网页版取数。
 * SIF MCP 接口已失效，现改用「已登录 SIF 的 Chrome 会话」直接读取网页版接口。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { buildWorkbook } = require('./xlsx-export');
const sifWeb = require('./sif-web');

// ---------- SIF 自助扫码登录 ----------
// 登录脚本连服务器常驻浏览器的 CDP 9222，截二维码到 dashboard/login-qr.png，
// 手机扫码后把 token 写进浏览器 profile。看板页面据此弹窗引导用户自助登录。
const LOGIN_ROOT = __dirname; // 与下方 ROOT 等值，提前定义避免暂时性死区
const LOGIN_SCRIPT = path.join(LOGIN_ROOT, 'linux', 'sif-login.py');
const QR_PNG = path.join(LOGIN_ROOT, 'dashboard', 'login-qr.png');
const PY_BIN = process.env.SIF_LOGIN_PY || path.join(LOGIN_ROOT, 'venv', 'bin', 'python');
let loginProc = null;          // 当前扫码子进程
let loginStartedAt = 0;
let loginFinishedAt = 0;       // 脚本最近一次结束时间（前端据此判断可确认登录）
const LOGIN_WAIT_MS = 15 * 60 * 1000; // 与脚本 --wait 900 对齐

function loginRunning() {
  return !!(loginProc && loginProc.exitCode === null && !loginProc.killed);
}
function stopLogin() {
  if (loginRunning()) {
    try { loginProc.kill('SIGTERM'); } catch (_) {}
  }
  loginProc = null;
}
function startLogin() {
  if (loginRunning()) return { already: true };
  try { fs.unlinkSync(QR_PNG); } catch (_) {}
  loginStartedAt = Date.now();
  loginFinishedAt = 0;
  const args = [LOGIN_SCRIPT, '--wait', String(Math.floor(LOGIN_WAIT_MS / 1000))];
  loginProc = spawn(PY_BIN, args, {
    cwd: ROOT,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // 输出吞掉但保留末尾日志便于排查；脚本成功登录后自行退出（exit 0）
  const log = (chunk) => {
    const s = String(chunk).trim();
    if (s) console.log('[sif-login]', s.split('\n').slice(-1)[0]);
  };
  loginProc.stdout.on('data', log);
  loginProc.stderr.on('data', log);
  loginProc.on('exit', (code) => {
    console.log('[sif-login] 进程退出 code=' + code);
    loginFinishedAt = Date.now();
    loginProc = null;
    // 扫码成功：登录脚本已把 token 写进浏览器 profile，清掉取数会话缓存以便立即用新 token
    if (code === 0) dropSession();
  });
  return { already: false };
}
async function loginState() {
  let qrReady = false;
  try { qrReady = fs.statSync(QR_PNG).size > 1000; } catch (_) {}
  const running = loginRunning();
  const expired = running && (Date.now() - loginStartedAt > LOGIN_WAIT_MS);
  if (expired) { stopLogin(); loginFinishedAt = Date.now(); }
  return {
    ok: true,
    qrReady,
    scanning: !!running,
    justFinished: !running && loginFinishedAt > 0,
    message: qrReady ? '等待扫码' : (running ? '二维码生成中' : (loginFinishedAt ? '登录流程已结束' : '未登录')),
  };
}

const PORT = Number(process.env.PORT || 8787);
const HOST = '0.0.0.0'; // 监听所有网卡，允许局域网访问
const ROOT = __dirname;

// ---------- 浏览器会话（懒连接，10 分钟内复用，避免频繁开标签页）----------
let browserSession = null;
let browserSessionAt = 0;
const SESSION_TTL = 10 * 60 * 1000;

// 判断会话是否仍然可用：Chrome 进程退出后旧会话会“假活”，必须实测一次
async function sessionAlive() {
  if (!browserSession) return false;
  if (Date.now() - browserSessionAt >= SESSION_TTL) return false;
  try {
    await browserSession.probe();
    return true;
  } catch (_) {
    return false;
  }
}

async function getSession() {
  if (await sessionAlive()) return { session: browserSession, fresh: false };
  if (browserSession) { await browserSession.close().catch(() => {}); browserSession = null; }
  const s = await sifWeb.openBrowserSession();
  browserSession = s;
  browserSessionAt = Date.now();
  return { session: s, fresh: true };
}
async function dropSession() {
  if (browserSession) { await browserSession.close().catch(() => {}); }
  browserSession = null; browserSessionAt = 0;
}

// ---------- 查询串行队列 ----------
// SIF 单一会话共用，多人同时查询会叠加请求触发上游限流(code=-22)。
// 用一条 Promise 链把所有取数串行化：同一个时刻只有一个查询在打 SIF。
let queryChain = Promise.resolve();
function runExclusive(fn) {
  const result = queryChain.then(fn, fn);
  // 无论成功失败都要让链继续，避免一次异常卡死后续所有查询
  queryChain = result.catch(() => {});
  return result;
}
const sleepMs = ms => new Promise(r => setTimeout(r, ms));
// 上游限流处理：SIF 风控是小时级冷却，长退避等不回来，反而让前端长时间卡在"请求中"误以为无反应。
// 因此只做一次 5 秒的轻量重试（应对瞬时抖动），随后立即返回 RATE_LIMITED，让前端给出明确提示。
async function fetchWithRateRetry(sessionRef, doFetch) {
  try {
    return await doFetch(sessionRef.session);
  } catch (e) {
    const isRate = e && (e.code === 'RATE_LIMITED' || (e.detail && e.detail.code === -22) || /频繁|限流/i.test(e.message || ''));
    if (!isRate) throw e;
    await sleepMs(5000);
    // 重建会话后只重试一次
    await dropSession();
    const s = await getSession();
    sessionRef.session = s.session;
    return await doFetch(sessionRef.session);
  }
}

// ---------- 周聚合 ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function utcDate(s) { return new Date(s + 'T00:00:00Z'); }
function iso(d) { return d.toISOString().slice(0, 10); }
function weekStartOf(dateStr) {
  const d = utcDate(dateStr);
  const back = d.getUTCDay(); // 0=周日
  d.setUTCDate(d.getUTCDate() - back);
  return iso(d);
}
function plusDays(dateStr, n) {
  const d = utcDate(dateStr);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}
function num(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const m = v.match(/^-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
  }
  return null;
}
function scoreOf(v) {
  if (v && typeof v === 'object') return num(v.score);
  return num(v);
}
function lastValue(arr, predicate) {
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = predicate(arr[i], i);
    if (v !== null && v !== undefined) return v;
  }
  return null;
}

/**
 * 日数据 → 周数据（周日～周六）
 * traffic: 周内有效日 totalScore 之和；
 * price: 当日 primePrice / dealPrice / buyboxPrice / ldPrice 四者中的最低价（并记录来源），
 *        周度取周内最后一个有价格日的该最低价，另给全区间期末快照供前端切换口径；
 * bsr: 周内最后一个有效大类排名。
 *
 * 注意：SIF 的周粒度（granularity='week'）流量与“日粒度求和”不一致，且 SIF 网页 UI
 * 使用的是周粒度数值。为与网页完全一致，流量/自然/广告采用 SIF 周粒度，价格/BSR
 * 仍从日粒度聚合（周粒度接口不返回价格/BSR）。
 */
const PRICE_FIELDS = [
  ['primePrice', 'Prime会员价'],
  ['dealPrice', '最终成交价'],
  ['buyboxPrice', 'Buybox价'],
  ['ldPrice', 'LD秒杀价'],
];
function lowestPrice(raw, i) {
  let best = null, source = null;
  for (const [field, label] of PRICE_FIELDS) {
    const arr = Array.isArray(raw[field]) ? raw[field] : [];
    const v = num(arr[i]);
    if (v !== null && (best === null || v < best)) { best = v; source = label; }
  }
  return { price: best, source };
}
function aggregate(raw, startDate, endDate) {
  const dates = Array.isArray(raw.dates) ? raw.dates : [];
  const total = Array.isArray(raw.totalScore) ? raw.totalScore : [];
  const nf = Array.isArray(raw.nfScore) ? raw.nfScore : [];
  const ad = Array.isArray(raw.adScore) ? raw.adScore : [];
  const bsr = Array.isArray(raw.bsr) ? raw.bsr : [];

  const lastPriceIdx = lastValue(dates.map((d, i) => {
    const p = lowestPrice(raw, i);
    return (d >= startDate && d <= endDate && p.price !== null) ? i : null;
  }), v => v);
  const lastBsrIdx = lastValue(bsr.map((v, i) => num(v) !== null ? i : null), v => v);
  const periodPriceObj = lastPriceIdx !== null ? lowestPrice(raw, lastPriceIdx) : { price: null, source: null };
  const periodBsr = lastBsrIdx !== null ? num(bsr[lastBsrIdx]) : null;

  const buckets = new Map();
  dates.forEach((date, i) => {
    if (!DATE_RE.test(date)) return;
    if (date < startDate || date > endDate) return;
    const key = weekStartOf(date);
    if (!buckets.has(key)) buckets.set(key, []);
    const p = lowestPrice(raw, i);
    buckets.get(key).push({
      date,
      traffic: scoreOf(total[i]),
      nf: scoreOf(nf[i]),
      ad: scoreOf(ad[i]),
      price: p.price,
      priceSource: p.source,
      bsr: num(bsr[i]),
    });
  });

  const weeks = [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, days]) => {
    const vals = days.map(d => d.traffic).filter(v => v !== null);
    const priceDay = lastValue(days, d => d.price !== null ? d : null);
    const bsrDay = lastValue(days, d => d.bsr !== null ? d : null);
    const start = key, end = plusDays(key, 6);
    return {
      weekStart: start,
      weekEnd: end,
      label: `${start.slice(5).replace('-', '/')}–${end.slice(5).replace('-', '/')}`,
      traffic: vals.length ? vals.reduce((a, b) => a + b, 0) : null,
      trafficDays: vals.length,
      trafficCoverage: days.length ? vals.length / days.length : 0,
      nf: days.map(d => d.nf).filter(v => v !== null).reduce((a, b) => a + b, 0),
      ad: days.map(d => d.ad).filter(v => v !== null).reduce((a, b) => a + b, 0),
      price: priceDay ? priceDay.price : null,
      priceDate: priceDay ? priceDay.date : null,
      priceSource: priceDay ? priceDay.priceSource : null,
      pricePeriodEnd: periodPriceObj.price,
      pricePeriodSource: periodPriceObj.source,
      bsr: bsrDay ? bsrDay.bsr : null,
      bsrDate: bsrDay ? bsrDay.date : null,
      bsrPeriodEnd: periodBsr,
      partial: start < startDate || end > endDate,
    };
  });

  return {
    weeks,
    latestPoint: {
      date: raw.latest_point_date || null,
      complete: raw.latest_point_complete === undefined ? null : !!raw.latest_point_complete,
      notice: raw.data_notice || null,
    },
    today_flow_phase: raw.today_flow_phase || null,
  };
}

/**
 * 以 SIF 周粒度流量为准、日粒度价格/BSR 为辅进行周聚合。
 * rawDaily 必须包含 dates/bsr/primePrice/dealPrice/buyboxPrice/ldPrice；
 * rawWeekly 必须包含 dates/totalScore/nfScore/adScore（score 可为对象或数值）。
 */
function aggregateWithWeekly(rawDaily, rawWeekly, startDate, endDate) {
  const dailyDates = Array.isArray(rawDaily.dates) ? rawDaily.dates : [];
  const dailyBsr = Array.isArray(rawDaily.bsr) ? rawDaily.bsr : [];

  const lastPriceIdx = lastValue(dailyDates.map((d, i) => {
    const p = lowestPrice(rawDaily, i);
    return (d >= startDate && d <= endDate && p.price !== null) ? i : null;
  }), v => v);
  const lastBsrIdx = lastValue(dailyBsr.map((v, i) => num(v) !== null ? i : null), v => v);
  const periodPriceObj = lastPriceIdx !== null ? lowestPrice(rawDaily, lastPriceIdx) : { price: null, source: null };
  const periodBsr = lastBsrIdx !== null ? num(dailyBsr[lastBsrIdx]) : null;

  const buckets = new Map();
  dailyDates.forEach((date, i) => {
    if (!DATE_RE.test(date)) return;
    if (date < startDate || date > endDate) return;
    const key = weekStartOf(date);
    if (!buckets.has(key)) buckets.set(key, []);
    const p = lowestPrice(rawDaily, i);
    buckets.get(key).push({ date, price: p.price, priceSource: p.source, bsr: num(dailyBsr[i]) });
  });

  const weeklyDates = Array.isArray(rawWeekly.dates) ? rawWeekly.dates : [];
  const weeklyTotal = Array.isArray(rawWeekly.totalScore) ? rawWeekly.totalScore : [];
  const weeklyNf = Array.isArray(rawWeekly.nfScore) ? rawWeekly.nfScore : [];
  const weeklyAd = Array.isArray(rawWeekly.adScore) ? rawWeekly.adScore : [];

  const weeks = [];
  for (let i = 0; i < weeklyDates.length; i++) {
    const key = weeklyDates[i];
    if (!DATE_RE.test(key)) continue;
    const end = plusDays(key, 6);
    if (end < startDate || key > endDate) continue; // 与查询区间无重叠
    const days = buckets.get(key) || [];
    const priceDay = lastValue(days, d => d.price !== null ? d : null);
    const bsrDay = lastValue(days, d => d.bsr !== null ? d : null);
    weeks.push({
      weekStart: key,
      weekEnd: end,
      label: `${key.slice(5).replace('-', '/')}–${end.slice(5).replace('-', '/')}`,
      traffic: scoreOf(weeklyTotal[i]),
      trafficDays: null,
      trafficCoverage: null,
      nf: scoreOf(weeklyNf[i]),
      ad: scoreOf(weeklyAd[i]),
      price: priceDay ? priceDay.price : null,
      priceDate: priceDay ? priceDay.date : null,
      priceSource: priceDay ? priceDay.priceSource : null,
      pricePeriodEnd: periodPriceObj.price,
      pricePeriodSource: periodPriceObj.source,
      bsr: bsrDay ? bsrDay.bsr : null,
      bsrDate: bsrDay ? bsrDay.date : null,
      bsrPeriodEnd: periodBsr,
      partial: key < startDate || end > endDate,
    });
  }

  return {
    weeks: weeks.sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
    latestPoint: {
      date: rawDaily.latest_point_date || null,
      complete: rawDaily.latest_point_complete === undefined ? null : !!rawDaily.latest_point_complete,
      notice: rawDaily.data_notice || null,
    },
    today_flow_phase: rawDaily.today_flow_phase || null,
  };
}

// ---------- HTTP 工具 ----------
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  });
  res.end(body);
}
function sendHtml(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { send(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '页面文件不存在' } }); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (_) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}
function normalizeError(err) {
  const code = err.code || 'UPSTREAM_ERROR';
  let message = err.message || 'SIF 请求失败';
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT') {
    message = '无法连接 SIF 服务，请检查网络';
  }
  if (code === 'CHROME_UNREACHABLE') {
    message = err.message || '服务器取数浏览器未就绪，请联系管理员';
  }
  if (code === 'NOT_LOGGED_IN') {
    message = err.message || 'SIF 未登录，请联系管理员在服务器浏览器中登录 https://www.sif.com';
  }
  if (code === 'RATE_LIMITED') {
    message = 'SIF 上游访问过于频繁，已自动重试。请稍候再查，或错开多人同时查询。';
  }
  return { code, message, detail: err.detail || null };
}

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = u.pathname;

  if (req.method === 'OPTIONS') { send(res, 200, { ok: true }); return; }

  if (p === '/' || p === '/index.html') { sendHtml(res, path.join(ROOT, 'index.html')); return; }
  if (p === '/home.html') { sendHtml(res, path.join(ROOT, 'home.html')); return; }

  // 自助扫码登录：启动脚本 → 轮询二维码/状态 → 扫码成功后 token 落在浏览器 profile
  if (p === '/sif/api/login/start' && req.method === 'POST') {
    try {
      const r = startLogin();
      send(res, 200, { ok: true, ...r });
    } catch (e) {
      send(res, 500, { ok: false, error: { code: 'LOGIN_START_FAILED', message: e.message || '启动登录失败' } });
    }
    return;
  }
  if (p === '/sif/api/login/cancel' && req.method === 'POST') {
    stopLogin();
    try { fs.unlinkSync(QR_PNG); } catch (_) {}
    send(res, 200, { ok: true });
    return;
  }
  if (p === '/sif/api/login/status') {
    try {
      send(res, 200, await loginState());
    } catch (e) {
      send(res, 200, { ok: true, loggedIn: false, qrReady: false, scanning: false, message: '状态检查失败' });
    }
    return;
  }
  if (p === '/sif/api/login/qr.png') {
    fs.readFile(QR_PNG, (err, data) => {
      if (err) { send(res, 404, { ok: false, error: { code: 'QR_NOT_READY', message: '二维码尚未生成' } }); return; }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
      res.end(data);
    });
    return;
  }

  if (p === '/sif/api/health') {
    let chromeOk = false, loginOk = false, user = '', err = null;
    try {
      const { session } = await getSession();
      chromeOk = true; loginOk = true; user = session.user || '';
    } catch (e) { err = normalizeError(e); }
    send(res, 200, {
      ok: true,
      configured: loginOk,
      port: PORT,
      mode: 'chrome-web',
      source: 'SIF 网页版 · 运营时光机（Chrome 会话取数）',
      chrome: chromeOk,
      login: loginOk,
      user,
      error: err,
    });
    return;
  }

  if (p === '/sif/api/ping') {
    try {
      const { session } = await getSession();
      send(res, 200, { ok: true, data: { source: 'chrome-web', user: session.user || '', vipExpire: session.vipExpire || '' } });
    } catch (e) { await dropSession(); send(res, 502, { ok: false, error: normalizeError(e) }); }
    return;
  }

  // 产品资料（图片/标题/品牌）：只拉取一次后由浏览器缓存，成功写入监控组时随数据保存
  if (p === '/sif/api/asin/profile' && req.method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: e.message } }); return; }
    const raw = Array.isArray(body.asins) ? body.asins : String(body.asins || '').split(/[\s,，]+/);
    const asins = [...new Set(raw.map(s => String(s).trim().toUpperCase()).filter(a => /^[A-Z0-9]{10}$/.test(a)))];
    if (!asins.length) { send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: '请提供有效 ASIN' } }); return; }
    if (asins.length > 20) { send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: '产品资料单次最多 20 个 ASIN' } }); return; }
    const country = String(body.country || 'US').toUpperCase();
    try {
      const { session } = await getSession();
      const products = {};
      const failures = [];
      for (const asin of asins) {
        try {
          products[asin] = await sifWeb.fetchProfile(asin, country, session.token);
        } catch (e) {
          failures.push({ asin, error: normalizeError(e) });
        }
      }
      if (!Object.keys(products).length && failures.length) {
        const err = failures[0].error;
        if (err.code === 'NOT_LOGGED_IN') await dropSession();
        send(res, 502, { ok: false, error: err, failures });
        return;
      }
      send(res, 200, { ok: true, products, failures, fetchedAt: new Date().toISOString() });
    } catch (e) {
      const err = normalizeError(e);
      if (err.code === 'NOT_LOGGED_IN') await dropSession();
      send(res, 502, { ok: false, error: err });
    }
    return;
  }

  if (p === '/sif/api/quota') {
    // SIF 网页版按会员套餐计费，不再暴露 MCP 点数；这里返回会话状态，便于看板确认连接。
    try {
      const { session } = await getSession();
      send(res, 200, {
        ok: true,
        data: {
          source: 'chrome-web',
          mode: 'SIF 网页版会员套餐（不走 MCP 点数）',
          remainingTotal: null,
          scopes: [],
          user: session.user || '',
          vipExpire: session.vipExpire || '',
        },
      });
    } catch (e) { await dropSession(); send(res, 502, { ok: false, error: normalizeError(e) }); }
    return;
  }

  // 按参考格式导出 xlsx（数据由浏览器基于已缓存的真实数据提交，服务端不额外消耗 SIF 额度）
  if (p === '/sif/api/export/xlsx' && req.method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: e.message } }); return; }
    try {
      const buf = buildWorkbook(body);
      const fname = encodeURIComponent(`ASIN周度数据_${(body.sheetName || 'Sheet').replace(/[\\/:*?"<>|]/g, '_')}_${body.startDate || ''}_${body.endDate || ''}.xlsx`);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename*=UTF-8''${fname}`,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(buf);
    } catch (e) {
      send(res, 500, { ok: false, error: { code: 'EXPORT_FAILED', message: e.message } });
    }
    return;
  }

  if (p === '/sif/api/asin/weekly' && req.method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: e.message } }); return; }
    const asinsRaw = Array.isArray(body.asins) ? body.asins : String(body.asins || '').split(/[\s,，]+/);
    const asins = [...new Set(asinsRaw.map(s => String(s).trim().toUpperCase()).filter(Boolean))];
    const country = String(body.country || 'US').toUpperCase();
    const startDate = String(body.startDate || '');
    const endDate = String(body.endDate || '');
    const invalid = asins.filter(a => !/^[A-Z0-9]{10}$/.test(a));
    if (!asins.length || invalid.length) {
      send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: invalid.length ? `ASIN 格式不正确：${invalid.join(', ')}` : '请至少输入一个 ASIN' } });
      return;
    }
    if (asins.length > 8) {
      send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: '单次最多 8 个 ASIN，请分批查询' } });
      return;
    }
    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate) || startDate > endDate) {
      send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: '请输入有效的起止日期（yyyy-MM-dd），且起始不晚于结束' } });
      return;
    }
    if ((utcDate(endDate) - utcDate(startDate)) / 86400000 > 366) {
      send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: '查询区间不能超过 366 天' } });
      return;
    }

    // 串行执行：多人同时查询时排队，避免并发请求叠加触发 SIF 限流
    let payload;
    try {
      payload = await runExclusive(async () => {
        const sessionRef = { session: (await getSession()).session };
        const results = {};
        const failures = [];
        let firstError = null;

        for (const asin of asins) {
          try {
            const [rawDaily, rawWeekly] = await Promise.all([
              fetchWithRateRetry(sessionRef, s => sifWeb.fetchTrend(asin, country, { startDate, endDate, token: s.token, granularity: 'day' })),
              fetchWithRateRetry(sessionRef, s => sifWeb.fetchTrend(asin, country, { startDate, endDate, token: s.token, granularity: 'week' })),
            ]);
            results[asin] = aggregateWithWeekly(rawDaily, rawWeekly, startDate, endDate);
          } catch (e) {
            const err = normalizeError(e);
            failures.push({ asin, error: err });
            if (!firstError) firstError = err;
            if (err.code === 'NOT_LOGGED_IN') { await dropSession(); break; }
          }
        }
        return { results, failures, firstError };
      });
    } catch (e) {
      send(res, 502, { ok: false, error: normalizeError(e) });
      return;
    }

    const { results, failures, firstError } = payload;
    const weekKeys = new Set();
    Object.values(results).forEach(r => r.weeks.forEach(w => weekKeys.add(w.weekStart)));
    const weeks = [...weekKeys].sort().map(key => {
      const w = Object.values(results)[0].weeks.find(x => x.weekStart === key);
      const end = plusDays(key, 6);
      return { weekStart: key, weekEnd: end, label: `${key.slice(5).replace('-', '/')}–${end.slice(5).replace('-', '/')}`, partial: key < startDate || end > endDate };
    });

    if (!Object.keys(results).length) {
      send(res, 502, { ok: false, error: firstError || { code: 'UPSTREAM_ERROR', message: '全部 ASIN 查询失败' }, failures });
      return;
    }
    send(res, 200, {
      ok: true,
      country, startDate, endDate,
      asins: results, weeks,
      failures,
      meta: { requested: asins.length, succeeded: Object.keys(results).length, failed: failures.length, fetchedAt: new Date().toISOString() },
    });
    return;
  }

  // 通用透传：其他看板（如利润测算 8790）统一从这里调任意 SIF 接口。
  // 全部走同一个专用 Chrome 会话（唯一 SIF 登录点）+ 串行队列 + 限流保护，避免多看板互踢/限流。
  if (p === '/sif/api/raw' && req.method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: e.message } }); return; }
    const sifPath = String(body.path || '');
    if (!/^\/api\//.test(sifPath) || sifPath.includes('..')) {
      send(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: 'path 必须以 /api/ 开头' } });
      return;
    }
    const method = String(body.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
    let payload;
    try {
      payload = await runExclusive(async () => {
        const sessionRef = { session: (await getSession()).session };
        const j = await fetchWithRateRetry(sessionRef, s => sifWeb.sifFetch(sifPath, {
          token: s.token,
          method,
          body: body.body === undefined ? null : body.body,
        }));
        return j;
      });
    } catch (e) {
      send(res, 502, { ok: false, error: normalizeError(e) });
      return;
    }
    send(res, 200, { ok: true, data: payload, fetchedAt: new Date().toISOString() });
    return;
  }

  if (p.startsWith('/sif/')) { send(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '未知的 SIF 接口' } }); return; }
  send(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '页面不存在' } });
});

server.listen(PORT, HOST, () => {
  console.log(`[SIF Dashboard] http://${HOST}:${PORT}`);
  console.log(`[SIF Dashboard] 取数方式：Chrome 会话读取 SIF 网页版（运营时光机）`);
  console.log(`[SIF Dashboard] Chrome 调试端口：${sifWeb.CDP_PORT}`);
  console.log('[SIF Dashboard] 模式：仅实时数据，无演示数据、无失败回退');
});

// 供 sync-agent / 在线版复用同一套周聚合口径
module.exports = { aggregate, aggregateWithWeekly };
