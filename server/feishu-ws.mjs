/**
 * 飞书长连接（WebSocket）接入。
 *
 * 适用场景：服务端没有公网入口（如内网服务器），飞书服务器无法主动 POST 到回调地址。
 * 长连接由服务端主动连 wss://open.feishu.cn 并保持心跳，事件与卡片回调都从这条连接下发，
 * 因此不需要公网 IP、域名和 HTTPS 证书。
 *
 * 前提：飞书开放平台「事件与回调 → 订阅方式」必须选「使用长连接接收事件」。
 * 若仍停留在「发送至开发者服务器」，事件会走 HTTP 回调，这里收不到任何东西。
 *
 * 与 HTTP 回调的关系：两者共用 feishu-loan.mjs#handleFeishuEvent 这一套业务逻辑，
 * 幂等键（message_id / event_id）在业务层统一去重，因此同时开启也不会重复处理。
 */
import * as Lark from '@larksuiteoapi/node-sdk'
import { config } from './config.mjs'
import { handleFeishuEvent } from './feishu-loan.mjs'
import {
  beginEvent,
  captureEventHint,
  endEvent,
  feishuEventProbe,
} from './feishu-probe.mjs'

const RETRY_MIN_MS = 5_000
const RETRY_MAX_MS = 60_000

const state = {
  enabled: false,
  status: 'idle',
  startedAt: '',
  connectedAt: '',
  lastEventAt: '',
  lastEventKind: '',
  lastError: '',
  events: 0,
  reconnects: 0,
}

let client = null
let retryTimer = null
let retryDelay = RETRY_MIN_MS
let starting = false

/** 供 /api/feishu/status 展示的只读快照 */
export function getFeishuLongConnectionState() {
  return { ...state }
}

async function dispatch(kind, data) {
  state.events += 1
  state.lastEventAt = new Date().toISOString()
  state.lastEventKind = kind
  // 与 HTTP 回调共用同一份探针，否则设置页在长连接模式下永远显示「0 条事件」
  beginEvent({ kind, transport: 'websocket' })
  captureEventHint(data)
  try {
    const result = await handleFeishuEvent(data)
    const status = result?.status ?? 200
    endEvent({ status })
    console.log(
      `[feishu-ws] 事件已处理 kind=${kind} status=${status} ` +
        `openId=…${feishuEventProbe.lastOpenIdTail || '-'} text="${feishuEventProbe.lastText}"`,
    )
    if (kind === 'im.message.receive_v1') return
    // 卡片回调需要把 toast / 更新后的卡片回传给飞书，否则用户端无反馈
    return result?.body ?? {}
  } catch (error) {
    const reason = error?.message || String(error)
    state.lastError = reason
    endEvent({ status: 500, ok: false, reason })
    console.error(`[feishu-ws] 事件处理失败 kind=${kind}:`, reason)
    return { toast: { type: 'error', content: `处理失败：${reason}` } }
  }
}

function scheduleRetry(reason) {
  if (retryTimer) return
  state.status = 'error'
  state.lastError = reason
  const wait = retryDelay
  retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS)
  console.warn(`[feishu-ws] ${reason}，${Math.round(wait / 1000)}s 后重连`)
  retryTimer = setTimeout(() => {
    retryTimer = null
    connect()
  }, wait)
  retryTimer.unref?.()
}

function connect() {
  const { appId, appSecret } = config.feishu
  state.status = 'connecting'
  try {
    const dispatcher = new Lark.EventDispatcher({}).register({
      'im.message.receive_v1': (data) => dispatch('im.message.receive_v1', data),
      'card.action.trigger': (data) => dispatch('card.action.trigger', data),
    })
    client = new Lark.WSClient({
      appId,
      appSecret,
      loggerLevel: Lark.LoggerLevel.info,
      onReady: () => {
        state.status = 'connected'
        state.connectedAt = new Date().toISOString()
        state.lastError = ''
        retryDelay = RETRY_MIN_MS
        console.info('[feishu-ws] 长连接已建立，开始接收飞书事件')
      },
      onReconnecting: () => {
        state.status = 'reconnecting'
        state.reconnects += 1
        console.warn('[feishu-ws] 长连接断开，SDK 正在重连')
      },
      onReconnected: () => {
        state.status = 'connected'
        state.lastError = ''
        console.info('[feishu-ws] 长连接已恢复')
      },
      onError: (error) => {
        const message = error?.message || String(error || '未知错误')
        scheduleRetry(message)
      },
    })
    // start() 是常驻调用：连接建立后不会 resolve，只能靠 onReady / onError 感知状态
    Promise.resolve(client.start({ eventDispatcher: dispatcher })).catch((error) => {
      scheduleRetry(error?.message || String(error))
    })
  } catch (error) {
    scheduleRetry(error?.message || String(error))
  }
}

/**
 * 启动长连接。幂等，重复调用不会建立第二条连接。
 * 未开启 FEISHU_LONG_CONNECTION 或缺少凭证时静默跳过，不影响 HTTP 服务启动。
 */
export function startFeishuLongConnection() {
  if (starting) return getFeishuLongConnectionState()
  starting = true
  state.enabled = config.feishu.longConnection

  if (!config.feishu.longConnection) {
    state.status = 'disabled'
    state.lastError = '未开启 FEISHU_LONG_CONNECTION，仍使用 HTTP 回调'
    return getFeishuLongConnectionState()
  }
  if (!config.feishu.appId || !config.feishu.appSecret) {
    state.status = 'error'
    state.lastError = '未配置 FEISHU_APP_ID / FEISHU_APP_SECRET'
    console.warn(`[feishu-ws] ${state.lastError}，跳过长连接`)
    return getFeishuLongConnectionState()
  }

  state.startedAt = new Date().toISOString()
  connect()
  return getFeishuLongConnectionState()
}
