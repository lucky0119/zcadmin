/**
 * 操作审计写入。
 *
 * 抽成独立模块，让各 mutator 共用同一套字段与格式，避免口径漂移。
 */
import { randomBytes } from 'node:crypto'
import { archiveOldAuditLogs } from './state-store.mjs'

const ARCHIVE_INTERVAL_MS = 24 * 60 * 60 * 1000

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

/** 写入操作审计日志；超过一年的记录由归档任务转存，所有 mutator 内调用 */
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
}

export function startAuditArchiver() {
  const archive = () => {
    archiveOldAuditLogs().catch((error) => {
      console.error('审计日志归档失败:', error)
    })
  }
  archive()
  const timer = setInterval(archive, ARCHIVE_INTERVAL_MS)
  timer.unref?.()
}
