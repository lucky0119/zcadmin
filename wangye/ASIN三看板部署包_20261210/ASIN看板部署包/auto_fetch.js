/**
 * SIF 竞争格局自动取数（通过 CDP 复用已登录 Chrome，直接调 competePattern 接口）
 *
 * 用法: node auto_fetch.js <任务文件.json> <进度文件.json> <结果文件.json>
 * 任务文件格式: [{"keyword":"under sink organizer","month":"2026-10"}, ...]
 * 进度文件: 实时写入 {"done":n,"total":n,"current":"...","status":"running|done|error","log":[]}
 * 结果文件: [{"keyword":..,"month":..,"ok":true,"rows":[{asin,title,img,rating,price,reviews,orders,organic,sp,brand,video,total,mode,spRec,ac}],"error":""}]
 */
'use strict';
const fs = require('fs');
const { openBrowserSession, fetchCompete } = require('./sif-web');

const TASKS_FILE = process.argv[2];
const PROGRESS_FILE = process.argv[3];
const RESULT_FILE = process.argv[4];

if (!TASKS_FILE || !PROGRESS_FILE || !RESULT_FILE) {
  console.error('用法: node auto_fetch.js <任务.json> <进度.json> <结果.json>');
  process.exit(1);
}

function writeJson(path, obj) {
  try { fs.writeFileSync(path, JSON.stringify(obj, null, 2), 'utf8'); } catch (e) {}
}
function pct(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return v > 1 ? v / 100 : v; // 接口已是小数(0.104)，Excel 是百分数
  return 0;
}
function classifyMode(organic, sp, brand, video) {
  const ad = sp + brand + video;
  if (ad > organic * 1.2 && ad > 0.01) return 'ad_dominant';
  if (organic > ad * 1.2) return 'natural_dominant';
  return 'mixed';
}
function parseOrders(v) {
  if (v == null) return '';
  return String(v).replace(/,/g, '');
}

(async () => {
  let tasks = [];
  try { tasks = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8')); } catch (e) {
    writeJson(PROGRESS_FILE, { done: 0, total: 0, status: 'error', error: '读取任务文件失败: ' + e.message, log: [] });
    process.exit(1);
  }
  const progress = { done: 0, total: tasks.length, current: '', status: 'running', log: [] };
  writeJson(PROGRESS_FILE, progress);
  const results = [];
  let session = null;
  try {
    session = await openBrowserSession();
    progress.log.push('已连接 SIF 登录会话');
    writeJson(PROGRESS_FILE, progress);
  } catch (e) {
    progress.status = 'error';
    progress.error = (e.code || '') + ' ' + e.message;
    progress.log.push('连接 SIF 失败: ' + progress.error);
    writeJson(PROGRESS_FILE, progress);
    writeJson(RESULT_FILE, results);
    process.exit(2);
  }

  for (const t of tasks) {
    progress.current = t.keyword + ' · ' + t.month;
    writeJson(PROGRESS_FILE, progress);
    try {
      const j = await fetchCompete(t.keyword, t.month, { token: session.token });
      if (j.code !== 1 || !j.data || !Array.isArray(j.data.asins)) {
        throw new Error('接口返回异常 code=' + j.code);
      }
      const asins = j.data.asins.slice(0, 20);
      const rows = asins.map((a, i) => {
        const organic = pct(a.nfScoreRatio);
        const sp = pct(a.spScoreRatio);
        const brand = pct(a.brandAdScoreRatio);
        const video = pct(a.vedioAdScoreRatio);
        const spRec = pct(a.spRecScoreRatio);
        const ac = pct(a.acScoreRatio);
        const total = Number((organic + sp + spRec + brand + video + ac).toFixed(4));
        return {
          rank: i + 1,
          asin: String(a.asin || '').toUpperCase(),
          title: String(a.title || '').trim(),
          img: String(a.img || ''),
          price: Number(a.price) || 0,
          reviews: Number(a.ratingNum) || 0,
          rating: Number(a.star) || 0,
          orders: parseOrders(a.boughtInPastMonth),
          organic, sp, brand, video, spRec, ac, total,
          mode: classifyMode(organic, sp, brand, video),
        };
      }).filter(r => r.asin.startsWith('B0'));
      results.push({ keyword: t.keyword, month: t.month, ok: true, rows });
      progress.log.push('✓ ' + t.keyword + ' ' + t.month + ' → ' + rows.length + ' 条');
    } catch (e) {
      results.push({ keyword: t.keyword, month: t.month, ok: false, rows: [], error: e.message });
      progress.log.push('✗ ' + t.keyword + ' ' + t.month + ' → ' + e.message);
    }
    progress.done++;
    writeJson(PROGRESS_FILE, progress);
    writeJson(RESULT_FILE, results);
    await new Promise(r => setTimeout(r, 300)); // 轻微节流，避免触发风控
  }
  progress.status = 'done';
  progress.current = '';
  writeJson(PROGRESS_FILE, progress);
  writeJson(RESULT_FILE, results);
  try { await session.close(); } catch (_) {}
  process.exit(0);
})().catch(e => {
  writeJson(PROGRESS_FILE, { done: 0, total: 0, status: 'error', error: e.message, log: [] });
  process.exit(1);
});
