import * as XLSX from 'xlsx'

export interface SpreadsheetIssue {
  row: number
  message: string
}

export interface SpreadsheetParseResult<T> {
  records: T[]
  issues: SpreadsheetIssue[]
}

export async function readSpreadsheetRows(file: File): Promise<Record<string, unknown>[]> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
  const sheet = workbook.Sheets[workbook.SheetNames[0] ?? '']
  if (!sheet) throw new Error('文件中没有工作表')
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
  if (!rows.length) throw new Error('文件中没有数据行')
  if (rows.length > 1000) throw new Error('单次最多导入 1000 行，请拆分文件后重试')
  return rows
}

export function parseSpreadsheetRows<T>(
  rows: Record<string, unknown>[],
  parse: (row: Record<string, unknown>, rowNumber: number) => T,
): SpreadsheetParseResult<T> {
  const result: SpreadsheetParseResult<T> = { records: [], issues: [] }
  rows.forEach((row, index) => {
    try {
      result.records.push(parse(row, index + 2))
    } catch (error) {
      result.issues.push({
        row: index + 2,
        message: error instanceof Error ? error.message : '数据格式无效',
      })
    }
  })
  return result
}

export function spreadsheetCell(row: Record<string, unknown>, ...labels: string[]): string {
  for (const label of labels) {
    const value = row[label]
    if (value === undefined || value === null || String(value).trim() === '') continue
    return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).trim()
  }
  return ''
}

export function hasSpreadsheetCell(row: Record<string, unknown>, label: string): boolean {
  return Object.prototype.hasOwnProperty.call(row, label)
}

export function spreadsheetNumber(
  row: Record<string, unknown>,
  label: string,
  fallback: number,
  rowNumber: number,
): number {
  const raw = spreadsheetCell(row, label)
  if (!raw) return fallback
  const value = Number(raw.replace(/[¥,￥\s]/g, ''))
  if (!Number.isFinite(value)) throw new Error(`第 ${rowNumber} 行「${label}」不是有效数字`)
  return value
}

export function spreadsheetBoolean(row: Record<string, unknown>, label: string): boolean {
  return ['是', 'y', 'yes', 'true', '1'].includes(spreadsheetCell(row, label).toLowerCase())
}
