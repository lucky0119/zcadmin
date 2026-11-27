import { describe, it, expect } from 'vitest'
import { buildSuggestionIndex, filterSuggestions } from '../assetSuggestions'
import { isComputerDevice } from '../cpuDisplay'
import type { Asset } from '../assetApi'

function asset(partial: Partial<Asset>): Asset {
  return {
    id: 'X',
    name: '设备',
    category: '办公设备',
    location: '',
    owner: '',
    purchaseDate: '2026-01-01',
    price: 0,
    status: '闲置',
    ...partial,
  } as Asset
}

describe('buildSuggestionIndex', () => {
  it('按出现次数降序给出候选值', () => {
    const index = buildSuggestionIndex([
      asset({ id: 'A', cpu: 'i5-1240P' }),
      asset({ id: 'B', cpu: 'i5-1240P' }),
      asset({ id: 'C', cpu: 'i5-10210U' }),
    ])
    const cpuValues = (index.get('cpu') ?? []).map((item) => item.value)
    expect(cpuValues).toEqual(['i5-1240P', 'i5-10210U'])
    expect(index.get('cpu')?.[0]?.count).toBe(2)
  })

  it('CPU 候选附带性能提示，未收录时明确标注', () => {
    const index = buildSuggestionIndex([
      asset({ id: 'A', cpu: 'i5-1240P' }),
      asset({ id: 'B', cpu: 'AMD Ryzen 5 75030U' }),
    ])
    const list = index.get('cpu') ?? []
    const good = list.find((item) => item.value === 'i5-1240P')
    const typo = list.find((item) => item.value === 'AMD Ryzen 5 75030U')
    expect(good?.hint).toBe('良好 15,649')
    expect(typo?.hint).toBe('未收录')
  })

  it('忽略空白值与占位符，不产生无意义候选', () => {
    const index = buildSuggestionIndex([
      asset({ id: 'A', owner: '' }),
      asset({ id: 'B', owner: '  ' }),
      asset({ id: 'C', owner: '—' }),
      asset({ id: 'D', owner: '张三' }),
    ])
    expect((index.get('owner') ?? []).map((item) => item.value)).toEqual(['张三'])
  })

  it('不做拼写纠正，原样保留台账里的写法', () => {
    const index = buildSuggestionIndex([asset({ id: 'A', cpu: 'Inter(R)i5-8250U' })])
    expect(index.get('cpu')?.[0]?.value).toBe('Inter(R)i5-8250U')
  })
})

describe('filterSuggestions', () => {
  const option = { value: 'AMD Ryzen 5 7530U', count: 1 }

  it('空输入返回全部候选', () => {
    expect(filterSuggestions('', option)).toBe(true)
  })

  it('大小写不敏感且支持中段匹配', () => {
    expect(filterSuggestions('7530', option)).toBe(true)
    expect(filterSuggestions('RYZEN', option)).toBe(true)
    expect(filterSuggestions('ryzen 5 7530u', option)).toBe(true)
  })

  it('不相关输入被过滤', () => {
    expect(filterSuggestions('i5-1240p', option)).toBe(false)
  })
})

describe('isComputerDevice', () => {
  it('设备子类为电脑类时判定为电脑', () => {
    expect(isComputerDevice(asset({ deviceType: '笔记本电脑' }))).toBe(true)
    expect(isComputerDevice(asset({ deviceType: '台式电脑' }))).toBe(true)
    expect(isComputerDevice(asset({ deviceType: '平板电脑' }))).toBe(true)
  })

  it('填了 CPU 型号也视为电脑（历史数据常缺 deviceType）', () => {
    expect(isComputerDevice(asset({ deviceType: '', cpu: 'i5-10210U' }))).toBe(true)
  })

  it('deviceType 缺失或填错时，按设备名称兜底判定', () => {
    // 生产数据实际形态：笔记本电脑 + deviceType 为空 + CPU 为空
    expect(isComputerDevice(asset({ name: '笔记本电脑', deviceType: '', cpu: '' }))).toBe(true)
    // 笔记本电脑被误填成「办公用品」也能识别
    expect(isComputerDevice(asset({ name: '笔记本电脑', deviceType: '办公用品' }))).toBe(true)
  })

  it('显示器、打印机、麦克风等非电脑设备不判定为电脑', () => {
    expect(isComputerDevice(asset({ name: '显示器', deviceType: '显示器', cpu: '' }))).toBe(false)
    expect(isComputerDevice(asset({ name: '打印机', deviceType: '打印机', cpu: '—' }))).toBe(false)
    expect(isComputerDevice(asset({ name: '大疆麦克风', deviceType: '办公用品', cpu: '' }))).toBe(
      false,
    )
  })
})
