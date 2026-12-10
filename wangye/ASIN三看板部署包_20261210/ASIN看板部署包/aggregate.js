/**
 * 日数据 → 周数据聚合（周日～周六）
 * 与本地版 server.js 中的口径完全一致，抽成独立模块供 sync-agent 复用。
 *
 * 注意：SIF 的周粒度（granularity='week'）流量与“日粒度求和”不一致，且 SIF 网页 UI
 * 使用的是周粒度数值。为与网页完全一致，流量/自然/广告采用 SIF 周粒度，价格/BSR
 * 仍从日粒度聚合（周粒度接口不返回价格/BSR）。
 */
'use strict';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function utcDate(s) { return new Date(s + 'T00:00:00Z'); }
function iso(d) { return d.toISOString().slice(0, 10); }
function weekStartOf(dateStr) {
  const d = utcDate(dateStr);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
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

module.exports = { aggregate, aggregateWithWeekly, weekStartOf, plusDays };
