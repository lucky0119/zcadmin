import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const config = {
  projectRoot,
  dataFile: resolve(process.env.DATA_FILE || join(projectRoot, 'data', 'site-data.json')),
  // 生产环境永远走 MySQL；仅测试/迁移场景通过 ALLOW_FILE_STORAGE=1 显式开启文件存储
  useFileStorage:
    process.env.NODE_ENV !== 'production' &&
    process.env.ALLOW_FILE_STORAGE === '1' &&
    process.env.DATA_FILE !== undefined,
  distDirectory: join(projectRoot, 'dist'),
  port: Number(process.env.PORT || (process.env.NODE_ENV === 'production' ? 3000 : 3001)),
  host: process.env.HOST || '0.0.0.0',
  adminPassword: process.env.ADMIN_PASSWORD || 'admin',
  maxBodyBytes: 10 * 1024 * 1024,
  sessionTtlMs: 8 * 60 * 60 * 1000,
  sessionCookie: 'zcadmin_session',
  // 飞书自建应用凭证：只从环境变量读取，绝不落库、绝不下发给前端。
  // 未配置时飞书领用入口自动关闭，页面与机器人侧都会给出明确提示。
  feishu: {
    appId: process.env.FEISHU_APP_ID || '',
    appSecret: process.env.FEISHU_APP_SECRET || '',
    verificationToken: process.env.FEISHU_VERIFICATION_TOKEN || '',
    encryptKey: process.env.FEISHU_ENCRYPT_KEY || '',
    // 卡片按钮点击/消息事件统一走这个路径，需在飞书开放平台「事件订阅」里填写
    eventsPath: '/api/feishu/events',
    // 内网部署（无公网入口）时改用长连接：服务端主动连 wss://open.feishu.cn 收事件，
    // 不需要公网 IP / 域名 / 证书。飞书后台「订阅方式」必须同时选「长连接」。
    longConnection: process.env.FEISHU_LONG_CONNECTION === '1',
    // 内网/反代部署时页面上反射不出正确的公网地址，可用它显式指定（只影响页面展示与提示）
    publicEventsUrl: process.env.FEISHU_PUBLIC_EVENTS_URL || '',
    apiBase: process.env.FEISHU_API_BASE || 'https://open.feishu.cn',
    // 定时任务（到期提醒 / 按需待办）的独立密钥，不复用管理员会话，便于 cron 直接调用
    cronSecret: process.env.FEISHU_CRON_SECRET || '',
    // 每天几点给管理员推「应还未还」卡片（本地时区，默认 18 点）
    dueReminderHour: (() => {
      const value = Number.parseInt(process.env.FEISHU_DUE_REMINDER_HOUR ?? '', 10)
      return Number.isInteger(value) && value >= 0 && value <= 23 ? value : 18
    })(),
    // 管理员姓名：待办提醒接收人，运行时从 feishuUserLinks 反查 open_id（也可用 ou_ 开头的 open_id）
    digestNames: (process.env.FEISHU_DIGEST_NAMES || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  },
}

/** 飞书是否具备可用的应用凭证（缺任一项都视为未配置） */
export function isFeishuConfigured() {
  return Boolean(config.feishu.appId && config.feishu.appSecret)
}

/** 启动时集中校验环境配置，快速失败。 */
export function validateConfig() {
  if (process.env.NODE_ENV === 'production' && !process.env.ADMIN_PASSWORD) {
    throw new Error('Production requires a strong ADMIN_PASSWORD environment variable')
  }
  if (process.env.NODE_ENV !== 'production') {
    console.warn('Using development login password. Set ADMIN_PASSWORD before deployment.')
  }
}
