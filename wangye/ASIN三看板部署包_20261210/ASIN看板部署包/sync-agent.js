/**
 * ASIN 周度运营监控看板 · 本机同步端
 *
 * 作用：在用户本机运行，用已登录 SIF 的 Chrome 取真实数据，推送到在线看板。
 *   - 需要 Chrome 以 --remote-debugging-port=9222 运行（start.bat 会自动处理）
 *   - 每 5 秒向云端领取待取任务；有任务才取数，没有任务几乎不产生流量
 *   - 取数逻辑复用 sif-web.js，与本地版完全一致
 *
 * 用法：node sync-agent.js <在线地址> <同步令牌>
 *   例：node sync-agent.js https://xxx.sites.example.com sync-abcd1234
 */
'use strict';

const http = require('http');
const https = require('https');
const { openBrowserSession, fetchTrend, fetchProfile } = require('./sif-web');
const { aggregateWithWeekly } = require('./aggregate');

const CLOUD_URL = String(process.argv[2] || process.env.CLOUD_URL || '').replace(/\/+$/, '');
const SYNC_TOKEN = String(process.argv[3] || process.env.SYNC_TOKEN || '');
const POLL_MS = Number(process.env.SYNC_POLL_MS || 5000);

if (!CLOUD_URL || !SYNC_TOKEN) {
  console.error('用法: node sync-agent.js <在线地址> <同步令牌>');
  console.error('  <在线地址> 如 https://your-app.example.com');
  console.error('  <同步令牌> 在线版启动日志里打印的 SYNC_TOKEN');
  process.exit(1);
}

function req(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(CLOUD_URL + urlPath); } catch (_) { return reject(new Error('在线地址格式无效')); }
    const mod = u.protocol === 'http:' ? http : https;
    const payload = body == null ? null : JSON.stringify(body);
    const headers = { 'X-Sync-Token': SYNC_TOKEN };
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = mod.request(u, { method, headers, timeout: 30000 }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(raw); } catch (_) {}
        if (!j) return reject(new Error(`在线接口返回非 JSON（HTTP ${res.statusCode}）`));
        if (!res.ok || j.ok === false) {
          const e = new Error((j.error && j.error.message) || `HTTP ${res.statusCode}`);
          e.code = j.error && j.error.code;
          return reject(e);
        }
        resolve(j);
      });
    });
    r.on('timeout', () => r.destroy(new Error('请求在线服务超时')));
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

let session = null;
async function getSession(force) {
  if (session && !force) {
    try { await session.probe(); return session; } catch (_) { session = null; }
  }
  if (session) { await session.close().catch(() => {}); session = null; }
  session = await openBrowserSession();
  return session;
}

function log(...a) { console.log(new Date().toLocaleTimeString('zh-CN'), ...a); }

/** 处理单个任务 */
async function handleTask(task) {
  const isProfileOnly = task.kind === 'profile' || (!task.startDate && !task.endDate);
  let s;
  try {
    s = await getSession();
  } catch (e) {
    throw Object.assign(new Error('本机 Chrome 不可用：' + e.message), { code: e.code });
  }

  if (isProfileOnly) {
    const products = {};
    for (const asin of task.asins) {
      try { products[asin] = await fetchProfile(asin, task.country, s.token); } catch (_) {}
    }
    await req('POST', '/sif/api/sync/result', { taskId: task.id, ok: true, products, data: null });
    log(`资料回传 ${Object.keys(products).length}/${task.asins.length} 个 ASIN`);
    return;
  }

  const resultAsins = {};
  const failures = [];
  for (const asin of task.asins) {
    try {
      const [rawDaily, rawWeekly] = await Promise.all([
        fetchTrend(asin, task.country, { startDate: task.startDate, endDate: task.endDate, token: s.token, granularity: 'day' }),
        fetchTrend(asin, task.country, { startDate: task.startDate, endDate: task.endDate, token: s.token, granularity: 'week' }),
      ]);
      resultAsins[asin] = aggregateWithWeekly(rawDaily, rawWeekly, task.startDate, task.endDate);
    } catch (e) {
      if (e.code === 'NOT_LOGGED_IN') throw e;
      failures.push({ asin, error: { code: e.code || 'UPSTREAM_ERROR', message: e.message } });
    }
  }
  if (!Object.keys(resultAsins).length) {
    throw Object.assign(new Error(failures[0] ? failures[0].error.message : '全部 ASIN 取数失败'), { code: 'ALL_FAILED' });
  }

  // 顺便补齐缺失的产品资料
  const products = {};
  for (const asin of Object.keys(resultAsins)) {
    try { products[asin] = await fetchProfile(asin, task.country, s.token); } catch (_) {}
  }

  const weeks = buildWeeks(resultAsins, task.startDate, task.endDate);
  await req('POST', '/sif/api/sync/result', {
    taskId: task.id,
    ok: true,
    data: { asins: resultAsins, weeks },
    products,
  });
  log(`周数据回传 ${Object.keys(resultAsins).length} 个 ASIN · ${task.startDate}~${task.endDate}${failures.length ? `（失败 ${failures.length}）` : ''}`);
}

/** 与本地版一致的周标签构造 */
function buildWeeks(results, startDate, endDate) {
  const keys = new Set();
  Object.values(results).forEach(r => (r.weeks || []).forEach(w => keys.add(w.weekStart)));
  const plus6 = key => {
    const d = new Date(key + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 6);
    return d.toISOString().slice(0, 10);
  };
  return [...keys].sort().map(key => {
    const end = plus6(key);
    return {
      weekStart: key,
      weekEnd: end,
      label: `${key.slice(5).replace('-', '/')}–${end.slice(5).replace('-', '/')}`,
      partial: key < startDate || end > endDate,
    };
  });
}

let lastAgentState = null;
async function loop() {
  try {
    // 心跳 + 领任务
    const info = await req('GET', '/sif/api/sync/pending');
    if (lastAgentState !== 'online') { log('已连接在线看板，等待取数任务…'); lastAgentState = 'online'; }

    for (const task of (info.tasks || [])) {
      try {
        await handleTask(task);
      } catch (e) {
        log('任务失败：', task.startDate || '(资料)', e.message);
        try {
          await req('POST', '/sif/api/sync/result', {
            taskId: task.id, ok: false, error: { code: e.code || 'FAILED', message: e.message },
          });
        } catch (_) {}
        if (e.code === 'NOT_LOGGED_IN' || e.code === 'CHROME_UNREACHABLE') {
          log('需要人工处理：请在 Chrome 中登录 SIF，或运行 start.bat 启动带调试端口的 Chrome');
        }
      }
    }
  } catch (e) {
    if (lastAgentState !== 'offline') { log('无法连接在线看板：', e.message, '（5 秒后重试）'); lastAgentState = 'offline'; }
  }
  setTimeout(loop, POLL_MS);
}

log('同步端已启动');
log('在线地址：' + CLOUD_URL);
loop();

process.on('SIGINT', async () => {
  if (session) await session.close().catch(() => {});
  process.exit(0);
});
