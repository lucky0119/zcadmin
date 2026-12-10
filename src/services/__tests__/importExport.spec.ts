import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import type { Asset, AssetSnapshot } from '../assetApi'
import type { SoftwareAsset, VirtualAsset } from '../assetTypes'
import { buildWorkbookSheets, parseSnapshotFromXlsx } from '../xlsxBackup'
import {
  SOFTWARE_LEDGER_FIELDS,
  VIRTUAL_LEDGER_FIELDS,
  virtualFieldLabels,
} from '../ledgerFields'
import { hardwareExportFields } from '../../views/home/helpers'

/** HardwareAsset 模型全部字段（运行时没有 keyof，手工列出并随模型同步维护） */
const ALL_ASSET_KEYS: Array<keyof Asset> = [
  'id',
  'name',
  'category',
  'assetClass',
  'brandModel',
  'brand',
  'model',
  'serialNumber',
  'purchaseDate',
  'price',
  'supplier',
  'warrantyExpiry',
  'location',
  'owner',
  'department',
  'status',
  'assetLocation',
  'notes',
  'lendable',
  'condition',
  'borrower',
  'loanDate',
  'dueDate',
  'returned',
  'deviceType',
  'deviceName',
  'macAddress',
  'cpu',
  'memory',
  'storage',
  'graphicsCard',
  'operatingSystem',
  'manager',
  'hostname',
  'managementIp',
  'networkRole',
  'vlan',
  'ports',
  'bandwidth',
  'rackLocation',
]

const ALL_SOFTWARE_KEYS: Array<keyof SoftwareAsset> = [
  'id',
  'name',
  'category',
  'version',
  'licenseType',
  'licenseTotal',
  'licenseUsed',
  'expiryDate',
  'supplier',
  'supplierUrl',
  'price',
  'assignedUsers',
  'assignedDepartments',
  'status',
  'notes',
  'purchaseDate',
]

/** VirtualAsset 模型全部字段（reminder 由「到期提醒 / 提前提醒天数」两列承载） */
const ALL_VIRTUAL_KEYS: Array<keyof VirtualAsset> = [
  'id',
  'name',
  'category',
  'account',
  'expiryDate',
  'manager',
  'business',
  'reminder',
  'status',
  'provider',
  'price',
  'notes',
  'paymentMethod',
  'autoRenew',
  'importance',
  'checkFrequency',
  'entity',
  'purpose',
  'assignedUsers',
]

function fullAsset(): Asset {
  return {
    id: 'HW-001',
    name: '开发笔记本',
    category: '办公设备',
    assetClass: 'hardware',
    brandModel: 'ThinkPad X1',
    brand: 'Lenovo',
    model: 'X1 Carbon',
    serialNumber: 'SN123456',
    purchaseDate: '2024-03-15',
    price: 12500,
    supplier: '京东',
    warrantyExpiry: '2027-03-15',
    location: '研发部工位',
    owner: '张三',
    department: '研发部',
    status: '在用',
    assetLocation: 'A栋3楼',
    notes: '测试备注',
    lendable: '不可借用',
    condition: '良好',
    borrower: '李四',
    loanDate: '2025-01-10',
    dueDate: '2025-06-10',
    returned: true,
    deviceType: '笔记本电脑',
    deviceName: 'dev-laptop-01',
    macAddress: 'AA:BB:CC:DD:EE:FF',
    cpu: 'Intel Core i7-1365U',
    memory: '32GB',
    storage: '1TB SSD',
    graphicsCard: 'Intel Iris Xe',
    operatingSystem: 'Windows 11',
    manager: '王五',
    hostname: 'dev-pc-01',
    managementIp: '192.168.1.100',
    networkRole: '核心交换机',
    vlan: 'VLAN10',
    ports: '24',
    bandwidth: '1Gbps',
    rackLocation: '机柜A-01',
  }
}

function fullSoftware(): SoftwareAsset {
  return {
    id: 'SW-001',
    name: 'Visual Studio',
    category: '工具软件',
    version: '2022',
    licenseType: '年度订阅',
    licenseTotal: 10,
    licenseUsed: 6,
    // 远未来到期，保证导出的派生状态稳定是「正常」，不随真实日期漂移
    expiryDate: '2099-12-31',
    supplier: '微软',
    supplierUrl: 'https://visualstudio.microsoft.com',
    price: 3000,
    assignedUsers: '张三、李四',
    assignedDepartments: '研发部',
    status: '正常',
    notes: '授权密钥在密码箱',
    purchaseDate: '2025-01-20',
  }
}

/** 把快照导出为工作簿字节，再走导入解析，模拟「备份→恢复」完整往返 */
function roundTrip(snapshot: AssetSnapshot) {
  const workbook = XLSX.utils.book_new()
  for (const sheet of buildWorkbookSheets(snapshot)) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet.data), sheet.name)
  }
  const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return parseSnapshotFromXlsx(buffer)
}

const baseSnapshot = (): AssetSnapshot => ({
  version: 2,
  exportedAt: new Date().toISOString(),
  assets: [],
  loanLogs: [],
  softwareAssets: [],
  virtualAssets: [],
  keyboardMouseRecords: [],
})

describe('导入导出字段完整性', () => {
  it('硬件 CSV 导出字段覆盖 HardwareAsset 全部字段', () => {
    const exportedKeys = new Set(hardwareExportFields.map(([, key]) => key))
    const missing = ALL_ASSET_KEYS.filter((key) => !exportedKeys.has(key))
    expect(missing, `CSV 导出遗漏字段: ${missing.join(', ')}`).toEqual([])
  })

  it('XLSX 备份恢复后硬件资产所有字段无损', () => {
    const asset = fullAsset()
    const restored = roundTrip({ ...baseSnapshot(), assets: [asset] })
    expect(restored.assets).toHaveLength(1)
    const back = restored.assets[0]!
    for (const key of ALL_ASSET_KEYS) {
      expect(back[key], `硬件字段 ${key} 备份恢复后丢失`).toEqual(asset[key])
    }
  })

  it('XLSX 备份恢复后软件资产所有字段无损', () => {
    const software = fullSoftware()
    const restored = roundTrip({ ...baseSnapshot(), softwareAssets: [software] })
    expect(restored.softwareAssets).toHaveLength(1)
    const back = restored.softwareAssets[0]!
    for (const key of ALL_SOFTWARE_KEYS) {
      expect(back[key], `软件字段 ${key} 备份恢复后丢失`).toEqual(software[key])
    }
  })

  it('可借用状态是字符串枚举，不被当作布尔转换成「是/否」', () => {
    const asset = { ...fullAsset(), lendable: '不可借用' as const }
    const sheets = buildWorkbookSheets({ ...baseSnapshot(), assets: [asset] })
    const hardware = sheets.find((s) => s.name === '硬件资产')!
    const headerIndex = hardware.data[0]!.indexOf('可借用')
    const value = hardware.data[1]![headerIndex]
    expect(value).toBe('不可借用')
  })
})

function fullVirtual(): VirtualAsset {
  return {
    id: 'VA-001',
    name: 'onebai.cn',
    category: '域名',
    account: '阿里云账号',
    expiryDate: '2030-06-30',
    manager: '袁志胜',
    business: '官网',
    reminder: { enabled: true, days: 45 },
    status: '正常',
    provider: '阿里云',
    price: 89,
    notes: '自动续费已开',
    paymentMethod: '对公',
    autoRenew: '是',
    importance: '高',
    checkFrequency: '年度',
    entity: '毅弘电子商务',
    purpose: '官网主域名',
    assignedUsers: '袁志胜',
  }
}

describe('软件资产列定义一致性', () => {
  it('CSV 与 xlsx 用同一份列定义', () => {
    const sheet = buildWorkbookSheets({ ...baseSnapshot(), softwareAssets: [fullSoftware()] }).find(
      (item) => item.name === '应用软件',
    )
    expect(sheet!.data[0]).toEqual(SOFTWARE_LEDGER_FIELDS.map((field) => field.label))
  })

  it('列定义覆盖 SoftwareAsset 全部字段', () => {
    const covered = new Set(SOFTWARE_LEDGER_FIELDS.map((field) => field.key))
    const missing = ALL_SOFTWARE_KEYS.filter((key) => !covered.has(key as string))
    expect(missing, `软件资产导出遗漏字段: ${missing.join(', ')}`).toEqual([])
  })
})

describe('虚拟资产列定义一致性', () => {
  it('CSV 与 xlsx 用同一份列定义（否则同一份数据导出两次表头对不上）', () => {
    const sheet = buildWorkbookSheets({ ...baseSnapshot(), virtualAssets: [fullVirtual()] }).find(
      (item) => item.name === '虚拟资产',
    )
    expect(sheet).toBeDefined()
    expect(sheet!.data[0]).toEqual(VIRTUAL_LEDGER_FIELDS.map((field) => field.label))
  })

  it('列定义覆盖 VirtualAsset 全部字段', () => {
    const covered = new Set(VIRTUAL_LEDGER_FIELDS.map((field) => field.key))
    const missing = ALL_VIRTUAL_KEYS.filter(
      (key) => key !== 'reminder' && !covered.has(key as string),
    )
    expect(missing, `虚拟资产导出遗漏字段: ${missing.join(', ')}`).toEqual([])
    expect(covered.has('reminder.enabled')).toBe(true)
    expect(covered.has('reminder.days')).toBe(true)
  })

  it('历史上不一致的 7 个旧表头仍然能导入', () => {
    // 旧 CSV 导出用左边这套，新导出用右边（= 规范列名），两边都必须被接受
    const legacy: Array<[string, string]> = [
      ['category', '分类'],
      ['account', '账号/主体'],
      ['provider', '服务商'],
      ['expiryDate', '到期日'],
      ['price', '年费(元)'],
      ['manager', '负责人'],
      ['status', '状态'],
    ]
    for (const [key, oldLabel] of legacy) {
      const labels = virtualFieldLabels(key)
      expect(labels, `${key} 的别名里缺少旧表头「${oldLabel}」`).toContain(oldLabel)
    }
  })

  it('XLSX 备份恢复后虚拟资产所有字段无损', () => {
    const virtual = fullVirtual()
    const restored = roundTrip({ ...baseSnapshot(), virtualAssets: [virtual] })
    expect(restored.virtualAssets).toHaveLength(1)
    const back = restored.virtualAssets[0]!
    for (const key of ALL_VIRTUAL_KEYS) {
      expect(back[key], `虚拟资产字段 ${key} 备份恢复后丢失`).toEqual(virtual[key])
    }
  })

  it('导出时状态取自到期日而不是库里的旧值', () => {
    // 库里写着「即将到期」但到期在 4 年后 → 导出必须是「正常」
    const stale = { ...fullVirtual(), status: '即将到期' as const }
    const sheet = buildWorkbookSheets({ ...baseSnapshot(), virtualAssets: [stale] }).find(
      (item) => item.name === '虚拟资产',
    )!
    const statusIndex = VIRTUAL_LEDGER_FIELDS.findIndex((field) => field.key === 'status')
    expect(sheet.data[0]![statusIndex]).toBe('资产状态')
    expect(sheet.data[1]![statusIndex]).toBe('正常')
  })
})
