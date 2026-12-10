/**
 * 到期状态的前端入口 —— 实现只有一份，在 server/expiry-status.mjs。
 * 这里只做三件事：补类型、绑定虚拟/软件两种业务的默认口径、把日期换算一起导出去，
 * 免得视图层再各自 import 一堆零散函数。
 */
import {
  DEFAULT_REMINDER_WINDOW_DAYS,
  DEFAULT_SOFTWARE_WINDOW_DAYS,
  daysUntilDate,
  deriveExpiryStatus,
  normalizeWindowDays,
  parseDateKey,
  softwareAssetExpiryState,
  virtualAssetExpiryState,
  withDerivedSoftwareStatus,
  withDerivedVirtualStatus,
} from '../../server/expiry-status.mjs'
import type { ExpiryStatusSource, ExpiryStatusState } from '../../server/expiry-status.mjs'
import type { SoftwareAsset, SoftwareStatus, VirtualAsset, VirtualStatus } from './assetTypes'

export {
  DEFAULT_REMINDER_WINDOW_DAYS,
  DEFAULT_SOFTWARE_WINDOW_DAYS,
  daysUntilDate,
  deriveExpiryStatus,
  normalizeWindowDays,
  parseDateKey,
}

/** 虚拟资源：提醒窗口按条配置（默认 30 天），「已停用」是人工终态 */
export function virtualAssetStatus(record: ExpiryStatusSource, now: Date = new Date()) {
  return virtualAssetExpiryState<VirtualStatus>(record, now)
}

/** 软件授权：统一 60 天预警，过期收敛为「过期停用」 */
export function softwareAssetStatus(record: ExpiryStatusSource, now: Date = new Date()) {
  return softwareAssetExpiryState<SoftwareStatus>(record, now)
}

/** 保存前把 status 拉回与 expiryDate 一致，避免把自相矛盾的值写进库 */
export function applyDerivedVirtualStatus(record: VirtualAsset, now: Date = new Date()) {
  return withDerivedVirtualStatus<VirtualAsset, VirtualStatus>(record, now)
}

export type { ExpiryStatusState }
