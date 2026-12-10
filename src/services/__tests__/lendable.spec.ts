import { describe, expect, it } from 'vitest'
import { describeLendableProblem, isLendableAsset } from '../../../server/lendable.mjs'
import { isAssetLendable } from '../assetDashboard'
import type { Asset } from '../assetApi'

/**
 * owner 语义：独占使用人。非空即视为已被占用，不能再借给第二个人。
 * 规则本体在 server/lendable.mjs，HTTP 借还接口、领用审批、飞书领用、前端按钮都调它。
 */

function asset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'HW-LEND-1',
    name: '测试笔记本',
    category: '办公设备',
    assetClass: 'hardware',
    purchaseDate: '2025-01-01',
    status: '在库',
    ...overrides,
  } as Asset
}

describe('领用资格：owner 是独占使用人', () => {
  it('有使用人的资产不能借给第二个人，且原因里点名是谁', () => {
    const target = asset({ owner: '王基旺' })
    expect(isLendableAsset(target)).toBe(false)
    expect(describeLendableProblem(target)).toContain('王基旺')
    expect(describeLendableProblem(target)).toContain('使用人')
  })

  it('使用人只填空格不算占用', () => {
    expect(isLendableAsset(asset({ owner: '   ' }))).toBe(true)
    expect(isLendableAsset(asset({ owner: '' }))).toBe(true)
  })

  it('清掉使用人后立刻可以领用', () => {
    expect(isLendableAsset(asset({ owner: '' }))).toBe(true)
  })

  it('历史脏数据（owner 与 borrower 同时存在）仍然判定为不可领用，原因优先说被谁借走', () => {
    const legacy = asset({ owner: '王基旺', borrower: '李秋霞', returned: false, status: '借出' })
    expect(isLendableAsset(legacy)).toBe(false)
    expect(describeLendableProblem(legacy)).toContain('李秋霞')
  })

  it('owner 与 borrower 同时存在但已归还的，仍被使用人挡住', () => {
    const legacy = asset({ owner: '王基旺', borrower: '李秋霞', returned: true, status: '在库' })
    expect(isLendableAsset(legacy)).toBe(false)
    expect(describeLendableProblem(legacy)).toContain('王基旺')
  })
})

describe('领用资格：其他既有规则不能回退', () => {
  it('有人借走且未归还 → 不可领用', () => {
    expect(isLendableAsset(asset({ borrower: '张三', returned: false }))).toBe(false)
  })

  it('returned 缺省（历史/导入数据）按未归还处理', () => {
    expect(isLendableAsset(asset({ borrower: '张三' }))).toBe(false)
  })

  it('已归还 → 可再领用', () => {
    expect(isLendableAsset(asset({ borrower: '张三', returned: true }))).toBe(true)
  })

  it.each(['维修中', '已报废', '报废'])('状态 %s 不可领用', (status) => {
    expect(isLendableAsset(asset({ status: status as Asset['status'] }))).toBe(false)
  })

  it.each(['维修中', '已报废'])('资产状况 %s 不可领用', (condition) => {
    expect(isLendableAsset(asset({ condition: condition as Asset['condition'] }))).toBe(false)
  })

  it('标记不可借用的资产不可领用', () => {
    expect(isLendableAsset(asset({ lendable: '不可借用' }))).toBe(false)
  })

  it('办公家具（通用资产）不参与领用，显式 assetClass 也认', () => {
    // 没有 assetClass 时按类别兜底成通用资产
    expect(isLendableAsset(asset({ category: '办公家具', assetClass: undefined }))).toBe(false)
    expect(isLendableAsset(asset({ category: '办公设备', assetClass: 'general' }))).toBe(false)
  })

  it('历史状态值（在库/已领用/借出）不会误判为不可领用', () => {
    for (const status of ['在库', '已领用', '借出'] as Asset['status'][]) {
      expect(isLendableAsset(asset({ status }))).toBe(true)
    }
  })
})

describe('前端按钮与接口同一口径', () => {
  const matrix: Array<[string, Partial<Asset>]> = [
    ['干净资产', {}],
    ['有使用人', { owner: '王基旺' }],
    ['使用人空格', { owner: ' ' }],
    ['有人在借', { borrower: '张三' }],
    ['借完已还', { borrower: '张三', returned: true }],
    ['owner+在借', { owner: '王基旺', borrower: '李秋霞' }],
    ['owner+已还', { owner: '王基旺', borrower: '李秋霞', returned: true }],
    ['维修中', { status: '维修中' }],
    ['已报废', { status: '已报废' }],
    ['报废(旧值)', { status: '报废' }],
    ['状况维修中', { condition: '维修中' as Asset['condition'] }],
    ['不可借用', { lendable: '不可借用' }],
    ['办公家具', { category: '办公家具', assetClass: undefined }],
    ['显式通用类', { assetClass: 'general' }],
  ]

  it.each(matrix)('%s：前后端判定一致', (_label, overrides) => {
    const target = asset(overrides)
    expect(isAssetLendable(target)).toBe(isLendableAsset(target))
  })

  it('可领用的资产没有拒绝原因，不可领用的一定有', () => {
    for (const [, overrides] of matrix) {
      const target = asset(overrides)
      expect(isLendableAsset(target)).toBe(describeLendableProblem(target) === '')
    }
  })
})
