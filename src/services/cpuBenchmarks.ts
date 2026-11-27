import { CPU_BENCHMARKS, CPU_BENCHMARK_META } from '@/data/cpuBenchmarks'

/**
 * CPU 性能评估：用本地缓存的 PassMark CPU Mark 分数给资产里的 CPU 型号定级。
 *
 * 台账里的 CPU 字段是人手录入的自由文本，实测形态极不统一：
 *   `AMD Ryzen 5 7530U` / `Ryzen 5 7530U` / `i5-10210U` / `Inter(R)i5-8250U` / `2 × Xeon Silver 4210`
 * 因此匹配分两层：先按归一化后的全名精确匹配，再用「型号指纹」（如 i5-1240p / ryzen5-7530u）兜底。
 * 两层都失败就返回 null，由界面显示「未收录」——不做编辑距离模糊匹配，避免把 75030U 这类笔误猜成别的型号。
 */

export type CpuTierKey = 'flagship' | 'high' | 'good' | 'mainstream' | 'basic' | 'entry'

export interface CpuTier {
  key: CpuTierKey
  label: string
  /** antd Tag 预设色名 */
  color: string
}

export interface CpuPerformance {
  /** 单颗 CPU 的 PassMark 分数 */
  unitScore: number
  /** 按物理路数折算后的总分（双路 = 单颗 × 2） */
  score: number
  sockets: number
  tier: CpuTier
  /** 基准库里的标准型号名，用于 tooltip 说明匹配到了哪一款 */
  benchmarkName: string
  /** 库内排名（1 为最强） */
  rank: number
  total: number
  /** 相对 40000 分（高端桌面级）的进度百分比，仅用于可视化 */
  percent: number
}

interface BenchmarkHit {
  name: string
  score: number
  rank: number
}

/** 分档阈值基于 PassMark CPU Mark 实测分布：i5-8250U≈6100、i5-1240P≈17000、Ultra 5 225H≈25000 */
const TIERS: ReadonlyArray<{ min: number; tier: CpuTier }> = [
  { min: 30000, tier: { key: 'flagship', label: '旗舰', color: 'geekblue' } },
  { min: 20000, tier: { key: 'high', label: '高性能', color: 'blue' } },
  { min: 12000, tier: { key: 'good', label: '良好', color: 'cyan' } },
  { min: 6000, tier: { key: 'mainstream', label: '主流', color: 'default' } },
  { min: 3000, tier: { key: 'basic', label: '基础', color: 'orange' } },
  { min: 0, tier: { key: 'entry', label: '入门', color: 'default' } },
]

const UNMATCHED_TIER: CpuTier = { key: 'entry', label: '未收录', color: 'default' }

/** 归一化：抹平大小写、品牌拼写错误、频率后缀、显卡后缀等噪声 */
export function normalizeCpuName(raw: string): string {
  let text = raw.toLowerCase()
  text = text.replace(/[®™]/g, '')
  // `Inter(R)i5-1240P` → `intel i5-1240p`（台账里 "Inter" 拼写错误很常见）
  text = text.replace(/(?:intel|inter)\s*\(r\)/g, 'intel ')
  text = text.replace(/\((?:r|tm)\)/g, ' ')
  text = text.replace(/\binter\b/g, 'intel')
  text = text.replace(/@\s*[\d.]+\s*ghz/g, ' ')
  text = text.replace(/\b(?:cpu|processor)\b/g, ' ')
  // PassMark 名称常带核显描述，比较时应剔除
  text = text.replace(/\b(?:with|w\/)\s+(?:radeon|intel)\b.*$/, ' ')
  text = text.replace(/[^a-z0-9+ -]/g, ' ')
  // `i5 1240p` → `i5-1240p`
  text = text.replace(/\b(i[3579])\s+(\d{3,5}[a-z]{0,2}\d{0,2})\b/g, '$1-$2')
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * 型号指纹：只保留「系列 + 型号数字」，用于跨品牌前缀/后缀差异的兜底匹配。
 * 返回 null 表示该文本没有可识别的型号结构。
 */
export function cpuFingerprint(normalized: string): string | null {
  let match = normalized.match(/\b(i[3579])-(\d{3,5}[a-z]{0,2}\d{0,2})\b/)
  if (match) return `${match[1]}-${match[2]}`

  match = normalized.match(/\bultra\s*([3579])\s*-?\s*(\d{3,5}[a-z]{0,2}\d{0,2})\b/)
  if (match) return `ultra${match[1]}-${match[2]}`

  match = normalized.match(/\bryzen\s*([3579])\s*-?\s*(\d{3,5}[a-z]{0,2}\d{0,2})\b/)
  if (match) return `ryzen${match[1]}-${match[2]}`

  // `Ryzen 7 H 255` 这类把手写顺序打乱的形态
  match = normalized.match(/\bryzen\s*([3579])\s+h\s*(\d{3})\b/)
  if (match) return `ryzen${match[1]}-h${match[2]}`

  match = normalized.match(/\bxeon\s+([a-z]+)\s+(\d{4}[a-z]{0,2}\d{0,2})\b/)
  if (match) return `xeon-${match[1]}-${match[2]}`

  match = normalized.match(/\bepyc\s+(\d{4}[a-z]{0,2})\b/)
  if (match) return `epyc-${match[1]}`

  match = normalized.match(/\bapple\s+m(\d)\s*(pro|max|ultra)?\b/)
  if (match) return `apple-m${match[1]}${match[2] ? `-${match[2]}` : ''}`

  return null
}

let exactIndex: Map<string, BenchmarkHit> | null = null
let fingerprintIndex: Map<string, BenchmarkHit> | null = null
/** 按型号系列分组（如 ryzen5 / i5 / xeon-silver），用于未命中时给近似建议 */
let seriesIndex: Map<string, Array<{ code: string; hit: BenchmarkHit }>> | null = null

function splitFingerprint(fingerprint: string): { series: string; code: string } {
  const dash = fingerprint.lastIndexOf('-')
  if (dash <= 0) return { series: fingerprint, code: '' }
  return { series: fingerprint.slice(0, dash), code: fingerprint.slice(dash + 1) }
}

function buildIndex() {
  if (exactIndex && fingerprintIndex && seriesIndex) return
  const byName = new Map<string, BenchmarkHit>()
  const byFingerprint = new Map<string, BenchmarkHit>()
  const bySeries = new Map<string, Array<{ code: string; hit: BenchmarkHit }>>()
  CPU_BENCHMARKS.forEach(([name, score], position) => {
    const hit: BenchmarkHit = { name, score, rank: position + 1 }
    const normalized = normalizeCpuName(name)
    if (!byName.has(normalized)) byName.set(normalized, hit)
    const fingerprint = cpuFingerprint(normalized)
    if (!fingerprint) return
    // 同指纹可能对应多个 SKU（如带 vPro / 无 vPro），保留分数最高者作为参考
    const previous = byFingerprint.get(fingerprint)
    if (!previous || score > previous.score) byFingerprint.set(fingerprint, hit)
    const { series, code } = splitFingerprint(fingerprint)
    if (!code) return
    const bucket = bySeries.get(series)
    if (bucket) bucket.push({ code, hit })
    else bySeries.set(series, [{ code, hit }])
  })
  exactIndex = byName
  fingerprintIndex = byFingerprint
  seriesIndex = bySeries
}

/** 编辑距离，仅用于 1 字符级别的近似建议。型号码很短（≤8 字符），无需复杂剪枝 */
function editDistance(a: string, b: string, limit = 2): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let previous: number[] = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    const current: number[] = [i]
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost)
    }
    previous = current
  }
  return previous[b.length]!
}

/**
 * 未收录时的近似型号建议，只用于界面提示，绝不参与评分。
 * 覆盖 `AMD Ryzen 5 75030U` 这类多敲一位数字的笔误（→ Ryzen 5 7530U）。
 */
export function suggestCpuName(raw: string | null | undefined): string | null {
  const text = String(raw ?? '').trim()
  if (!text || text === '—' || text === '-') return null
  const { model } = splitCpuSockets(text)
  const normalized = normalizeCpuName(model)
  const fingerprint = cpuFingerprint(normalized)
  if (!fingerprint) return null

  buildIndex()
  const { series, code } = splitFingerprint(fingerprint)
  if (code.length < 4) return null
  const bucket = seriesIndex?.get(series)
  if (!bucket) return null

  let best: { hit: BenchmarkHit; distance: number } | null = null
  for (const candidate of bucket) {
    if (candidate.code === code) continue
    const distance = editDistance(code, candidate.code, 1)
    if (distance > 1) continue
    if (!best || distance < best.distance || candidate.hit.score > best.hit.score) {
      best = { hit: candidate.hit, distance }
    }
  }
  return best ? best.hit.name : null
}

/** 拆出物理路数：`2 × Xeon Silver 4210` → { sockets: 2, model: 'Xeon Silver 4210' } */
export function splitCpuSockets(raw: string): { sockets: number; model: string } {
  const match = raw.match(/^\s*(\d{1,2})\s*[×xX*]\s*(.+)$/)
  if (!match) return { sockets: 1, model: raw.trim() }
  const sockets = Number(match[1])
  if (!Number.isInteger(sockets) || sockets < 1 || sockets > 8) return { sockets: 1, model: raw.trim() }
  return { sockets, model: (match[2] ?? raw).trim() }
}

export function tierOfScore(score: number): CpuTier {
  for (const { min, tier } of TIERS) {
    if (score >= min) return tier
  }
  return UNMATCHED_TIER
}

/** 查不到时返回 null，由调用方显示「未收录」 */
export function lookupCpu(raw: string | null | undefined): CpuPerformance | null {
  const text = String(raw ?? '').trim()
  if (!text || text === '—' || text === '-' || text === '/') return null

  const { sockets, model } = splitCpuSockets(text)
  const normalized = normalizeCpuName(model)
  if (!normalized) return null

  buildIndex()
  let hit = exactIndex?.get(normalized)
  if (!hit) {
    const fingerprint = cpuFingerprint(normalized)
    if (fingerprint) hit = fingerprintIndex?.get(fingerprint)
  }
  if (!hit) return null

  const score = hit.score * sockets
  return {
    unitScore: hit.score,
    score,
    sockets,
    tier: tierOfScore(score),
    benchmarkName: hit.name,
    rank: hit.rank,
    total: CPU_BENCHMARK_META.count,
    percent: Math.min(100, Math.round((score / 40000) * 100)),
  }
}

export { CPU_BENCHMARK_META }
