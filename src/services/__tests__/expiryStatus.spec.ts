import { describe, expect, it } from 'vitest'
import {
  DEFAULT_REMINDER_WINDOW_DAYS,
  DEFAULT_SOFTWARE_WINDOW_DAYS,
  deriveExpiryStatus,
  virtualAssetStatus,
  softwareAssetStatus,
  applyDerivedVirtualStatus,
  daysUntilDate,
} from '../expiryStatus'
import type { SoftwareAsset, VirtualAsset } from '../assetTypes'

/** 固定「今天」，避免用真实时间导致跨天抖动 */
const TODAY = new Date(2026, 11, 10) // 2026-12-10

function virtual(overrides: Partial<VirtualAsset> = {}): VirtualAsset {
  return {
    id: 'TEST-1',
    name: '测试域名',
    category: '域名',
    account: '',
    expiryDate: '',
    manager: '',
    business: '',
    reminder: { enabled: true, days: DEFAULT_REMINDER_WINDOW_DAYS },
    status: '正常',
    provider: '',
    price: 0,
    notes: '',
    ...overrides,
  }
}

function software(overrides: Partial<SoftwareAsset> = {}): SoftwareAsset {
  return {
    id: 'SW-1',
    name: '测试软件',
    category: '办公软件',
    licenseType: '永久',
    licenseTotal: 1,
    licenseUsed: 0,
    expiryDate: '',
    vendor: '',
    owner: '',
    notes: '',
    status: '正常',
    ...overrides,
  } as SoftwareAsset
}

describe('deriveExpiryStatus 核心口径', () => {
  it('无到期日算长期有效，状态为正常', () => {
    const state = deriveExpiryStatus(null)
    expect(state.status).toBe('正常')
    expect(state.days).toBeNull()
    expect(state.expired).toBe(false)
    expect(state.dueSoon).toBe(false)
  })

  it('窗口边界：等于窗口天数算即将到期，超过一天算正常', () => {
    expect(deriveExpiryStatus(30, { windowDays: 30 }).status).toBe('即将到期')
    expect(deriveExpiryStatus(31, { windowDays: 30 }).status).toBe('正常')
    expect(deriveExpiryStatus(30, { windowDays: 30 }).dueSoon).toBe(true)
  })

  it('已过期的 status 与 expired 标记同时成立', () => {
    const state = deriveExpiryStatus(-5, { windowDays: 30 })
    expect(state.status).toBe('即将到期')
    expect(state.expired).toBe(true)
    expect(state.days).toBe(-5)
  })

  it('人工终态优先于到期日推导', () => {
    const state = deriveExpiryStatus(-100, { currentStatus: '已停用', lockedStatuses: ['已停用'] })
    expect(state.status).toBe('已停用')
    expect(state.locked).toBe(true)
    expect(state.dueSoon).toBe(false)
  })

  it('关闭提醒只影响 dueSoon，不影响 status', () => {
    const state = deriveExpiryStatus(3, { windowDays: 30, reminderEnabled: false })
    expect(state.status).toBe('即将到期')
    expect(state.dueSoon).toBe(false)
  })

  it('窗口天数非法时回落到默认值而不是变成 NaN', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '30' as unknown as number]) {
      expect(deriveExpiryStatus(20, { windowDays: bad }).status).toBe('即将到期')
    }
  })

  it('窗口天数为负时收敛到 0（只在到期当天提醒），不会反过来放大', () => {
    expect(deriveExpiryStatus(20, { windowDays: -5 }).status).toBe('正常')
    expect(deriveExpiryStatus(0, { windowDays: -5 }).status).toBe('即将到期')
  })
})

describe('虚拟资产口径', () => {
  it('提醒窗口按条生效：60 天窗口下 45 天算即将到期，30 天窗口下不算', () => {
    const wide = virtual({ expiryDate: '2027-01-24', reminder: { enabled: true, days: 60 } })
    const narrow = virtual({ expiryDate: '2027-01-24', reminder: { enabled: true, days: 30 } })
    expect(daysUntilDate(wide.expiryDate, TODAY)).toBe(45)
    expect(virtualAssetStatus(wide, TODAY).status).toBe('即将到期')
    expect(virtualAssetStatus(narrow, TODAY).status).toBe('正常')
  })

  it('已停用不被到期日覆盖', () => {
    const record = virtual({ expiryDate: '2026-11-01', status: '已停用' })
    expect(virtualAssetStatus(record, TODAY).status).toBe('已停用')
    expect(virtualAssetStatus(record, TODAY).dueSoon).toBe(false)
  })

  it('库里的「即将到期」在到期日还很远时被纠正为正常', () => {
    const record = virtual({ expiryDate: '2028-06-30', status: '即将到期' })
    const result = applyDerivedVirtualStatus(record, TODAY)
    expect(result.changed).toBe(true)
    expect(result.record.status).toBe('正常')
  })

  it('本来一致时不做无谓写入', () => {
    const record = virtual({ expiryDate: '2028-06-30', status: '正常' })
    const result = applyDerivedVirtualStatus(record, TODAY)
    expect(result.changed).toBe(false)
    expect(result.record).toBe(record)
  })
})

describe('软件授权口径', () => {
  it('统一 60 天预警', () => {
    expect(DEFAULT_SOFTWARE_WINDOW_DAYS).toBe(60)
    expect(softwareAssetStatus(software({ expiryDate: '2027-02-01' }), TODAY).status).toBe('即将到期')
    expect(softwareAssetStatus(software({ expiryDate: '2027-03-01' }), TODAY).status).toBe('正常')
  })

  it('过期收敛为「过期停用」，且这是人工终态', () => {
    const expired = software({ expiryDate: '2026-12-01' })
    expect(softwareAssetStatus(expired, TODAY).status).toBe('过期停用')
    // 已过期的记录即使之后改了到期日，也不会被自动恢复
    const revived = software({ expiryDate: '2027-12-01', status: '过期停用' })
    expect(softwareAssetStatus(revived, TODAY).status).toBe('过期停用')
  })

  it('没有到期日的永久授权是正常', () => {
    expect(softwareAssetStatus(software(), TODAY).status).toBe('正常')
  })
})

describe('日期换算', () => {
  it('当天为 0，明天为 1，昨天为 -1', () => {
    expect(daysUntilDate('2026-12-10', TODAY)).toBe(0)
    expect(daysUntilDate('2026-12-11', TODAY)).toBe(1)
    expect(daysUntilDate('2026-12-09', TODAY)).toBe(-1)
  })

  it('非法日期返回 null 而不是崩', () => {
    for (const bad of ['', '2026-13-01', '2026-02-31', '2026/12/10', undefined]) {
      expect(daysUntilDate(bad, TODAY)).toBeNull()
    }
  })
})
