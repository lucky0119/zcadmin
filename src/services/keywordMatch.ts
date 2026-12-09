/**
 * 关键词匹配工具。
 *
 * 台账数据里 location / operator 等字段是选填的，运行时可能为 undefined 或 null；
 * 直接调用 value.toLocaleLowerCase() 会抛 TypeError，导致整个 computed 失败、表格变空。
 * 这里统一转成字符串再比较，保证搜索永远不崩。
 */
export function matchKeyword(keyword: string, values: unknown[]): boolean {
  if (!keyword) return true
  return values.some((value) => String(value ?? '').toLocaleLowerCase().includes(keyword))
}
