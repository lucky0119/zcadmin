/**
 * 飞书机器人：领用 / 归还业务流。
 *
 * 用户不需要登录后台，直接在飞书里跟机器人对话即可：
 *   发「借」     → 弹出可领用设备列表，点「申请」选择归还日期 → 提交审批申请
 *   发「我的」   → 列出自己借用中的设备，可一键归还
 *   发「借 惠普」→ 按型号模糊搜索：匹配品牌型号、名称、资产编号，也支持中间夹字的子序列
 *   发「红米」    → 不带「借」也当搜索词试一次，命中直接出结果
 *
 * 所有校验口径与页面 API（routes.mjs 的 handleLoanRequests / handleAssetTransaction）保持一致，
 * 避免「飞书能借、页面借不了」这类双标问题。
 */
import { randomBytes } from 'node:crypto'
import {
  claimFeishuEvent,
  completeFeishuEvent,
  readStoredState,
  mutateState,
  releaseFeishuEvent,
} from './state-store.mjs'
import { isLendableAsset, localDateKey } from './validation.mjs'
import { appendAudit } from './audit.mjs'
import { lookupCpu } from './cpu-score.mjs'
import { config } from './config.mjs'
import {
  getFeishuUser,
  getTenantToken,
  replyCard,
  replyText,
  sendCardToOpenId,
} from './feishu.mjs'

const DUE_DAY_OPTIONS = [1, 7, 30]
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

  // 两种投递形态：
  // 1) HTTP 回调：{ schema, header: { event_type, event_id }, event: { ... } }
  // 2) 长连接：飞书 SDK 的 EventDispatcher 会把 header 与 event **拍平成一层**，
  //    事件体字段（sender / message / operator / action）与 header 字段同级，并注入 event_type。
  //    早期只兼容形态 1，导致长连接收到的消息取不到 open_id，被业务层当「无发送者」静默丢弃。
  const isFlat = !payload.header && !payload.event && typeof payload.event_type === 'string'
  const header = isFlat
    ? { event_type: payload.event_type, event_id: payload.event_id }
    : (payload.header ?? {})
  const body = isFlat ? payload : (payload.event ?? {})

  const eventType = header.event_type || payload.event?.type || payload.type || ''
  const eventId = header.event_id || payload.uuid || payload.event_id || ''

  if (eventType === 'im.message.receive_v1' || eventType === 'message') {
    const message = body.message
    if (message) {
      return {
        kind: 'message',
        eventId,
        openId: body.sender?.sender_id?.open_id || '',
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
      openId: body.open_id || '',
      chatId: body.open_chat_id || '',
      messageId: body.open_message_id || '',
      messageTime: Number(body.create_time) || 0,
      text: typeof body.text === 'string' ? body.text : '',
    }
  }

  if (eventType === 'card.action.trigger' || eventType === 'card_action') {
    const event = body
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

/**
 * 飞书会重推事件；幂等键由持久化存储以 24 小时租约管理，
 * message_id 优先于 event_id，以兼容重推时 event_id 变化的情况。
 */
const MESSAGE_MAX_AGE_MS = 10 * 60 * 1000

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

/**
 * 卡片按钮。传 url 时生成跳转按钮（不回传事件），否则回传 value 给 card.action.trigger。
 */
function button(text, value, type = 'default', url = '') {
  const item = { tag: 'button', text: { tag: 'plain_text', content: text }, type }
  if (url) item.multi_url = { url, type: 'url' }
  else item.value = value
  return item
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

/** 「查 编号 / 查 型号」的单台详情卡：一台设备一屏看全，按当前状态给唯一主按钮 */
function assetDetailCard(asset, userName = '') {
  const model = shortText(asset.brandModel, 50)
  const values = [
    `**${model || asset.name}**`,
    `<font color='grey'>${model ? asset.name : '未登记名称'}</font>`,
    `资产编号：**${asset.id}**`,
    `分类：${shortText(asset.category) || '—'}　状态：**${shortText(asset.status) || '—'}**`,
    `CPU 性能：${cpuPerformanceText(asset)}`,
    `领用人：${shortText(asset.borrower) || '<font color="grey">无</font>'}`,
    `借出日期：${shortText(asset.loanDate) || '—'}　应还日期：${shortText(asset.dueDate) || '—'}`,
    `采购日期：${shortText(asset.purchaseDate) || '—'}　金额：${asset.price === undefined || asset.price === '' ? '—' : `¥${asset.price}`}`,
    `位置：${shortText(asset.location) || '—'}　管理员：${shortText(asset.owner) || '—'}`,
  ]
  const notes = shortText(asset.notes, 100)
  if (notes) values.push(`<font color='orange'>备注：${notes}</font>`)

  const lendable = isLendableAsset(asset)
  const mine =
    !lendable &&
    Boolean(asset.borrower) &&
    asset.returned !== true &&
    asset.borrower === userName
  const primary = lendable
    ? button('申请这台', { action: 'pick', assetId: asset.id }, 'primary')
    : mine
      ? button('确认归还', { action: 'confirmReturn', assetId: asset.id }, 'primary')
      : button('查看可领用设备', { action: 'list' }, 'primary')

  return card({
    title: `资产详情 · ${asset.id}`,
    template: lendable ? 'blue' : 'grey',
    elements: [
      md(values.join('\n')),
      hr(),
      actions([primary, button('返回可领用列表', { action: 'list' })]),
      note(lendable ? '这台设备当前可领用，点击申请后等待管理员审批。' : '如需借用其它设备，可点「返回可领用列表」。'),
    ],
  })
}

/** 详情查询：编号完全一致优先，其次走与普通搜索相同的打分规则 */
function detailCardFor(state, keyword, userName = '') {
  const needle = normalizeSearchText(keyword)
  const exact = state.assets.find((asset) => normalizeSearchText(asset.id) === needle)
  const matched = exact ? [exact] : matchAssetsByKeyword(listSearchable(state), keyword)
  if (!matched.length) {
    return errorCard(`没有找到「${keyword}」对应的设备。可以发「借」查看全部可领用设备。`)
  }
  if (matched.length > 1) {
    return searchResultCard(matched, keyword, '资产查询', '', maxListSize(state))
  }
  return assetDetailCard(matched[0], userName)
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
          '**「借 惠普」** 按型号搜索（模糊匹配）',
          '**「查 A-012」** 查看单台设备详情',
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

/** 一行灰字：同类设备里还有几台借出/维修中，免得用户以为库里只有这几台 */
function unavailableHint(assets) {
  if (!assets.length) return ''
  const models = assets
    .slice(0, 3)
    .map((asset) => shortText(asset.brandModel, 24) || shortText(asset.name, 24))
    .join('、')
  const more = assets.length > 3 ? ' 等' : ''
  return `另有 ${assets.length} 台相关设备暂不可领用：${models}${more}（借出或维修中）`
}

/** 按型号/名称搜出来的可领用设备：标题带上关键词，方便确认自己搜对了 */
function searchResultCard(assets, keyword, siteTitle, name, limit, unavailable = []) {
  const shown = assets.slice(0, limit)
  const title = shortText(keyword, 20)
  const summary =
    assets.length > shown.length
      ? `「**${title}**」找到 **${assets.length}** 台可领用，这里显示 CPU 性能最高的 ${shown.length} 台：`
      : `「**${title}**」找到 **${assets.length}** 台可领用，点右侧「申请」即可：`
  const elements = [md(summary)]
  shown.forEach((asset, i) => {
    elements.push(assetRow(asset, i + 1, '申请', { action: 'pick', assetId: asset.id }))
  })
  elements.push(hr(), actions([button('我的借用', { action: 'mine' }), button('全部设备', { action: 'list' })]))
  const hint = unavailableHint(unavailable)
  if (hint) elements.push(note(hint))
  elements.push(note('换型号直接发「借 联想」；型号、名称、资产编号都能搜，模糊匹配即可。'))
  return card({ title: `${siteTitle} · 搜索「${title}」`, template: 'blue', elements })
}

/** 搜到了但当前不可领用：告诉用户库里有这台，省得以为搜错了 */
function searchNoLendableCard(assets, keyword, siteTitle, name) {
  const title = shortText(keyword, 20)
  const lines = assets.slice(0, 6).map((asset) => {
    const model = shortText(asset.brandModel, 30) || shortText(asset.name, 30) || asset.id
    const status = shortText(asset.condition, 10) || shortText(asset.status, 10) || '不可领用'
    // 不显示借用人：谁借的都和求助的人无关，暴露姓名没必要
    return `• **${model}**　<font color='grey'>${status}</font>`
  })
  if (assets.length > lines.length) lines.push(`<font color='grey'>…另有 ${assets.length - lines.length} 台</font>`)
  return card({
    title: `${siteTitle} · 「${title}」暂无可领用`,
    template: 'orange',
    elements: [
      md(`${name}，找到 **${assets.length}** 台相关设备，但当前都不能领用：`),
      md(lines.join('\n')),
      actions([button('查看其他设备', { action: 'list' }, 'primary'), button('我的借用', { action: 'mine' })]),
      note('借出或维修中的设备归还后会重新出现在可领用列表里。'),
    ],
  })
}

function confirmCard(asset, name, unavailable = []) {
  const elements = [
    md(assetLine(asset)),
    md(`领用人：**${name}**`),
    actions([
      ...DUE_DAY_OPTIONS.map((days) =>
        button(`${days} 天`, { action: 'submit', assetId: asset.id, days }, days === DEFAULT_DUE_DAYS ? 'primary' : 'default'),
      ),
      button('返回', { action: 'list' }),
    ]),
    note('点日期即提交申请，管理员批准后设备登记到你名下。'),
  ]
  const hint = unavailableHint(unavailable)
  if (hint) elements.push(note(hint))
  return card({ title: '确认领用', template: 'turquoise', elements })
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
          ...cached,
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

/** 搜索兜底范围：只排除办公家具，用来告诉用户「库里有这台，只是当前借不了」 */
function listSearchable(state) {
  return state.assets.filter(
    (asset) => (asset.assetClass ?? (asset.category === '办公家具' ? 'general' : 'hardware')) !== 'general',
  )
}

/** 归一化搜索词：小写 + 去掉空白与常见分隔符，「惠普 G10」「惠普-G10」都能对上 */
function normalizeSearchText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\s\-_/\\·、，,。.]+/g, '')
}

/**
 * 去掉「借惠普笔记本」这类尾巴，只留品牌型号主体。
 * 剥完不足两个字就用原词——否则「借电脑」会被剥成空字符串，反而什么都搜不到。
 */
function stripSearchSuffix(keyword) {
  const normalized = normalizeSearchText(keyword)
  const stripped = normalized.replace(/(笔记本电脑|笔记本|台式电脑|台式机|电脑|设备)$/, '')
  return stripped.length >= 2 ? stripped : normalized
}

/**
 * 子序列兜底：「惠普g10」能找到「惠普645g10」（中间夹了 645）。
 * 不做编辑距离，避免把八竿子打不着的型号也捞进来。
 */
function isSubsequence(needle, haystack) {
  if (!needle || needle.length < 2) return false
  let cursor = 0
  for (const char of haystack) {
    if (char === needle[cursor]) cursor += 1
    if (cursor === needle.length) return true
  }
  return false
}

/**
 * 按关键词给设备打分：型号命中 > 名称/编号命中 > CPU·备注命中 > 子序列兜底。
 * 同分保持传入顺序（可领用列表已按 CPU 性能降序）。
 */
function matchAssetsByKeyword(assets, keyword) {
  const needle = stripSearchSuffix(keyword)
  if (!needle) return []
  const scored = []
  for (const asset of assets) {
    const brand = normalizeSearchText(asset.brandModel)
    const name = normalizeSearchText(asset.name)
    const id = normalizeSearchText(asset.id)
    const extra = [asset.cpu, asset.notes].map(normalizeSearchText).join('|')
    let score = 0
    if (brand.includes(needle)) score = 5
    else if (name.includes(needle)) score = 4
    else if (id.includes(needle)) score = 4
    else if (extra.includes(needle)) score = 2
    else if (isSubsequence(needle, brand)) score = 1
    else if (isSubsequence(needle, name)) score = 1
    if (score > 0) scored.push({ asset, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.map((item) => item.asset)
}

/**
 * 搜索结果的三种去向：唯一命中直接进确认页；多台给列表；可领用没有则告知库里有但借不了。
 * 返回 null 表示彻底没匹配到，由调用方决定回什么。
 */
function searchCardFor(state, keyword, siteTitle, userName) {
  const limit = maxListSize(state)
  const lendable = matchAssetsByKeyword(listLendable(state), keyword)
  const allMatched = matchAssetsByKeyword(listSearchable(state), keyword)
  const lendableIds = new Set(lendable.map((asset) => asset.id))
  const unavailable = allMatched.filter((asset) => !lendableIds.has(asset.id))
  if (lendable.length === 1) return confirmCard(lendable[0], userName, unavailable)
  if (lendable.length > 1) return searchResultCard(lendable, keyword, siteTitle, userName, limit, unavailable)
  if (unavailable.length) return searchNoLendableCard(unavailable, keyword, siteTitle, userName)
  return null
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
      // 审批表格展示用快照：资产后续变更不影响历史申请记录
      serialNumber: typeof asset.serialNumber === 'string' ? asset.serialNumber : '',
      brandModel: typeof asset.brandModel === 'string' && asset.brandModel.trim()
        ? asset.brandModel.trim()
        : [asset.brand, asset.model].filter((item) => typeof item === 'string' && item.trim()).join(' '),
      cpu: typeof asset.cpu === 'string' ? asset.cpu : '',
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
  // 「查 A-001」「查联想」查单台详情；「查我的」等同「我的」，避免把指令当关键词
  const detailTarget = cleaned.match(/^(查一下|查询|详情|资产|查看|查|info|detail)\s*(.+)$/)
  if (detailTarget) {
    const keyword = detailTarget[2].trim()
    if (LIST_WORDS.includes(keyword)) return { action: 'list' }
    if (MINE_WORDS.includes(keyword)) return { action: 'mine' }
    if (keyword) return { action: 'detail', keyword }
  }
  const target = cleaned.match(/^(?:借|借用|领用|申请|领)\s*(.+)$/)
  if (target) {
    const keyword = target[1].trim()
    if (keyword && !LIST_WORDS.includes(keyword)) return { action: 'search', keyword }
  }
  // 兜底：直接发「红米」「惠普」也当搜索词试一次，命中就出结果，没命中调用方回完整列表
  return { action: 'text', text: cleaned }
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
  } else if (intent.action === 'detail') {
    nextCard = detailCardFor(state, intent.keyword, user.name)
  } else if (intent.action === 'search') {
    nextCard =
      searchCardFor(state, intent.keyword, siteTitle, user.name) ??
      errorCard(
        `没有找到匹配「${intent.keyword}」的设备。可以发「借」查看全部可领用设备，或换成品牌名试试（如「借 惠普」）。`,
      )
  } else if (intent.action === 'text' && intent.text.length >= 2) {
    // 直接发「红米」「惠普」这样的一串文字，先当搜索词试一次
    const guessed = searchCardFor(state, intent.text, siteTitle, user.name)
    if (guessed) {
      nextCard = guessed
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
      // 新审批事件即时提醒管理员，不等下一轮定时轮询；同一批事项由指纹保证不重复推送
      try {
        await runDailyDigest()
      } catch (error) {
        console.error('[feishu] 新申请待办推送失败：', error.message)
      }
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
      // 归还成功后通知管理员「谁还了什么」；通知失败不影响归还结果
      try {
        await notifyAdminAssetReturned({ asset, borrower, operatorOpenId: user.openId })
      } catch (error) {
        console.error('[feishu] 归还通知管理员失败：', error.message)
      }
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

/** 兼容部署升级前保存在 feishuSettings 中的已处理消息记录 */
function pruneHandled(map) {
  const now = Date.now()
  const out = {}
  for (const [key, at] of Object.entries(map ?? {})) {
    if (typeof at === 'number' && now - at < 24 * 60 * 60 * 1000) out[key] = at
  }
  return out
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
  if (!evt.openId) {
    // 以前这里静默返回 200，日志里看不出「事件结构没解析出来」，排查时极难发现
    console.warn(`[feishu] 事件缺少 open_id，已忽略 kind=${evt.kind} eventType=${evt.eventType || '-'}`)
    return { status: 200, body: {} }
  }

  const current = await readStoredState()
  const settings = current.state.feishuSettings ?? {}
  if (evt.kind === 'message' && evt.messageId) {
    const handled = pruneHandled(settings.handledMessages)
    if (handled[evt.messageId]) {
      console.log(`[feishu] 跳过升级前重复消息 message_id=${evt.messageId}`)
      return { status: 200, body: {} }
    }
  }
  const eventKey =
    evt.kind === 'message' && evt.messageId
      ? `message:${evt.messageId}`
      : evt.eventId
        ? `event:${evt.eventId}`
        : ''
  const ownerToken = eventKey ? await claimFeishuEvent(eventKey) : ''
  if (eventKey && !ownerToken) {
    console.log(`[feishu] 跳过重复推送 key=${eventKey}`)
    return { status: 200, body: {} }
  }

  try {
    if (settings.enabled === false) {
      const hint = '飞书领用功能已在后台关闭，请联系资产管理员开启。'
      if (evt.kind === 'message' && evt.messageId) {
        await replyText(evt.messageId, hint).catch(() => {})
      }
      if (ownerToken) await completeFeishuEvent(eventKey, ownerToken)
      return {
        status: 200,
        body: evt.kind === 'card' ? { toast: { type: 'error', content: hint } } : {},
      }
    }

    // 同一个 message_id 只回一次卡；几分钟前的老消息被重推时直接吞掉
    if (evt.kind === 'message' && evt.messageId) {
      if (evt.messageTime && Date.now() - evt.messageTime > MESSAGE_MAX_AGE_MS) {
        const minutes = Math.round((Date.now() - evt.messageTime) / 60000)
        console.log(`[feishu] 跳过过期消息（${minutes} 分钟前发送）message_id=${evt.messageId}`)
        if (ownerToken) await completeFeishuEvent(eventKey, ownerToken)
        return { status: 200, body: {} }
      }
    }

    if (evt.kind === 'message') {
      const body = await handleMessage(evt)
      if (ownerToken) await completeFeishuEvent(eventKey, ownerToken)
      return { status: 200, body }
    }
    const body = await handleCardAction(evt)
    if (ownerToken) await completeFeishuEvent(eventKey, ownerToken)
    return { status: 200, body }
  } catch (error) {
    console.error('飞书事件处理失败:', error)
    const hint = `处理失败：${error.message}`
    if (evt.kind === 'message' && evt.messageId) {
      await replyText(evt.messageId, hint).catch(() => {})
      if (ownerToken) await completeFeishuEvent(eventKey, ownerToken)
      return { status: 200, body: {} }
    }
    if (ownerToken) await releaseFeishuEvent(eventKey, ownerToken)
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

/** 本地时间（Asia/Shanghai）格式化，用于通知卡片展示 */
function formatDateTime(date = new Date()) {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const get = (type) => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
}

/**
 * 飞书归还成功后通知管理员：谁把哪台设备还回来了。
 *
 * 接收人复用待办提醒的 digestRecipients（姓名或 ou_ 开头的 open_id），
 * 与 runDailyDigest 同源，管理员在设置页维护一次即两处生效。
 * 归还人自己若也在接收人名单里则跳过，避免「自己通知自己」。
 */
export async function notifyAdminAssetReturned({ asset, borrower, operatorOpenId }) {
  const current = await readStoredState()
  const state = current.state
  if (state.feishuSettings?.notifyOnReturn === false) {
    return { sent: 0, skipped: true, reason: '归还通知已关闭' }
  }
  const { resolved, missing } = await resolveRecipients(state)
  const recipients = resolved.filter((item) => item.openId !== operatorOpenId)
  if (!recipients.length) {
    return { sent: 0, skipped: true, reason: '没有可解析的管理员接收人', missing }
  }
  const body = card({
    title: '资产归还提醒',
    template: 'orange',
    elements: [
      md(
        [
          `归还人：**${borrower}**`,
          `资产：**${asset.name}**`,
          `编号：${asset.id}`,
          `归还时间：${formatDateTime()}`,
        ].join('\n'),
      ),
      hr(),
      note('设备已释放为在库，请核对实物并完成核销。'),
    ],
  })
  const errors = []
  let sent = 0
  for (const { openId } of recipients) {
    try {
      await sendCardToOpenId(openId, body)
      sent += 1
    } catch (error) {
      errors.push(`open_id …${openId.slice(-6)}：${error.message}`)
    }
  }
  return { sent, recipients: recipients.map((item) => item.name), missing, errors }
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

// ---- 定时提醒 / 按需待办 ----

function parseDateKey(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''))
  if (!match) return null
  const ts = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(ts) ? null : ts
}

/** 应还日期距今天数：负数=已逾期，0=今天到期 */
function daysUntil(dateKey, todayKey = localDateKey()) {
  const due = parseDateKey(dateKey)
  const today = parseDateKey(todayKey)
  if (due === null || today === null) return null
  return Math.round((due - today) / 86400000)
}

function reminderDaysBefore(state) {
  const value = Number(state?.feishuSettings?.reminderDaysBefore)
  return Number.isInteger(value) && value >= 0 && value <= 30 ? value : 1
}

/** 真正占用中的设备：有领用人、未归还、且应还日期合法 */
function activeLoans(state) {
  return (state.assets ?? []).filter((asset) => {
    if (asset.returned === true) return false
    if (!String(asset.borrower ?? '').trim()) return false
    return daysUntil(asset.dueDate) !== null
  })
}

/**
 * 优先用借出时记下的 open_id；历史数据按姓名在绑定表里反查；
 * 绑定表也没有时再查一次通讯录（后台代借的设备只有姓名，没有 open_id）。
 */
async function openIdForLoan(state, asset) {
  if (asset.feishuOpenId) return asset.feishuOpenId
  const name = String(asset.borrower ?? '').trim()
  if (!name) return ''
  const hit = Object.entries(state.feishuUserLinks ?? {}).find(
    ([, link]) => String(link?.name ?? '').trim() === name,
  )
  if (hit) return hit[0]
  try {
    const users = await loadDirectoryUsers()
    const found = users.find((user) => String(user.name).trim() === name)
    if (found) {
      await mutateState((draft) => {
        if (!draft.feishuUserLinks || typeof draft.feishuUserLinks !== 'object') {
          draft.feishuUserLinks = {}
        }
        draft.feishuUserLinks[found.openId] ??= {
          name,
          boundAt: new Date().toISOString(),
          by: 'directory',
        }
      })
      return found.openId
    }
  } catch (error) {
    console.warn(`[feishu] 借用人为「${name}」反查通讯录失败：`, error?.message || error)
  }
  return ''
}

function dueText(left) {
  if (left < 0) return `<font color='red'>逾期 ${-left} 天</font>`
  if (left === 0) return `<font color='orange'>今天到期</font>`
  return `还有 ${left} 天`
}

function reminderCard(items) {
  const overdue = items.filter((item) => item.left < 0).length
  const elements = [
    md(
      overdue
        ? `你借用的设备里有 **${overdue} 台已逾期**，请尽快归还：`
        : '你借用的设备快到归还日期了：',
    ),
    hr(),
    ...items.map(({ asset, left }, index) =>
      assetRow(
        asset,
        index,
        left < 0 ? '立即归还' : '归还',
        { action: 'confirmReturn', assetId: asset.id },
        left < 0 ? 'danger' : 'primary',
        `应还：${asset.dueDate} · ${dueText(left)}`,
      ),
    ),
    actions([button('查看我的借用', { action: 'mine' })]),
    note('点击「归还」后请到资产管理处交回实物，完成核销。'),
  ]
  return card({
    title: overdue ? '资产归还提醒 · 已逾期' : '资产归还提醒',
    template: overdue ? 'orange' : 'blue',
    elements,
  })
}

function adminSiteUrl() {
  try {
    if (config.feishu.publicEventsUrl) return new URL(config.feishu.publicEventsUrl).origin
  } catch {
    // 配置不是合法 URL 时不放跳转按钮，不影响统计文本
  }
  return ''
}

function digestCard({ today, pending, dueSoon, overdue }) {
  const elements = [
    md(
      [
        `**待审批 ${pending.length} 单**　**即将到期 ${dueSoon.length} 台**　**逾期 ${overdue.length} 台**`,
      ].join('\n'),
    ),
  ]
  const block = (title, rows) => {
    if (!rows.length) return
    elements.push(hr(), md(`**${title}**\n${rows.join('\n')}`))
  }
  block(
    '待审批申请',
    pending
      .slice(0, 5)
      .map((item) => `· ${item.borrower} 申请 ${item.assetName}（${item.dueDate} 应还）`)
      .concat(pending.length > 5 ? `…另有 ${pending.length - 5} 单` : []),
  )
  block(
    '逾期未还',
    overdue
      .slice(0, 5)
      .map((item) => `· ${item.borrower} · ${item.name}（逾期 ${-daysUntil(item.dueDate)} 天）`)
      .concat(overdue.length > 5 ? `…另有 ${overdue.length - 5} 台` : []),
  )
  block(
    '即将到期',
    dueSoon
      .slice(0, 5)
      .map((item) => `· ${item.borrower} · ${item.name}（${item.dueDate} 到期）`)
      .concat(dueSoon.length > 5 ? `…另有 ${dueSoon.length - 5} 台` : []),
  )
  elements.push(hr())
  const siteUrl = adminSiteUrl()
  if (siteUrl) elements.push(actions([button('打开资产管理后台', null, 'primary', siteUrl)]))
  elements.push(note('提醒提前天数与接收人可在「飞书设置」里调整。'))
  return card({
    title: `资产待办提醒 · ${today}`,
    template: overdue.length ? 'orange' : 'blue',
    elements,
  })
}

/**
 * 通讯录按姓名反查 open_id。
 * 只覆盖「应用可用范围」内的成员（飞书后台 → 应用发布 → 可用范围），
 * 查不到并不报错，交给调用方记进 missing。
 */
let directoryCache = { at: 0, users: [] }

async function loadDirectoryUsers() {
  if (Date.now() - directoryCache.at < 10 * 60 * 1000) return directoryCache.users
  const token = await getTenantToken()
  const base = config.feishu.apiBase
  const headers = { Authorization: `Bearer ${token}` }
  const scopes = await fetch(
    `${base}/open-apis/contact/v3/scopes?user_id_type=open_id&page_size=20`,
    { headers },
  ).then((r) => r.json())
  const depts = scopes?.data?.department_ids ?? []
  const users = []
  for (const dept of depts) {
    let pageToken = ''
    for (;;) {
      const url =
        `${base}/open-apis/contact/v3/users/find_by_department?department_id=${dept}` +
        `&page_size=50&user_id_type=open_id${pageToken ? `&page_token=${pageToken}` : ''}`
      const res = await fetch(url, { headers }).then((r) => r.json())
      if (res?.code !== 0) break
      for (const user of res?.data?.items ?? []) {
        if (user?.open_id && user?.name) users.push({ openId: user.open_id, name: user.name })
      }
      pageToken = res?.data?.page_token ?? ''
      if (!res?.data?.has_more || !pageToken) break
    }
  }
  directoryCache = { at: Date.now(), users }
  return users
}

/** 接收人按姓名配置：绑定表优先，其次通讯录，也可直接填 ou_ 开头的 open_id */
async function resolveRecipients(state) {
  const configured = [
    ...(state.feishuSettings?.digestRecipients ?? []),
    ...(config.feishu.digestNames ?? []),
  ]
  const links = state.feishuUserLinks ?? {}
  const resolved = []
  const missing = []
  for (const entry of configured) {
    const name = String(entry ?? '').trim()
    if (!name) continue
    let openId = name.startsWith('ou_') ? name : ''
    if (!openId) {
      const hit = Object.entries(links).find(
        ([, link]) => String(link?.name ?? '').trim() === name,
      )
      openId = hit?.[0] ?? ''
    }
    if (!openId && !name.startsWith('ou_')) {
      try {
        const users = await loadDirectoryUsers()
        const hit = users.find((user) => String(user.name).trim() === name)
        if (hit) {
          openId = hit.openId
          // 反查成功就落库，之后不必每次翻通讯录
          await mutateState((draft) => {
            if (!draft.feishuUserLinks || typeof draft.feishuUserLinks !== 'object') {
              draft.feishuUserLinks = {}
            }
            draft.feishuUserLinks[openId] ??= {
              name,
              boundAt: new Date().toISOString(),
              by: 'directory',
            }
          })
        }
      } catch (error) {
        console.warn(`[feishu] 通讯录反查「${name}」失败：`, error?.message || error)
      }
    }
    if (!openId) {
      if (!missing.includes(name)) missing.push(name)
      continue
    }
    if (!resolved.some((item) => item.openId === openId)) resolved.push({ name, openId })
  }
  return { resolved, missing }
}

/** 按「事项集合」幂等：没有新事项就不重复推送；force=true 供手工补发 */
function cronKey(task) {
  return task === 'loan-reminders' ? 'reminders' : 'digest'
}

function fingerprint(values) {
  return [...values].map((value) => String(value ?? '')).filter(Boolean).sort().join(',')
}

async function markCronRun(task, today, signature) {
  const key = cronKey(task)
  await mutateState((draft) => {
    draft.feishuSettings ??= {}
    draft.feishuSettings.lastCronRuns ??= {}
    draft.feishuSettings.lastCronRuns[key] = today
    draft.feishuSettings[key === 'reminders' ? 'reminderFingerprint' : 'todoFingerprint'] = signature
  })
}

/**
 * 到期归还提醒：按 open_id 聚合后一人一张卡，避免一人借 5 台收 5 条。
 * 只提醒真正占用中的设备（有领用人、未归还、应还日期合法）。
 */
export async function runLoanReminders(options = {}) {
  const current = await readStoredState()
  const state = current.state
  const settings = state.feishuSettings ?? {}
  const today = localDateKey()

  const threshold = reminderDaysBefore(state)
  const groups = new Map()
  let unresolved = 0
  for (const asset of activeLoans(state)) {
    const left = daysUntil(asset.dueDate, today)
    if (left === null || left > threshold) continue
    const openId = await openIdForLoan(state, asset)
    if (!openId) {
      unresolved += 1
      continue
    }
    if (!groups.has(openId)) groups.set(openId, [])
    groups.get(openId).push({ asset, left })
  }

  if (!groups.size) {
    return {
      task: 'loan-reminders',
      today,
      sent: 0,
      skipped: true,
      // 有到期设备但一个都发不出去时，别报「没有到期借用」误导管理员
      reason:
        unresolved > 0
          ? `有 ${unresolved} 台到期设备，但借用人未绑定飞书，无法私信（让本人给机器人发条消息即可绑定）`
          : '当前没有到期或逾期的借用',
      unresolved,
      errors: [],
    }
  }
  // 同一批事项（同一人 + 同一设备 + 同一应还日）不重复推送；新增事项才会再次触发
  const signature = fingerprint(
    [...groups].flatMap(([openId, items]) =>
      items.map(({ asset }) => `${openId}:${asset.id}:${asset.dueDate}`),
    ),
  )
  if (!options.force && settings.reminderFingerprint === signature) {
    return {
      task: 'loan-reminders',
      today,
      sent: 0,
      skipped: true,
      reason: '到期事项未变化',
      signature,
      unresolved,
    }
  }

  const errors = []
  let sent = 0
  for (const [openId, items] of groups) {
    try {
      await sendCardToOpenId(openId, reminderCard(items))
      sent += 1
    } catch (error) {
      errors.push(`open_id …${openId.slice(-6)}：${error.message}`)
    }
  }
  await markCronRun('loan-reminders', today, signature)
  return {
    task: 'loan-reminders',
    today,
    sent,
    signature,
    recipients: groups.size,
    overdue: [...groups.values()].flat().filter((item) => item.left < 0).length,
    dueSoon: [...groups.values()].flat().filter((item) => item.left >= 0).length,
    unresolved,
    errors,
  }
}

/** 管理员按需待办：只有待审批 / 到期 / 逾期事件出现时才推送，同一批事项不重复轰炸 */
export async function runDailyDigest(options = {}) {
  const current = await readStoredState()
  const state = current.state
  const settings = state.feishuSettings ?? {}
  const today = localDateKey()
  if (settings.digestEnabled === false) {
    return { task: 'daily-digest', sent: 0, skipped: true, reason: '待办提醒已关闭', today }
  }

  const threshold = reminderDaysBefore(state)
  const loans = activeLoans(state)
  const pending = (state.loanRequests ?? []).filter((item) => item.status === '待审批')
  const dueSoon = loans.filter((item) => {
    const left = daysUntil(item.dueDate, today)
    return left !== null && left >= 0 && left <= threshold
  })
  const overdue = loans.filter((item) => {
    const left = daysUntil(item.dueDate, today)
    return left !== null && left < 0
  })
  const counts = { pending: pending.length, dueSoon: dueSoon.length, overdue: overdue.length }
  if (!counts.pending && !counts.dueSoon && !counts.overdue) {
    return {
      task: 'daily-digest',
      today,
      sent: 0,
      skipped: true,
      reason: '当前无待办事项',
      counts,
    }
  }

  // 待办事项集合变化时才有新事件；同一批事项不因为定时轮询反复推送
  const signature = [
    fingerprint(pending.map((item) => item.id)),
    fingerprint(dueSoon.map((item) => item.id)),
    fingerprint(overdue.map((item) => item.id)),
  ].join('|')
  if (!options.force && settings.todoFingerprint === signature) {
    return {
      task: 'daily-digest',
      today,
      sent: 0,
      skipped: true,
      reason: '待办事项未变化',
      counts,
      signature,
    }
  }

  const { resolved, missing } = await resolveRecipients(state)
  if (!resolved.length) {
    return {
      task: 'daily-digest',
      today,
      sent: 0,
      skipped: true,
      reason: '没有可解析的接收人（请先让管理员跟机器人说一次话）',
      counts,
      signature,
      missing,
    }
  }

  const body = digestCard({ today, pending, dueSoon, overdue })
  const errors = []
  let sent = 0
  for (const { openId } of resolved) {
    try {
      await sendCardToOpenId(openId, body)
      sent += 1
    } catch (error) {
      errors.push(`open_id …${openId.slice(-6)}：${error.message}`)
    }
  }
  // 全部发送失败时不记录指纹，下一轮定时轮询自动重试
  if (sent > 0) await markCronRun('daily-digest', today, signature)
  return {
    task: 'daily-digest',
    today,
    sent,
    counts,
    signature,
    recipients: resolved.map((r) => r.name),
    missing,
    errors,
  }
}

/** 管理员「应还未还」卡：今天到期、未来几天即将到期、已逾期，分三区催实物归还 */
function dueReminderCard({ today, todayItems, dueSoonItems, overdueItems, windowDays }) {
  const elements = [
    md(
      [
        `**今天应还 ${todayItems.length} 台**`,
        dueSoonItems.length ? `**即将到期 ${dueSoonItems.length} 台**` : '',
        `**逾期未还 ${overdueItems.length} 台**`,
      ]
        .filter(Boolean)
        .join('\u3000'),
    ),
  ]
  const block = (title, rows) => {
    if (!rows.length) return
    elements.push(hr(), md(`**${title}**\n${rows.join('\n')}`))
  }
  block(
    '今天应还（尚未归还）',
    todayItems
      .slice(0, 8)
      .map(({ asset }) => `· ${asset.borrower} · ${asset.name}（${asset.id}）`)
      .concat(todayItems.length > 8 ? `…另有 ${todayItems.length - 8} 台` : []),
  )
  block(
    `即将到期（${windowDays} 天内，尚未归还）`,
    dueSoonItems
      .slice(0, 8)
      .map(({ asset, left }) => `· ${asset.borrower} · ${asset.name}（${left} 天后到期）`)
      .concat(dueSoonItems.length > 8 ? `…另有 ${dueSoonItems.length - 8} 台` : []),
  )
  block(
    '逾期未还',
    overdueItems
      .slice(0, 8)
      .map(({ asset, left }) => `· ${asset.borrower} · ${asset.name}（逾期 ${-left} 天）`)
      .concat(overdueItems.length > 8 ? `…另有 ${overdueItems.length - 8} 台` : []),
  )
  elements.push(hr())
  const siteUrl = adminSiteUrl()
  if (siteUrl) elements.push(actions([button('打开资产管理后台', null, 'primary', siteUrl)]))
  elements.push(note(`每天 ${config.feishu.dueReminderHour}:00 自动检查；设备归还后不再出现在这张卡里。`))
  return card({
    title: `待还设备提醒 · ${today}`,
    template: overdueItems.length ? 'red' : todayItems.length ? 'orange' : 'blue',
    elements,
  })
}

/**
 * 每天定时给管理员推「应还未还」卡片。
 * 口径：在借（有领用人、未归还）且应还日落在「未来 windowDays 天内」——
 * 今天到期单列、逾期单列，其余（含明天）进「即将到期」，让管理员提前一天知道该催谁。
 * 一天只推一次（lastDueReminderDate 兜底），force=true 供手工补发/测试。
 */
export async function runDueTodayReminder(options = {}) {
  const current = await readStoredState()
  const state = current.state
  const settings = state.feishuSettings ?? {}
  const today = localDateKey()
  if (settings.dueReminderEnabled === false) {
    return { task: 'due-today', today, sent: 0, skipped: true, reason: '待还提醒已关闭' }
  }
  if (!options.force && settings.lastDueReminderDate === today) {
    return { task: 'due-today', today, sent: 0, skipped: true, reason: '今日已推送' }
  }

  const windowDays = reminderDaysBefore(state)
  const todayItems = []
  const dueSoonItems = []
  const overdueItems = []
  let unresolved = 0
  for (const asset of activeLoans(state)) {
    const left = daysUntil(asset.dueDate, today)
    if (left === null || left > windowDays) continue
    if (left === 0) todayItems.push({ asset, left })
    else if (left > 0) dueSoonItems.push({ asset, left })
    else overdueItems.push({ asset, left })
    if (!(await openIdForLoan(state, asset))) unresolved += 1
  }
  if (!todayItems.length && !dueSoonItems.length && !overdueItems.length) {
    return {
      task: 'due-today',
      today,
      sent: 0,
      skipped: true,
      reason: `今天没有应还未还的设备，未来 ${windowDays} 天内也没有即将到期的`,
    }
  }

  const { resolved, missing } = await resolveRecipients(state)
  if (!resolved.length) {
    return {
      task: 'due-today',
      today,
      sent: 0,
      skipped: true,
      reason: '没有可解析的管理员接收人（请先让管理员跟机器人说一次话）',
      missing,
    }
  }

  const body = dueReminderCard({ today, todayItems, dueSoonItems, overdueItems, windowDays })
  const errors = []
  let sent = 0
  for (const { openId } of resolved) {
    try {
      await sendCardToOpenId(openId, body)
      sent += 1
    } catch (error) {
      errors.push(`open_id …${openId.slice(-6)}：${error.message}`)
    }
  }
  // 全部失败不记日期，避免「推失败也算今天推过了」
  if (sent > 0) {
    await mutateState((draft) => {
      draft.feishuSettings ??= {}
      draft.feishuSettings.lastDueReminderDate = today
      draft.feishuSettings.lastDueReminderAt = new Date().toISOString()
    })
  }
  return {
    task: 'due-today',
    today,
    sent,
    todayDue: todayItems.length,
    dueSoon: dueSoonItems.length,
    overdue: overdueItems.length,
    recipients: resolved.map((item) => item.name),
    unresolved,
    missing,
    errors,
  }
}

/** cron 接口统一入口：task=all 时先提醒借用人，再给管理员推待办（无事件不推送） */
export async function runCronTask(task, options = {}) {
  if (task === 'loan-reminders') return runLoanReminders(options)
  if (task === 'due-today') return runDueTodayReminder(options)
  if (task === 'daily-digest') return runDailyDigest(options)
  if (task === 'all') {
    const reminders = await runLoanReminders(options)
    const digest = await runDailyDigest(options)
    return { task: 'all', reminders, digest }
  }
  throw new Error(`未知的定时任务：${task}`)
}
