import type { Asset } from './assetApi'
import { cpuPerformanceOf } from './cpuDisplay'

/**
 * 台账字段的输入推荐。
 *
 * 资产字段（品牌型号、CPU、内存、存放位置…）高度重复但全靠手工录入，同一型号常出现
 * `i5-1240P` / `inter i5 1240p` / `AMD Ryzen 5 7530U` / `Ryzen 5 7530U` 多种写法，
 * 既有笔误风险也让 CPU 性能匹配失准。这里把「台账里已存在的值」按使用频次整理成候选，
 * 在登记/编辑资产时作为自动补全，让新录入自然向既有口径收敛。
 *
 * 只推荐已有值，不做拼写纠正——纠正逻辑在 cpuBenchmarks 的 suggestCpuName 里，
 * 由界面的提示文案承担，避免自动改写用户输入。
 */

/** 值得做输入推荐的文本字段：枚举性强、重复度高，且不影响唯一性约束 */
export const SUGGESTIBLE_FIELDS: ReadonlyArray<string> = [
  'name',
  'brandModel',
  'deviceType',
  'cpu',
  'memory',
  'storage',
  'graphicsCard',
  'operatingSystem',
  'networkRole',
  'bandwidth',
  'ports',
  'vlan',
  'hostname',
  'rackLocation',
  'location',
  'assetLocation',
  'owner',
  'department',
  'supplier',
]

export interface AssetSuggestion {
  value: string
  /** 台账中出现的次数，用于排序与「已用 N 次」提示 */
  count: number
  /** 右侧辅助信息，CPU 字段显示性能档位 */
  hint?: string
}

/** 单个字段最多给多少条候选，避免下拉过长 */
const MAX_OPTIONS_PER_FIELD = 40

function cpuHint(value: string): string {
  const perf = cpuPerformanceOf(value)
  if (!perf) return '未收录'
  return `${perf.tier.label} ${perf.score.toLocaleString()}`
}

/**
 * 构建「字段 → 候选值」索引。
 * 按出现次数降序，次数相同按文本排序，保证下拉顺序稳定可预期。
 */
export function buildSuggestionIndex(assets: Asset[]): Map<string, AssetSuggestion[]> {
  const counters = new Map<string, Map<string, number>>()

  for (const asset of assets) {
    const record = asset as unknown as Record<string, unknown>
    for (const field of SUGGESTIBLE_FIELDS) {
      const raw = String(record[field] ?? '').trim()
      if (!raw || raw === '—' || raw === '-') continue
      let counter = counters.get(field)
      if (!counter) {
        counter = new Map()
        counters.set(field, counter)
      }
      counter.set(raw, (counter.get(raw) ?? 0) + 1)
    }
  }

  const index = new Map<string, AssetSuggestion[]>()
  for (const [field, counter] of counters) {
    const list = [...counter.entries()]
      .map(([value, count]) => ({
        value,
        count,
        hint: field === 'cpu' ? cpuHint(value) : undefined,
      }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-Hans-CN'))
      .slice(0, MAX_OPTIONS_PER_FIELD)
    index.set(field, list)
  }
  return index
}

/**
 * 下拉过滤：大小写不敏感的包含匹配。
 * 比 antd 默认的「前缀匹配」更宽松——用户往往记得型号数字而不是开头的品牌词。
 */
export function filterSuggestions(input: string, option: AssetSuggestion): boolean {
  const keyword = input.trim().toLowerCase()
  if (!keyword) return true
  return option.value.toLowerCase().includes(keyword)
}
