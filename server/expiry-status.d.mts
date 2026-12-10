export declare const DEFAULT_REMINDER_WINDOW_DAYS: number
export declare const DEFAULT_SOFTWARE_WINDOW_DAYS: number
export declare const VIRTUAL_LOCKED_STATUSES: readonly string[]
export declare const SOFTWARE_LOCKED_STATUSES: readonly string[]

export interface ExpiryStatusOptions<Status extends string = string> {
  windowDays?: number
  currentStatus?: Status | string
  lockedStatuses?: readonly string[]
  /** 过期后收敛到的状态；留空表示过期并入「即将到期」 */
  expiredStatus?: Status
  /** 只影响 dueSoon，不影响 status */
  reminderEnabled?: boolean
}

export interface ExpiryStatusState<Status extends string = string> {
  status: Status
  /** 距到期天数，null 表示无到期日或无法解析 */
  days: number | null
  expired: boolean
  /** 是否命中提醒窗口（且提醒未关闭） */
  dueSoon: boolean
  /** 是否命中了人工终态，原样保留 */
  locked: boolean
}

export interface ExpiryStatusSource {
  expiryDate?: string
  status?: string
  reminder?: { enabled?: boolean; days?: number }
}

export declare function parseDateKey(value: string | undefined): Date | null
export declare function daysUntilDate(value: string | undefined, now?: Date): number | null
export declare function normalizeWindowDays(value: unknown, fallback?: number): number

export declare function deriveExpiryStatus<Status extends string = string>(
  daysRemaining: number | null,
  options?: ExpiryStatusOptions<Status>,
): ExpiryStatusState<Status>

export declare function virtualAssetExpiryState<Status extends string = string>(
  record: ExpiryStatusSource | undefined,
  now?: Date,
): ExpiryStatusState<Status>

export declare function softwareAssetExpiryState<Status extends string = string>(
  record: ExpiryStatusSource | undefined,
  now?: Date,
): ExpiryStatusState<Status>

export interface DerivedResult<Record, Status extends string> {
  record: Record & { status: Status }
  changed: boolean
  from: string | undefined
  to: Status
}

export declare function withDerivedVirtualStatus<
  Record extends ExpiryStatusSource,
  Status extends string = string,
>(record: Record, now?: Date): DerivedResult<Record, Status>

export declare function withDerivedSoftwareStatus<
  Record extends ExpiryStatusSource,
  Status extends string = string,
>(record: Record, now?: Date): DerivedResult<Record, Status>
