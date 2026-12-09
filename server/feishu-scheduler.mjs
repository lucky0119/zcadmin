/**
 * 飞书「应还未还」定时提醒。
 *
 * 为什么不用 crontab：内网部署机器的 crontab 曾被清理过，任务静默消失且没人发现。
 * 把调度放进常驻服务，服务活着提醒就在；配置项 FEISHU_DUE_REMINDER_HOUR（默认 18）。
 *
 * 定时策略：
 *   - 启动时若已过当天时点，立即补跑一次（内部按 lastDueReminderDate 幂等，不会重复推）
 *   - 之后按次日同一时点重排
 *   - 另有 30 分钟兜底轮询，防止机器休眠 / 时钟跳变导致 setTimeout 漂移错过
 */
import { config } from './config.mjs'
import { runDueTodayReminder, runLoanReminders } from './feishu-loan.mjs'

const GUARD_MS = 30 * 60 * 1000

let scheduled = null
let guard = null
let running = false

/** 距离下一个 hour:00 还有多少毫秒 */
function msUntil(hour) {
  const now = new Date()
  const next = new Date(now)
  next.setHours(hour, 0, 0, 0)
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
  return next.getTime() - now.getTime()
}

async function runOnce(reason) {
  if (running) return
  running = true
  try {
    // 两条提醒互相独立：借用人提醒失败不应连累管理员的待还汇总
    try {
      const reminders = await runLoanReminders()
      console.log(`[feishu-due] ${reason} 借用人提醒 ${JSON.stringify(reminders)}`)
    } catch (error) {
      console.error(`[feishu-due] ${reason} 借用人提醒失败：`, error?.message || error)
    }
    try {
      const due = await runDueTodayReminder()
      console.log(`[feishu-due] ${reason} 管理员待还 ${JSON.stringify(due)}`)
    } catch (error) {
      console.error(`[feishu-due] ${reason} 管理员待还失败：`, error?.message || error)
    }
  } finally {
    running = false
  }
}

export function startFeishuDueScheduler() {
  if (scheduled) return
  const hour = config.feishu.dueReminderHour
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    console.warn(`[feishu-due] 提醒时点配置无效（${hour}），跳过调度`)
    return
  }

  const now = new Date()
  const alreadyPassedToday = now.getHours() >= hour
  console.log(
    `[feishu-due] 已启用，每天 ${String(hour).padStart(2, '0')}:00 检查应还未还设备` +
      (alreadyPassedToday ? '（今天已过点，启动后补跑一次）' : ''),
  )
  if (alreadyPassedToday) void runOnce('启动补跑')

  const arm = () => {
    const delay = msUntil(hour)
    scheduled = setTimeout(async () => {
      await runOnce(`定时 ${String(hour).padStart(2, '0')}:00`)
      arm()
    }, delay)
    scheduled.unref?.()
    console.log(`[feishu-due] 下次检查：${new Date(Date.now() + delay).toLocaleString('zh-CN')}`)
  }
  arm()

  guard = setInterval(() => {
    if (new Date().getHours() < hour) return
    void runOnce('兜底检查')
  }, GUARD_MS)
  guard.unref?.()
}
