import type { SoftwareAsset, VirtualAsset } from './assetTypes'
import { softwareAssetStatus, virtualAssetStatus } from './expiryStatus'

export interface LedgerFieldSpec {
  readonly key: string
  /** 导出用的规范列名（CSV 与 xlsx 必须一致，否则同一份数据导出两次对不上） */
  readonly label: string
  readonly kind?: 'boolean' | 'number'
  readonly read?: (record: Record<string, unknown>) => string | number
  /** 导入时额外接受的列名。历史文件用的是旧表头，删掉会让老文件导入静默丢字段 */
  readonly aliases?: readonly string[]
}

export function ledgerFieldValue(
  record: Record<string, unknown>,
  field: LedgerFieldSpec,
): string | number {
  if (field.read) return field.read(record)
  const value = record[field.key]
  if (field.kind === 'boolean') return value ? '是' : '否'
  if (field.kind === 'number') return typeof value === 'number' ? value : 0
  return typeof value === 'string'
    ? value
    : value === undefined || value === null
      ? ''
      : String(value)
}

function reminderShape(record: Record<string, unknown>) {
  const reminder = record['reminder']
  if (!reminder || typeof reminder !== 'object') return undefined
  const shape = reminder as { enabled?: unknown; days?: unknown }
  return {
    enabled: typeof shape.enabled === 'boolean' ? shape.enabled : undefined,
    days: typeof shape.days === 'number' ? shape.days : undefined,
  }
}

/**
 * 虚拟资产台账列定义：CSV 导出、xlsx 备份导出、两处导入解析共用这一份。
 *
 * 之前 CSV 和 xlsx 各写一遍表头（分类 / 资源分类、账号·主体 / 账号、服务商 / 资源提供方、
 * 到期日 / 有效期截止、年费(元) / 年费用、负责人 / 管理员、状态 / 资产状态 共 7 处不同），
 * 结果是 CSV 导出的文件再导入备份时这些列整列丢失。规范列名取 xlsx 备份的那套，
 * 旧表头放进 aliases 继续兼容。
 */
export const VIRTUAL_LEDGER_FIELDS: readonly LedgerFieldSpec[] = [
  { key: 'id', label: '资源编号', aliases: ['编号'] },
  { key: 'name', label: '资源名称', aliases: ['名称'] },
  { key: 'category', label: '资源分类', aliases: ['分类'] },
  { key: 'account', label: '账号', aliases: ['账号/主体', '账号 / 主体', '账号主体'] },
  { key: 'expiryDate', label: '有效期截止', aliases: ['到期日', '到期日期'] },
  { key: 'manager', label: '管理员', aliases: ['负责人'] },
  { key: 'business', label: '关联业务', aliases: ['业务'] },
  { key: 'provider', label: '资源提供方', aliases: ['服务商'] },
  { key: 'price', label: '年费用', kind: 'number', aliases: ['年费(元)', '年费'] },
  {
    key: 'status',
    label: '资产状态',
    aliases: ['状态'],
    // 导出时用到期日派生的状态，而不是库里可能过期的旧值
    read: (record) =>
      virtualAssetStatus({
        expiryDate: typeof record['expiryDate'] === 'string' ? record['expiryDate'] : undefined,
        status: typeof record['status'] === 'string' ? record['status'] : undefined,
        reminder: reminderShape(record),
      }).status,
  },
  {
    key: 'reminder.enabled',
    label: '到期提醒',
    aliases: ['提醒'],
    read: (record) => (reminderShape(record)?.enabled === false ? '否' : '是'),
  },
  {
    key: 'reminder.days',
    label: '提前提醒天数',
    kind: 'number',
    aliases: ['提前天数'],
    read: (record) => {
      const days = reminderShape(record)?.days
      return typeof days === 'number' && Number.isFinite(days) ? days : 30
    },
  },
  { key: 'notes', label: '备注', aliases: ['说明'] },
  { key: 'paymentMethod', label: '付费方式', aliases: ['付款方式'] },
  { key: 'autoRenew', label: '自动续费', aliases: ['续费方式'] },
  { key: 'importance', label: '重要程度', aliases: ['重要级别'] },
  { key: 'checkFrequency', label: '检点频率', aliases: ['点检频率', '检查频率'] },
  { key: 'entity', label: '所属主体', aliases: ['主体'] },
  { key: 'purpose', label: '用途', aliases: ['邮箱使用用途'] },
  { key: 'assignedUsers', label: '使用人', aliases: ['邮箱使用人', '值守责任人'] },
]

/** 某个列在导入时可以接受的全部表头（规范列名在前，旧列名在后） */
export function virtualFieldLabels(key: string): string[] {
  const field = VIRTUAL_LEDGER_FIELDS.find((item) => item.key === key)
  if (!field) throw new Error(`未定义的虚拟资产列：${key}`)
  return [field.label, ...(field.aliases ?? [])]
}

/** 按规范列名导出的一行数据，CSV 与 xlsx 取值口径一致 */
export function virtualLedgerRow(record: VirtualAsset): Array<string | number> {
  const source = record as unknown as Record<string, unknown>
  return VIRTUAL_LEDGER_FIELDS.map((field) => ledgerFieldValue(source, field))
}

/**
 * 软件授权台账列定义：CSV 与 xlsx 共用。
 * 同一类问题：CSV 里叫「软件资产编号 / 分类 / 版本 / 已用授权 / 到期日 / 单价(元) / 状态 /
 * 使用人 / 使用部门」，xlsx 备份里叫「软件编号 / 软件分类 / 版本号 / 已使用授权 / 授权到期日 /
 * 采购金额 / 资产状态 / 分配使用人 / 分配使用部门」，导入时认不出来就整列丢。
 */
export const SOFTWARE_LEDGER_FIELDS: readonly LedgerFieldSpec[] = [
  { key: 'id', label: '软件编号', aliases: ['软件资产编号'] },
  { key: 'name', label: '软件名称' },
  { key: 'category', label: '软件分类', aliases: ['分类'] },
  { key: 'version', label: '版本号', aliases: ['版本'] },
  { key: 'licenseType', label: '授权类型' },
  { key: 'licenseTotal', label: '授权总数', kind: 'number' },
  { key: 'licenseUsed', label: '已使用授权', kind: 'number', aliases: ['已用授权'] },
  { key: 'expiryDate', label: '授权到期日', aliases: ['到期日'] },
  { key: 'supplier', label: '供应商' },
  {
    key: 'status',
    label: '资产状态',
    aliases: ['状态'],
    read: (record) =>
      softwareAssetStatus({
        expiryDate: typeof record['expiryDate'] === 'string' ? record['expiryDate'] : undefined,
        status: typeof record['status'] === 'string' ? record['status'] : undefined,
      }).status,
  },
  { key: 'price', label: '采购金额', kind: 'number', aliases: ['单价(元)', '单价'] },
  { key: 'assignedUsers', label: '分配使用人', aliases: ['使用人'] },
  { key: 'assignedDepartments', label: '分配使用部门', aliases: ['使用部门'] },
  { key: 'supplierUrl', label: '供应商链接' },
  { key: 'purchaseDate', label: '采购日期' },
  { key: 'notes', label: '备注' },
]

export function softwareFieldLabels(key: string): string[] {
  const field = SOFTWARE_LEDGER_FIELDS.find((item) => item.key === key)
  if (!field) throw new Error(`未定义的软件资产列：${key}`)
  return [field.label, ...(field.aliases ?? [])]
}

export function softwareLedgerRow(record: SoftwareAsset): Array<string | number> {
  const source = record as unknown as Record<string, unknown>
  return SOFTWARE_LEDGER_FIELDS.map((field) => ledgerFieldValue(source, field))
}
