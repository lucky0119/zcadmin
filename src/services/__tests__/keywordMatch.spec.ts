import { describe, expect, it } from 'vitest'
import { matchKeyword } from '../keywordMatch'

describe('matchKeyword', () => {
  it('空关键词恒为 true', () => {
    expect(matchKeyword('', [undefined])).toBe(true)
    expect(matchKeyword('', [])).toBe(true)
  })

  it('字段为 undefined/null 时不抛错也不误匹配', () => {
    expect(matchKeyword('3', [undefined, null, ''])).toBe(false)
    expect(matchKeyword('3', [undefined, null, 'ZC-2026-96346'])).toBe(true)
  })

  it('数字字段可参与匹配', () => {
    expect(matchKeyword('3', [123])).toBe(true)
    expect(matchKeyword('9', [123])).toBe(false)
  })

  it('大小写不敏感', () => {
    expect(matchKeyword('abc', ['XABCY'])).toBe(true)
  })
})
