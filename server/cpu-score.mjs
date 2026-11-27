/**
 * 服务端 CPU 性能定级。
 *
 * 与前端 `src/services/cpuBenchmarks.ts` 保持同一套口径（归一化 → 全名精确匹配 → 型号指纹兜底，
 * 双路按物理路数折算），改动任一侧时必须同步另一侧，否则飞书卡片与页面会给出不同档次。
 *
 * 只依赖 server/cpu-benchmarks.mjs（由 scripts/gen-server-cpu-benchmarks.mjs 从
 * src/data/cpuBenchmarks.ts 生成），运行时不访问外网。
 */
import { CPU_BENCHMARKS } from './cpu-benchmarks.mjs'

// 分档阈值与前端 TIERS 完全一致
const TIERS = [
  { min: 30000, key: 'flagship', label: '旗舰' },
  { min: 20000, key: 'high', label: '高性能' },
  { min: 12000, key: 'good', label: '良好' },
  { min: 6000, key: 'mainstream', label: '主流' },
  { min: 3000, key: 'basic', label: '基础' },
  { min: 0, key: 'entry', label: '入门' },
]
const UNMATCHED_TIER = { key: 'unmatched', label: '未收录' }

export function normalizeCpuName(raw) {
  let text = String(raw ?? '').toLowerCase()
  text = text.replace(/[®™]/g, '')
  text = text.replace(/(?:intel|inter)\s*\(r\)/g, 'intel ')
  text = text.replace(/\((?:r|tm)\)/g, ' ')
  text = text.replace(/\binter\b/g, 'intel')
  text = text.replace(/@\s*[\d.]+\s*ghz/g, ' ')
  text = text.replace(/\b(?:cpu|processor)\b/g, ' ')
  text = text.replace(/\b(?:with|w\/)\s+(?:radeon|intel)\b.*$/, ' ')
  text = text.replace(/[^a-z0-9+ -]/g, ' ')
  text = text.replace(/\b(i[3579])\s+(\d{3,5}[a-z]{0,2}\d{0,2})\b/g, '$1-$2')
  return text.replace(/\s+/g, ' ').trim()
}

export function cpuFingerprint(normalized) {
  let match = normalized.match(/\b(i[3579])-(\d{3,5}[a-z]{0,2}\d{0,2})\b/)
  if (match) return `${match[1]}-${match[2]}`

  match = normalized.match(/\bultra\s*([3579])\s*-?\s*(\d{3,5}[a-z]{0,2}\d{0,2})\b/)
  if (match) return `ultra${match[1]}-${match[2]}`

  match = normalized.match(/\bryzen\s*([3579])\s*-?\s*(\d{3,5}[a-z]{0,2}\d{0,2})\b/)
  if (match) return `ryzen${match[1]}-${match[2]}`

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

export function splitCpuSockets(raw) {
  const text = String(raw ?? '').trim()
  const match = text.match(/^\s*(\d{1,2})\s*[×xX*]\s*(.+)$/)
  if (!match) return { sockets: 1, model: text }
  const sockets = Number(match[1])
  if (!Number.isInteger(sockets) || sockets < 1 || sockets > 8) return { sockets: 1, model: text }
  return { sockets, model: (match[2] ?? text).trim() }
}

export function tierOfScore(score) {
  for (const { min, key, label } of TIERS) {
    if (score >= min) return { key, label }
  }
  return UNMATCHED_TIER
}

let exactIndex = null
let fingerprintIndex = null

function buildIndex() {
  if (exactIndex && fingerprintIndex) return
  const byName = new Map()
  const byFingerprint = new Map()
  CPU_BENCHMARKS.forEach(([name, score], position) => {
    const hit = { name, score, rank: position + 1 }
    const normalized = normalizeCpuName(name)
    if (!byName.has(normalized)) byName.set(normalized, hit)
    const fingerprint = cpuFingerprint(normalized)
    if (!fingerprint) return
    const previous = byFingerprint.get(fingerprint)
    if (!previous || score > previous.score) byFingerprint.set(fingerprint, hit)
  })
  exactIndex = byName
  fingerprintIndex = byFingerprint
}

/** 查不到返回 null，调用方显示「未收录」 */
export function lookupCpu(raw) {
  const text = String(raw ?? '').trim()
  if (!text || text === '—' || text === '-' || text === '/') return null

  const { sockets, model } = splitCpuSockets(text)
  const normalized = normalizeCpuName(model)
  if (!normalized) return null

  buildIndex()
  let hit = exactIndex.get(normalized)
  if (!hit) {
    const fingerprint = cpuFingerprint(normalized)
    if (fingerprint) hit = fingerprintIndex.get(fingerprint)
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
    total: CPU_BENCHMARKS.length,
  }
}

/** 卡片里的一行摘要，如「8,300 分 · 主流」；查不到时给「未收录」 */
export function describeCpu(raw) {
  const result = lookupCpu(raw)
  if (!result) return { text: '未收录', score: null, tier: UNMATCHED_TIER }
  const score = result.score.toLocaleString('en-US')
  const sockets = result.sockets > 1 ? `（${result.sockets} 路合计）` : ''
  return { text: `${score} 分 · ${result.tier.label}${sockets}`, score: result.score, tier: result.tier }
}
