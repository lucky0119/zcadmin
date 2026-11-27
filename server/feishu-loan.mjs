/**
 * 飞书机器人：领用 / 归还业务流。
 *
 * 用户不需要登录后台，直接在飞书里跟机器人对话即可：
 *   发「借」     → 弹出可领用设备列表，点「申请」选择归还日期 → 提交审批申请
 *   发「我的」   → 列出自己借用中的设备，可一键归还
 *   发「借 A-012」→ 直接定位到某台设备
 *
 * 所有校验口径与页面 API（routes.mjs 的 handleLoanRequests / handleAssetTransaction）保持一致，
 * 避免「飞书能借、页面借不了」这类双标问题。
 */
import { randomBytes } from 'node:crypto'
import { readStoredState, mutateState } from './state-store.mjs'
import { isLendableAsset, localDateKey } from './validation.mjs'
import { appendAudit } from './audit.mjs'
import { lookupCpu } from './cpu-score.mjs'
import {
  getFeishuUser,
  replyCard,
  replyText,
  sendCardToOpenId,
} from './feishu.mjs'

const DUE_DAY_OPTIONS = [7, 14, 30]
const DEFAULT_MAX_LIST_SIZE = 8
const DEFAULT_DUE_DAYS = 7
/** 单次展示的设备数量，取后台设置（1-20），默认 8 */
function maxListSize(state) {
  const size = Number(state?.feishuSettings?.maxListSize)
  return Number.isInteger(size) && size >= 1 && size <= 20 ? size : DEFAULT_MAX_LIST_SIZE
}

// ---- 事件解析 ----

/**
 * 飞书事件有两代格式（v1 老版 / v2 新版），字段位置不同。
 * 这里统一抹平成一个内部结构，业务层不再关心版本。
 */
export function normalizeEvent(payload) {
  if (!payload || typeof payload !== 'object') return { kind: 'unknown' }

  if (payload.type === 'url_verification') {
    return { kind: 'challenge', challenge: payload.challenge, eventId: '' }
  }

  const eventType = payload.header?.event_type || payload.event?.type || payload.type || ''
  const eventId = payload.header?.event_id || payload.uuid || payload.event_id || ''

  if (eventType === 'im.message.receive_v1' || eventType === 'message') {
    const message = payload.event?.message
    if (message) {
      return {
        kind: 'message',
        eventId,
        openId: payload.event?.sender?.sender_id?.open_id || '',
        chatId: message.chat_id || '',
        messageId: message.message_id || '',
        messageTime: Number(message.create_time) || 0,
        text: extractText(message.message_type, message.content),
      }
    }
    // v1：字段直接平铺在 event 上
    return {
      kind: 'message',
      eventId,
      openId: payload.event?.open_id || '',
      chatId: payload.event?.open_chat_id || '',
      messageId: payload.event?.open_message_id || '',
      messageTime: Number(payload.event?.create_time) || 0,
      text: typeof payload.event?.text === 'string' ? payload.event.text : '',
    }
  }

  if (eventType === 'card.action.trigger' || eventType === 'card_action') {
    const event = payload.event ?? payload
    return {
      kind: 'card',
      eventId,
      openId: event.operator?.open_id || event.open_id || '',
      chatId: event.context?.open_chat_id || event.open_chat_id || '',
      messageId: event.context?.open_message_id || event.open_message_id || '',
      value: event.action?.value && typeof event.action.value === 'object' ? event.action.value : {},
      formValue:
        event.action?.form_value && typeof event.action.form_value === 'object'
          ? event.action.form_value
          : {},
    }
  }

  return { kind: 'unknown', eventId, eventType }
}

function extractText(messageType, rawContent) {
  if (messageType && messageType !== 'text') return ''
  try {
    const parsed = JSON.parse(rawContent ?? '{}')
    return typeof parsed.text === 'string' ? parsed.text : ''
  } catch {
    return ''
  }
}

/** 飞书会重推未及时响应的事件，用 event_id 做幂等 */
const seenEvents = new Map()
const SEEN_TTL_MS = 10 * 60 * 1000

/**
 * 内存幂等只挡得住「10 分钟内、且没重启过」的重推。
 * 实测飞书会把几小时前的事件**带着原来的 message_id** 再推一次（有时隔 30 分钟到一个小时），
 * 我们照旧用旧 message_id 回复，用户就会莫名收到第二张「可领用设备」。
 * 所以再叠两层：按 message_id 持久化去重（24h）+ 过旧的消息直接忽略。
 */
const HANDLED_TTL_MS = 24 * 60 * 60 * 1000
const MESSAGE_MAX_AGE_MS = 10 * 60 * 1000
const HANDLED_MAX_ENTRIES = 300

function markSeen(eventId) {
  if (!eventId) return false
  const now = Date.now()
  for (const [key, at] of seenEvents) {
    if (now - at > SEEN_TTL_MS) seenEvents.delete(key)
  }
  if (seenEvents.has(eventId)) return true
  seenEvents.set(eventId, now)
  if (seenEvents.size > 500) {
    const oldest = seenEvents.keys().next().value
    if (oldest) seenEvents.delete(oldest)
  }
  return false
}

// ---- 卡片构造 ----

function md(content) {
  return { tag: 'div', text: { tag: 'lark_md', content } }
}

function hr() {
  return { tag: 'hr' }
}

function note(content) {
  return { tag: 'note', elements: [{ tag: 'plain_text', content }] }
}

function actions(buttons) {
  return { tag: 'action', actions: buttons }
}

function button(text, value, type = 'default') {
  return { tag: 'button', text: { tag: 'plain_text', content: text }, type, value }
}

function card({ title, template = 'blue', elements }) {
  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: { template, title: { tag: 'plain_text', content: title } },
    elements,
  }
}

/** 卡片单行文本：压掉换行/连续空格并限长，避免备注把卡片撑爆 */
function shortText(value, max = 60) {
  if (value === undefined || value === null) return ''
  const text = String(value).replace(/\s+/g, ' ').trim()
  if (!text || text === '—' || text === '-' || text === '/') return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function cpuPerformanceText(asset) {
  const model = shortText(asset.cpu, 40)
  if (!model) return "<font color='grey'>未登记</font>"
  const hit = lookupCpu(model)
  if (!hit) return `<font color='grey'>${model}（未收录该型号）</font>`
  const sockets = hit.sockets > 1 ? `（${hit.sockets} 路合计）` : ''
  return `**${hit.score.toLocaleString('en-US')} 分 · ${hit.tier.label}**${sockets}`
}

const CIRCLED_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩']

/**
 * 卡片里的设备信息块：标题（型号 + 灰字名称）+ CPU 性能 +（有才显示）备注。
 * 序号用于口头沟通「第 3 台」；备注为空时不留「—」，否则 8 台连着排会很吵。
 */
function assetLine(asset, index = 0, extraLine = '') {
  const model = shortText(asset.brandModel, 40)
  const notes = shortText(asset.notes, 60)
  const mark = index > 0 ? `${CIRCLED_NUMBERS[index - 1] || `${index}.`} ` : ''
  const head = model
    ? `${mark}**${model}**　<font color='grey'>${asset.name}</font>`
    : `${mark}**${asset.name}**`
  const lines = [head, `CPU 性能：${cpuPerformanceText(asset)}`]
  if (notes) lines.push(`<font color='orange'>备注：${notes}</font>`)
  if (extraLine) lines.push(extraLine)
  return lines.join('\n')
}

/**
 * 一台设备只占 **一个** 模块：左侧信息 + 右侧按钮（div.extra）。
 * 原来「文字块 + 按钮块」是两个模块，8 台就是 16 个模块，手机上长得离谱。
 */
function assetRow(asset, index, buttonText, buttonValue, buttonType = 'primary', extraLine = '') {
  return {
    tag: 'div',
    text: { tag: 'lark_md', content: assetLine(asset, index, extraLine) },
    extra: {
      tag: 'button',
      text: { tag: 'plain_text', content: buttonText },
      type: buttonType,
      value: buttonValue,
    },
  }
}

function helpCard(siteTitle, name) {
  return card({
    title: `${siteTitle} · 资产领用`,
    template: 'blue',
    elements: [
      md(`${name}，直接在这里借还设备，不用登录后台。`),
      md(
        [
          '**「借」** 查看可领用设备',
          '**「借 惠普」** 按型号搜索',
          '**「我的」** 查看并归还',
        ].join('\n'),
      ),
      actions([
        button('查看可领用设备', { action: 'list' }, 'primary'),
        button('我的借用', { action: 'mine' }),
      ]),
    ],
  })
}

/** 通讯录读不到姓名时，先让用户自报一次，避免审批单上出现「飞书用户27d99e」 */
function askNameCard(siteTitle) {
  return card({
    title: `${siteTitle} · 需要先登记姓名`,
    template: 'orange',
    elements: [
      md('飞书没有返回你的姓名（应用缺少通讯录读取权限），不便用随机编号当领用人，麻烦回复一次：'),
      md('**我是 张三**'),
      note('只需登记一次。之后借用、归还、审批通知都会用这个名字；管理员也能在后台直接改。'),
    ],
  })
}

function nameSavedCard(name) {
  return card({
    title: '姓名已登记',
    template: 'green',
    elements: [
      md(`以后借用与归还都会记为 **${name}**。`),
      actions([
        button('查看可领用设备', { action: 'list' }, 'primary'),
        button('我的借用', { action: 'mine' }),
      ]),
    ],
  })
}

function assetListCard(assets, siteTitle, name, extraNote = '') {
  if (assets.length === 0) {
    return card({
      title: '暂无可领用设备',
      template: 'orange',
      elements: [
        md(`${name}，当前没有可领用的设备，可能都在使用中或还没入库。`),
        actions([button('重新加载', { action: 'list' }, 'primary'), button('我的借用', { action: 'mine' })]),
      ],
    })
  }

  const elements = [md(`共 **${assets.length}** 台可领用，按 CPU 性能排序，点右侧「申请」即可：`)]
  assets.forEach((asset, i) => {
    elements.push(assetRow(asset, i + 1, '申请', { action: 'pick', assetId: asset.id }))
  })
  elements.push(hr(), actions([button('我的借用', { action: 'mine' }), button('刷新列表', { action: 'list' })]))
  if (extraNote) elements.push(note(extraNote))
  elements.push(note('没找到想要的？发「借 惠普」按型号搜索。'))
  return card({ title: `${siteTitle} · 可领用设备`, template: 'blue', elements })
}

function confirmCard(asset, name) {
  return card({
    title: '确认领用',
    template: 'turquoise',
    elements: [
      md(assetLine(asset)),
      md(`领用人：**${name}**`),
      actions([
        ...DUE_DAY_OPTIONS.map((days) =>
          button(`${days} 天`, { action: 'submit', assetId: asset.id, days }, days === DEFAULT_DUE_DAYS ? 'primary' : 'default'),
        ),
        button('返回', { action: 'list' }),
      ]),
      note('点日期即提交申请，管理员批准后设备登记到你名下。'),
    ],
  })
}

function submittedCard(request, asset) {
  return card({
    title: '申请已提交',
    template: 'green',
    elements: [
      md(assetLine(asset)),
      md(`领用人：${request.borrower}　应还：**${request.dueDate}**　状态：**待审批**`),
      actions([button('我的借用', { action: 'mine' }, 'primary')]),
      note('审批结果会私信通知你。'),
    ],
  })
}

function myLoansCard(mine, name) {
  if (mine.length === 0) {
    return card({
      title: '我的借用',
      template: 'grey',
      elements: [
        md(`${name}，你当前没有借用中的设备。`),
        actions([button('查看可领用设备', { action: 'list' }, 'primary')]),
      ],
    })
  }
  const elements = [md(`借用中 **${mine.length}** 台：`)]
  mine.forEach((asset, i) => {
    const overdue = asset.dueDate && asset.dueDate < localDateKey()
    const due = `领用 ${asset.loanDate || '—'}　应还 **${asset.dueDate || '未设置'}**${
      overdue ? '　<font color=\'red\'>已逾期</font>' : ''
    }`
    elements.push(
      assetRow(asset, i + 1, '归还', { action: 'confirmReturn', assetId: asset.id }, overdue ? 'danger' : 'primary', due),
    )
  })
  elements.push(hr(), actions([button('查看可领用设备', { action: 'list' })]))
  return card({ title: '我的借用', template: 'blue', elements })
}

function confirmReturnCard(asset, name) {
  return card({
    title: '确认归还',
    template: 'orange',
    elements: [
      md(assetLine(asset)),
      md(`归还人：**${name}**　应还：**${asset.dueDate || '未设置'}**`),
      actions([
        button('确认归还', { action: 'doReturn', assetId: asset.id }, 'primary'),
        button('先不归还', { action: 'mine' }),
      ]),
      note('归还后请把实物交回资产管理处。'),
    ],
  })
}

function errorCard(message, showList = true) {
  return card({
    title: '操作未完成',
    template: 'red',
    elements: [
      md(message),
      ...(showList ? [actions([button('查看可领用设备', { action: 'list' }, 'primary')])] : []),
    ],
  })
}

// ---- 身份 ----

/** 通讯录权限不足时会退化成「飞书用户xxxxxx」这种占位名，不能当成真实姓名永久缓存 */
const FALLBACK_NAME_PATTERN = /^飞书用户[0-9a-z]{6}$/i
const NAME_MAX_LENGTH = 20
/** 「我是 张三」「我叫张三」「姓名：张三」都算登记姓名 */
const NAME_COMMAND_PATTERN = /^(?:我是|我叫|我的名字是|名字是|姓名是|名字|姓名)\s*[:：]?\s*([^\s]{1,20})$/

export function isPlaceholderName(name) {
  const value = String(name ?? '').trim()
  return !value || FALLBACK_NAME_PATTERN.test(value)
}

function placeholderName(openId) {
  return `飞书用户${String(openId || '').slice(-6)}`
}

function normalizeName(input) {
  return String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/@/g, '') // 群聊里 @机器人 会带上 @，去掉
    .trim()
    .slice(0, NAME_MAX_LENGTH)
}

function linkOf(state, openId) {
  const links = state.feishuUserLinks && typeof state.feishuUserLinks === 'object' ? state.feishuUserLinks : {}
  return links[openId] ?? null
}

/**
 * open_id → 领用人档案。三级兜底：已登记的真实姓名 → 飞书通讯录 → 占位名。
 * 返回 unknown=true 表示还不知道真名，调用方应先让用户回复「我是 张三」再办业务，
 * 否则借用记录里会留下「飞书用户27d99e」这种无法核对的领用人。
 */
async function resolveUser(state, openId) {
  const cached = linkOf(state, openId)
  const cachedName = String(cached?.name ?? '').trim()
  if (cachedName && !isPlaceholderName(cachedName)) {
    return { openId, name: cachedName, department: cached.department || '', username: cached.username || '', unknown: false }
  }

  const profile = await getFeishuUser(openId)
  const realName = normalizeName(profile?.name || profile?.enName || '')
  if (realName) {
    const link = await saveUserName(openId, realName, { backfill: true, silent: true })
    return { openId, name: realName, department: link.department || '', username: link.username || '', unknown: false }
  }

  // 通讯录取不到：把历史遗留的占位名清掉（只清一次），name 留空表示「未登记」
  if (!cached || (cached.name && isPlaceholderName(cached.name))) {
    try {
      await mutateState((draft) => {
        if (!draft.feishuUserLinks || typeof draft.feishuUserLinks !== 'object') draft.feishuUserLinks = {}
        draft.feishuUserLinks[openId] = {
          ...(cached || {}),
          name: '',
          linkedAt: cached?.linkedAt || new Date().toISOString(),
          lastSeenAt: new Date().toISOString(),
        }
        return draft.feishuUserLinks[openId]
      })
    } catch (error) {
      console.warn(`登记飞书用户失败（open_id=${openId}）：${error.message}`)
    }
  }
  console.warn(`飞书用户 ${openId} 尚无姓名（通讯录权限不足），已提示其回复「我是 姓名」`)
  return { openId, name: placeholderName(openId), department: '', username: '', unknown: true }
}

/**
 * 登记/修改姓名，并把该 openId 名下的历史借用记录一起改名 ——
 * 否则以前留下的「飞书用户27d99e」会永远挂在台账和审批单上。
 */
export async function saveUserName(openId, rawName, options = {}) {
  const name = normalizeName(rawName)
  if (!name) throw new Error('姓名不能为空')
  if (FALLBACK_NAME_PATTERN.test(name)) throw new Error('请不要使用「飞书用户xxxxxx」这类占位名')

  let link = null
  await mutateState((draft) => {
    if (!draft.feishuUserLinks || typeof draft.feishuUserLinks !== 'object') draft.feishuUserLinks = {}
    const before = draft.feishuUserLinks[openId] ?? {}
    const now = new Date().toISOString()
    link = {
      ...before,
      name,
      linkedAt: before.linkedAt || now,
      lastSeenAt: now,
      renamedAt: now,
      renamedBy: options.by || 'feishu',
    }
    draft.feishuUserLinks[openId] = link

    if (options.backfill !== false) {
      // 只改「当前确实在借」的记录：已归还的记录借用人是空的，写回去会变成假借出
      for (const asset of draft.assets ?? []) {
        if (asset.feishuOpenId !== openId) continue
        if (!String(asset.borrower ?? '').trim()) continue
        asset.borrower = name
      }
      for (const request of draft.loanRequests ?? []) {
        if (request.feishuOpenId !== openId) continue
        if (!String(request.borrower ?? '').trim()) continue
        request.borrower = name
      }
    }
    return link
  })
  return link ?? { name }
}

export async function unbindFeishuUser(openId) {
  await mutateState((draft) => {
    if (draft.feishuUserLinks && typeof draft.feishuUserLinks === 'object') {
      delete draft.feishuUserLinks[openId]
    }
    return null
  })
}

function feishuSession(user) {
  return {
    username: user.username || `feishu:${user.openId}`,
    role: 'feishu',
    displayName: user.name,
  }
}

// ---- 业务动作 ----

function sortByCpu(assets) {
  return [...assets].sort((a, b) => {
    const scoreA = lookupCpu(a.cpu)?.score ?? -1
    const scoreB = lookupCpu(b.cpu)?.score ?? -1
    if (scoreA !== scoreB) return scoreB - scoreA
    return String(a.name ?? '').localeCompare(String(b.name ?? ''), 'zh-CN')
  })
}

function addDays(days) {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return localDateKey(date)
}

function findMine(state, user) {
  return state.assets.filter((asset) => {
    if (asset.returned === true) return false
    if (!asset.borrower || !asset.borrower.trim()) return false
    if (asset.feishuOpenId && asset.feishuOpenId === user.openId) return true
    return asset.borrower.trim() === user.name
  })
}

function listLendable(state) {
  return sortByCpu(state.assets.filter(isLendableAsset))
}

function findAsset(state, assetId) {
  return state.assets.find((asset) => asset.id === assetId)
}

async function submitRequest(user, assetId, days) {
  const dueDate = addDays(Number.isInteger(days) && days > 0 && days <= 90 ? days : DEFAULT_DUE_DAYS)
  const result = await mutateState((draft) => {
    const asset = findAsset(draft, assetId)
    if (!asset) throw new Error('该资产不存在或已被删除')
    if (!isLendableAsset(asset)) throw new Error('该设备刚刚被别人借走或状态已变更，请刷新列表')
    if (draft.loanRequests.some((item) => item.assetId === asset.id && item.status === '待审批')) {
      throw new Error('这台设备已经有一条待审批的申请，请等待管理员处理')
    }
    const record = {
      id: `${Date.now()}-${randomBytes(4).toString('hex')}`,
      assetId: asset.id,
      assetName: asset.name,
      borrower: user.name,
      dueDate,
      requestedBy: user.username || `feishu:${user.openId}`,
      requestedAt: new Date().toISOString(),
      status: '待审批',
      reviewedAt: '',
      // 页面申请没有这两个字段，等价于 source='page'
      source: 'feishu',
      feishuOpenId: user.openId,
    }
    draft.loanRequests.unshift(record)
    appendAudit(draft, feishuSession(user), '飞书提交领用申请', '领用申请', asset.name, `${asset.id} → ${dueDate}`)
    return { record, asset }
  })
  return result
}

async function doReturn(user, assetId) {
  return mutateState((draft) => {
    const index = draft.assets.findIndex((asset) => asset.id === assetId)
    if (index < 0) throw new Error('该资产不存在或已被删除')
    const current = draft.assets[index]
    if (!current.borrower || !current.borrower.trim() || current.returned === true) {
      throw new Error('你当前没有这台设备的借用记录，可能已经归还')
    }
    const isMine =
      (current.feishuOpenId && current.feishuOpenId === user.openId) ||
      current.borrower.trim() === user.name
    if (!isMine) {
      throw new Error(`这台设备登记在「${current.borrower}」名下，你无法代为归还`)
    }
    const returned = {
      ...current,
      borrower: '',
      loanDate: '',
      dueDate: '',
      returned: true,
      // 状态跟着回到在库，否则台账上会留下「借出但没有领用人」的记录
      status: current.status === '借出' ? '在库' : current.status,
      feishuOpenId: current.feishuOpenId === undefined ? undefined : '',
    }
    draft.assets[index] = returned
    draft.loanLogs.unshift({
      id: `${Date.now()}-${randomBytes(4).toString('hex')}`,
      action: '归还',
      assetId: returned.id,
      assetName: returned.name,
      borrower: current.borrower,
      operator: user.name,
      eventAt: new Date().toISOString(),
      dueDate: '',
    })
    appendAudit(draft, feishuSession(user), '飞书归还资产', '资产', returned.name, returned.id)
    return { asset: returned, borrower: current.borrower }
  })
}

// ---- 事件分发 ----

const HELP_WORDS = ['帮助', '指令', 'help', '?', '？', '菜单', '功能', '说明']
const MINE_WORDS = ['我的', '我的借用', '我借的', '归还', '还', '记录', '借了什么', '我的设备']
const LIST_WORDS = ['借', '借用', '领用', '申请', '领', '设备', '可用', '可领用', '列表', '借用设备']

function classifyText(text) {
  const raw = String(text ?? '').trim()
  const cleaned = raw.toLowerCase()
  if (!cleaned) return { action: 'list' }
  // 「我是 张三」优先于其它指令：单纯一个「借」也可能被误判，这里先认名字
  const named = raw.match(NAME_COMMAND_PATTERN)
  if (named) {
    const name = normalizeName(named[1])
    // 「借 xx」之类不会被上面的正则命中（前缀不是这些词），这里再挡一次误伤
    if (name && !FALLBACK_NAME_PATTERN.test(name)) return { action: 'setName', name }
  }
  if (HELP_WORDS.some((word) => cleaned === word.toLowerCase())) return { action: 'help' }
  if (MINE_WORDS.some((word) => cleaned === word || cleaned.startsWith(`${word} `))) {
    return { action: 'mine' }
  }
  const target = cleaned.match(/^(?:借|借用|领用|申请|领)\s*(.+)$/)
  if (target) {
    const keyword = target[1].trim()
    if (keyword && !LIST_WORDS.includes(keyword)) return { action: 'search', keyword }
  }
  return { action: 'list' }
}

async function handleMessage(evt) {
  const current = await readStoredState()
  const state = current.state
  const siteTitle = state.sitePreferences?.siteTitle || '资产管理系统'
  const intent = classifyText(evt.text || '')
  let nextCard

  // 1) 登记姓名：最高优先级，且不需要先解析用户（否则会白跑一次通讯录）
  if (intent.action === 'setName') {
    try {
      await saveUserName(evt.openId, intent.name, { by: 'feishu' })
      nextCard = nameSavedCard(intent.name)
    } catch (error) {
      nextCard = errorCard(`姓名没记下来：${error.message}`)
    }
    if (evt.messageId) await replyCard(evt.messageId, nextCard)
    else await sendCardToOpenId(evt.openId, nextCard)
    return {}
  }

  const user = await resolveUser(state, evt.openId)

  // 2) 还不知道真名：先要名字，避免审批单上出现「飞书用户27d99e」
  if (user.unknown) {
    nextCard = askNameCard(siteTitle)
    if (evt.messageId) await replyCard(evt.messageId, nextCard)
    else await sendCardToOpenId(evt.openId, nextCard)
    return {}
  }

  if (intent.action === 'help') {
    nextCard = helpCard(siteTitle, user.name)
  } else if (intent.action === 'mine') {
    nextCard = myLoansCard(findMine(state, user), user.name)
  } else if (intent.action === 'search') {
    const keyword = intent.keyword.toLowerCase()
    const limit = maxListSize(state)
    const matched = listLendable(state).filter(
      (asset) =>
        String(asset.id).toLowerCase() === keyword ||
        String(asset.id).toLowerCase().includes(keyword) ||
        String(asset.name).toLowerCase().includes(keyword),
    )
    if (matched.length === 1) nextCard = confirmCard(matched[0], user.name)
    else if (matched.length > 1) nextCard = assetListCard(matched.slice(0, limit), siteTitle, user.name)
    else nextCard = errorCard(`没有找到可领用且匹配「${intent.keyword}」的设备。可以发「借」查看全部可领用设备。`)
  } else {
    const lendable = listLendable(state)
    const limit = maxListSize(state)
    nextCard = assetListCard(
      lendable.slice(0, limit),
      siteTitle,
      user.name,
      lendable.length > limit ? `共 ${lendable.length} 台可领用，这里只显示 CPU 性能最高的 ${limit} 台。` : '',
    )
  }

  if (evt.messageId) await replyCard(evt.messageId, nextCard)
  else await sendCardToOpenId(evt.openId, nextCard)
  return {}
}

async function handleCardAction(evt) {
  const action = typeof evt.value?.action === 'string' ? evt.value.action : ''
  const assetId = typeof evt.value?.assetId === 'string' ? evt.value.assetId : ''
  const current = await readStoredState()
  const state = current.state
  const siteTitle = state.sitePreferences?.siteTitle || '资产管理系统'
  const user = await resolveUser(state, evt.openId)

  // 还不知道真名时先要名字，否则借用记录里会留下「飞书用户27d99e」
  if (user.unknown) {
    return {
      toast: { type: 'info', content: '请先回复「我是 你的姓名」登记姓名' },
      card: { type: 'raw', data: askNameCard(siteTitle) },
    }
  }

  if (action === 'help') return { card: { type: 'raw', data: helpCard(siteTitle, user.name) } }

  if (action === 'list') {
    const lendable = listLendable(state)
    const limit = maxListSize(state)
    return {
      toast: { type: 'info', content: '已刷新可领用设备' },
      card: {
        type: 'raw',
        data: assetListCard(
          lendable.slice(0, limit),
          siteTitle,
          user.name,
          lendable.length > limit ? `共 ${lendable.length} 台可领用，这里只显示 CPU 性能最高的 ${limit} 台。` : '',
        ),
      },
    }
  }

  if (action === 'mine') {
    return { card: { type: 'raw', data: myLoansCard(findMine(state, user), user.name) } }
  }

  if (action === 'pick') {
    const asset = findAsset(state, assetId)
    if (!asset || !isLendableAsset(asset)) {
      return {
        toast: { type: 'error', content: '该设备已不可领用' },
        card: { type: 'raw', data: errorCard('这台设备刚刚被借走或状态已变更，请刷新后重试。') },
      }
    }
    return { card: { type: 'raw', data: confirmCard(asset, user.name) } }
  }

  if (action === 'submit') {
    try {
      const { record, asset } = await submitRequest(user, assetId, Number(evt.value?.days))
      return {
        toast: { type: 'success', content: '申请已提交，等待管理员审批' },
        card: { type: 'raw', data: submittedCard(record, asset) },
      }
    } catch (error) {
      return {
        toast: { type: 'error', content: error.message },
        card: { type: 'raw', data: errorCard(`申请未提交：${error.message}`) },
      }
    }
  }

  if (action === 'confirmReturn') {
    const asset = findMine(state, user).find((item) => item.id === assetId)
    if (!asset) {
      return {
        toast: { type: 'error', content: '没有找到这条借用记录' },
        card: { type: 'raw', data: errorCard('你当前没有这台设备的借用记录，可能已经归还。') },
      }
    }
    return { card: { type: 'raw', data: confirmReturnCard(asset, user.name) } }
  }

  if (action === 'doReturn') {
    try {
      const { asset, borrower } = await doReturn(user, assetId)
      return {
        toast: { type: 'success', content: '已归还' },
        card: {
          type: 'raw',
          data: card({
            title: '归还成功',
            template: 'green',
            elements: [
              md(assetLine(asset)),
              md(`归还人：${borrower}`),
              hr(),
              actions([button('查看可领用设备', { action: 'list' }, 'primary')]),
              note('请把实物交回资产管理处完成核销。'),
            ],
          }),
        },
      }
    } catch (error) {
      return {
        toast: { type: 'error', content: error.message },
        card: { type: 'raw', data: errorCard(`归还未完成：${error.message}`, false) },
      }
    }
  }

  return { toast: { type: 'warning', content: '未识别的操作' } }
}

/** 清掉过期 / 超量的已处理记录，避免 feishuSettings 越写越大 */
function pruneHandled(map) {
  const now = Date.now()
  const out = {}
  for (const [key, at] of Object.entries(map ?? {})) {
    if (typeof at === 'number' && now - at < HANDLED_TTL_MS) out[key] = at
  }
  const keys = Object.keys(out)
  if (keys.length > HANDLED_MAX_ENTRIES) {
    keys.sort((a, b) => out[a] - out[b])
    for (const key of keys.slice(0, keys.length - HANDLED_MAX_ENTRIES)) delete out[key]
  }
  return out
}

/** 记下这条消息已经回过卡片，重推时不再重复发 */
async function markMessageHandled(messageId) {
  if (!messageId) return
  try {
    await mutateState((draft) => {
      if (!draft.feishuSettings || typeof draft.feishuSettings !== 'object') draft.feishuSettings = {}
      const handled = pruneHandled(draft.feishuSettings.handledMessages)
      handled[messageId] = Date.now()
      draft.feishuSettings.handledMessages = handled
      return handled
    })
  } catch (error) {
    console.warn(`记录已处理消息失败（message_id=${messageId}）：${error.message}`)
  }
}

/**
 * 事件总入口。返回 `{ status, body }`，由 routes.mjs 直接写回 HTTP 响应。
 * 飞书要求 3 秒内响应，这里不做重活（都是本地 MySQL 读写）。
 */
export async function handleFeishuEvent(payload) {
  const evt = normalizeEvent(payload)

  if (evt.kind === 'challenge') {
    return { status: 200, body: { challenge: evt.challenge } }
  }
  if (evt.kind === 'unknown') {
    return { status: 200, body: {} }
  }
  if (markSeen(evt.eventId)) {
    return { status: 200, body: {} }
  }
  if (!evt.openId) {
    return { status: 200, body: {} }
  }

  const current = await readStoredState()
  const settings = current.state.feishuSettings ?? {}
  if (settings.enabled === false) {
    const hint = '飞书领用功能已在后台关闭，请联系资产管理员开启。'
    if (evt.kind === 'message' && evt.messageId) await replyText(evt.messageId, hint).catch(() => {})
    return { status: 200, body: evt.kind === 'card' ? { toast: { type: 'error', content: hint } } : {} }
  }

  // 同一个 message_id 只回一次卡；几分钟前的老消息被重推时直接吞掉
  if (evt.kind === 'message' && evt.messageId) {
    const handled = pruneHandled(settings.handledMessages)
    if (handled[evt.messageId]) {
      console.log(`[feishu] 跳过重复推送的消息 message_id=${evt.messageId}`)
      return { status: 200, body: {} }
    }
    if (evt.messageTime && Date.now() - evt.messageTime > MESSAGE_MAX_AGE_MS) {
      const minutes = Math.round((Date.now() - evt.messageTime) / 60000)
      console.log(`[feishu] 跳过过期消息（${minutes} 分钟前发送）message_id=${evt.messageId}`)
      await markMessageHandled(evt.messageId)
      return { status: 200, body: {} }
    }
  }

  try {
    if (evt.kind === 'message') {
      const body = await handleMessage(evt)
      await markMessageHandled(evt.messageId)
      return { status: 200, body }
    }
    const body = await handleCardAction(evt)
    return { status: 200, body }
  } catch (error) {
    console.error('飞书事件处理失败:', error)
    const hint = `处理失败：${error.message}`
    if (evt.kind === 'message' && evt.messageId) {
      await markMessageHandled(evt.messageId)
      await replyText(evt.messageId, hint).catch(() => {})
      return { status: 200, body: {} }
    }
    return { status: 200, body: { toast: { type: 'error', content: hint } } }
  }
}

/**
 * 审批结果回推给飞书申请人（页面审批后调用）。
 * 失败只记日志，不影响审批本身。
 */
export async function notifyLoanRequestReviewed(record, action) {
  if (!record?.feishuOpenId) return false
  const current = await readStoredState()
  if (current.state.feishuSettings?.notifyOnReview === false) return false

  const approved = action === 'approve'
  const body = card({
    title: approved ? '领用申请已批准' : '领用申请被拒绝',
    template: approved ? 'green' : 'red',
    elements: [
      md(
        [
          `资产：**${record.assetName}**`,
          `领用人：${record.borrower}　应还：**${record.dueDate}**`,
          `审批结果：**${approved ? '已批准' : '已拒绝'}**`,
        ].join('\n'),
      ),
      actions([button(approved ? '查看我的借用' : '重新查看设备', { action: approved ? 'mine' : 'list' }, 'primary')]),
      note(approved ? '设备已登记到你名下，请到资产管理处领取。' : '如有疑问请联系资产管理员。'),
    ],
  })
  try {
    await sendCardToOpenId(record.feishuOpenId, body)
    return true
  } catch (error) {
    console.warn(`飞书审批结果通知发送失败（open_id=${record.feishuOpenId}）：${error.message}`)
    return false
  }
}

/** 立即给某个 open_id 推一张「通道正常」的测试卡片 */
export async function sendFeishuTestCard(openId) {
  await sendCardToOpenId(
    openId,
    card({
      title: '飞书领用通道测试',
      template: 'turquoise',
      elements: [
        md('这条消息说明资产系统可以正常给你发飞书卡片了。'),
        hr(),
        md('现在可以在对话里发「借」查看可领用设备，发「我的」查看自己的借用。'),
        actions([button('查看可领用设备', { action: 'list' }, 'primary')]),
      ],
    }),
  )
  return true
}
