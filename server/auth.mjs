import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { config } from './config.mjs'
import { parseCookies } from './http-helpers.mjs'
import {
  createSessionRecord,
  deleteSessionRecord,
  getSessionRecord,
  revokeSessionRecords,
} from './state-store.mjs'

function sessionTokenHash(token) {
  return createHash('sha256').update(token).digest('hex')
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${scryptSync(password, salt, 32).toString('hex')}`
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':')
  if (!salt || !hash) return false
  return safeCompare(scryptSync(password, salt, 32).toString('hex'), hash)
}

function safeCompare(left, right) {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}

/**
 * 校验管理员密码。
 *
 * 优先用后台「安全设置」里改过的新密码（库里存 scrypt 哈希）；
 * 从未改过时回退到环境变量 ADMIN_PASSWORD —— 这样既有部署升级后密码不变，
 * 也留了一条「数据库里的哈希坏掉 / 忘记密码」时的兜底入口。
 */
export function verifyAdminPassword(password, storedHash) {
  if (typeof storedHash === 'string' && storedHash) return verifyPassword(password, storedHash)
  const left = Buffer.from(password)
  const right = Buffer.from(config.adminPassword)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * 让某个账号的会话失效。keepToken 用于「保留当前这台设备」，
 * 改密码时把其他设备的登录一次性踢掉。
 */
export async function revokeSessions(username, keepToken = '') {
  return revokeSessionRecords(username, keepToken ? sessionTokenHash(keepToken) : '')
}

export async function createSession(username, role) {
  const token = randomBytes(32).toString('base64url')
  await createSessionRecord(sessionTokenHash(token), {
    username,
    role,
    expiresAt: Date.now() + config.sessionTtlMs,
  })
  return token
}

export async function destroySession(token) {
  if (token) await deleteSessionRecord(sessionTokenHash(token))
}

export async function getSession(request) {
  const token = parseCookies(request.headers.cookie)[config.sessionCookie]
  if (!token) return null
  const session = await getSessionRecord(
    sessionTokenHash(token),
    Date.now(),
    Date.now() + config.sessionTtlMs,
  )
  if (!session) return null
  return { ...session, token }
}
