import * as XLSX from 'xlsx'
import type { Asset, AssetSnapshot } from './assetApi'
import type { KeyboardMouseRecord, SoftwareAsset, VirtualAsset } from './assetTypes'

interface FieldSpec {
  label: string
  key: string
  kind?: 'boolean' | 'number'
  read?: (record: Record<string, unknown>) => string | number
}

interface SheetConfig<T> {
  sheetName: string
  fields: FieldSpec[]
  rows: T[]
}

function fieldValue(record: Record<string, unknown>, field: FieldSpec): string | number {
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

export function buildWorkbookSheets(
  snapshot: AssetSnapshot & { keyboardMouseRecords?: KeyboardMouseRecord[] },
) {
  const configs: Array<SheetConfig<Record<string, unknown>>> = [
    {
      sheetName: '硬件资产',
      rows: snapshot.assets as unknown as Array<Record<string, unknown>>,
      fields: [
        { label: '资产编号', key: 'id' },
        { label: '资产名称', key: 'name' },
        { label: '资产类别', key: 'category' },
        { label: '设备类型', key: 'deviceType' },
        { label: '品牌型号', key: 'brandModel' },
        { label: '序列号', key: 'serialNumber' },
        { label: '主机名', key: 'hostname' },
        { label: '管理IP', key: 'managementIp' },
        { label: '使用部门', key: 'department' },
        { label: '使用人', key: 'owner' },
        { label: '存放位置', key: 'location' },
        { label: '供应商', key: 'supplier' },
        { label: '采购日期', key: 'purchaseDate' },
        { label: '采购金额', key: 'price', kind: 'number' },
        { label: '资产状态', key: 'status' },
        { label: '资产状况', key: 'condition' },
        { label: '可借用', key: 'lendable' },
        { label: '借用人', key: 'borrower' },
        { label: '领用日期', key: 'loanDate' },
        { label: '预计归还', key: 'dueDate' },
        { label: '资产分类', key: 'assetClass' },
        { label: '品牌', key: 'brand' },
        { label: '型号', key: 'model' },
        { label: '设备名称', key: 'deviceName' },
        { label: 'MAC地址', key: 'macAddress' },
        { label: '资产位置', key: 'assetLocation' },
        { label: '保修到期日', key: 'warrantyExpiry' },
        { label: '是否归还', key: 'returned', kind: 'boolean' },
        { label: '管理人', key: 'manager' },
        { label: 'CPU', key: 'cpu' },
        { label: '内存', key: 'memory' },
        { label: '存储', key: 'storage' },
        { label: '显卡', key: 'graphicsCard' },
        { label: '操作系统', key: 'operatingSystem' },
        { label: '设备类型(网络)', key: 'networkRole' },
        { label: 'VLAN', key: 'vlan' },
        { label: '端口数', key: 'ports' },
        { label: '带宽', key: 'bandwidth' },
        { label: '机柜位置', key: 'rackLocation' },
        { label: '备注', key: 'notes' },
      ],
    },
    {
      sheetName: '应用软件',
      rows: (snapshot.softwareAssets ?? []) as unknown as Array<Record<string, unknown>>,
      fields: [
        { label: '软件编号', key: 'id' },
        { label: '软件名称', key: 'name' },
        { label: '软件分类', key: 'category' },
        { label: '版本号', key: 'version' },
        { label: '授权类型', key: 'licenseType' },
        { label: '授权总数', key: 'licenseTotal', kind: 'number' },
        { label: '已使用授权', key: 'licenseUsed', kind: 'number' },
        { label: '授权到期日', key: 'expiryDate' },
        { label: '供应商', key: 'supplier' },
        { label: '采购金额', key: 'price', kind: 'number' },
        { label: '分配使用人', key: 'assignedUsers' },
        { label: '分配使用部门', key: 'assignedDepartments' },
        { label: '资产状态', key: 'status' },
        { label: '供应商链接', key: 'supplierUrl' },
        { label: '采购日期', key: 'purchaseDate' },
        { label: '备注', key: 'notes' },
      ],
    },
    {
      sheetName: '虚拟资产',
      rows: (snapshot.virtualAssets ?? []) as unknown as Array<Record<string, unknown>>,
      fields: [
        { label: '资源编号', key: 'id' },
        { label: '资源名称', key: 'name' },
        { label: '资源分类', key: 'category' },
        { label: '账号', key: 'account' },
        { label: '有效期截止', key: 'expiryDate' },
        { label: '管理员', key: 'manager' },
        { label: '关联业务', key: 'business' },
        { label: '资源提供方', key: 'provider' },
        { label: '年费用', key: 'price', kind: 'number' },
        { label: '资产状态', key: 'status' },
        {
          label: '到期提醒',
          key: 'reminder.enabled',
          read: (row) => {
            const reminder = row['reminder']
            return reminder && typeof reminder === 'object' && 'enabled' in reminder
              ? reminder.enabled
                ? '是'
                : '否'
              : '否'
          },
        },
        {
          label: '提前提醒天数',
          key: 'reminder.days',
          kind: 'number',
          read: (row) => {
            const reminder = row['reminder']
            return reminder && typeof reminder === 'object' && 'days' in reminder
              ? Number(reminder.days) || 0
              : 0
          },
        },
        { label: '备注', key: 'notes' },
      ],
    },
    {
      sheetName: '键鼠登记',
      rows: (snapshot.keyboardMouseRecords ?? []) as unknown as Array<Record<string, unknown>>,
      fields: [
        { label: '记录编号', key: 'id' },
        { label: '姓名', key: 'name' },
        { label: '电脑类型', key: 'computerType' },
        { label: '无线鼠标款式', key: 'mouseType' },
        { label: '是否领用无线键盘', key: 'keyboardRequested', kind: 'boolean' },
        { label: '无线键盘型号', key: 'keyboardModel' },
        { label: '备注', key: 'notes' },
        { label: '登记时间', key: 'registeredAt' },
      ],
    },
    {
      sheetName: '借还日志',
      rows: snapshot.loanLogs as unknown as Array<Record<string, unknown>>,
      fields: [
        { label: '日志编号', key: 'id' },
        { label: '操作类型', key: 'action' },
        { label: '资产编号', key: 'assetId' },
        { label: '资产名称', key: 'assetName' },
        { label: '借用人', key: 'borrower' },
        { label: '操作人', key: 'operator' },
        { label: '操作时间', key: 'eventAt' },
        { label: '预计归还', key: 'dueDate' },
      ],
    },
  ]
  return configs.map((config) => ({
    name: config.sheetName,
    data: [
      config.fields.map((field) => field.label),
      ...config.rows.map((row) => config.fields.map((field) => fieldValue(row, field))),
    ],
  }))
}

/** 将服务器快照导出为多工作表 xlsx 并触发下载 */
export function exportSnapshotXlsx(
  snapshot: AssetSnapshot & { keyboardMouseRecords?: KeyboardMouseRecord[] },
): void {
  const workbook = XLSX.utils.book_new()
  for (const sheet of buildWorkbookSheets(snapshot)) {
    const worksheet = XLSX.utils.aoa_to_sheet(sheet.data)
    XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name)
  }
  XLSX.writeFile(workbook, `毅弘资产云备份-${new Date().toISOString().slice(0, 10)}.xlsx`)
}

/* ------------------------------- 导入 ------------------------------- */

const ASSET_STATUSES = ['在用', '闲置', '维修中', '已报废', '报废', '在库', '已领用', '借出']
const SOFTWARE_CATEGORIES = ['办公软件', '设计软件', '工具软件']
const LICENSE_TYPES = ['永久授权', '年度订阅', '破解版']
const SOFTWARE_STATUSES = ['正常', '即将到期', '过期停用']
const VIRTUAL_CATEGORIES = [
  '域名',
  '企业邮箱',
  '云服务器',
  '云存储',
  '系统账号',
  '业务文件',
  'SSL 证书',
]
const VIRTUAL_STATUSES = ['正常', '即将到期', '已停用']

function cell(row: Record<string, unknown>, ...labels: string[]): string {
  for (const label of labels) {
    const value = row[label]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      const text = value instanceof Date ? value.toISOString() : String(value).trim()
      if (text) return text
    }
  }
  return ''
}

function cellNumber(row: Record<string, unknown>, ...labels: string[]): number {
  const raw = cell(row, ...labels)
  const value = Number.parseFloat(raw.replace(/[¥,￥\s]/g, ''))
  return Number.isFinite(value) ? value : 0
}

function cellBoolean(row: Record<string, unknown>, label: string): boolean {
  const raw = cell(row, label).toLowerCase()
  return raw === '是' || raw === 'y' || raw === 'yes' || raw === 'true' || raw === '1'
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  const text = String(value ?? '').trim()
  if (!text) return ''
  const parsed = new Date(text)
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString()
}

function toDateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  const text = String(value ?? '').trim()
  if (!text) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const parsed = new Date(text)
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString().slice(0, 10)
}

function assetClassOf(category: string): 'hardware' | 'network' | 'server' {
  if (category.includes('网络')) return 'network'
  if (category.includes('服务器')) return 'server'
  return 'hardware'
}

function hasSpreadsheetCell(row: Record<string, unknown>, label: string): boolean {
  return Object.prototype.hasOwnProperty.call(row, label)
}

function normalizeAssetClass(raw: string): Asset['assetClass'] {
  if (raw === 'hardware' || raw === 'network' || raw === 'server' || raw === 'general') {
    return raw
  }
  return undefined
}

function readWorkbookRows(file: ArrayBuffer): Record<string, Array<Record<string, unknown>>> {
  const workbook = XLSX.read(file, { type: 'array', cellDates: true })
  const result: Record<string, Array<Record<string, unknown>>> = {}
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name]
    result[name] = sheet
      ? XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
      : []
  }
  return result
}

/** 从 xlsx 工作簿解析出服务器快照（与导出格式对应） */
export function parseSnapshotFromXlsx(
  file: ArrayBuffer,
): AssetSnapshot & { keyboardMouseRecords: KeyboardMouseRecord[] } {
  const sheets = readWorkbookRows(file)

  const assets = (sheets['硬件资产'] ?? []).map((row, index) => {
    const category = cell(row, '资产类别') || '办公设备'
    const status = cell(row, '资产状态')
    const borrower = cell(row, '借用人')
    const condition = cell(row, '资产状况')
    return {
      id: cell(row, '资产编号') || `IMP-${Date.now()}-${index}`,
      name: cell(row, '资产名称'),
      category,
      brandModel: cell(row, '品牌型号') || undefined,
      deviceType: cell(row, '设备类型') || undefined,
      serialNumber: cell(row, '序列号') || undefined,
      hostname: cell(row, '主机名') || undefined,
      managementIp: cell(row, '管理IP') || undefined,
      department: cell(row, '使用部门') || undefined,
      owner: cell(row, '使用人'),
      location: cell(row, '存放位置'),
      supplier: cell(row, '供应商') || undefined,
      purchaseDate: toDateOnly(row['采购日期']) || new Date().toISOString().slice(0, 10),
      price: cellNumber(row, '采购金额'),
      status: (ASSET_STATUSES.includes(status) ? status : '在用') as Asset['status'],
      condition:
        condition === '维修中' || condition === '已报废'
          ? condition
          : ('良好' as '良好' | '维修中' | '已报废'),
      lendable:
        cell(row, '可借用') === '不可借用' ? ('不可借用' as const) : ('可借用' as const),
      borrower: borrower || undefined,
      loanDate: toDateOnly(row['领用日期']) || undefined,
      dueDate: toDateOnly(row['预计归还']) || undefined,
      returned: hasSpreadsheetCell(row, '是否归还')
        ? cellBoolean(row, '是否归还')
        : !borrower,
      assetClass: normalizeAssetClass(cell(row, '资产分类')) ?? assetClassOf(category),
      brand: cell(row, '品牌') || undefined,
      model: cell(row, '型号') || undefined,
      deviceName: cell(row, '设备名称') || undefined,
      macAddress: cell(row, 'MAC地址') || undefined,
      assetLocation: cell(row, '资产位置') || undefined,
      warrantyExpiry: toDateOnly(row['保修到期日']) || undefined,
      manager: cell(row, '管理人') || undefined,
      cpu: cell(row, 'CPU') || undefined,
      memory: cell(row, '内存') || undefined,
      storage: cell(row, '存储') || undefined,
      graphicsCard: cell(row, '显卡') || undefined,
      operatingSystem: cell(row, '操作系统') || undefined,
      networkRole: cell(row, '设备类型(网络)') || undefined,
      vlan: cell(row, 'VLAN') || undefined,
      ports: cell(row, '端口数') || undefined,
      bandwidth: cell(row, '带宽') || undefined,
      rackLocation: cell(row, '机柜位置') || undefined,
      notes: cell(row, '备注') || undefined,
    }
  })

  const loanLogs = (sheets['借还日志'] ?? []).map((row, index) => ({
    id: cell(row, '日志编号') || `LOG-IMP-${Date.now()}-${index}`,
    action: cell(row, '操作类型') === '归还' ? ('归还' as const) : ('领用' as const),
    assetId: cell(row, '资产编号'),
    assetName: cell(row, '资产名称'),
    borrower: cell(row, '借用人'),
    operator: cell(row, '操作人'),
    eventAt: toIsoDate(row['操作时间'] ?? new Date()),
    dueDate: toDateOnly(row['预计归还']) || new Date().toISOString().slice(0, 10),
  }))

  const softwareAssets = (sheets['应用软件'] ?? []).map((row, index) => {
    const category = cell(row, '软件分类')
    const licenseType = cell(row, '授权类型')
    const status = cell(row, '资产状态')
    const item: SoftwareAsset = {
      id: cell(row, '软件编号') || `SW-IMP-${Date.now()}-${index}`,
      name: cell(row, '软件名称'),
      category: (SOFTWARE_CATEGORIES.includes(category)
        ? category
        : '办公软件') as SoftwareAsset['category'],
      version: cell(row, '版本号') || '',
      licenseType: (LICENSE_TYPES.includes(licenseType)
        ? licenseType
        : '永久授权') as SoftwareAsset['licenseType'],
      licenseTotal: cellNumber(row, '授权总数'),
      licenseUsed: cellNumber(row, '已使用授权'),
      expiryDate: toDateOnly(row['授权到期日']),
      supplier: cell(row, '供应商') || '',
      price: cellNumber(row, '采购金额'),
      assignedUsers: cell(row, '分配使用人'),
      assignedDepartments: cell(row, '分配使用部门'),
      status: (SOFTWARE_STATUSES.includes(status) ? status : '正常') as SoftwareAsset['status'],
      supplierUrl: cell(row, '供应商链接') || undefined,
      purchaseDate: toDateOnly(row['采购日期']) || undefined,
      notes: cell(row, '备注') || undefined,
    }
    return item
  })

  const virtualAssets = (sheets['虚拟资产'] ?? []).map((row, index) => {
    const category = cell(row, '资源分类')
    const status = cell(row, '资产状态')
    const item: VirtualAsset = {
      id: cell(row, '资源编号') || `VA-IMP-${Date.now()}-${index}`,
      name: cell(row, '资源名称'),
      category: (VIRTUAL_CATEGORIES.includes(category)
        ? category
        : '域名') as VirtualAsset['category'],
      account: cell(row, '账号'),
      expiryDate: toDateOnly(row['有效期截止']),
      manager: cell(row, '管理员'),
      business: cell(row, '关联业务'),
      provider: cell(row, '资源提供方') || undefined,
      price: cellNumber(row, '年费用'),
      status: (VIRTUAL_STATUSES.includes(status) ? status : '正常') as VirtualAsset['status'],
      reminder: {
        enabled: cellBoolean(row, '到期提醒'),
        days: Math.max(0, Math.round(cellNumber(row, '提前提醒天数') || 30)),
      },
      notes: cell(row, '备注') || undefined,
    }
    return item
  })

  const keyboardMouseRecords: KeyboardMouseRecord[] = (sheets['键鼠登记'] ?? []).map(
    (row, index) => ({
      id: cell(row, '记录编号') || `JS-IMP-${Date.now()}-${index}`,
      name: cell(row, '姓名'),
      computerType: cell(row, '电脑类型').includes('台式')
        ? '台式'
        : ('笔记本' as KeyboardMouseRecord['computerType']),
      mouseType: normalizeMouse(cell(row, '无线鼠标款式')),
      keyboardRequested: cellBoolean(row, '是否领用无线键盘'),
      keyboardModel: cell(row, '无线键盘型号'),
      notes: cell(row, '备注') || undefined,
      registeredAt: toIsoDate(row['登记时间'] ?? new Date()),
    }),
  )

  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    assets,
    loanLogs,
    softwareAssets,
    virtualAssets,
    keyboardMouseRecords: keyboardMouseRecords.filter((item) => item.name),
  }
}

function normalizeMouse(raw: string): KeyboardMouseRecord['mouseType'] {
  if (raw.includes('人体')) return '人体工学款'
  if (raw.includes('不需要') || raw.includes('无需') || raw.includes('不用'))
    return '不需要无线鼠标'
  return '常规无线款'
}
