import { describe, expect, it } from 'vitest'
import { defaultVisibleColumns, moduleFieldsForClass } from '../../views/home/helpers'
import type { AssetColumnClass } from '../../views/home/helpers'
// 服务端纯数据模块，无运行时依赖，可直接在测试里比对
import { DEFAULT_ASSET_COLUMN_PREFERENCES } from '../../../server/asset-columns.mjs'

const classes: AssetColumnClass[] = ['hardware', 'network', 'server']

/**
 * 这两份默认列必须对得上，否则会出现「服务端下发默认偏好 → 前端按 moduleFields 过滤
 * → 不认识的键被静默丢掉 → 列不见了」。历史上 CPU 性能列就是这么消失的。
 */
describe('默认显示列与服务端默认偏好一致', () => {
  it.each(classes)('%s 的服务端默认键都是前端认识的字段', (assetClass) => {
    const allowed = new Set(moduleFieldsForClass(assetClass).map((field) => field.key))
    const unknown = DEFAULT_ASSET_COLUMN_PREFERENCES[assetClass].filter((key) => !allowed.has(key))
    expect(unknown).toEqual([])
  })

  it.each(classes)('%s 的默认列与服务端默认偏好完全相同', (assetClass) => {
    expect([...DEFAULT_ASSET_COLUMN_PREFERENCES[assetClass]]).toEqual([
      ...defaultVisibleColumns[assetClass],
    ])
  })

  it('CPU 性能列在默认可见列中（办公设备与服务器）', () => {
    expect(defaultVisibleColumns.hardware).toContain('cpuScore')
    expect(defaultVisibleColumns.server).toContain('cpuScore')
  })

  it('硬件默认列不展示类别/子类/显卡/操作系统/采购/供应商/保修/位置等字段', () => {
    const hidden = [
      'category',
      'deviceType',
      'graphicsCard',
      'operatingSystem',
      'purchaseDate',
      'price',
      'supplier',
      'warrantyExpiry',
      'location',
      'assetLocation',
    ]
    for (const key of hidden) {
      expect(defaultVisibleColumns.hardware).not.toContain(key)
      expect(DEFAULT_ASSET_COLUMN_PREFERENCES.hardware).not.toContain(key)
    }
  })
})
