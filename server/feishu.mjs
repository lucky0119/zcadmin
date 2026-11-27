/**
 * 飞书开放平台协议层。
 *
 * 只做「怎么和飞书通信」：换取 tenant_access_token、加解密事件推送、调用消息/通讯录接口。
 * 业务规则（谁能借、借多久、怎么归还）放在 feishu-loan.mjs。
 *
 * 凭证全部来自环境变量（config.mjs 的 feishu 段），不落库、不下发给前端：
 *   FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_VERIFICATION_TOKEN / FEISHU_ENCRYPT_KEY
 */
import { createDecipheriv, createHash } from 'node:crypto'
import { config, isFeishuConfigured } from './config.mjs'

const TIMEOUT_MS = 8000

let tokenCache = { value: '', expiresAt: 0 }
let tokenPending = null

function endpoint(path) {
  return `${config.feishu.apiBase}${path}`
}

async function feishuFetch(path, { method = 'GET', body, token, raw } = {}) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' }
  if (token) headers.Authorization = `Bearer ${token}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let response
  try {
    response = await fetch(endpoint(path), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (error) {
    throw new Error(
      error?.name === 'AbortError' ? '飞书接口请求超时，请检查服务器出网' : `飞书接口请求失败：${error.message}`,
    )
  } finally {
    clearTimeout(timer)
  }

  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`飞书接口返回非 JSON（HTTP ${response.status}）：${text.slice(0, 200)}`)
  }
  if (!response.ok) {
    throw new Error(`飞书接口 HTTP ${response.status}：${payload?.msg || text.slice(0, 200)}`)
  }
  if (raw) return payload
  if (payload.code !== 0) {
    throw new Error(`飞书接口错误（${payload.code}）：${payload.msg || '未知错误'}`)
  }
  return payload.data ?? payload
}

/** tenant_access_token 有效期 2 小时，提前 5 分钟刷新；并发调用共用一次请求 */
export async function getTenantToken() {
  if (!isFeishuConfigured()) {
    throw new Error('飞书应用未配置：请设置 FEISHU_APP_ID 与 FEISHU_APP_SECRET 后重启服务')
  }
  if (tokenCache.value && Date.now() < tokenCache.expiresAt) return tokenCache.value
  if (tokenPending) return tokenPending

  tokenPending = feishuFetch('/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    body: { app_id: config.feishu.appId, app_secret: config.feishu.appSecret },
  })
    .then((data) => {
      const token = data.tenant_access_token
      if (!token) throw new Error('飞书未返回 tenant_access_token')
      const ttl = Number(data.expire) > 0 ? Number(data.expire) : 7200
      tokenCache = { value: token, expiresAt: Date.now() + Math.max(60, ttl - 300) * 1000 }
      return token
    })
    .finally(() => {
      tokenPending = null
    })
  return tokenPending
}

/** 配置变更（测试连通用）时丢弃缓存 */
export function resetTokenCache() {
  tokenCache = { value: '', expiresAt: 0 }
}

// ---- 事件推送的校验与解密 ----

/**
 * 解飞书事件密文。
 *
 * 飞书真实推送的明文结构是 `random(16B) + msg_len(4B, 大端) + msg + key(16B)`，
 * 直接把整段当 JSON 解会失败（前面有 20 字节二进制头）——官方 Node SDK 也是先读
 * 第 16~20 字节的长度再截取 msg。这里两种都兼容：优先按官方格式取 msg，
 * 取不到再退回「裸 JSON」，方便本地测试脚本与旧版推送。
 */
function decrypt(encrypt) {
  const key = createHash('sha256').update(config.feishu.encryptKey).digest()
  const buffer = Buffer.from(encrypt, 'base64')
  if (buffer.length <= 16) throw new Error('飞书事件密文长度异常')
  const decipher = createDecipheriv('aes-256-cbc', key, buffer.subarray(0, 16))
  const plain = Buffer.concat([decipher.update(buffer.subarray(16)), decipher.final()])

  if (plain.length > 20) {
    const msgLen = plain.readUInt32BE(16)
    if (msgLen > 0 && 20 + msgLen <= plain.length) {
      try {
        return JSON.parse(plain.subarray(20, 20 + msgLen).toString('utf8'))
      } catch {
        // 头部猜测不成立，落到裸 JSON 分支
      }
    }
  }
  return JSON.parse(plain.toString('utf8'))
}

/**
 * 把飞书推来的原始 body 还原成事件对象。
 * 配了 Encrypt Key 时飞书只发 `{ encrypt }`，解密成功本身即证明请求来自飞书。
 */
export function decodeEventBody(body, headers = {}) {
  if (!body || typeof body !== 'object') return { ok: false, reason: '请求体为空或非 JSON' }

  let payload = body
  if (typeof body.encrypt === 'string' && body.encrypt) {
    if (!config.feishu.encryptKey) {
      return { ok: false, reason: '收到加密事件但服务端未配置 FEISHU_ENCRYPT_KEY' }
    }
    // 若同时带了签名头，先按飞书规则校验，避免明文攻击面
    const signature = headers['x-lark-signature']
    if (typeof signature === 'string' && signature) {
      const timestamp = headers['x-lark-request-timestamp'] ?? ''
      const nonce = headers['x-lark-request-nonce'] ?? ''
      const expected = createHash('sha256')
        .update(`${timestamp}${nonce}${config.feishu.encryptKey}${JSON.stringify(body)}`)
        .digest('hex')
      if (expected !== signature) return { ok: false, reason: '飞书事件签名校验失败' }
    }
    try {
      payload = decrypt(body.encrypt)
    } catch {
      return { ok: false, reason: '飞书事件解密失败，请核对 FEISHU_ENCRYPT_KEY' }
    }
  } else if (config.feishu.encryptKey) {
    // 配了 Encrypt Key 后飞书绝不会再发明文；收到明文说明不是飞书发的（或者是伪造/重放）
    return { ok: false, reason: '收到明文事件，但服务端要求加密推送（已配置 FEISHU_ENCRYPT_KEY）' }
  }

  // verification token 校验：配置了就必须完全一致
  const expected = config.feishu.verificationToken
  if (expected) {
    const received = payload?.token ?? payload?.header?.token ?? ''
    if (received !== expected) return { ok: false, reason: 'Verification Token 不匹配' }
  }
  return { ok: true, payload }
}

// ---- 消息发送 ----

export async function sendCardToChat(chatId, card) {
  const token = await getTenantToken()
  return feishuFetch('/open-apis/im/v1/messages?receive_id_type=chat_id', {
    method: 'POST',
    token,
    body: { receive_id: chatId, msg_type: 'interactive', content: JSON.stringify(card) },
  })
}

export async function sendTextToChat(chatId, text) {
  const token = await getTenantToken()
  return feishuFetch('/open-apis/im/v1/messages?receive_id_type=chat_id', {
    method: 'POST',
    token,
    body: { receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text }) },
  })
}

/** 给某个用户单聊发消息（审批结果通知用），需要 im:message 权限 */
export async function sendCardToOpenId(openId, card) {
  const token = await getTenantToken()
  return feishuFetch('/open-apis/im/v1/messages?receive_id_type=open_id', {
    method: 'POST',
    token,
    body: { receive_id: openId, msg_type: 'interactive', content: JSON.stringify(card) },
  })
}

/** 回复某条消息（用户发指令后回卡片，能保持会话上下文） */
export async function replyCard(messageId, card) {
  const token = await getTenantToken()
  return feishuFetch(`/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
    method: 'POST',
    token,
    body: { msg_type: 'interactive', content: JSON.stringify(card) },
  })
}

export async function replyText(messageId, text) {
  const token = await getTenantToken()
  return feishuFetch(`/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
    method: 'POST',
    token,
    body: { msg_type: 'text', content: JSON.stringify({ text }) },
  })
}

/**
 * 取飞书用户资料（姓名/部门）。
 * 需要 `contact:user.base:readonly` 权限；未开通时返回 null，由业务层退回显示 open_id 尾号。
 */
export async function getFeishuUser(openId) {
  try {
    const token = await getTenantToken()
    const data = await feishuFetch(
      `/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`,
      { token },
    )
    const user = data?.user
    if (!user) return null
    return {
      openId,
      name: typeof user.name === 'string' ? user.name.trim() : '',
      enName: typeof user.en_name === 'string' ? user.en_name.trim() : '',
      departmentIds: Array.isArray(user.department_ids) ? user.department_ids : [],
      avatarUrl: typeof user.avatar?.avatar_72 === 'string' ? user.avatar.avatar_72 : '',
    }
  } catch (error) {
    console.warn(`读取飞书用户资料失败（open_id=${openId}）：${error.message}`)
    return null
  }
}

/** 应用连通性自检：能换到 token 才算通 */
export async function checkFeishuConnection() {
  resetTokenCache()
  await getTenantToken()
  return true
}

/**
 * 读应用的回调配置（callback_type）。
 *
 * 飞书「事件与回调」里订阅方式是二选一的：
 *   - websocket  ← 长连接，飞书把事件推给客户端 WS，**根本不会请求我们的 HTTP 地址**
 *   - http / webhook ← 才是推到「请求地址」
 * 选成长连接时服务端一条请求都收不到，机器人表现为完全无应答，日志里也没有任何痕迹。
 * 所以把它读出来直接摆在设置页上，省掉一轮盲猜。
 */
let appMetaCache = { value: null, expiresAt: 0 }

export async function getAppCallbackInfo(options = {}) {
  if (!isFeishuConfigured()) return null
  if (!options.fresh && appMetaCache.value && Date.now() < appMetaCache.expiresAt) {
    return appMetaCache.value
  }
  try {
    const token = await getTenantToken()
    const data = await feishuFetch(
      `/open-apis/application/v6/applications/${encodeURIComponent(config.feishu.appId)}?lang=zh_cn`,
      { token },
    )
    const app = data?.app ?? {}
    const callbackInfo = app.callback_info ?? {}
    const subscribedCallbacks = Array.isArray(callbackInfo.subscribed_callbacks)
      ? callbackInfo.subscribed_callbacks.map((item) => String(item))
      : []
    const value = {
      callbackType: String(callbackInfo.callback_type || ''),
      /** 飞书「回调配置」里已订阅的回调，卡片按钮点击就是 card.action.trigger */
      subscribedCallbacks,
      hasCardCallback: subscribedCallbacks.includes('card.action.trigger'),
      onlineVersionId: String(app.online_version_id || ''),
      unauditVersionId: String(app.unaudit_version_id || ''),
      scopeCount: Array.isArray(app.scopes) ? app.scopes.length : 0,
      hasMessageScope: Array.isArray(app.scopes)
        ? app.scopes.some((scope) => scope?.scope === 'im:message')
        : false,
      hasSendScope: Array.isArray(app.scopes)
        ? app.scopes.some((scope) => scope?.scope === 'im:message:send_as_bot')
        : false,
      /**
       * 「获取用户基本信息」是否开通了**应用身份**。
       * 只开在「用户身份」时 tenant_access_token 读到的是没有 name 的残缺用户，
       * 机器人就会一直显示「飞书用户xxxxxx」，所以单独抛给前端做自检。
       */
      hasUserNameScopeTenant: Array.isArray(app.scopes)
        ? app.scopes.some(
            (scope) =>
              scope?.scope === 'contact:user.base:readonly' &&
              Array.isArray(scope?.token_types) &&
              scope.token_types.includes('tenant'),
          )
        : false,
    }
    appMetaCache = { value, expiresAt: Date.now() + 60_000 }
    return value
  } catch (error) {
    console.warn(`读取飞书应用回调配置失败：${error.message}`)
    return null
  }
}
