/**
 * 操作审计写入。
 *
 * 抽成独立模块，让各 mutator 共用同一套字段与截断规则，避免各写一份导致口径漂移。
 */
import { randomBytes } from 'node:crypto'

/** 操作人显示名：优先 session.displayName → 用户档案 → 登录账号 */
export function operatorName(state, session) {
  if (!session) return 'system'
  if (typeof session.displayName === 'string' && session.displayName.trim()) {
    return session.displayName.trim()
  }
  const matched = Array.isArray(state.users)
    ? state.users.find((user) => user.username === session.username)
    : undefined
  return matched?.displayName || session.username || 'system'
}

/** 写入操作审计日志（保留最近 500 条），所有 mutator 内调用 */
export function appendAudit(draft, session, action, targetType, targetName, detail = '') {
  if (!Array.isArray(draft.auditLogs)) draft.auditLogs = []
  draft.auditLogs.unshift({
    id: `${Date.now()}-${randomBytes(4).toString('hex')}`,
    action,
    targetType,
    targetName,
    detail,
    operator: operatorName(draft, session),
    operatorRole: session?.role || 'system',
    eventAt: new Date().toISOString(),
  })
  if (draft.auditLogs.length > 500) draft.auditLogs.length = 500
}
