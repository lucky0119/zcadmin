import { mutateState, readStoredState } from './state-store.mjs'
import { localDateKey } from './validation.mjs'

const DAY = 24 * 60 * 60 * 1000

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

async function postWebhook(webhookUrl, text) {
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msg_type: 'text', content: { text } }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok || (payload.code !== undefined && payload.code !== 0)) {
    throw new Error(payload.msg || `推送失败（HTTP ${response.status}）`)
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
  if (!force && preferences.lastSentDate === today) {
    return { skipped: '今日已推送' }
  }
  const items = collectDueItems(state, Number(preferences.daysBefore) || 7)
  if (items.length === 0) return { skipped: '暂无需要提醒的项目' }
  await postWebhook(preferences.webhookUrl, formatMessage(items, state.sitePreferences?.siteTitle || '资产系统'))
  if (!force) {
    await mutateState((draft) => {
      if (!draft.notificationPreferences || typeof draft.notificationPreferences !== 'object') {
        draft.notificationPreferences = {}
      }
      draft.notificationPreferences.lastSentDate = today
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
      console.error('到期提醒推送失败:', error.message)
    })
  }
  setTimeout(run, 30_000).unref?.()
  timer = setInterval(run, 30 * 60 * 1000)
  timer.unref?.()
}
