import { apiRequest, jsonRequest } from './apiClient'
import type { LoanRequest } from './loanRequestApi'
import type { HardwareAsset, KeyboardMouseRecord, SoftwareAsset, VirtualAsset } from './assetTypes'

export type AssetStatus =
  | '在用'
  | '闲置'
  | '维修中'
  | '已报废'
  | '报废'
  | '在库'
  | '已领用'
  | '借出'
export type { HardwareAsset, SoftwareAsset, VirtualAsset }

export interface Asset extends Omit<HardwareAsset, 'status'> {
  status: AssetStatus
}

export type AssetLoanAction = '领用' | '归还'

export interface AssetLoanLog {
  id: string
  action: AssetLoanAction
  assetId: string
  assetName: string
  borrower: string
  operator: string
  eventAt: string
  dueDate: string
}

export interface AuditLog {
  id: string
  action: string
  targetType: string
  targetName: string
  detail: string
  operator: string
  operatorRole: string
  eventAt: string
}

export interface NotificationPreferences {
  enabled: boolean
  webhookUrl: string
  daysBefore: number
  lastSentDate: string
}

export const auditLogApi = {
  async list(): Promise<AuditLog[]> {
    return apiRequest<AuditLog[]>('/api/audit-logs')
  },
}

export const notificationApi = {
  async test(): Promise<{ sent: boolean; items: number }> {
    return apiRequest<{ sent: boolean; items: number }>('/api/notifications/test', jsonRequest('POST', {}))
  },
}

/** 密码笔记：页面门禁（见 PasswordNotesSection.vue）通过后才展示 password 字段 */
export interface PasswordNote {
  id: string
  title: string
  account: string
  password: string
  url: string
  remark: string
  updatedAt: string
}

export const passwordNoteApi = {
  async load(): Promise<PasswordNote[]> {
    await initializeServerData()
    const state = await apiRequest<ServerState>('/api/state')
    return state.passwordNotes ?? []
  },

  async save(list: PasswordNote[]): Promise<void> {
    await initializeServerData()
    await apiRequest('/api/state', jsonRequest('PATCH', { passwordNotes: list }))
  },
}

interface ServerState {
  assets: Asset[]
  loanLogs: AssetLoanLog[]
  softwareAssets: SoftwareAsset[]
  virtualAssets: VirtualAsset[]
  keyboardMouseRecords?: KeyboardMouseRecord[]
  passwordNotes?: PasswordNote[]
  auditLogs?: AuditLog[]
  notificationPreferences?: NotificationPreferences
  displayPreferences: { theme: 'light' | 'dark'; density: 'comfortable' | 'compact' }
  sitePreferences: { siteTitle: string; logoDataUrl: string; adminDisplayName: string }
  assetColumnPreferences: Record<string, string[]>
  initialized: boolean
}

let initialization: Promise<void> | null = null

export function initializeServerData(): Promise<void> {
  if (!initialization) {
    initialization = (async () => {
      const current = await apiRequest<ServerState>('/api/state')
      if (!current.initialized) {
        await apiRequest(
          '/api/state/initialize',
          jsonRequest('POST', {
            assets: [],
            loanLogs: [],
            softwareAssets: [],
            virtualAssets: [],
            displayPreferences: { theme: 'light', density: 'comfortable' },
            sitePreferences: {
              siteTitle: '毅弘资产云',
              logoDataUrl: '',
              adminDisplayName: 'admin',
            },
            assetColumnPreferences: {
              hardware: [
                'id',
                'name',
                'brandModel',
                'cpuScore',
                'serialNumber',
                'owner',
                'department',
                'status',
              ],
              network: [
                'id',
                'name',
                'networkRole',
                'brand',
                'model',
                'managementIp',
                'location',
                'status',
              ],
              server: ['id', 'name', 'hostname', 'brand', 'model', 'managementIp', 'status'],
            },
          }),
        )
      }
    })().catch((error: unknown) => {
      initialization = null
      throw error
    })
  }
  return initialization
}

export async function getServerState(): Promise<ServerState> {
  await initializeServerData()
  return apiRequest<ServerState>('/api/state')
}

export interface UserState {
  assets: Asset[]
  loanRequests: LoanRequest[]
  displayPreferences: ServerState['displayPreferences']
  sitePreferences: ServerState['sitePreferences']
}

/** 普通用户视角的数据：仅包含可领用资产的摘要字段与本人领用申请 */
export function getUserState(): Promise<UserState> {
  return apiRequest<UserState>('/api/user/state')
}

export const assetApi = {
  async list(): Promise<Asset[]> {
    return (await getServerState()).assets
  },

  async save(asset: Asset): Promise<Asset[]> {
    await initializeServerData()
    return apiRequest<Asset[]>('/api/assets', jsonRequest('POST', asset))
  },

  async batchUpdate(
    ids: string[],
    patch: Partial<Pick<Asset, 'status' | 'department' | 'owner' | 'location'>>,
  ): Promise<{ assets: Asset[]; count: number }> {
    await initializeServerData()
    return apiRequest<{ assets: Asset[]; count: number }>(
      '/api/assets/batch-update',
      jsonRequest('POST', { ids, patch }),
    )
  },

  async remove(id: string): Promise<Asset[]> {
    await initializeServerData()
    return apiRequest<Asset[]>(`/api/assets/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },
}

export const assetLoanLogApi = {
  async list(): Promise<AssetLoanLog[]> {
    return (await getServerState()).loanLogs
  },

  async saveTransaction(
    asset: Asset,
    action: AssetLoanAction,
    borrower: string,
  ): Promise<{ assets: Asset[]; log: AssetLoanLog }> {
    await initializeServerData()
    return apiRequest('/api/asset-transactions', jsonRequest('POST', { asset, action, borrower }))
  },
}

export const softwareAssetApi = {
  async list(): Promise<SoftwareAsset[]> {
    return (await getServerState()).softwareAssets ?? []
  },

  async save(asset: SoftwareAsset): Promise<SoftwareAsset[]> {
    await initializeServerData()
    return apiRequest<SoftwareAsset[]>('/api/software-assets', jsonRequest('POST', asset))
  },

  async remove(id: string): Promise<SoftwareAsset[]> {
    await initializeServerData()
    return apiRequest<SoftwareAsset[]>(`/api/software-assets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },
}

export const virtualAssetApi = {
  async list(): Promise<VirtualAsset[]> {
    return (await getServerState()).virtualAssets ?? []
  },

  async save(asset: VirtualAsset): Promise<VirtualAsset[]> {
    await initializeServerData()
    return apiRequest<VirtualAsset[]>('/api/virtual-assets', jsonRequest('POST', asset))
  },

  async remove(id: string): Promise<VirtualAsset[]> {
    await initializeServerData()
    return apiRequest<VirtualAsset[]>(`/api/virtual-assets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },
}

export const keyboardMouseApi = {
  async list(): Promise<KeyboardMouseRecord[]> {
    return (await getServerState()).keyboardMouseRecords ?? []
  },

  async save(record: KeyboardMouseRecord): Promise<KeyboardMouseRecord[]> {
    await initializeServerData()
    return apiRequest<KeyboardMouseRecord[]>('/api/keyboard-mouse', jsonRequest('POST', record))
  },

  async remove(id: string): Promise<KeyboardMouseRecord[]> {
    await initializeServerData()
    return apiRequest<KeyboardMouseRecord[]>(`/api/keyboard-mouse/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },
}

export interface ImportCollectionCount {
  created: number
  updated: number
}

export interface DataImportPayload {
  assets?: Asset[]
  softwareAssets?: SoftwareAsset[]
  virtualAssets?: VirtualAsset[]
  keyboardMouseRecords?: KeyboardMouseRecord[]
}

export interface DataImportResult {
  counts: Partial<
    Record<'assets' | 'softwareAssets' | 'virtualAssets' | 'keyboardMouseRecords', ImportCollectionCount>
  >
}

export const dataImportApi = {
  async apply(payload: DataImportPayload): Promise<DataImportResult> {
    await initializeServerData()
    return apiRequest<DataImportResult>('/api/data-import', jsonRequest('POST', payload))
  },
}

export interface AssetSnapshot {
  version: 2
  exportedAt: string
  assets: Asset[]
  loanLogs: AssetLoanLog[]
  softwareAssets: SoftwareAsset[]
  virtualAssets: VirtualAsset[]
  keyboardMouseRecords?: KeyboardMouseRecord[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const optionalAssetStringLimits: Record<string, number> = {
  location: 100,
  owner: 50,
  deviceType: 100,
  brand: 100,
  model: 150,
  brandModel: 200,
  serialNumber: 100,
  deviceName: 150,
  macAddress: 100,
  cpu: 200,
  memory: 100,
  storage: 150,
  graphicsCard: 150,
  operatingSystem: 150,
  department: 100,
  warrantyExpiry: 10,
  manager: 50,
  notes: 2000,
  borrower: 50,
  loanDate: 10,
  dueDate: 10,
  hostname: 150,
  managementIp: 100,
  networkRole: 100,
  vlan: 50,
  ports: 50,
  bandwidth: 50,
  rackLocation: 100,
  supplier: 150,
  assetLocation: 150,
}

function isAsset(value: unknown): value is Asset {
  if (!isRecord(value)) return false
  const strings = ['id', 'name', 'category', 'location', 'owner', 'purchaseDate']
  return (
    strings.every((key) => typeof value[key] === 'string') &&
    String(value.id).trim().length > 0 &&
    String(value.id).length <= 100 &&
    String(value.name).trim().length > 0 &&
    String(value.name).length <= 200 &&
    String(value.category).trim().length > 0 &&
    String(value.category).length <= 50 &&
    isDateOnly(String(value.purchaseDate)) &&
    typeof value.price === 'number' &&
    Number.isFinite(value.price) &&
    value.price >= 0 &&
    ['在用', '闲置', '维修中', '已报废', '报废', '在库', '已领用', '借出'].includes(
      String(value.status),
    ) &&
    (value.assetClass === undefined ||
      ['hardware', 'network', 'server', 'general'].includes(String(value.assetClass))) &&
    (value.condition === undefined ||
      ['良好', '维修中', '已报废'].includes(String(value.condition))) &&
    (value.returned === undefined || typeof value.returned === 'boolean') &&
    Object.entries(optionalAssetStringLimits).every(
      ([key, maxLength]) =>
        value[key] === undefined ||
        (typeof value[key] === 'string' && value[key].length <= maxLength),
    ) &&
    ['loanDate', 'dueDate', 'warrantyExpiry'].every(
      (key) =>
        value[key] === undefined ||
        value[key] === '' ||
        isDateOnly(String(value[key])),
    ) &&
    !(
      typeof value.loanDate === 'string' &&
      typeof value.dueDate === 'string' &&
      value.loanDate &&
      value.dueDate &&
      value.dueDate < value.loanDate
    )
  )
}

function isAssetLoanLog(value: unknown): value is AssetLoanLog {
  if (!isRecord(value)) return false
  return (
    ['id', 'assetId', 'assetName', 'borrower', 'operator', 'eventAt', 'dueDate'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    (value.action === '领用' || value.action === '归还') &&
    !Number.isNaN(Date.parse(String(value.eventAt))) &&
    typeof value.dueDate === 'string' &&
    (value.dueDate === '' || isDateOnly(value.dueDate))
  )
}

function isDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function isSoftwareAsset(value: unknown): value is SoftwareAsset {
  if (!isRecord(value)) return false
  return (
    [
      'id',
      'name',
      'category',
      'version',
      'licenseType',
      'expiryDate',
      'supplier',
      'assignedUsers',
      'assignedDepartments',
      'status',
    ].every((key) => typeof value[key] === 'string') &&
    ['办公软件', '设计软件', '工具软件'].includes(String(value.category)) &&
    ['永久授权', '年度订阅', '破解版'].includes(String(value.licenseType)) &&
    ['正常', '即将到期', '过期停用'].includes(String(value.status)) &&
    typeof value.licenseTotal === 'number' &&
    Number.isInteger(value.licenseTotal) &&
    typeof value.licenseUsed === 'number' &&
    Number.isInteger(value.licenseUsed) &&
    value.licenseTotal >= 0 &&
    value.licenseUsed >= 0 &&
    value.licenseUsed <= value.licenseTotal &&
    typeof value.price === 'number' &&
    Number.isFinite(value.price) &&
    value.price >= 0 &&
    String(value.id).length <= 100 &&
    String(value.name).length <= 100 &&
    String(value.version).length <= 100 &&
    String(value.supplier).length <= 150 &&
    String(value.assignedUsers).length <= 500 &&
    String(value.assignedDepartments).length <= 500 &&
    (value.expiryDate === '' || isDateOnly(String(value.expiryDate))) &&
    (value.notes === undefined || (typeof value.notes === 'string' && value.notes.length <= 2000)) &&
    (value.supplierUrl === undefined ||
      (typeof value.supplierUrl === 'string' && value.supplierUrl.length <= 500)) &&
    (value.purchaseDate === undefined ||
      (typeof value.purchaseDate === 'string' &&
        (value.purchaseDate === '' || isDateOnly(value.purchaseDate))))
  )
}

export function isVirtualAsset(value: unknown): value is VirtualAsset {
  if (!isRecord(value)) return false
  return (
    ['id', 'name', 'category', 'account', 'expiryDate', 'manager', 'business', 'status'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    ['正常', '即将到期', '已停用'].includes(String(value.status)) &&
    ['域名', '企业邮箱', '云服务器', '云存储', '系统账号', '业务文件', 'SSL 证书'].includes(
      String(value.category),
    ) &&
    String(value.id).length <= 100 &&
    String(value.name).length <= 100 &&
    String(value.account).length <= 250 &&
    String(value.manager).length <= 50 &&
    String(value.business).length <= 200 &&
    isRecord(value.reminder) &&
    typeof value.reminder.enabled === 'boolean' &&
    typeof value.reminder.days === 'number' &&
    Number.isInteger(value.reminder.days) &&
    value.reminder.days >= 0 &&
    value.reminder.days <= 365 &&
    (value.expiryDate === '' || isDateOnly(String(value.expiryDate))) &&
    (value.provider === undefined ||
      (typeof value.provider === 'string' && value.provider.length <= 150)) &&
    (value.notes === undefined || (typeof value.notes === 'string' && value.notes.length <= 2000)) &&
    (value.price === undefined ||
      (typeof value.price === 'number' && Number.isFinite(value.price) && value.price >= 0))
  )
}

export function isKeyboardMouse(value: unknown): value is KeyboardMouseRecord {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    value.id.length <= 100 &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    value.name.length <= 30 &&
    ['人体工学款', '常规无线款', '不需要无线鼠标'].includes(String(value.mouseType)) &&
    typeof value.keyboardRequested === 'boolean' &&
    typeof value.keyboardModel === 'string' &&
    value.keyboardModel.length <= 100 &&
    (!value.keyboardRequested || Boolean(value.keyboardModel.trim())) &&
    ['台式', '笔记本'].includes(String(value.computerType)) &&
    (value.notes === undefined ||
      (typeof value.notes === 'string' && value.notes.length <= 2000)) &&
    (value.registeredAt === undefined ||
      (typeof value.registeredAt === 'string' &&
        (value.registeredAt === '' || !Number.isNaN(Date.parse(value.registeredAt)))))
  )
}

function validateSnapshot(input: unknown): AssetSnapshot {
  if (
    !isRecord(input) ||
    (input.version !== 1 && input.version !== 2) ||
    typeof input.exportedAt !== 'string' ||
    Number.isNaN(Date.parse(input.exportedAt)) ||
    !Array.isArray(input.assets) ||
    !Array.isArray(input.loanLogs)
  ) {
    throw new Error('备份文件格式不正确或版本不受支持')
  }
  const softwareAssets =
    input.version === 2 && input.softwareAssets !== undefined ? input.softwareAssets : []
  const virtualAssets =
    input.version === 2 && input.virtualAssets !== undefined ? input.virtualAssets : []
  const keyboardMouseRecords =
    input.keyboardMouseRecords === undefined ? [] : input.keyboardMouseRecords
  if (!Array.isArray(softwareAssets) || !Array.isArray(virtualAssets)) {
    throw new Error('备份文件中的软件资产或虚拟资产列表格式无效')
  }
  if (!Array.isArray(keyboardMouseRecords)) {
    throw new Error('备份文件中的键鼠登记列表格式无效')
  }
  if (!input.assets.every(isAsset) || !input.loanLogs.every(isAssetLoanLog)) {
    throw new Error('备份文件包含格式无效的资产或借还日志')
  }
  if (!softwareAssets.every(isSoftwareAsset) || !virtualAssets.every(isVirtualAsset)) {
    throw new Error('备份文件包含格式无效的软件或虚拟资产')
  }
  if (!keyboardMouseRecords.every(isKeyboardMouse)) {
    throw new Error('备份文件包含格式无效的键鼠登记')
  }
  const collections = [
    [input.assets, '资产编号'],
    [input.loanLogs, '日志编号'],
    [softwareAssets, '软件资产编号'],
    [virtualAssets, '虚拟资源编号'],
    [keyboardMouseRecords, '键鼠记录编号'],
  ] as const
  for (const [records, label] of collections) {
    const ids = records.map((record) => record.id)
    if (new Set(ids).size !== ids.length) throw new Error(`备份文件包含重复的${label}`)
  }
  return {
    version: 2,
    exportedAt: input.exportedAt,
    assets: input.assets,
    loanLogs: input.loanLogs,
    softwareAssets,
    virtualAssets,
    keyboardMouseRecords,
  }
}

export const assetStorageApi = {
  validateSnapshot,

  async exportSnapshot(): Promise<AssetSnapshot> {
    const state = await getServerState()
    return {
      version: 2,
      exportedAt: new Date().toISOString(),
      assets: state.assets,
      loanLogs: state.loanLogs,
      softwareAssets: state.softwareAssets ?? [],
      virtualAssets: state.virtualAssets ?? [],
      keyboardMouseRecords: state.keyboardMouseRecords ?? [],
    }
  },

  async importSnapshot(input: unknown): Promise<AssetSnapshot> {
    const snapshot = validateSnapshot(input)
    await initializeServerData()
    await apiRequest(
      '/api/snapshot',
      jsonRequest('PUT', snapshot),
    )
    return snapshot
  },

  async clearAll(): Promise<Asset[]> {
    await initializeServerData()
    return apiRequest<Asset[]>('/api/reset', { method: 'POST' })
  },
}
