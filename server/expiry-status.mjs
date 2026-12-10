/**
 * 到期状态派生 —— 全系统唯一实现（前后端共用，前端经 services/expiryStatus.ts 包装）。
 *
 * 背景：`status` 本质是「到期日 + 提醒窗口」的派生值，历史上却被当成可编辑字段存库，
 * 于是出现四种算法各写一遍（VirtualAssetsView.effectiveStatus / SoftwareAssetsView.deriveStatus
 * / dashboard 里三处 filter），服务端写入时完全不校验。结果库里 17 条记录的 status
 * 与 expiryDate 自相矛盾：列表按到期日显示「即将到期」，导出表和统计却读 status。
 *
 * 约定（改这里之前先想清楚这三条）：
 * 1. status 只由本模块派生：写入时归一、读取时再派生一次，两边永不冲突。
 * 2. 人工终态优先：虚拟资产「已停用」、软件「过期停用」一旦写了就不被到期日覆盖，
 *    否则停用声明会被一条过期日期悄悄改回来。
 * 3. status 描述事实，`dueSoon` 描述是否要提醒。关掉提醒不等于资产不过期，
 *    所以 reminder.enabled 只影响 dueSoon，不影响 status。
 */

export const DEFAULT_REMINDER_WINDOW_DAYS = 30
/** 软件授权没有按条配置提醒窗口，统一按 60 天预警 */
export const DEFAULT_SOFTWARE_WINDOW_DAYS = 60

export const VIRTUAL_LOCKED_STATUSES = ['已停用']
export const SOFTWARE_LOCKED_STATUSES = ['过期停用']

/** 解析 YYYY-MM-DD，非法日期（如 2026-02-31）返回 null */
export function parseDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null
}

/** 距到期天数；当天为 0，已过期为负 */
export function daysUntilDate(value, now = new Date()) {
  const date = parseDateKey(value)
  if (!date) return null
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((date.getTime() - today.getTime()) / 86_400_000)
}

export function normalizeWindowDays(value, fallback = DEFAULT_REMINDER_WINDOW_DAYS) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(365, Math.max(0, Math.floor(value)))
}

/**
 * @param {number | null} daysRemaining 距到期天数，null 表示无到期日或无法解析
 * @param {object} [options]
 * @param {number} [options.windowDays] 提醒窗口天数
 * @param {string} [options.currentStatus] 库里的状态，用于识别人工终态
 * @param {string[]} [options.lockedStatuses] 人工终态清单，命中则原样保留
 * @param {string} [options.expiredStatus] 过期后收敛到的状态；留空表示过期并入「即将到期」
 * @param {boolean} [options.reminderEnabled] 是否开启提醒，只影响 dueSoon
 */
export function deriveExpiryStatus(daysRemaining, options = {}) {
  const {
    windowDays = DEFAULT_REMINDER_WINDOW_DAYS,
    currentStatus = '',
    lockedStatuses = [],
    expiredStatus = '',
    reminderEnabled = true,
  } = options
  const locked =
    typeof currentStatus === 'string' && currentStatus !== '' && lockedStatuses.includes(currentStatus)
  if (locked) {
    const days = Number.isFinite(daysRemaining) ? daysRemaining : null
    return { status: currentStatus, days, expired: false, dueSoon: false, locked: true }
  }
  if (!Number.isFinite(daysRemaining)) {
    return { status: '正常', days: null, expired: false, dueSoon: false, locked: false }
  }
  const days = daysRemaining
  const expired = days < 0
  if (expired && expiredStatus) {
    return { status: expiredStatus, days, expired: true, dueSoon: reminderEnabled, locked: false }
  }
  const soon = days <= normalizeWindowDays(windowDays)
  return {
    status: soon ? '即将到期' : '正常',
    days,
    expired,
    dueSoon: soon && reminderEnabled,
    locked: false,
  }
}

export function virtualAssetExpiryState(record, now = new Date()) {
  const reminder = record?.reminder ?? {}
  return deriveExpiryStatus(daysUntilDate(record?.expiryDate, now), {
    windowDays: reminder.days,
    currentStatus: record?.status,
    lockedStatuses: VIRTUAL_LOCKED_STATUSES,
    reminderEnabled: reminder.enabled !== false,
  })
}

export function softwareAssetExpiryState(record, now = new Date()) {
  return deriveExpiryStatus(daysUntilDate(record?.expiryDate, now), {
    windowDays: DEFAULT_SOFTWARE_WINDOW_DAYS,
    currentStatus: record?.status,
    lockedStatuses: SOFTWARE_LOCKED_STATUSES,
    expiredStatus: '过期停用',
  })
}

/**
 * 写入前归一：把库里的 status 拉回到与 expiryDate 一致。
 * 返回 changed 让调用方可以统计「纠正了多少条」。
 */
export function withDerivedVirtualStatus(record, now = new Date()) {
  const next = virtualAssetExpiryState(record, now).status
  if (record?.status === next) return { record, changed: false, from: next, to: next }
  return { record: { ...record, status: next }, changed: true, from: record?.status, to: next }
}

export function withDerivedSoftwareStatus(record, now = new Date()) {
  const next = softwareAssetExpiryState(record, now).status
  if (record?.status === next) return { record, changed: false, from: next, to: next }
  return { record: { ...record, status: next }, changed: true, from: record?.status, to: next }
}
