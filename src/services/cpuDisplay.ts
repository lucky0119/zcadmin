import type { Asset } from './assetApi'
import { lookupCpu, type CpuPerformance, type CpuTierKey } from './cpuBenchmarks'

/**
 * CPU 性能的视觉映射层。
 *
 * 与 cpuBenchmarks.ts 的分工：那边只负责「型号 → 分数 + 档位」的判定，这边只负责
 * 「档位 → 颜色 / 刻度位置」的表达，以及表格单元格共用的查询缓存。
 * 硬件台账与领用归还两个页面共用本模块，保证同一个 CPU 在两处显示完全一致。
 */

/**
 * 档位配色。CPU 性能表达的是「程度」而非「状态」，因此用一条由冷到暖的色阶：
 * 紫/蓝 = 强，青 = 中上，石板灰 = 一般，琥珀 = 偏弱，浅灰 = 入门。
 * 饱和度刻意压低，避免与状态列里 antd 语义色的 Tag 抢视觉。
 */
export const CPU_TIER_ACCENT: Record<CpuTierKey, string> = {
  flagship: '#6d38e0',
  high: '#2563eb',
  good: '#0d9488',
  mainstream: '#5b6676',
  basic: '#c2740a',
  entry: '#94a1b2',
}

/** 六档刻度：点亮到第几段就是第几档，让「分数」与「相对水平」互相印证 */
export const CPU_TIER_STEP: Record<CpuTierKey, number> = {
  entry: 1,
  basic: 2,
  mainstream: 3,
  good: 4,
  high: 5,
  flagship: 6,
}

export const CPU_TIER_TOTAL = 6

/**
 * 按 CPU 原始文本缓存查询结果。
 * 表格每行会多次取同一条资产，而同一个型号在台账里高度重复（几十台同型号笔记本），
 * 缓存后 `lookupCpu` 只需对该型号执行一次归一化与索引查找。
 */
const performanceCache = new Map<string, CpuPerformance | null>()

export function cpuPerformanceOf(raw: unknown): CpuPerformance | null {
  const key = String(raw ?? '').trim()
  if (!key || key === '—') return null
  if (!performanceCache.has(key)) performanceCache.set(key, lookupCpu(key))
  return performanceCache.get(key) ?? null
}

/**
 * 电脑设备判定。
 *
 * 台账的 `deviceType` 实际没被规范使用（生产数据里笔记本电脑常被填成「办公用品」甚至留空），
 * 所以不能只看这一类字段：设备名称与子类任一命中电脑类关键词，或者填了真实 CPU 型号，
 * 都按电脑设备处理。这样「笔记本电脑 + 空 deviceType + 空 CPU」也能给出「未填」提示，
 * 而不是被当成非电脑设备显示一条无意义的横线。
 */
export function isComputerDevice(asset: Asset): boolean {
  const descriptor = `${asset.deviceType ?? ''} ${asset.name ?? ''}`
  if (/电脑|笔记本|台式|工作站|一体机|服务器/.test(descriptor)) return true
  // 占位符不算「填了 CPU」，否则显示器、打印机会被误判成电脑
  const cpu = String(asset.cpu ?? '').trim()
  return Boolean(cpu) && cpu !== '—' && cpu !== '-'
}
