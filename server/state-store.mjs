import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  archiveMySqlAuditLogs,
  claimMySqlFeishuEvent,
  completeMySqlFeishuEvent,
  createMySqlSession,
  deleteMySqlSession,
  getMySqlSession,
  initializeMySqlState,
  mutateMySqlState,
  readMySqlAuditLogs,
  readMySqlState,
  releaseMySqlFeishuEvent,
  revokeMySqlSessions,
} from './mysql-state.mjs'
import { DEFAULT_ASSET_COLUMN_PREFERENCES } from './asset-columns.mjs'
import { config } from './config.mjs'
import { isRecord } from './http-helpers.mjs'

export const defaultState = () => ({
  version: 1,
  assets: [],
  loanLogs: [],
  softwareAssets: [],
  virtualAssets: [],
  keyboardMouseRecords: [],
  // 密码笔记：{ id, title, account, password, url, remark, updatedAt }
  // 页面门禁在前端（见 PasswordNotesSection.vue），数据本身随 state 持久化以便多端同步
  passwordNotes: [],
  users: [],
  loanRequests: [],
  auditLogs: [],
  notificationPreferences: {
    enabled: false,
    webhookUrl: '',
    daysBefore: 7,
    lastSentDate: '',
    lastAttemptDate: '',
    lastAttemptStatus: '',
    lastAttemptError: '',
  },
  displayPreferences: { theme: 'light', density: 'comfortable' },
  sitePreferences: { siteTitle: '毅弘资产云', logoDataUrl: '', adminDisplayName: 'admin' },
  // 飞书领用：enabled 关闭后机器人只回提示；notifyOnReview 控制审批结果是否私信申请人；
  // notifyOnReturn 控制归还成功后是否私信管理员「谁还了什么」
  feishuSettings: { enabled: true, notifyOnReview: true, notifyOnReturn: true, maxListSize: 8 },
  // open_id → { name, username, department, linkedAt, lastSeenAt }
  feishuUserLinks: {},
  // 管理员密码：passwordHash 为空表示「沿用环境变量 ADMIN_PASSWORD」（见 auth.mjs）。
  // 该字段绝不下发给前端，routes.mjs 的 stripAdminSecrets() 负责剔除。
  adminCredentials: { passwordHash: '', updatedAt: '', updatedBy: '' },
  // 字段键与前端 defaultVisibleColumns 必须一致，见 asset-columns.mjs
  assetColumnPreferences: structuredClone(DEFAULT_ASSET_COLUMN_PREFERENCES),
})

let state
let stateLoaded = false
let writeQueue = Promise.resolve()
let runtimeWriteQueue = Promise.resolve()

const AUDIT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000
const FEISHU_EVENT_TTL_MS = 24 * 60 * 60 * 1000
const FEISHU_EVENT_LEASE_MS = 60 * 1000

function runtimeFile() {
  return `${config.dataFile}.runtime.json`
}

async function loadRuntime() {
  try {
    const parsed = JSON.parse(await readFile(runtimeFile(), 'utf8'))
    if (!isRecord(parsed)) throw new Error('运行时数据文件格式无效')
    return {
      sessions: isRecord(parsed.sessions) ? parsed.sessions : {},
      feishuEvents: isRecord(parsed.feishuEvents) ? parsed.feishuEvents : {},
      auditArchive: Array.isArray(parsed.auditArchive) ? parsed.auditArchive : [],
    }
  } catch (error) {
    if (error.code === 'ENOENT') return { sessions: {}, feishuEvents: {}, auditArchive: [] }
    throw error
  }
}

async function mutateRuntime(mutator) {
  const operation = runtimeWriteQueue.then(async () => {
    const runtime = await loadRuntime()
    const result = await mutator(runtime)
    await mkdir(dirname(runtimeFile()), { recursive: true })
    const temporary = `${runtimeFile()}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(runtime, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      await rename(temporary, runtimeFile())
    } catch (error) {
      await unlink(temporary).catch((cause) => {
        if (cause.code !== 'ENOENT') throw cause
      })
      throw error
    }
    return result
  })
  runtimeWriteQueue = operation.then(
    () => undefined,
    () => undefined,
  )
  return operation
}

async function loadState() {
  if (!config.useFileStorage) {
    const stored = await readMySqlState(defaultState, readLegacyState)
    return stored.state
  }
  if (stateLoaded) return state
  try {
    const text = await readFile(config.dataFile, 'utf8')
    const parsed = JSON.parse(text)
    if (
      !isRecord(parsed) ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.assets) ||
      !Array.isArray(parsed.loanLogs)
    ) {
      throw new Error('数据文件格式无效')
    }
    state = { ...defaultState(), ...parsed }
  } catch (error) {
    if (error.code === 'ENOENT') {
      state = defaultState()
      stateLoaded = true
      return state
    }
    throw error
  }
  stateLoaded = true
  return state
}

export async function readLegacyState() {
  try {
    const parsed = JSON.parse(await readFile(config.dataFile, 'utf8'))
    if (
      !isRecord(parsed) ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.assets) ||
      !Array.isArray(parsed.loanLogs)
    ) {
      throw new Error('旧数据文件格式无效，未迁移任何数据')
    }
    return { ...defaultState(), ...parsed }
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export async function readStoredState() {
  if (!config.useFileStorage) return readMySqlState(defaultState, readLegacyState)

  await writeQueue
  const current = await loadState()
  let initialized = true
  try {
    await access(config.dataFile)
  } catch (error) {
    if (error.code === 'ENOENT') initialized = false
    else throw error
  }
  return { state: current, initialized }
}

async function persistState(next) {
  await mkdir(dirname(config.dataFile), { recursive: true })
  const temporary = `${config.dataFile}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    await rename(temporary, config.dataFile)
  } catch (error) {
    const cleanupError = await import('node:fs/promises').then(({ unlink }) =>
      unlink(temporary).catch((cause) => {
        if (cause.code !== 'ENOENT') throw cause
      }),
    )
    if (cleanupError) throw cleanupError
    throw error
  }
}

export async function mutateState(mutator) {
  if (!config.useFileStorage) {
    return mutateMySqlState(defaultState, readLegacyState, mutator)
  }
  const operation = writeQueue.then(async () => {
    const current = await loadState()
    const next = structuredClone(current)
    const result = await mutator(next)
    await persistState(next)
    state = next
    stateLoaded = true
    return result
  })
  writeQueue = operation.then(
    () => undefined,
    () => undefined,
  )
  return operation
}

export async function initializeStoredState(next) {
  if (!config.useFileStorage) {
    return initializeMySqlState(defaultState, readLegacyState, next)
  }
  await mutateState((draft) => Object.assign(draft, next))
  return { state: next, initialized: true }
}

export async function createSessionRecord(tokenHash, session) {
  if (!config.useFileStorage) return createMySqlSession(tokenHash, session)
  await mutateRuntime((runtime) => {
    runtime.sessions[tokenHash] = session
  })
}

export async function getSessionRecord(tokenHash, now, expiresAt) {
  if (!config.useFileStorage) return getMySqlSession(tokenHash, now, expiresAt)
  return mutateRuntime((runtime) => {
    const session = runtime.sessions[tokenHash]
    if (!session || session.expiresAt <= now) {
      delete runtime.sessions[tokenHash]
      return null
    }
    session.expiresAt = expiresAt
    return { ...session }
  })
}

export async function deleteSessionRecord(tokenHash) {
  if (!config.useFileStorage) return deleteMySqlSession(tokenHash)
  await mutateRuntime((runtime) => {
    delete runtime.sessions[tokenHash]
  })
}

export async function revokeSessionRecords(username, keepTokenHash = '') {
  if (!config.useFileStorage) return revokeMySqlSessions(username, keepTokenHash)
  return mutateRuntime((runtime) => {
    let revoked = 0
    for (const [tokenHash, session] of Object.entries(runtime.sessions)) {
      if (session.username !== username || (keepTokenHash && tokenHash === keepTokenHash)) continue
      delete runtime.sessions[tokenHash]
      revoked += 1
    }
    return revoked
  })
}

export async function claimFeishuEvent(key) {
  const eventKey = createHash('sha256').update(key).digest('hex')
  const now = Date.now()
  const ownerToken = randomUUID()
  const leaseUntil = now + FEISHU_EVENT_LEASE_MS
  const expiresAt = now + FEISHU_EVENT_TTL_MS
  if (!config.useFileStorage) {
    return claimMySqlFeishuEvent(eventKey, ownerToken, now, leaseUntil, expiresAt)
  }
  return mutateRuntime((runtime) => {
    const current = runtime.feishuEvents[eventKey]
    if (
      current &&
      current.expiresAt > now &&
      (current.status === 'done' || current.leaseUntil > now)
    ) {
      return null
    }
    runtime.feishuEvents[eventKey] = {
      ownerToken,
      status: 'processing',
      leaseUntil,
      expiresAt,
    }
    for (const [storedKey, event] of Object.entries(runtime.feishuEvents)) {
      if (event.expiresAt <= now) delete runtime.feishuEvents[storedKey]
    }
    return ownerToken
  })
}

export async function completeFeishuEvent(key, ownerToken) {
  const eventKey = createHash('sha256').update(key).digest('hex')
  const expiresAt = Date.now() + FEISHU_EVENT_TTL_MS
  if (!config.useFileStorage) return completeMySqlFeishuEvent(eventKey, ownerToken, expiresAt)
  await mutateRuntime((runtime) => {
    const event = runtime.feishuEvents[eventKey]
    if (event?.ownerToken !== ownerToken) return
    event.status = 'done'
    event.leaseUntil = 0
    event.expiresAt = expiresAt
  })
}

export async function releaseFeishuEvent(key, ownerToken) {
  const eventKey = createHash('sha256').update(key).digest('hex')
  if (!config.useFileStorage) return releaseMySqlFeishuEvent(eventKey, ownerToken)
  await mutateRuntime((runtime) => {
    const event = runtime.feishuEvents[eventKey]
    if (event?.ownerToken === ownerToken && event.status === 'processing') {
      delete runtime.feishuEvents[eventKey]
    }
  })
}

export async function archiveOldAuditLogs(cutoff = Date.now() - AUDIT_RETENTION_MS) {
  if (!config.useFileStorage) return archiveMySqlAuditLogs(cutoff, defaultState, readLegacyState)

  const current = await readStoredState()
  const expired = (Array.isArray(current.state.auditLogs) ? current.state.auditLogs : []).filter(
    (log) => Date.parse(log.eventAt) < cutoff,
  )
  if (!expired.length) return 0
  await mutateRuntime((runtime) => {
    const known = new Set(runtime.auditArchive.map((log) => log.id))
    for (const log of expired) {
      if (!known.has(log.id)) runtime.auditArchive.push(log)
    }
  })
  const expiredIds = new Set(expired.map((log) => log.id))
  await mutateState((draft) => {
    draft.auditLogs = (draft.auditLogs ?? []).filter((log) => !expiredIds.has(log.id))
  })
  return expired.length
}

export async function readAuditLogs() {
  if (!config.useFileStorage) return readMySqlAuditLogs(defaultState, readLegacyState)
  const [current, runtime] = await Promise.all([readStoredState(), loadRuntime()])
  if (!Array.isArray(current.state.auditLogs)) throw new Error('数据文件中的审计日志格式无效')
  const logs = new Map()
  for (const log of [...runtime.auditArchive, ...current.state.auditLogs]) logs.set(log.id, log)
  return [...logs.values()].sort((left, right) => Date.parse(right.eventAt) - Date.parse(left.eventAt))
}
