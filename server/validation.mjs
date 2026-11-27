import { isRecord } from './http-helpers.mjs'

export function localDateKey(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * 判定资产是否可被领用。
 *
 * 与前端 services/assetDashboard.ts 的 isActiveLoan() 保持同一口径：
 * 只要有借用人且未显式标记「已归还」，即视为占用中。
 * `returned` 缺省（历史备份、xlsx 导入、第三方写入的数据）同样按占用处理，
 * 否则会出现「台账显示有借用人、系统却允许再次申领并在审批时静默覆盖原借用人」。
 */
export function isLendableAsset(asset) {
  const assetClass = asset.assetClass ?? (asset.category === '办公家具' ? 'general' : 'hardware')
  if (assetClass === 'general') return false
  if (
    ['维修中', '已报废', '报废'].includes(asset.status) ||
    asset.condition === '维修中' ||
    asset.condition === '已报废'
  )
    return false
  if (asset.returned === true) return true
  return !asset.borrower?.trim()
}

export function validUsername(value) {
  return (
    typeof value === 'string' &&
    value.trim().length >= 2 &&
    value.trim().length <= 30 &&
    value.trim() !== 'admin'
  )
}

export function isValidDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/**
 * 资产必填文本字段（去空格后不得为空），顺序决定错误提示的定位文案。
 *
 * 只收录「用来识别一条资产」的字段。存放位置与负责人刻意不设必填：
 * 生产台账里大量公共设备没有固定使用人（实测 15 条中 14 条 owner 为空），
 * 若强制必填，历史数据会整体无法保存、备份导入整份被拒。
 * 阻止「全空白资产」靠的是 name/category/purchaseDate 三项 —— 这三项为空即无法辨识。
 */
const ASSET_REQUIRED_TEXT_FIELDS = [
  ['name', '资产名称', 200],
  ['category', '资产类别', 50],
  ['purchaseDate', '采购日期', 30],
]

/** 选填文本字段：可以是空串，但若填写需限制长度。 */
const ASSET_OPTIONAL_TEXT_FIELDS = [
  ['location', '存放位置', 100],
  ['owner', '负责人', 50],
]

const ASSET_STATUSES = ['在用', '闲置', '维修中', '已报废', '报废', '在库', '已领用', '借出']

export function isAsset(value) {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || !value.id.trim() || value.id.length > 100) return false
  for (const [key, , maxLength] of ASSET_REQUIRED_TEXT_FIELDS) {
    const field = value[key]
    if (typeof field !== 'string' || !field.trim() || field.length > maxLength) return false
  }
  for (const [key, , maxLength] of ASSET_OPTIONAL_TEXT_FIELDS) {
    if (value[key] === undefined || value[key] === null) continue
    if (typeof value[key] !== 'string' || value[key].length > maxLength) return false
  }
  return (
    typeof value.price === 'number' &&
    Number.isFinite(value.price) &&
    ASSET_STATUSES.includes(value.status)
  )
}

/**
 * 定位单条资产不合规的具体字段，供 400 响应直接回显，
 * 避免用户拿到「资产数据格式无效」却不知道改哪里（批量导入场景尤需）。
 */
export function describeAssetProblem(value) {
  if (!isRecord(value)) return '资产数据格式无效'
  if (typeof value.id !== 'string' || !value.id.trim()) return '资产编号不能为空'
  if (value.id.length > 100) return '资产编号不能超过 100 个字符'
  for (const [key, label, maxLength] of ASSET_REQUIRED_TEXT_FIELDS) {
    const field = value[key]
    if (typeof field !== 'string' || !field.trim()) return `${label}不能为空`
    if (field.length > maxLength) return `${label}不能超过 ${maxLength} 个字符`
  }
  for (const [key, label, maxLength] of ASSET_OPTIONAL_TEXT_FIELDS) {
    const field = value[key]
    if (field === undefined || field === null) continue
    if (typeof field !== 'string') return `${label}格式无效`
    if (field.length > maxLength) return `${label}不能超过 ${maxLength} 个字符`
  }
  if (typeof value.price !== 'number' || !Number.isFinite(value.price))
    return '采购金额必须是有效数字'
  if (!ASSET_STATUSES.includes(value.status)) return '资产状态取值无效'
  return ''
}

/** 批量场景下返回「第 N 条 + 原因」，便于整份备份定位到具体记录。 */
export function describeAssetListProblem(list) {
  if (!Array.isArray(list)) return '资产列表格式无效'
  for (let index = 0; index < list.length; index += 1) {
    const problem = describeAssetProblem(list[index])
    if (problem) {
      const id = isRecord(list[index]) && typeof list[index].id === 'string' ? list[index].id : '无编号'
      return `第 ${index + 1} 条资产（${id}）${problem}`
    }
  }
  return new Set(list.map((asset) => asset.id)).size === list.length
    ? ''
    : '资产编号存在重复'
}

export function validAssets(value) {
  if (!Array.isArray(value) || !value.every(isAsset)) return false
  return new Set(value.map((asset) => asset.id)).size === value.length
}

export function validLogs(value) {
  return (
    Array.isArray(value) &&
    value.every(
      (log) =>
        isRecord(log) &&
        ['id', 'assetId', 'assetName', 'borrower', 'operator', 'eventAt', 'dueDate'].every(
          (key) => typeof log[key] === 'string',
        ) &&
        ['领用', '归还'].includes(log.action) &&
        !Number.isNaN(Date.parse(log.eventAt)),
    )
  )
}

export function isSoftwareAsset(value) {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    value.id.length <= 100 &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    value.name.length <= 100 &&
    ['办公软件', '设计软件', '工具软件'].includes(value.category) &&
    typeof value.version === 'string' &&
    ['永久授权', '年度订阅', '破解版'].includes(value.licenseType) &&
    Number.isInteger(value.licenseTotal) &&
    value.licenseTotal >= 0 &&
    Number.isInteger(value.licenseUsed) &&
    value.licenseUsed >= 0 &&
    value.licenseUsed <= value.licenseTotal &&
    typeof value.expiryDate === 'string' &&
    typeof value.supplier === 'string' &&
    typeof value.price === 'number' &&
    Number.isFinite(value.price) &&
    value.price >= 0 &&
    typeof value.assignedUsers === 'string' &&
    typeof value.assignedDepartments === 'string' &&
    ['正常', '即将到期', '过期停用'].includes(value.status) &&
    (value.notes === undefined || typeof value.notes === 'string') &&
    (value.supplierUrl === undefined || typeof value.supplierUrl === 'string') &&
    (value.purchaseDate === undefined || typeof value.purchaseDate === 'string')
  )
}

export function isVirtualAsset(value) {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    value.id.length <= 100 &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    value.name.length <= 100 &&
    ['域名', '企业邮箱', '云服务器', '云存储', '系统账号', '业务文件', 'SSL 证书'].includes(
      value.category,
    ) &&
    typeof value.account === 'string' &&
    typeof value.expiryDate === 'string' &&
    typeof value.manager === 'string' &&
    typeof value.business === 'string' &&
    isRecord(value.reminder) &&
    typeof value.reminder.enabled === 'boolean' &&
    Number.isInteger(value.reminder.days) &&
    value.reminder.days >= 0 &&
    value.reminder.days <= 365 &&
    ['正常', '即将到期', '已停用'].includes(value.status) &&
    (value.provider === undefined || typeof value.provider === 'string') &&
    (value.notes === undefined || typeof value.notes === 'string') &&
    (value.price === undefined || (typeof value.price === 'number' && Number.isFinite(value.price)))
  )
}

export function validSoftwareAssets(value) {
  return (
    Array.isArray(value) &&
    value.every(isSoftwareAsset) &&
    new Set(value.map((item) => item.id)).size === value.length
  )
}

export function validVirtualAssets(value) {
  return (
    Array.isArray(value) &&
    value.every(isVirtualAsset) &&
    new Set(value.map((item) => item.id)).size === value.length
  )
}

export function validKeyboardMouseRecords(value) {
  return (
    Array.isArray(value) &&
    value.every(isKeyboardMouseRecord) &&
    new Set(value.map((item) => item.id)).size === value.length
  )
}

export function isKeyboardMouseRecord(value) {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    value.id.length <= 100 &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    value.name.length <= 30 &&
    ['人体工学款', '常规无线款', '不需要无线鼠标'].includes(value.mouseType) &&
    typeof value.keyboardRequested === 'boolean' &&
    typeof value.keyboardModel === 'string' &&
    value.keyboardModel.length <= 100 &&
    ['台式', '笔记本'].includes(value.computerType) &&
    (value.notes === undefined || typeof value.notes === 'string') &&
    (value.registeredAt === undefined || typeof value.registeredAt === 'string')
  )
}

export function validSitePreferences(value) {
  return (
    isRecord(value) &&
    typeof value.siteTitle === 'string' &&
    value.siteTitle.trim().length > 0 &&
    value.siteTitle.length <= 50 &&
    typeof value.adminDisplayName === 'string' &&
    value.adminDisplayName.trim().length > 0 &&
    value.adminDisplayName.length <= 30 &&
    typeof value.logoDataUrl === 'string' &&
    value.logoDataUrl.length <= 1_500_000 &&
    (value.logoDataUrl === '' ||
      /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(value.logoDataUrl))
  )
}

export function validDisplayPreferences(value) {
  return (
    isRecord(value) &&
    ['light', 'dark'].includes(value.theme) &&
    ['comfortable', 'compact'].includes(value.density)
  )
}
