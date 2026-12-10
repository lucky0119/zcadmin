/**
 * 领用资格判定 —— 全系统唯一实现（HTTP 借还接口、领用申请审批、飞书领用、前端按钮共用）。
 *
 * owner 语义已定：**独占使用人**。owner 非空即代表这台设备已被某人占用，
 * 不能通过领用流程再借给第二个人——要流转请先在台账里改使用人，而不是绕过领用流程。
 * 历史数据里存在 owner 与 borrower 同时存在的记录（后台代借绕过前端拦截造成的），
 * 这种记录仍然允许「归还」，只是不能再发起新的领用。
 *
 * 返回值设计成「说清原因」而不是布尔：接口直接把原因回给操作人，
 * 前端/飞书不用再各写一份文案，也不会出现「判定说不可领用、提示却说已被借走」的错配。
 */

const GENERAL_CATEGORY = '办公家具'
const BROKEN_STATUSES = ['维修中', '已报废', '报废']

function assetClassOf(asset) {
  return asset.assetClass ?? (asset.category === GENERAL_CATEGORY ? 'general' : 'hardware')
}

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * @param {object} asset
 * @returns {string} 不可领用的原因；可领用返回空字符串
 */
export function describeLendableProblem(asset) {
  if (!asset) return '资产不存在'
  if (assetClassOf(asset) === 'general') return '通用资产不参与领用'
  if (BROKEN_STATUSES.includes(asset.status) || BROKEN_STATUSES.includes(asset.condition))
    return '维修中或已报废的资产不能领用'
  if (asset.lendable === '不可借用') return '该资产已标记为不可借用'
  if (asset.returned !== true && trimmed(asset.borrower))
    return `该资产正由「${trimmed(asset.borrower)}」领用，请先归还再借出`
  if (trimmed(asset.owner))
    return `该资产已指定使用人「${trimmed(asset.owner)}」，请先在台账里清除使用人再走领用流程`
  return ''
}

export function isLendableAsset(asset) {
  return describeLendableProblem(asset) === ''
}
