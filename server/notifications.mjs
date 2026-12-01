import { mutateState, readStoredState } from './state-store.mjs'
import { localDateKey } from './validation.mjs'

const DAY = 24 * 60 * 60 * 1000
const WEBHOOK_TIMEOUT_MS = 8000

function daysUntil(value) {
  if (typeof value !== 'string' || !value) return null
  const matched = value.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!matched) return null
  const target = new Date(`${matched[1]}-${matched[2]}-${matched[3]}T00:00:00.000Z`).getTime()
  if (Number.isNaN(target)) return null
  const today = new Date(localDateKey()).getTime()
  return Math.round((target - today) / DAY)
}

/** 汇总需要提醒的到期项，负数为已逾期 */
export function collectDueItems(state, daysBefore = 7) {
  const items = []
  for (const asset of state.assets ?? []) {
    if (asset.returned || !asset.dueDate) continue
    const days = daysUntil(asset.dueDate)
    if (days !== null && days <= daysBefore) {
      items.push({
        type: '资产归还',
        name: `${asset.name}${asset.borrower ? `（${asset.borrower}）` : ''}`,
        date: asset.dueDate,
        days,
      })
    }
  }
  for (const software of state.softwareAssets ?? []) {
    if (!software.expiryDate || software.status === '过期停用') continue
    const days = daysUntil(software.expiryDate)
    if (days !== null && days <= daysBefore) {
      items.push({
        type: '软件授权',
        name: software.name,
        date: software.expiryDate,
        days,
      })
    }
  }
  for (const virtual of state.virtualAssets ?? []) {
    if (!virtual.expiryDate || virtual.reminder?.enabled === false) continue
    const days = daysUntil(virtual.expiryDate)
    if (days !== null && days <= daysBefore) {
      items.push({
        type: '虚拟资源',
        name: virtual.name,
        date: virtual.expiryDate,
        days,
      })
    }
  }
  return items.sort((a, b) => a.days - b.days)
}

function formatMessage(items, siteTitle) {
  const lines = items.map((item) => {
    const status = item.days < 0 ? `已逾期 ${Math.abs(item.days)} 天` : item.days === 0 ? '今天到期' : `${item.days} 天后到期`
    return `- ${item.type}｜${item.name}｜${item.date}（${status}）`
  })
  return `${siteTitle} · 到期提醒\n\n${lines.join('\n')}\n\n共 ${items.length} 项，请及时处理。`
}

export async function postWebhook(webhookUrl, text) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS)
  let response
  let responseText
  try {
    response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msg_type: 'text', content: { text } }),
      signal: controller.signal,
    })
    responseText = await response.text()
  } catch (cause) {
    const timeout = cause?.name === 'AbortError'
    throw new WebhookDeliveryError(
      'network',
      timeout
        ? '推送网络超时，送达状态未知'
        : `推送网络故障，送达状态未知：${cause.message}`,
      { cause },
    )
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    throw new WebhookDeliveryError(
      'http',
      `推送 HTTP ${response.status}：${responseText.slice(0, 300) || response.statusText}`,
      { status: response.status },
    )
  }

  let payload
  try {
    payload = JSON.parse(responseText)
  } catch (cause) {
    throw new WebhookDeliveryError('response', '推送接口返回了无效 JSON', { cause })
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new WebhookDeliveryError('response', '推送接口返回了无效响应格式')
  }
  const code = payload.code ?? payload.StatusCode
  if (code === undefined || (code !== 0 && code !== '0')) {
    const description = payload.msg || payload.StatusMessage || '响应中缺少成功业务码'
    throw new WebhookDeliveryError(
      'business',
      `推送业务错误${code === undefined ? '' : `（${code}）`}: ${description}`,
      { code },
    )
  }
}

export class WebhookDeliveryError extends Error {
  constructor(kind, message, options = {}) {
    super(message, options)
    this.name = 'WebhookDeliveryError'
    this.kind = kind
    this.status = options.status
    this.code = options.code
  }
}

/** 立即执行一次检查与推送；无待办或已推送过则跳过 */
export async function runNotificationCheck(force = false) {
  const current = await readStoredState()
  const state = current.state
  const preferences = state.notificationPreferences ?? {}
  if (!preferences.enabled || !preferences.webhookUrl) {
    return { skipped: '未启用或未配置推送地址' }
  }
  const today = localDateKey()
  if (!force && (preferences.lastSentDate === today || preferences.lastAttemptDate === today)) {
    return {
      skipped:
        preferences.lastSentDate === today
          ? '今日已推送'
          : '今日已尝试推送；为避免重复消息，不会自动重试',
    }
  }
  const items = collectDueItems(state, Number(preferences.daysBefore) || 7)
  if (items.length === 0) return { skipped: '暂无需要提醒的项目' }

  if (!force) {
    const claimed = await mutateState((draft) => {
      if (!draft.notificationPreferences || typeof draft.notificationPreferences !== 'object') {
        draft.notificationPreferences = {}
      }
      const currentPreferences = draft.notificationPreferences
      if (
        currentPreferences.lastSentDate === today ||
        currentPreferences.lastAttemptDate === today
      ) {
        return false
      }
      currentPreferences.lastAttemptDate = today
      currentPreferences.lastAttemptStatus = 'sending'
      currentPreferences.lastAttemptError = ''
      return true
    })
    if (!claimed) return { skipped: '今日已有推送任务；为避免重复消息，不会自动重试' }
  }

  try {
    await postWebhook(
      preferences.webhookUrl,
      formatMessage(items, state.sitePreferences?.siteTitle || '资产系统'),
    )
  } catch (error) {
    if (!force) {
      try {
        await mutateState((draft) => {
          const currentPreferences = draft.notificationPreferences
          if (currentPreferences?.lastAttemptDate === today) {
            currentPreferences.lastAttemptStatus = 'failed'
            currentPreferences.lastAttemptError = `${error.kind || 'unknown'}: ${error.message}`.slice(
              0,
              500,
            )
          }
        })
      } catch (persistError) {
        throw new AggregateError(
          [error, persistError],
          '推送失败，且无法保存失败状态；请检查存储连接',
        )
      }
    }
    throw error
  }

  if (!force) {
    await mutateState((draft) => {
      if (!draft.notificationPreferences || typeof draft.notificationPreferences !== 'object') {
        draft.notificationPreferences = {}
      }
      draft.notificationPreferences.lastSentDate = today
      draft.notificationPreferences.lastAttemptStatus = 'sent'
      draft.notificationPreferences.lastAttemptError = ''
    })
  }
  return { sent: items.length }
}

/** 测试推送：忽略开关与当日去重，直接发送当前待办 */
export async function sendTestNotification() {
  const current = await readStoredState()
  const state = current.state
  const preferences = state.notificationPreferences ?? {}
  if (!preferences.webhookUrl) throw new Error('请先填写飞书机器人 Webhook 地址')
  const items = collectDueItems(state, Number(preferences.daysBefore) || 7)
  await postWebhook(
    preferences.webhookUrl,
    items.length
      ? formatMessage(items, state.sitePreferences?.siteTitle || '资产系统')
      : `${state.sitePreferences?.siteTitle || '资产系统'} · 测试消息\n\n当前没有到期项目，推送通道正常。`,
  )
  return { sent: true, items: items.length }
}

let timer

export function startNotificationScheduler() {
  if (timer) return
  const run = () => {
    runNotificationCheck().catch((error) => {
      console.error(
        `到期提醒推送失败（类型=${error.kind || 'storage'}）：`,
        error,
      )
    })
  }
  setTimeout(run, 30_000).unref?.()
  timer = setInterval(run, 30 * 60 * 1000)
  timer.unref?.()
}
