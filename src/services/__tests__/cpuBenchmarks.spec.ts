import { describe, expect, it } from 'vitest'
import {
  CPU_BENCHMARK_META,
  cpuFingerprint,
  lookupCpu,
  normalizeCpuName,
  splitCpuSockets,
  suggestCpuName,
  tierOfScore,
} from '../cpuBenchmarks'

describe('normalizeCpuName', () => {
  it('抹平 (R)/™ 与大小写', () => {
    expect(normalizeCpuName('Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz')).toContain('intel')
    expect(normalizeCpuName('Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz')).not.toContain('ghz')
  })

  it('纠正台账里常见的 Inter 拼写错误', () => {
    expect(normalizeCpuName('Inter(R)i5-8250U')).toBe('intel i5-8250u')
    expect(normalizeCpuName('Inter(R)Ultra 5 225H')).toBe('intel ultra 5 225h')
  })

  it('补全 i5 1240P 这类缺少连字符的写法', () => {
    expect(normalizeCpuName('i5 1240P')).toContain('i5-1240p')
  })
})

describe('splitCpuSockets', () => {
  it('识别双路写法', () => {
    expect(splitCpuSockets('2 × Xeon Silver 4210')).toEqual({
      sockets: 2,
      model: 'Xeon Silver 4210',
    })
    expect(splitCpuSockets('2 x Xeon Gold 6338').sockets).toBe(2)
  })

  it('单路与异常路数按单路处理', () => {
    expect(splitCpuSockets('AMD Ryzen 5 7530U')).toEqual({
      sockets: 1,
      model: 'AMD Ryzen 5 7530U',
    })
    expect(splitCpuSockets('99 × Xeon').sockets).toBe(1)
  })
})

describe('cpuFingerprint', () => {
  it('提取各品牌型号指纹', () => {
    expect(cpuFingerprint('intel core i5-1240p')).toBe('i5-1240p')
    expect(cpuFingerprint('intel ultra 5 225h')).toBe('ultra5-225h')
    expect(cpuFingerprint('amd ryzen 5 7530u')).toBe('ryzen5-7530u')
    expect(cpuFingerprint('xeon silver 4210')).toBe('xeon-silver-4210')
    expect(cpuFingerprint('apple m3 pro')).toBe('apple-m3-pro')
  })

  it('没有型号结构时返回 null', () => {
    expect(cpuFingerprint('intel i5')).toBeNull()
    expect(cpuFingerprint('unknown')).toBeNull()
  })
})

describe('lookupCpu 对真实台账写法的匹配', () => {
  const cases: Array<[string, boolean, string]> = [
    ['AMD Ryzen 5 7530U', true, '标准全名'],
    ['i5-10210U', true, '无品牌前缀'],
    ['i3-1115G4', true, '无品牌前缀'],
    ['Inter(R)i5-8250U', true, 'Inter 拼写错误'],
    ['Inter(R)Ultra 5 225H', true, '错误拼写 + Ultra'],
    ['Ryzen 5 7530U', true, '缺 AMD 前缀'],
    ['AMD Ryzen 5 7640HS', true, '标准全名'],
    ['2 × Xeon Silver 4210', true, '双路服务器'],
    ['Apple M3 Pro', true, '苹果'],
    ['AMD Ryzen 5 75030U', false, '型号笔误（库中不存在，应判未收录）'],
    ['Inter(R)i5', false, '型号不完整'],
    ['—', false, '占位符'],
    ['', false, '空值'],
  ]

  it.each(cases)('%s → 命中=%s（%s）', (input, shouldMatch) => {
    const result = lookupCpu(input)
    if (shouldMatch) {
      expect(result).not.toBeNull()
      expect(result!.score).toBeGreaterThan(0)
      expect(result!.benchmarkName).toBeTruthy()
    } else {
      expect(result).toBeNull()
    }
  })

  it('双路分数按路数折算', () => {
    const single = lookupCpu('Xeon Silver 4210')!
    const dual = lookupCpu('2 × Xeon Silver 4210')!
    expect(dual.sockets).toBe(2)
    expect(dual.score).toBe(single.score * 2)
    expect(dual.unitScore).toBe(single.score)
  })

  it('匹配到的分数落在基准库合理区间', () => {
    const result = lookupCpu('i5-1240P')!
    expect(result.score).toBeGreaterThan(CPU_BENCHMARK_META.minScore)
    expect(result.score).toBeLessThanOrEqual(CPU_BENCHMARK_META.maxScore)
    expect(result.rank).toBeGreaterThan(0)
    expect(result.total).toBe(CPU_BENCHMARK_META.count)
  })
})

describe('tierOfScore 分档边界', () => {
  it('按阈值返回对应档位', () => {
    expect(tierOfScore(170118).label).toBe('旗舰')
    expect(tierOfScore(30000).label).toBe('旗舰')
    expect(tierOfScore(29999).label).toBe('高性能')
    expect(tierOfScore(20000).label).toBe('高性能')
    expect(tierOfScore(12000).label).toBe('良好')
    expect(tierOfScore(6000).label).toBe('主流')
    expect(tierOfScore(3000).label).toBe('基础')
    expect(tierOfScore(2999).label).toBe('入门')
    expect(tierOfScore(0).label).toBe('入门')
  })
})

describe('suggestCpuName 近似建议', () => {
  it('多敲一位数字的笔误可给出建议', () => {
    expect(suggestCpuName('AMD Ryzen 5 75030U')).toBe('AMD Ryzen 5 7530U')
  })

  it('型号不完整时不给建议（避免瞎猜）', () => {
    expect(suggestCpuName('Inter(R)i5')).toBeNull()
    expect(suggestCpuName('—')).toBeNull()
  })

  it('已能精确匹配的型号不需要建议', () => {
    expect(suggestCpuName('i5-10210U')).not.toBe('Intel Core i5-10210U @ 1.60GHz')
  })
})
