import type { Asset, AssetLoanLog, AssetStatus } from './assetApi'
import type { SoftwareAsset, VirtualAsset } from './assetTypes'
import { softwareAssetStatus, virtualAssetStatus } from './expiryStatus'
// 领用资格只有一份规则，在 server/lendable.mjs（前端按钮与接口/飞书同口径）
import { describeLendableProblem, isLendableAsset } from '../../server/lendable.mjs'
// 日期解析与天数换算只有一份实现，在 server/expiry-status.mjs（前后端共用）
import { daysUntilDate, parseDateKey } from '../../server/expiry-status.mjs'

export interface AssetCategorySummary {
  category: string
  count: number
  value: number
  inUse: number
}

export interface DashboardMetrics {
  totalAssets: number
  totalValue: number
  inUseCount: number
  inUsePercent: number
  onLoanCount: number
  overdueCount: number
  dueSoonCount: number
  onLoanAssets: Asset[]
  overdueAssets: Asset[]
  dueSoonAssets: Asset[]
  repairCount: number
  statusRows: Array<{
    status: AssetStatus
    count: number
    percent: number
    ratio: number
    color: string
  }>
  classRows: Array<{
    key: string
    label: string
    count: number
    percent: number
    ratio: number
    value: number
    color: string
  }>
  categoryRows: AssetCategorySummary[]
  acquisitionTrend: Array<{ key: string; label: string; count: number }>
  recentAssets: Asset[]
  recentLogs: AssetLoanLog[]
  software: {
    total: number
    totalLicense: number
    usedLicense: number
    usagePercent: number
    expiringCount: number
    expiredCount: number
    value: number
    categoryRows: Array<{ category: string; count: number; total: number; used: number }>
  }
  virtual: {
    total: number
    expiringCount: number
    stoppedCount: number
    yearlyCost: number
    categoryRows: Array<{ category: string; count: number }>
    reminders: VirtualAsset[]
  }
}

const statusDefinitions: Array<{ status: AssetStatus; color: string }> = [
  { status: '在用', color: '#4c9a78' },
  { status: '闲置', color: '#5d82d6' },
  { status: '维修中', color: '#e49b42' },
  { status: '已报废', color: '#9a9cac' },
]

const classDefinitions = [
  {
    key: 'hardware',
    label: '办公设备',
    color: '#6858d6',
    matches: (asset: Asset) =>
      (asset.assetClass ?? (asset.category === '办公家具' ? 'general' : 'hardware')) === 'hardware',
  },
  {
    key: 'network',
    label: '网络设备',
    color: '#4c9a9a',
    matches: (asset: Asset) => asset.assetClass === 'network',
  },
  {
    key: 'server',
    label: '服务器设备',
    color: '#e49b42',
    matches: (asset: Asset) => asset.assetClass === 'server',
  },
  {
    key: 'general',
    label: '通用资产',
    color: '#8b90a3',
    matches: (asset: Asset) =>
      (asset.assetClass ?? (asset.category === '办公家具' ? 'general' : 'hardware')) === 'general',
  },
]

function isActiveLoan(asset: Asset): boolean {
  return Boolean(asset.borrower?.trim() && !asset.returned)
}

/**
 * 资产是否已指定「使用人」。
 *
 * 台账导入的「使用人」落在 owner 字段，与走领用流程的 borrower（借用人）是两个概念。
 * 只要 owner 非空，就视为有人在使用：这类资产不应出现在领用归还页面、也不允许领用。
 */
export function hasCurrentOwner(asset: Asset): boolean {
  return Boolean(asset.owner?.trim())
}

function toDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 统一资产状态口径：在库/已领用/借出 → 在用或闲置，报废 → 已报废 */
export function normalizeStatus(status: string): AssetStatus {
  if (status === '报废') return '已报废'
  if (status === '在库') return '闲置'
  if (status === '已领用' || status === '借出') return '在用'
  return status as AssetStatus
}

export function daysUntil(value: string, now: Date = new Date()): number | null {
  return daysUntilDate(value, now)
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

/**
 * 资产是否可领用 —— 规则本体在 server/lendable.mjs，与 HTTP 借还接口、审批、飞书共用。
 * owner 语义：独占使用人（非空即不可再借给他人）。
 */
export function isAssetLendable(asset: Asset): boolean {
  return isLendableAsset(asset)
}

/** 不可领用的原因，直接用于按钮禁用提示，避免前后端文案各写一套 */
export function lendableProblemOf(asset: Asset): string {
  return describeLendableProblem(asset)
}

export function buildDashboardMetrics(
  assets: Asset[],
  loanLogs: AssetLoanLog[],
  softwareInput: SoftwareAsset[] = [],
  virtualInput: VirtualAsset[] = [],
  now: Date = new Date(),
): DashboardMetrics {
  const softwareAssets = Array.isArray(softwareInput) ? softwareInput : []
  const virtualAssets = Array.isArray(virtualInput) ? virtualInput : []
  const today = toDateKey(now)
  const soon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7)
  const soonKey = toDateKey(soon)
  const onLoan = assets.filter(isActiveLoan)
  const overdueAssets = onLoan.filter((asset) => {
    const dueDate = parseDateKey(asset.dueDate)
    return dueDate !== null && toDateKey(dueDate) < today
  })
  const dueSoonAssets = onLoan.filter((asset) => {
    const dueDate = parseDateKey(asset.dueDate)
    const dueDateKey = dueDate ? toDateKey(dueDate) : ''
    return dueDate !== null && dueDateKey >= today && dueDateKey <= soonKey
  })
  const inUseCount = assets.filter((asset) => normalizeStatus(asset.status) === '在用').length
  const repairCount = assets.filter(
    (asset) => normalizeStatus(asset.status) === '维修中' || asset.condition === '维修中',
  ).length
  const totalAssets = assets.length
  const totalValue = assets.reduce(
    (sum, asset) => sum + (Number.isFinite(asset.price) ? asset.price : 0),
    0,
  )

  const statusCounts = new Map<AssetStatus, number>()
  for (const asset of assets) {
    const status = normalizeStatus(asset.status)
    statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1)
  }
  const statusRows = statusDefinitions.map(({ status, color }) => ({
    status,
    color,
    count: statusCounts.get(status) ?? 0,
    percent: totalAssets ? Math.round(((statusCounts.get(status) ?? 0) / totalAssets) * 100) : 0,
    ratio: totalAssets ? ((statusCounts.get(status) ?? 0) / totalAssets) * 100 : 0,
  }))

  const classRows = classDefinitions.map(({ key, label, color, matches }) => {
    const matchingAssets = assets.filter(matches)
    const value = matchingAssets.reduce(
      (sum, asset) => sum + (Number.isFinite(asset.price) ? asset.price : 0),
      0,
    )
    return {
      key,
      label,
      color,
      count: matchingAssets.length,
      percent: totalAssets ? Math.round((matchingAssets.length / totalAssets) * 100) : 0,
      ratio: totalAssets ? (matchingAssets.length / totalAssets) * 100 : 0,
      value,
    }
  })

  const categories = new Map<string, Asset[]>()
  for (const asset of assets) {
    const category = asset.category.trim() || '其他'
    const rows = categories.get(category) ?? []
    rows.push(asset)
    categories.set(category, rows)
  }
  const categoryRows = [...categories.entries()]
    .map(([category, items]) => ({
      category,
      count: items.length,
      value: items.reduce((sum, item) => sum + (Number.isFinite(item.price) ? item.price : 0), 0),
      inUse: items.filter((item) => normalizeStatus(item.status) === '在用').length,
    }))
    .sort(
      (left, right) =>
        right.count - left.count || left.category.localeCompare(right.category, 'zh-CN'),
    )

  const trendStart = new Date(now.getFullYear(), now.getMonth() - 11, 1)
  const trend = new Map<string, number>()
  for (let offset = 0; offset < 12; offset += 1) {
    const month = new Date(trendStart.getFullYear(), trendStart.getMonth() + offset, 1)
    trend.set(monthKey(month), 0)
  }
  for (const asset of assets) {
    const purchaseDate = parseDateKey(asset.purchaseDate)
    if (!purchaseDate) continue
    const key = monthKey(purchaseDate)
    if (trend.has(key)) trend.set(key, (trend.get(key) ?? 0) + 1)
  }
  const acquisitionTrend = [...trend.entries()].map(([key, count]) => ({
    key,
    label: `${Number(key.slice(5))}月`,
    count,
  }))

  const recentAssets = [...assets]
    .sort(
      (left, right) =>
        right.purchaseDate.localeCompare(left.purchaseDate) || right.id.localeCompare(left.id),
    )
    .slice(0, 6)
  const recentLogs = [...loanLogs]
    .sort((left, right) => {
      const leftTime = Date.parse(left.eventAt)
      const rightTime = Date.parse(right.eventAt)
      return (Number.isNaN(rightTime) ? 0 : rightTime) - (Number.isNaN(leftTime) ? 0 : leftTime)
    })
    .slice(0, 6)

  // 授权占用口径排除「破解版」，只统计正规授权
  const licensedSoftware = softwareAssets.filter((item) => item.licenseType !== '破解版')
  const totalLicense = licensedSoftware.reduce((sum, item) => sum + (item.licenseTotal || 0), 0)
  const usedLicense = licensedSoftware.reduce((sum, item) => sum + (item.licenseUsed || 0), 0)
  const softwareCategoryMap = new Map<string, { count: number; total: number; used: number }>()
  for (const item of softwareAssets) {
    const row = softwareCategoryMap.get(item.category) ?? { count: 0, total: 0, used: 0 }
    row.count += 1
    row.total += item.licenseTotal || 0
    row.used += item.licenseUsed || 0
    softwareCategoryMap.set(item.category, row)
  }

  const virtualCategoryMap = new Map<string, number>()
  for (const item of virtualAssets) {
    virtualCategoryMap.set(item.category, (virtualCategoryMap.get(item.category) ?? 0) + 1)
  }
  const reminders = virtualAssets
    .map((item) => ({ item, state: virtualAssetStatus(item, now) }))
    .filter((entry) => entry.state.dueSoon && entry.state.days !== null)
    .sort((left, right) => (left.state.days ?? 0) - (right.state.days ?? 0))
    .map((entry) => entry.item)

  // 到期风险与列表口径一致：列表里显示「即将到期 / 已过期」的就是风险项。
  // 之前这里另写了一套 30 天硬编码，导致按条配置 60 天窗口的资源在列表里标着
  // 即将到期、却不进 KPI。
  const isAtRisk = (state: { status: string; locked: boolean }) =>
    !state.locked && state.status !== '正常'
  const softwareExpiringCount = softwareAssets.filter((item) =>
    isAtRisk(softwareAssetStatus(item, now)),
  ).length
  const softwareExpiredCount = softwareAssets.filter((item) => {
    const state = softwareAssetStatus(item, now)
    return !state.locked && state.expired
  }).length
  const virtualExpiringCount = virtualAssets.filter((item) =>
    isAtRisk(virtualAssetStatus(item, now)),
  ).length

  return {
    totalAssets,
    totalValue,
    inUseCount,
    inUsePercent: totalAssets ? Math.round((inUseCount / totalAssets) * 100) : 0,
    onLoanCount: onLoan.length,
    overdueCount: overdueAssets.length,
    dueSoonCount: dueSoonAssets.length,
    onLoanAssets: onLoan,
    overdueAssets,
    dueSoonAssets,
    repairCount,
    statusRows,
    classRows,
    categoryRows,
    acquisitionTrend,
    recentAssets,
    recentLogs,
    software: {
      total: softwareAssets.length,
      totalLicense,
      usedLicense,
      usagePercent: totalLicense ? Math.round((usedLicense / totalLicense) * 100) : 0,
      expiringCount: softwareExpiringCount,
      expiredCount: softwareExpiredCount,
      value: softwareAssets.reduce(
        (sum, item) => sum + (Number.isFinite(item.price) ? item.price : 0),
        0,
      ),
      categoryRows: [...softwareCategoryMap.entries()].map(([category, row]) => ({
        category,
        ...row,
      })),
    },
    virtual: {
      total: virtualAssets.length,
      expiringCount: virtualExpiringCount,
      stoppedCount: virtualAssets.filter((item) => item.status === '已停用').length,
      yearlyCost: virtualAssets.reduce((sum, item) => sum + (item.price ?? 0), 0),
      categoryRows: [...virtualCategoryMap.entries()].map(([category, count]) => ({
        category,
        count,
      })),
      reminders,
    },
  }
}
