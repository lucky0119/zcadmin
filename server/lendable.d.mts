export interface LendableAssetShape {
  assetClass?: string
  category?: string
  status?: string
  condition?: string
  lendable?: string
  /** 独占使用人：非空即视为已被占用，不能再借给别人 */
  owner?: string
  borrower?: string
  returned?: boolean
}

/** 不可领用的原因；可领用返回空字符串 */
export declare function describeLendableProblem(asset: LendableAssetShape): string
export declare function isLendableAsset(asset: LendableAssetShape): boolean
