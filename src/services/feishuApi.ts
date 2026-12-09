import { apiRequest, jsonRequest } from './apiClient'

export interface FeishuRuntimeSettings {
  enabled: boolean
  notifyOnReview: boolean
  /** 飞书归还成功后是否私信管理员「谁还了什么」 */
  notifyOnReturn: boolean
  maxListSize: number
  /** 管理员按需待办提醒开关：有待审批/到期/逾期事件才推送 */
  digestEnabled: boolean
  /** 到期前多少天开始提醒（0 = 到期当天） */
  reminderDaysBefore: number
  /** 待办提醒接收人：姓名或 ou_ 开头的 open_id */
  digestRecipients: string[]
  lastCronRuns?: { reminders?: string; digest?: string }
  /** 每天固定时点给管理员推「应还未还」卡（服务内置调度） */
  dueReminder?: { hour: number; enabled: boolean; lastDate: string; lastAt: string }
}

export interface FeishuBoundUser {
  /** 完整 open_id，仅系统管理员可见，用于发送测试卡片 */
  openId: string
  openIdTail: string
  name: string
  username: string
  linkedAt: string
  lastSeenAt: string
}

export interface FeishuLastEvent {
  /** 自服务启动以来收到的事件请求数（含被拒绝的、含地址校验） */
  received: number
  lastAt: string
  lastKind: string
  lastOk: boolean
  lastReason: string
  lastStatus: number
  lastOpenIdTail: string
  lastText: string
  lastIp: string
  /** http | websocket —— 最近这条事件从哪条链路进来 */
  lastTransport?: string
  /** 真正来自用户操作的事件数（不含保存地址时的 url_verification） */
  businessEvents: number
  lastBusinessAt: string
  kinds: string[]
  /** true = 这条记录来自上次服务运行（本次启动后还没收到任何请求） */
  persisted?: boolean
}

export interface FeishuAppMeta {
  /**
   * 飞书「回调配置」当前的投递方式：
   * websocket = 长连接（点击卡片按钮会提示「当前回调服务未在线」）；http/webhook = 推送到开发者服务器
   */
  callbackType: string
  /** 已订阅的回调列表；卡片按钮点击是 card.action.trigger */
  subscribedCallbacks?: string[]
  /** 是否订阅了卡片回传交互 */
  hasCardCallback?: boolean
  onlineVersionId: string
  unauditVersionId: string
  scopeCount: number
  hasMessageScope: boolean
  hasSendScope: boolean
  /**
   * 「获取用户基本信息」是否开通了应用身份。
   * false 时机器人读不到姓名，只能显示「飞书用户xxxxxx」并要求员工回复「我是 张三」。
   */
  hasUserNameScopeTenant?: boolean
}

export interface FeishuStatus {
  /** 服务端是否读到 FEISHU_APP_ID / FEISHU_APP_SECRET */
  configured: boolean
  appId: string
  hasVerificationToken: boolean
  hasEncryptKey: boolean
  /** 需要填到飞书开放平台「事件订阅」的请求地址；长连接模式下无意义 */
  eventsUrl: string
  settings: FeishuRuntimeSettings
  boundUsers: FeishuBoundUser[]
  stats: { total: number; pending: number }
  /** 飞书侧应用配置；读不到时为 null（不影响业务） */
  appMeta?: FeishuAppMeta | null
  /** 飞书是否有推送过事件；received=0 说明请求从未到达本服务 */
  lastEvent?: FeishuLastEvent
  /** 本服务端的长连接状态：内网部署靠它收事件，不依赖公网回调地址 */
  longConnection?: FeishuLongConnection
}

export interface FeishuLongConnection {
  /** 是否开启了 FEISHU_LONG_CONNECTION */
  enabled: boolean
  /** idle / connecting / connected / reconnecting / error / disabled */
  status: string
  startedAt: string
  connectedAt: string
  lastEventAt: string
  lastEventKind: string
  lastError: string
  events: number
  reconnects: number
}

export interface FeishuTestResult {
  connected: boolean
  sent: boolean
  message?: string
  error?: string
}

export const feishuApi = {
  status(): Promise<FeishuStatus> {
    return apiRequest<FeishuStatus>('/api/feishu/status')
  },

  async updateSettings(patch: Partial<FeishuRuntimeSettings>): Promise<FeishuRuntimeSettings> {
    const data = await apiRequest<{ settings: FeishuRuntimeSettings }>(
      '/api/feishu/settings',
      jsonRequest('PATCH', patch),
    )
    return data.settings
  },

  /** openId 留空时只验证应用凭证能否换到 tenant_access_token */
  test(openId = ''): Promise<FeishuTestResult> {
    return apiRequest<FeishuTestResult>('/api/feishu/test', jsonRequest('POST', { openId }))
  },

  /** 手工指定飞书用户姓名，并回填其名下历史借用记录的领用人 */
  renameUser(openId: string, name: string): Promise<{ ok: boolean; name: string }> {
    return apiRequest<{ ok: boolean; name: string }>(
      `/api/feishu/users/${encodeURIComponent(openId)}`,
      jsonRequest('PATCH', { name }),
    )
  },

  unbindUser(openId: string): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(`/api/feishu/users/${encodeURIComponent(openId)}`, {
      method: 'DELETE',
    })
  },
}
