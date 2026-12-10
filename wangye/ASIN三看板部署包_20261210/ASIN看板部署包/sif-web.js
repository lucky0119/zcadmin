/**
 * SIF 网页版取数模块（替代已失效的 SIF MCP API）
 *
 * 原理：
 *  1. 通过 Chrome DevTools Protocol（CDP）连接本机已登录 SIF 的 Chrome；
 *  2. 从该浏览器的 localStorage 读取登录 token（JWT）；
 *  3. 用 node 原生 http 直接调用 SIF 网页版接口（带 Authorization 头）；
 *  4. 返回与旧 MCP 接口一致的字段结构，供 server.js 聚合。
 *
 * 数据来源页面：https://www.sif.com/timemachine-traffic?country=US（运营时光机）
 * 接口：
 *  - POST /api/search/asin/overview            产品标题 / 图片 / 品牌 / 价格
 *  - POST /api/search/timeMachine/asinOpTrafficTrend  日趋势（流量、自然/广告、四类价格、BSR）
 */
'use strict';

const http = require('http');
const https = require('https');

const SIF_ORIGIN = 'https://www.sif.com';
const CDP_HOST = '127.0.0.1';
const CDP_PORT = Number(process.env.SIF_CDP_PORT || 9222);
const TIMEMACHINE_URL = `${SIF_ORIGIN}/timemachine-traffic?country=US`;

// ---------- 极简 HTTP 客户端 ----------
function requestJson(url, { method = 'GET', headers = {}, body = null, timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (_) {
      const e = new Error('URL 格式无效'); e.code = 'CHROME_UNREACHABLE'; return reject(e);
    }
    const mod = u.protocol === 'http:' ? http : https;
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const h = { ...headers };
    if (payload != null) h['Content-Length'] = Buffer.byteLength(payload);

    const req = mod.request(u, { method, headers: h, timeout: timeoutMs }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (_) { /* 保留原文 */ }
        resolve({ status: res.statusCode, text: raw, json: parsed });
      });
    });
    req.on('timeout', () => {
      const e = new Error('请求超时（' + timeoutMs + 'ms）'); e.code = 'NETWORK_ERROR'; req.destroy(e);
    });
    req.on('error', err => {
      if (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET') {
        const e = new Error('无法连接 SIF 服务，请检查网络'); e.code = 'NETWORK_ERROR'; return reject(e);
      }
      if (!err.code) err.code = 'NETWORK_ERROR';
      reject(err);
    });
    if (payload != null) req.write(payload);
    req.end();
  });
}

// ---------- Chrome 连接 / 建立浏览器会话 ----------
/**
 * 建立一次“浏览器会话”：拿到 CDP 目标列表、打开 tabs 与 token。
 * 返回 { close, token, getCookieHeader }
 */
async function openBrowserSession() {
  // 1) 确认 Chrome 调试端口可用
  let ver;
  try {
    ver = await requestJson(`http://${CDP_HOST}:${CDP_PORT}/json/version`, { timeoutMs: 4000 });
  } catch (_) {
    const e = new Error(`无法连接服务器取数浏览器（CDP ${CDP_HOST}:${CDP_PORT}），请联系管理员检查 sif-chrome 服务。`);
    e.code = 'CHROME_UNREACHABLE'; e.detail = { hint: 'server-chrome-down' };
    throw e;
  }
  const wsUrl = ver.json && ver.json.webSocketDebuggerUrl;
  if (!wsUrl) { const e = new Error('Chrome 调试端口返回内容异常'); e.code = 'CHROME_UNREACHABLE'; throw e; }

  const cdp = await CdpClient.connect(wsUrl);
  const cookieJar = [];

  // 2) 建立一个属于 sif.com 的标签页
  let sid;
  try {
    const targetId = await cdp.createPageAboutBlank();
    sid = await cdp.attach(targetId);
    await cdp.send('Page.enable', {}, sid);
    await cdp.send('Page.navigate', { url: TIMEMACHINE_URL }, sid);
    await waitFor(cdp, sid, 'document.readyState === "complete"', 25000);
  } catch (e) {
    await cdp.close().catch(() => {});
    const err = new Error('无法在 Chrome 中打开 SIF 页面：' + (e.message || e)); err.code = 'CHROME_UNREACHABLE';
    throw err;
  }

  // 3) 读取登录 token（localStorage.token）
  let token = '';
  for (let i = 0; i < 30; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: 'JSON.stringify({tok: localStorage.getItem("token")||"", cookies: document.cookie, href: location.href})',
      returnByValue: true,
      awaitPromise: false,
    }, sid);
    const val = r && r.result && r.result.value;
    if (val) {
      try {
        const parsed = JSON.parse(val);
        if (parsed.tok) { token = parsed.tok; break; }
        if (parsed.cookies) cookieJar.push(parsed.cookies);
      } catch (_) { /* ignore */ }
    }
    await sleep(400);
  }

  if (!token) {
    await cdp.close().catch(() => {});
    const e = new Error('服务器浏览器中未找到 SIF 登录凭证（localStorage.token）。请联系管理员完成登录，然后重新查询。');
    e.code = 'NOT_LOGGED_IN'; e.detail = { loginUrl: SIF_ORIGIN };
    throw e;
  }

  // 4) 确认登录态有效
  const me = await sifFetch('/api/user/sys/info', { token, method: 'GET' });
  if (!me || me.code !== 1) {
    await cdp.close().catch(() => {});
    const e = new Error('SIF 登录态已失效，请在 Chrome 中重新登录 https://www.sif.com 。');
    e.code = 'NOT_LOGGED_IN'; e.detail = { loginUrl: SIF_ORIGIN, upstream: me };
    throw e;
  }

  return {
    token,
    user: (me.data && (me.data.nickName || me.data.userName)) || '',
    vipExpire: (me.data && me.data.vipEndTime) || (me.data && me.data.expireTime) || '',
    /** 实测会话是否仍然可用（Chrome 退出后旧的 WebSocket/标签页会失效） */
    async probe() {
      const r = await cdp.send('Runtime.evaluate', { expression: '1+1', returnByValue: true }, sid);
      if (!r || !r.result) throw new Error('Chrome 会话已失效');
      return true;
    },
    /** 从当前标签页重新读取最新 token（用户可能已重新登录） */
    async refreshToken() {
      const r = await cdp.send('Runtime.evaluate', {
        expression: 'localStorage.getItem("token")||""', returnByValue: true,
      }, sid);
      const t = r && r.result && r.result.value;
      if (t) token = t;
      return token;
    },
    async close() { await cdp.close().catch(() => {}); },
  };
}

async function waitFor(cdp, sid, expr, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }, sid);
      if (r && r.result && r.result.value) return true;
    } catch (_) { /* ignore */ }
    await sleep(250);
  }
  return false;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ---------- 调用 SIF 网页接口 ----------
/**
 * @param {string} path      形如 /api/search/asin/overview
 * @param {object} opts      { token, method, body, session }
 */
async function sifFetch(path, opts = {}) {
  const url = SIF_ORIGIN + path + (path.includes('?') ? '&' : '?') + 'country=US';
  const headers = {
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Referer': TIMEMACHINE_URL,
    'Origin': SIF_ORIGIN,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
    'Content-Type': 'application/json',
  };
  if (opts.token) headers['Authorization'] = opts.token;
  if (opts.cookie) headers['Cookie'] = opts.cookie;

  const res = await requestJson(url, {
    method: opts.method || 'POST',
    headers,
    body: opts.body === undefined ? null : opts.body,
  });

  let j = res.json;
  if (!j) {
    const e = new Error(`SIF 返回非 JSON（HTTP ${res.status}）：${String(res.text || '').slice(0, 160)}`);
    e.code = 'UPSTREAM_ERROR'; throw e;
  }
  if (j.code === -10 || /UNAUTHORIZED/i.test(String(j.commonMsg || j.message || ''))) {
    const e = new Error('SIF 登录态已失效，请在 Chrome 中重新登录 https://www.sif.com 。');
    e.code = 'NOT_LOGGED_IN'; e.detail = j; throw e;
  }
  if (j.code !== 1 && j.code !== 0 && j.code !== 200) {
    const msg = (j.commonMsg && (j.commonMsg.msg || j.commonMsg.message)) || j.message || `SIF 接口返回 code=${j.code}`;
    const e = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg).slice(0, 300));
    // SIF code=-22 / "访问过于频繁" 是上游限流：必须单独标记，前端才能给出正确提示并退避重试
    if (j.code === -22 || /频繁|限流|rate.?limit|too many/i.test(String(msg))) {
      e.code = 'RATE_LIMITED';
    } else {
      e.code = /quota|额度|次数/i.test(String(msg)) ? 'QUOTA_EXCEEDED' : 'UPSTREAM_ERROR';
    }
    e.detail = j;
    throw e;
  }
  return j;
}

// ---------- 字段整形（对齐旧 MCP 返回）----------
function pickScore(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'object' && typeof v.score === 'number') return v.score;
  return null;
}

/** LD 秒杀价形如 "22.79_0_当天19:54-第二天07:54"，取出前面的价格 */
function parseLdPrice(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const m = String(v).match(/^-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function toNum(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/**
 * 拉取单个 ASIN 的日趋势，并整形为看板需要的结构。
 * 返回字段：dates / totalScore / nfScore / adScore / primePrice / dealPrice /
 *          buyboxPrice / ldPrice / bsr / latest_point_date / latest_point_complete
 */
async function fetchTrend(asin, country, { startDate, endDate, token, granularity = 'day' } = {}) {
  // 网页版默认每次取最近 3 个月日趋势；若查询区间更早，则按需扩展月数（上限 24 个月）
  let months = 3;
  if (startDate) {
    const start = new Date(startDate + 'T00:00:00Z');
    const now = new Date();
    const need = Math.ceil((now - start) / (30.44 * 86400000)) + 1;
    months = Math.min(24, Math.max(3, need));
  }
  const j = await sifFetch('/api/search/timeMachine/asinOpTrafficTrend', {
    token,
    method: 'POST',
    body: {
      asin,
      granularity,
      listingSearch: false,
      lastMonths: months,
      fetchScore: true,
      fetchKeepa: granularity === 'day',   // 价格/BSR 只在日粒度返回；周粒度只返回流量
      dateAlignment: true,
    },
  });
  const d = j.data || {};
  const dates = Array.isArray(d.dates) ? d.dates : [];

  const priceArr = name => {
    const src = Array.isArray(d[name]) ? d[name] : [];
    return dates.map((_, i) => (name === 'ldPrice' ? parseLdPrice(src[i]) : toNum(src[i])));
  };
  const scoreArr = name => {
    const src = Array.isArray(d[name]) ? d[name] : [];
    return dates.map((_, i) => pickScore(src[i]));
  };
  const bsrArr = () => {
    const src = Array.isArray(d.bsr) ? d.bsr : [];
    return dates.map((_, i) => toNum(src[i]));
  };

  const lastDate = dates.length ? dates[dates.length - 1] : null;
  const today = d.today && d.today.date ? d.today.date : null;
  // 数据更新到哪一天、是否是完整的一天（COMPLETED 表示当日已收数）
  const latestDate = today || lastDate;
  const complete = d.todayFlowPhase ? d.todayFlowPhase === 'COMPLETED' : true;

  return {
    asin: d.asin || asin,
    dates,
    totalScore: scoreArr('totalScore'),
    nfScore: scoreArr('nfScore'),
    adScore: scoreArr('adScore'),
    primePrice: priceArr('primePrice'),
    dealPrice: priceArr('dealPrice'),
    buyboxPrice: priceArr('buyboxPrice'),
    ldPrice: priceArr('ldPrice'),
    bsr: bsrArr(),
    latest_point_date: latestDate,
    latest_point_complete: complete,
    today_flow_phase: d.todayFlowPhase || null,
    cat_name: d.catName || null,
    sub_bsr: d.subBsr || null,
  };
}

/** 拉取产品资料：标题 / 图片 / 品牌 / 价格（不消耗趋势额度，仅一次页面数据）*/
async function fetchProfile(asin, country, token) {
  const j = await sifFetch('/api/search/asin/overview', {
    token,
    method: 'POST',
    body: { asin, timePieceType: 'latelyDay', timePieceValue: '7' },
  });
  const d = j.data || {};
  return {
    asin: d.asin || asin,
    title: d.title || '',
    img: d.img || '',
    brand: d.brand || '',
    price: d.price != null ? d.price : null,
    ratingNum: d.ratingNum != null ? d.ratingNum : null,
    star: d.star != null ? d.star : null,
    buyBox: d.buyBox || '',
  };
}

/** 大类 BSR（用于产品卡片补充信息，可选）*/
async function fetchBsrInfo(asin, country, token) {
  const j = await sifFetch('/api/search/asin/overview/bsrInfo', {
    token, method: 'POST', body: { asin },
  });
  const d = j.data || {};
  const list = Array.isArray(d.bsrRankList) ? d.bsrRankList : [];
  const main = list.find(x => /Kitchen|Home|Tools|Electronics|Sports/i.test(x.categoryName)) || list[0] || null;
  return {
    asin: d.asin || asin,
    brand: d.brand || '',
    buyBox: d.buyBox || '',
    bsrRankList: list,
    primaryRank: main ? main.rank : null,
    primaryCategory: main ? main.categoryName : null,
  };
}

// ---------- 极简 CDP 客户端（仅用 Node 内置能力）----------
class CdpClient {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.sessions = new Map(); }

  static async connect(wsUrl) {
    const ws = await openWebSocket(wsUrl);
    const c = new CdpClient(ws);
    ws.onmessage = ev => {
      let msg;
      try {
        const raw = typeof ev.data === 'string' ? ev.data : (ev.data && ev.data.toString ? ev.data.toString() : '');
        msg = JSON.parse(raw);
      } catch (_) { return; }
      if (msg.id && c.pending.has(msg.id)) {
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message || 'CDP 错误')) : resolve(msg.result);
      }
    };
    return c;
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }
      }, 30000);
    });
  }

  async createPageAboutBlank() {
    const r = await this.send('Target.createTarget', { url: 'about:blank' });
    this.lastTargetId = r.targetId;
    return r.targetId;
  }

  async attach(targetId) {
    const r = await this.send('Target.attachToTarget', { targetId, flatten: true });
    this.sessions.set(targetId, r.sessionId);
    return r.sessionId;
  }

  async close() {
    const targetId = this.lastTargetId;
    try { if (targetId) await this.send('Target.closeTarget', { targetId }); } catch (_) {}
    try { this.ws.close(); } catch (_) {}
  }
}

/** Node 内置 22+ 有全局 WebSocket；旧版本用 ws 包（项目 node_modules 里可能有） */
function openWebSocket(wsUrl) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket !== 'undefined') {
      const ws = new WebSocket(wsUrl);
      ws.onopen = () => resolve(ws);
      ws.onerror = () => reject(new Error('无法建立 Chrome 调试 WebSocket'));
      return;
    }
    let WS;
    try { WS = require('ws'); } catch (_) {
      return reject(new Error('当前 Node 不支持 WebSocket，请升级到 Node 22+'));
    }
    const ws = new WS(wsUrl);
    ws.on('open', () => resolve(ws));
    ws.on('error', () => reject(new Error('无法建立 Chrome 调试 WebSocket')));
  });
}

/**
 * 拉取关键词竞争格局（competePattern，替代网页下载 Excel）
 * @param {string} keyword 关键词
 * @param {string} month   月份 YYYY-MM
 * @param {object} opts    { token, pageNum, pageSize, sortBy }
 * 返回 SIF 原始 data（含 record 榜单）
 */
async function fetchCompete(keyword, month, opts = {}) {
  const body = {
    timePieceType: 'month',
    timePieceValue: month,
    pageNum: opts.pageNum || 1,
    pageSize: opts.pageSize || 100,
    sortBy: opts.sortBy || 'nfScoreRatio',
    desc: true,
    keyword,
    searchValue: '',
  };
  const j = await sifFetch('/api/search/competePattern', { token: opts.token, method: 'POST', body, session: opts.session });
  return j;
}

module.exports = {
  openBrowserSession,
  fetchTrend,
  fetchProfile,
  fetchBsrInfo,
  fetchCompete,
  sifFetch,
  SIF_ORIGIN,
  TIMEMACHINE_URL,
  CDP_PORT,
};
