/**
 * 零依赖 XLSX 生成器 —— 按参考文件 1.xlsx 的版式导出
 * 3 个工作表：ASIN对比（横向分组主表）、周度数据（扁平明细）、指标说明
 * 直接用 ZIP(stored) + OOXML，无需 npm 依赖。
 */
'use strict';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function zipStore(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36); ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), centralBuf, eocd]);
}

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
function colLetter(n) { let s = ''; n++; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
const px2w = px => (Number(px) / 7).toFixed(2);

// ---------- 样式表 ----------
function buildStyles() {
  const numFmts = [
    { id: 164, fmt: '#,##0' },
    { id: 165, fmt: '0.00' },
    { id: 166, fmt: '+0.0%;-0.0%;0.0%' },
    { id: 167, fmt: '0.00&quot;×&quot;' },
  ];
  const fonts = [
    '<font><sz val="10"/><name val="Calibri"/><color rgb="FF1F2937"/></font>',                              // 0 默认
    '<font><sz val="9"/><name val="Calibri"/><color rgb="FF5B6675"/></font>',                                // 1 A1 标签
    '<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF2563EB"/></font>',                           // 2 蓝组标题
    '<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFF59E0B"/></font>',                           // 3 橙组标题
    '<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF0D9488"/></font>',                           // 4 青组标题
    '<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF8B5CF6"/></font>',                           // 5 紫组标题
    '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FF1F2937"/></font>',                           // 6 表头
    '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>',                           // 7 白字表头
    '<font><sz val="10"/><name val="Calibri"/><color rgb="FF1F2937"/></font>',                               // 8 数据
    '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FF1F2937"/></font>',                           // 9 加粗数据
    '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FF15803D"/></font>',                           // 10 涨绿
    '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FFC81E1E"/></font>',                           // 11 跌红
  ];
  const solid = hex => `<fill><patternFill patternType="solid"><fgColor rgb="FF${hex}"/><bgColor indexed="64"/></patternFill></fill>`;
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    solid('EFF3F9'),                              // 2 标签底
    solid('DCE6FC'), solid('FDEFD8'), solid('D8EEEC'), solid('ECE5FE'),  // 3-6 组标题底
    solid('E9EFFD'), solid('FEF5E7'), solid('E7F4F3'), solid('F3EFFE'),  // 7-10 组表头底
    solid('F59E0B'),                              // 11 变化列表头（橙）
    solid('F7FAFE'), solid('FFFCF6'), solid('F7FBFB'), solid('FBF9FF'),  // 12-15 组数据底
    solid('F7F9FC'),                              // 16 周度列底
    solid('E8F2EC'),                              // 17 涨底
    solid('FAEBEB'),                              // 18 跌底
  ];
  const thin = '<border><left style="thin"><color rgb="FFDCE4EF"/></left><right style="thin"><color rgb="FFDCE4EF"/></right><top style="thin"><color rgb="FFDCE4EF"/></top><bottom style="thin"><color rgb="FFDCE4EF"/></bottom><diagonal/></border>';
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>', thin];

  const xfs = [], xfMap = new Map();
  function xf(fontId, fillId, numFmtId = 0, align = 'center', borderId = 1, wrap = false) {
    const key = [fontId, fillId, numFmtId, align, borderId, wrap].join('|');
    if (xfMap.has(key)) return xfMap.get(key);
    const idx = xfs.length;
    const al = align === 'left'
      ? `<alignment horizontal="left" vertical="center"${wrap ? ' wrapText="1"' : ''}/>`
      : `<alignment horizontal="center" vertical="center"${wrap ? ' wrapText="1"' : ''}/>`;
    xfs.push(`<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1">${al}</xf>`);
    xfMap.set(key, idx);
    return idx;
  }
  // 样式 XML 必须等所有单元格注册完样式后再生成，否则 cellXfs 为空、引用索引全部失效
  function getXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<numFmts count="${numFmts.length}">${numFmts.map(n => `<numFmt numFmtId="${n.id}" formatCode="${n.fmt}"/>`).join('')}</numFmts>`
      + `<fonts count="${fonts.length}">${fonts.join('')}</fonts>`
      + `<fills count="${fills.length}">${fills.join('')}</fills>`
      + `<borders count="${borders.length}">${borders.join('')}</borders>`
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
      + `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>`
      + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>`
      + `<dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>`
      + `</styleSheet>`;
  }
  return { xf, getXml };
}

// ---------- 单元格 / 工作表 ----------
const cStr = (ref, v, s) => `<c r="${ref}"${s != null ? ` s="${s}"` : ''} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
const cNum = (ref, v, s) => (v == null || !isFinite(v))
  ? `<c r="${ref}"${s != null ? ` s="${s}"` : ''}/>`
  : `<c r="${ref}"${s != null ? ` s="${s}"` : ''}><v>${v}</v></c>`;
const row = (r, cells, ht) => `<row r="${r}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${cells.join('')}</row>`;

function worksheet(rows, opts = {}) {
  const { cols = [], merges = [], freeze = null, autoFilter = null } = opts;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<sheetViews><sheetView workbookViewId="0"${freeze ? '' : ''}>`
    + (freeze ? `<pane xSplit="${freeze.x}" ySplit="${freeze.y}" topLeftCell="${freeze.cell}" activePane="bottomRight" state="frozen"/>` : '')
    + `</sheetView></sheetViews>`
    + `<sheetFormatPr defaultRowHeight="15"/>`
    + (cols.length ? `<cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${px2w(c)}" customWidth="1"/>`).join('')}</cols>` : '')
    + `<sheetData>${rows.join('')}</sheetData>`
    + (merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '')
    + (autoFilter ? `<autoFilter ref="${autoFilter}"/>` : '')
    + `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>`
    + `</worksheet>`;
}

// ---------- 数据映射 ----------
function weekLabel(s) {
  const m = String(s || '').match(/(\d+)\/(\d+)\s*[–-]\s*(\d+)\/(\d+)/);
  return m ? `${+m[1]}.${+m[2]}-${+m[3]}.${+m[4]}` : String(s || '');
}
const pick = (w, mode, field, alt) => !w ? null : (mode === 'periodEnd' ? (w[alt] != null ? w[alt] : w[field]) : w[field]);
function getWeek(data, asin, key) {
  const src = data && data.asins;
  if (!src) return null;
  // 前端提交的 data.asins 可能是数组 [{asin, weeks}]，也可能是对象 {ASIN: {weeks}}
  let a = null;
  if (Array.isArray(src)) a = src.find(x => x && (x.asin === asin || x.asinId === asin));
  else a = src[asin];
  if (!a) return null;
  return (a.weeks || []).find(w => w.weekStart === key) || null;
}
function changeOf(cw, pw) {
  if (!cw || !pw || cw.traffic == null || pw.traffic == null || pw.traffic === 0) return null;
  return (cw.traffic - pw.traffic) / Math.abs(pw.traffic);
}

/** 生成三表 xlsx Buffer。payload: {asins, baseline, names, weeks, data, snapMode, meta} */
function buildWorkbook(payload) {
  const asins = Array.isArray(payload.asins) ? payload.asins : [];
  const baseline = payload.baseline || asins[0] || '';
  const names = payload.names || {};
  const weeks = Array.isArray(payload.weeks) ? payload.weeks : [];
  const data = payload.data || { asins: {} };
  const mode = payload.snapMode || 'weekly';
  const st = buildStyles();
  const X = st.xf;

  // 颜色分组（最多 4 组循环）
  const titleFont = [2, 3, 4, 5], titleFill = [3, 4, 5, 6];
  const headFill = [7, 8, 9, 10], dataFill = [12, 13, 14, 15];
  const gi = i => i % 4;

  // ========== Sheet1 ASIN对比 ==========
  const s1 = [];
  const merges = [];
  const r1c = [cStr('A1', 'ASIN 分组 →', X(1, 2, 0, 'center', 1))];
  asins.forEach((a, i) => {
    const g = gi(i), start = 1 + 7 * i, end = start + 6;
    const title = (a === baseline ? '【基准】' : '') + a + (names[a] ? ` · ${names[a]}` : '');
    for (let c = start; c <= end; c++) {
      r1c.push(c === start
        ? cStr(colLetter(c) + '1', title, X(titleFont[g], titleFill[g], 0, 'left', 1))
        : cStr(colLetter(c) + '1', '', X(titleFont[g], titleFill[g], 0, 'left', 1)));
    }
    merges.push(`${colLetter(start)}1:${colLetter(end)}1`);
  });
  s1.push(row(1, r1c, 30));

  const r2c = [cStr('A2', '周度', X(6, 2, 0, 'center', 1))];
  asins.forEach((a, i) => {
    const g = gi(i), start = 1 + 7 * i;
    ['BSR 排名', '售价(USD)', '全部流量', '自然流量', 'SP 广告流量', '变化', '流量倍数']
      .forEach((h, j) => {
        const s = j === 5 ? X(7, 11, 0, 'center', 1) : X(6, headFill[g], 0, 'center', 1);
        r2c.push(cStr(colLetter(start + j) + '2', h, s));
      });
  });
  s1.push(row(2, r2c, 34));

  weeks.forEach((w, wi) => {
    const r = wi + 3;
    const cells = [cStr('A' + r, weekLabel(w.label), X(9, 16, 0, 'center', 1))];
    asins.forEach((a, i) => {
      const g = gi(i), start = 1 + 7 * i;
      const cw = getWeek(data, a, w.weekStart);
      const pw = wi > 0 ? getWeek(data, a, weeks[wi - 1].weekStart) : null;
      const bw = getWeek(data, baseline, w.weekStart);
      const bsr = pick(cw, mode, 'bsr', 'bsrPeriodEnd');
      const price = pick(cw, mode, 'price', 'pricePeriodEnd');
      const traffic = cw ? cw.traffic : null;
      const nf = cw ? cw.nf : null;
      const ad = cw ? cw.ad : null;
      const chg = changeOf(cw, pw);
      const mult = a === baseline ? (traffic != null ? 1 : null)
        : (bw && bw.traffic && traffic ? bw.traffic / traffic : null);
      const f = X(8, dataFill[g], 164, 'center', 1);
      cells.push(cNum(colLetter(start) + r, bsr, f));
      cells.push(cNum(colLetter(start + 1) + r, price, X(8, dataFill[g], 165, 'center', 1)));
      cells.push(cNum(colLetter(start + 2) + r, traffic, f));
      cells.push(cNum(colLetter(start + 3) + r, nf, f));
      cells.push(cNum(colLetter(start + 4) + r, ad, f));
      const chgStyle = chg == null ? X(8, dataFill[g], 166, 'center', 1)
        : chg > 0 ? X(10, 17, 166, 'center', 1) : X(11, 18, 166, 'center', 1);
      cells.push(cNum(colLetter(start + 5) + r, chg, chgStyle));
      cells.push(cNum(colLetter(start + 6) + r, mult, X(8, dataFill[g], 167, 'center', 1)));
    });
    s1.push(row(r, cells, 15));
  });
  const s1cols = [104];
  asins.forEach(() => s1cols.push(90, 83, 97, 97, 111, 83, 83));
  const sheet1 = worksheet(s1, {
    cols: s1cols, merges, freeze: { x: 1, y: 2, cell: 'B3' },
  });

  // ========== Sheet2 周度数据（扁平） ==========
  const s2 = [];
  const h2 = ['ASIN', '产品名称', '周度', '周期开始', '周期结束', 'BSR 排名', '售价(USD)',
    '全部流量', '自然流量', 'SP 广告流量', '其他流量', '流量倍数(基准)', '取值日期'];
  s2.push(row(1, h2.map((h, i) => cStr(colLetter(i) + '1', h, X(6, 2, 0, 'center', 1))), 24));
  let rn = 2;
  asins.forEach(a => {
    weeks.forEach(w => {
      const cw = getWeek(data, a, w.weekStart);
      const bw = getWeek(data, baseline, w.weekStart);
      if (!cw) return;
      const bsr = pick(cw, mode, 'bsr', 'bsrPeriodEnd');
      const price = pick(cw, mode, 'price', 'pricePeriodEnd');
      const traffic = cw.traffic, nf = cw.nf, ad = cw.ad;
      const other = (traffic != null && nf != null && ad != null) ? +Math.max(0, traffic - nf - ad).toFixed(6) : null;
      const mult = a === baseline ? (traffic != null ? 1 : null)
        : (bw && bw.traffic && traffic ? bw.traffic / traffic : null);
      const takeDate = cw.bsrDate || cw.priceDate || w.weekEnd;
      const vals = [a, names[a] || '', weekLabel(w.label), w.weekStart, w.weekEnd, bsr, price,
        traffic, nf, ad, other, mult, takeDate];
      const styles = [X(8, 0, 0, 'left', 1), X(8, 0, 0, 'left', 1), X(8, 0, 0, 'center', 1),
        X(8, 0, 0, 'center', 1), X(8, 0, 0, 'center', 1), X(8, 0, 164, 'center', 1),
        X(8, 0, 165, 'center', 1), X(8, 0, 164, 'center', 1), X(8, 0, 164, 'center', 1),
        X(8, 0, 164, 'center', 1), X(8, 0, 164, 'center', 1), X(8, 0, 167, 'center', 1),
        X(8, 0, 0, 'center', 1)];
      const r = rn++;
      const textCols = new Set([0, 1, 2, 3, 4, 12]); // ASIN/名称/周度/起止日期/取值日期为文本
      s2.push(row(r, vals.map((v, i) => textCols.has(i)
        ? cStr(colLetter(i) + r, v, styles[i])
        : cNum(colLetter(i) + r, v, styles[i])), 15));
    });
  });
  const sheet2 = worksheet(s2, {
    cols: [104, 244, 90, 90, 90, 83, 83, 97, 97, 97, 90, 104, 90],
    freeze: { x: 2, y: 1, cell: 'C2' },
    autoFilter: `A1:M${Math.max(1, rn - 1)}`,
  });

  // ========== Sheet3 指标说明 ==========
  const s3 = [];
  const m = payload.meta || {};
  const metaRows = [
    ['项目', '说明'],
    ['报表名称', 'ASIN 周度运营监控看板 · SIF'],
    ['版式说明', '横向分组表：行 = 周（周日~周六），列 = ASIN 列组（每组 7 列：BSR / 售价 / 全部流量 / 自然流量 / SP 广告流量 / 变化 / 流量倍数）'],
    ['ASIN 列表', asins.join('、')],
    ['统计区间', `${payload.startDate || ''} ~ ${payload.endDate || ''}`],
    ['周度数量', weeks.length],
    ['基准产品', baseline],
    ['数据来源', 'SIF MCP · ops_get_asin_traffic_trend（日粒度，listingSearch=false，按周日~周六聚合）'],
    ['缓存策略', '本地持久化；历史查询走本地缓存，不消耗接口额度'],
    ['导出时间', m.fetchedAt ? new Date(m.fetchedAt).toLocaleString('zh-CN') : new Date().toLocaleString('zh-CN')],
  ];
  metaRows.forEach((r, i) => s3.push(row(i + 1, r.map((v, j) => cStr(colLetter(j) + (i + 1), v,
    i === 0 ? X(6, 2, 0, 'center', 1) : X(j === 0 ? 9 : 8, 0, 0, j === 0 ? 'center' : 'left', 1, true))), i === 0 ? 24 : 20)));
  const dictRows = [
    ['指标', '口径说明'],
    ['周度', '周日~周六为一个统计周；区间两端不完整的周以 * 标注'],
    ['BSR 排名', '取大类排名 bsr（非细分类目 subBsr）；数值越小排名越靠前，下降代表排名提升'],
    ['售价(USD)', '取当日 Prime会员价 / 最终成交价 / Buybox价 / LD秒杀价 四者中的最低价；支持每周期末 / 区间期末统一两种口径'],
    ['全部流量', '周内每日 totalScore.score 之和（单 ASIN 口径 listingSearch=false）'],
    ['自然流量', '周内每日 nfScore.score 之和'],
    ['SP 广告流量', '周内每日 adScore.score 之和'],
    ['变化', '本周全部流量相对上周的环比比率；首周留空'],
    ['流量倍数', '基准产品周全部流量 ÷ 本 ASIN 周全部流量，基准产品恒为 1'],
    ['缺失值', '一律留空，不写 0、不写 -'],
  ];
  dictRows.forEach((r, i) => s3.push(row(i + metaRows.length + 2, r.map((v, j) => cStr(colLetter(j) + (i + metaRows.length + 2), v,
    i === 0 ? X(6, 2, 0, 'center', 1) : X(j === 0 ? 9 : 8, 0, 0, j === 0 ? 'center' : 'left', 1, true))), i === 0 ? 24 : 20)));
  const sheet3 = worksheet(s3, { cols: [120, 620] });

  // ---------- 打包 ----------
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
    + [1, 2, 3].map(i => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
    + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`
    + `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`
    + `</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
    + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
    + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>`
    + `</Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<sheets>`
    + `<sheet name="ASIN对比" sheetId="1" r:id="rId1"/>`
    + `<sheet name="周度数据" sheetId="2" r:id="rId2"/>`
    + `<sheet name="指标说明" sheetId="3" r:id="rId3"/>`
    + `</sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + [1, 2, 3].map(i => `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('')
    + `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + `</Relationships>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:title>ASIN 周度运营监控看板</dc:title><dc:creator>SIF Dashboard</dc:creator>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">`
    + `<Application>SIF Dashboard</Application></Properties>`;

  return zipStore([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/styles.xml', data: st.getXml() },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1 },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2 },
    { name: 'xl/worksheets/sheet3.xml', data: sheet3 },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: app },
  ]);
}

module.exports = { buildWorkbook };
