/**
 * 飞书事件探针：把「飞书到底有没有把事件送过来」变成可观测事实。
 *
 * HTTP 回调与长连接（WebSocket）两条链路共用同一份内存统计。
 * 早期只在 HTTP 入口更新，导致切到长连接后设置页永远显示 0 条事件，
 * 排查时看不出「链路没通」还是「页面不会读」，因此抽成独立模块。
 *
 * 只放内存（重启清零），不含凭证：open_id 只留尾号，文本只留前 20 字。
 */
const probe = {
  received: 0,
  lastAt: '',
  lastKind: '',
  lastOk: false,
  lastReason: '',
  lastStatus: 0,
  lastOpenIdTail: '',
  lastText: '',
  lastIp: '',
  /** http | websocket —— 事件是从哪条链路进来的 */
  lastTransport: '',
  /** 只统计「真正来自用户操作」的事件，不含保存地址时的 url_verification */
  businessEvents: 0,
  lastBusinessAt: '',
  /** 最近收到的事件类型，用于区分「只通了地址校验」和「消息真的到了」 */
  kinds: [],
}

/** 直接暴露引用：调用方按需读写字段，语义与原实现保持一致 */
export const feishuEventProbe = probe

let persistHook = null
let persistTimer = null

/**
 * 注册持久化钩子。探针纯内存会随重启归零，
 * 用户第二天回来看会以为「一直没推送过」，所以需要落库一份快照。
 */
export function setEventProbePersistHook(hook) {
  persistHook = typeof hook === 'function' ? hook : null
}

/** 节流 500ms 落库，fire-and-forget */
export function scheduleProbePersist() {
  if (persistTimer || !persistHook) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    try {
      persistHook()
    } catch {
      /* 持久化失败不影响业务处理 */
    }
  }, 500)
  persistTimer.unref?.()
}

export function noteEventKind(kind) {
  if (!kind) return
  probe.kinds.push(kind)
  if (probe.kinds.length > 20) probe.kinds.shift()
  if (kind !== 'url_verification') {
    probe.businessEvents += 1
    probe.lastBusinessAt = new Date().toISOString()
  }
}

/** 一条事件开始处理（HTTP 与长连接共用） */
export function beginEvent({ kind = '', transport = 'http', ip = '' } = {}) {
  probe.received += 1
  probe.lastAt = new Date().toISOString()
  probe.lastTransport = transport
  probe.lastIp = ip
  probe.lastKind = kind
  probe.lastOk = false
  probe.lastStatus = 0
  probe.lastReason = ''
  probe.lastOpenIdTail = ''
  probe.lastText = ''
  if (kind) noteEventKind(kind)
}

/**
 * 一条事件处理结束。
 * kind 与当前记录不同时才计入 kinds，避免调用方已单独 noteEventKind 后重复计数。
 */
export function endEvent({ status = 200, ok, kind = '', reason = '' } = {}) {
  probe.lastStatus = status
  probe.lastOk = ok === undefined ? status < 400 : ok
  probe.lastReason = reason
  if (kind && kind !== probe.lastKind) {
    probe.lastKind = kind
    noteEventKind(kind)
  }
  scheduleProbePersist()
}

/** 从飞书事件里取发送者 open_id 尾号与消息文本，仅供排查展示 */
export function captureEventHint(payload) {
  // 长连接下 SDK 会把 header/event 拍平，发送者与消息可能就在第一层
  probe.lastOpenIdTail = String(
    payload?.event?.sender?.sender_id?.open_id ||
      payload?.sender?.sender_id?.open_id ||
      payload?.event?.operator?.open_id ||
      payload?.operator?.open_id ||
      '',
  ).slice(-6)
  probe.lastText = String(
    (() => {
      try {
        const raw = payload?.event?.message?.content ?? payload?.message?.content ?? '{}'
        return JSON.parse(raw)?.text ?? ''
      } catch {
        return ''
      }
    })(),
  ).slice(0, 20)
}
