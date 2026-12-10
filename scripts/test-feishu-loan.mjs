/**
 * 飞书领用离线端到端测试（不需要真实飞书凭证、不访问外网）。
 *
 * 做法：起一个本地 HTTP 服务冒充 open.feishu.cn，把 FEISHU_API_BASE 指过去，
 * 这样就能拿到系统真正发出去的卡片 JSON，断言渲染结构而不只是断言「没报错」。
 *
 * 覆盖：
 *   1. 事件地址校验（challenge）
 *   2. 未配置校验手段时伪造事件被拒（403）
 *   3. 「借」→ 设备列表卡片
 *   4. 「申请这台」→ 确认卡片（含归还日期选项）
 *   5. 提交 → 生成待审批申请（source=feishu）
 *   6. 审批通过 → 资产登记到借用人 + 审批结果回推卡片
 *   7. 「我的」→ 借出中的设备
 *   8. 确认归还 → 资产释放、写归还日志
 *   9. 「借 <编号>」定向申请
 *  10. 关闭开关后机器人只回提示
 *  11. 幂等：同一 event_id / 同一 message_id 的重复推送不重复发卡，过期消息重推直接忽略
 *
 * 运行：node scripts/test-feishu-loan.mjs
 */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const FEISHU_STUB_PORT = 3911
const APP_PORT = 3912
const VERIFY_TOKEN = 'test-verify-token'

const sent = []
/** 模拟「通讯录权限不足」：飞书只返回 open_id，不带 name */
let nameLookupFails = false
const stub = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    const path = req.url || '/'
    res.setHeader('Content-Type', 'application/json')
    if (path.includes('tenant_access_token')) {
      res.end(JSON.stringify({ code: 0, tenant_access_token: 't-stub', expire: 7200 }))
      return
    }
    if (path.startsWith('/open-apis/im/v1/messages')) {
      const parsed = JSON.parse(body || '{}')
      sent.push({ path, receiveIdType: new URL(path, 'http://x').searchParams.get('receive_id_type'), ...parsed })
      res.end(JSON.stringify({ code: 0, data: { message_id: `om_${sent.length}` } }))
      return
    }
    if (path.startsWith('/open-apis/contact/v3/users/')) {
      if (nameLookupFails) {
        res.end(JSON.stringify({ code: 0, data: { user: { mobile_visible: true, open_id: 'ou_stub' } } }))
        return
      }
      res.end(JSON.stringify({ code: 0, data: { user: { name: '张三', department_ids: [] } } }))
      return
    }
    res.end(JSON.stringify({ code: 0, data: {} }))
  })
})

/** 卡片回调是「返回新卡片让飞书原地刷新」，不走发消息接口，所以从响应体里取 */
function cardOf(result) {
  const card = result?.body?.card?.data
  assert.ok(card, `卡片回调应返回新卡片，实际：${JSON.stringify(result)}`)
  return card
}

/** 取最近一条发出的卡片（消息回复、私信通知走这里） */
function lastCard() {
  const card = sent.at(-1)
  assert.ok(card, '应该发出过卡片')
  assert.equal(card.msg_type, 'interactive')
  return JSON.parse(card.content)
}

function cardText(card) {
  return JSON.stringify(card)
}

/** 收集卡片里所有按钮的 value，便于按 action 查找（含 div.extra 里的行内按钮） */
function buttons(card) {
  const found = []
  for (const element of card.elements ?? []) {
    for (const action of element.actions ?? []) {
      if (action.tag === 'button') found.push({ text: action.text?.content, ...action.value })
    }
    // 设备行把按钮挂在 div.extra 上，一台设备只有一个模块
    if (element.extra?.tag === 'button') {
      found.push({ text: element.extra.text?.content, ...element.extra.value })
    }
  }
  return found
}

let messageSeq = 0
function eventMessage(openId, text, messageId = `om_user_msg_${++messageSeq}`) {
  return {
    schema: '2.0',
    header: { event_id: `ev_${Math.random().toString(36).slice(2)}`, event_type: 'im.message.receive_v1', token: VERIFY_TOKEN },
    event: {
      sender: { sender_id: { open_id: openId } },
      message: {
        message_id: messageId,
        chat_id: 'oc_test',
        message_type: 'text',
        create_time: String(Date.now()),
        content: JSON.stringify({ text }),
      },
    },
  }
}

function eventCard(openId, value) {
  return {
    schema: '2.0',
    header: { event_id: `ev_${Math.random().toString(36).slice(2)}`, event_type: 'card.action.trigger', token: VERIFY_TOKEN },
    event: {
      operator: { open_id: openId },
      action: { value },
      context: { open_chat_id: 'oc_test', open_message_id: 'om_card' },
    },
  }
}

const OPEN_ID = 'ou_test_zhangsan_0001'
let passed = 0
function ok(label) {
  passed += 1
  console.log(`  ✓ ${label}`)
}

async function main() {
  // 1. 准备数据文件
  const dir = await mkdtemp(join(tmpdir(), 'zcadmin-feishu-'))
  const dataFile = join(dir, 'state.json')
  const today = new Date().toISOString().slice(0, 10)
  const baseState = {
    version: 1,
    assets: [
      { id: 'A-001', name: 'ThinkPad X1', brandModel: '联想ThinkPad X1 Carbon', serialNumber: 'SN-X1-001', category: '笔记本电脑', purchaseDate: '2024-01-01', location: '3F', owner: '', borrower: '', returned: true, status: '在库', cpu: 'i7-1260P' },
      { id: 'A-002', name: 'Dell R750', brandModel: '戴尔PowerEdge R750', category: '服务器', purchaseDate: '2023-06-01', location: '机房', owner: '', borrower: '', returned: true, status: '在库', cpu: 'Xeon Gold 6338' },
      { id: 'A-003', name: '在借设备', brandModel: '红米Book14', category: '笔记本电脑', purchaseDate: '2022-01-01', location: '2F', owner: '', borrower: '李四', loanDate: today, dueDate: today, returned: false, status: '借出' },
    ],
    loanLogs: [],
    loanRequests: [],
    users: [],
    auditLogs: [],
    softwareAssets: [],
    virtualAssets: [],
    keyboardMouseRecords: [],
    notificationPreferences: { enabled: false, webhookUrl: '', daysBefore: 7, lastSentDate: '' },
    displayPreferences: { theme: 'light', density: 'comfortable' },
    sitePreferences: { siteTitle: '测试资产云', logoDataUrl: '', adminDisplayName: 'admin' },
    feishuSettings: { enabled: true, notifyOnReview: true, maxListSize: 8 },
    feishuUserLinks: {},
  }
  await writeFile(dataFile, JSON.stringify(baseState, null, 2), 'utf8')
  process.env.DATA_FILE = dataFile
  process.env.ALLOW_FILE_STORAGE = '1'
  process.env.NODE_ENV = 'development'
  process.env.FEISHU_API_BASE = `http://127.0.0.1:${FEISHU_STUB_PORT}`
  process.env.FEISHU_APP_ID = 'cli_test'
  process.env.FEISHU_APP_SECRET = 'secret_test'
  process.env.FEISHU_VERIFICATION_TOKEN = VERIFY_TOKEN

  await new Promise((resolve) => stub.listen(FEISHU_STUB_PORT, '127.0.0.1', resolve))

  const { handleFeishuEvent, normalizeEvent } = await import('../server/feishu-loan.mjs')
  const { readStoredState, mutateState } = await import('../server/state-store.mjs')

  // 1b. 事件结构归一化
  // HTTP 回调是 { header, event } 嵌套；长连接被飞书 SDK 的 EventDispatcher 拍平成一层。
  // 只兼容前者会让长连接收到的消息取不到 open_id，被业务层静默丢弃（现象就是「发借没反应」）。
  {
    const flatMsg = normalizeEvent({
      event_type: 'im.message.receive_v1',
      event_id: 'evt_flat',
      sender: { sender_id: { open_id: 'ou_flat_0001' } },
      message: {
        message_id: 'om_flat',
        chat_id: 'oc_flat',
        create_time: String(Date.now()),
        message_type: 'text',
        content: JSON.stringify({ text: '借' }),
      },
    })
    assert.equal(flatMsg.kind, 'message', '长连接消息应识别为 message')
    assert.equal(flatMsg.openId, 'ou_flat_0001', '长连接消息必须解析出 open_id')
    assert.equal(flatMsg.text, '借', '长连接消息应解析出文本')

    const nestedMsg = normalizeEvent({
      header: { event_type: 'im.message.receive_v1', event_id: 'evt_nested' },
      event: {
        sender: { sender_id: { open_id: 'ou_nested_0001' } },
        message: {
          message_id: 'om_nested',
          chat_id: 'oc_nested',
          create_time: String(Date.now()),
          message_type: 'text',
          content: JSON.stringify({ text: '我的' }),
        },
      },
    })
    assert.equal(nestedMsg.openId, 'ou_nested_0001', 'HTTP 嵌套结构不能被改坏')

    const flatCard = normalizeEvent({
      event_type: 'card.action.trigger',
      event_id: 'evt_card',
      operator: { open_id: 'ou_card_0001' },
      action: { value: { action: 'borrow', assetId: 'A-001' } },
      context: { open_message_id: 'om_card' },
    })
    assert.equal(flatCard.kind, 'card', '长连接卡片回调应识别为 card')
    assert.equal(flatCard.value.assetId, 'A-001', '卡片回调应带上按钮的值')
    ok('长连接拍平结构与 HTTP 嵌套结构都能解析出发送者')
  }

  // 2. 地址校验
  const challenge = await handleFeishuEvent({ type: 'url_verification', challenge: 'abc123' })
  assert.equal(challenge.body.challenge, 'abc123')
  ok('事件地址校验返回 challenge')

  // 3. 「借」→ 列表卡片（按 CPU 性能降序）
  await handleFeishuEvent(eventMessage(OPEN_ID, '借'))
  let card = lastCard()
  assert.match(cardText(card), /可领用设备/)
  assert.match(cardText(card), /ThinkPad X1/)
  assert.doesNotMatch(cardText(card), /在借设备/, '已借出的设备不应出现在可领用列表')
  const firstPick = buttons(card).find((item) => item.action === 'pick')
  assert.equal(firstPick?.assetId, 'A-002', '服务器 CPU 分数更高，应排在第一')
  ok('「借」返回可领用列表且按 CPU 性能排序')

  // 3b. 「借 <关键词>」模糊搜索：匹配品牌型号，不只匹配名称
  await handleFeishuEvent(eventMessage(OPEN_ID, '借 联想'))
  card = lastCard()
  assert.match(cardText(card), /确认领用/, '唯一命中应直接进确认页')
  assert.match(cardText(card), /联想ThinkPad X1 Carbon/)
  ok('「借 联想」按品牌型号唯一命中')

  // 3c. 子序列模糊：「联想x1」隔着 ThinkPad 也能命中
  await handleFeishuEvent(eventMessage(OPEN_ID, '借联想x1'))
  card = lastCard()
  assert.match(cardText(card), /确认领用/)
  assert.match(cardText(card), /ThinkPad/)
  ok('「借联想x1」子序列模糊命中')

  // 3d. 不带「借」直接发品牌名，也当搜索词
  await handleFeishuEvent(eventMessage(OPEN_ID, '戴尔'))
  card = lastCard()
  assert.match(cardText(card), /确认领用/)
  assert.match(cardText(card), /戴尔PowerEdge R750/)
  ok('直接发品牌名也触发搜索')

  // 3e. 命中的设备都不可领用时，明确告知「库里有但借不了」，而不是「没找到」
  await handleFeishuEvent(eventMessage(OPEN_ID, '借红米'))
  card = lastCard()
  assert.match(cardText(card), /暂无可领用/)
  assert.match(cardText(card), /红米Book14/)
  assert.match(cardText(card), /借出/)
  ok('「借红米」命中借出设备时提示暂不可领用')

  // 3f. 什么都没匹配到才回「没找到」
  await handleFeishuEvent(eventMessage(OPEN_ID, '借 索尼'))
  card = lastCard()
  assert.match(cardText(card), /没有找到匹配/)
  ok('「借 索尼」无命中时回提示')

  // 4. 「申请这台」→ 确认卡片
  card = cardOf(await handleFeishuEvent(eventCard(OPEN_ID, { action: 'pick', assetId: 'A-001' })))
  assert.match(cardText(card), /确认领用/)
  const submitButtons = buttons(card).filter((item) => item.action === 'submit')
  assert.deepEqual(
    submitButtons.map((item) => item.days).sort((a, b) => a - b),
    [1, 7, 30],
  )
  ok('确认卡片提供 1/7/30 天归还选项')

  // 5. 提交申请
  card = cardOf(
    await handleFeishuEvent(eventCard(OPEN_ID, { action: 'submit', assetId: 'A-001', days: 30 })),
  )
  assert.match(cardText(card), /申请已提交/)
  let snapshot = await readStoredState()
  const request = snapshot.state.loanRequests.find((item) => item.assetId === 'A-001')
  assert.ok(request, '应生成领用申请')
  assert.equal(request.status, '待审批')
  assert.equal(request.source, 'feishu')
  assert.equal(request.feishuOpenId, OPEN_ID)
  assert.equal(request.borrower, '张三')
  // 审批表格展示用快照字段
  assert.equal(request.serialNumber, 'SN-X1-001', '申请应保存序列号快照')
  assert.equal(request.brandModel, '联想ThinkPad X1 Carbon', '申请应保存设备型号快照')
  assert.equal(request.cpu, 'i7-1260P', '申请应保存 CPU 型号快照')
  const expectDue = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
  assert.equal(request.dueDate, expectDue)
  ok('飞书提交生成待审批申请，归还日期 = 今天 + 30 天')

  // 5b. 同一台设备重复申请应被拦
  await handleFeishuEvent(eventCard(OPEN_ID, { action: 'submit', assetId: 'A-001', days: 7 }))
  snapshot = await readStoredState()
  assert.equal(
    snapshot.state.loanRequests.filter((item) => item.assetId === 'A-001').length,
    1,
    '同一台设备不应产生第二条待审批申请',
  )
  ok('重复申请被拦截')

  // 6. 审批通过（模拟页面审批：把 assets 按 request 写回）
  await mutateState((draft) => {
    const record = draft.loanRequests.find((item) => item.id === request.id)
    record.status = '已批准'
    record.reviewedAt = new Date().toISOString()
    record.reviewedBy = 'admin'
    const asset = draft.assets.find((item) => item.id === 'A-001')
    Object.assign(asset, {
      borrower: record.borrower,
      loanDate: today,
      dueDate: record.dueDate,
      returned: false,
      status: '借出',
    })
  })
  const { notifyLoanRequestReviewed } = await import('../server/feishu-loan.mjs')
  const notified = await notifyLoanRequestReviewed(request, 'approve')
  assert.equal(notified, true)
  card = lastCard()
  assert.match(cardText(card), /领用申请已批准/)
  assert.equal(sent.at(-1).receiveIdType, 'open_id', '审批结果应私信给申请人')
  ok('审批结果私信回推给申请人')

  // 7. 「我的」→ 借出中设备
  await handleFeishuEvent(eventMessage(OPEN_ID, '我的'))
  card = lastCard()
  assert.match(cardText(card), /ThinkPad X1/)
  const returnButton = buttons(card).find((item) => item.action === 'confirmReturn')
  assert.equal(returnButton?.assetId, 'A-001')
  ok('「我的」列出本人借出设备并可发起归还')

  // 8. 归还 —— 同时验证管理员收到「谁还了什么」的飞书通知
  const ADMIN_OPEN_ID = 'ou_test_admin_0002'
  await mutateState((draft) => {
    draft.feishuSettings.digestRecipients = ['管理员甲']
    draft.feishuUserLinks[ADMIN_OPEN_ID] = { name: '管理员甲', linkedAt: new Date().toISOString() }
  })
  const sentBeforeReturn = sent.length
  card = cardOf(await handleFeishuEvent(eventCard(OPEN_ID, { action: 'doReturn', assetId: 'A-001' })))
  snapshot = await readStoredState()
  const returnedAsset = snapshot.state.assets.find((item) => item.id === 'A-001')
  assert.equal(returnedAsset.borrower, '')
  assert.equal(returnedAsset.returned, true)
  assert.ok(!returnedAsset.feishuOpenId, '归还后应清掉 feishuOpenId')
  assert.equal(returnedAsset.status, '在库', '归还后状态应回到在库，否则台账会显示借出但领用人空白')
  const returnLog = snapshot.state.loanLogs.find((log) => log.action === '归还' && log.assetId === 'A-001')
  assert.ok(returnLog, '应写入归还日志')
  assert.equal(returnLog.borrower, '张三')
  assert.match(cardText(card), /归还成功/)
  ok('确认归还释放资产并写入日志')

  // 8a. 归还后应私信管理员：包含归还人、资产名、编号
  assert.ok(sent.length > sentBeforeReturn, '归还后应给管理员发一条飞书通知')
  const adminNotify = sent.at(-1)
  assert.equal(adminNotify.receiveIdType, 'open_id')
  assert.equal(adminNotify.receive_id, ADMIN_OPEN_ID, '通知应发给待办接收人')
  assert.match(adminNotify.content, /资产归还提醒/)
  assert.match(adminNotify.content, /张三/)
  assert.match(adminNotify.content, /ThinkPad X1/)
  assert.match(adminNotify.content, /A-001/)
  ok('归还后私信管理员：归还人 + 资产 + 编号')

  // 8a2. 关闭归还通知后不再私信
  await mutateState((draft) => {
    draft.feishuSettings.notifyOnReturn = false
  })
  await handleFeishuEvent(eventCard(OPEN_ID, { action: 'submit', assetId: 'A-002', days: 7 }))
  await mutateState((draft) => {
    const record = draft.loanRequests.find((item) => item.assetId === 'A-002')
    record.status = '已批准'
    const asset = draft.assets.find((item) => item.id === 'A-002')
    Object.assign(asset, { borrower: '张三', loanDate: today, dueDate: record.dueDate, returned: false, status: '借出' })
  })
  const sentBeforeMuted = sent.length
  await handleFeishuEvent(eventCard(OPEN_ID, { action: 'doReturn', assetId: 'A-002' }))
  assert.equal(sent.length, sentBeforeMuted, '关闭归还通知后不应再私信管理员')
  await mutateState((draft) => {
    draft.feishuSettings.notifyOnReturn = true
    draft.feishuSettings.digestRecipients = []
    delete draft.feishuUserLinks[ADMIN_OPEN_ID]
  })
  ok('关闭「归还通知管理员」后不再私信')

  // 8b. 别人的设备不能代为归还
  card = cardOf(await handleFeishuEvent(eventCard(OPEN_ID, { action: 'doReturn', assetId: 'A-003' })))
  snapshot = await readStoredState()
  assert.equal(
    snapshot.state.assets.find((item) => item.id === 'A-003').borrower,
    '李四',
    '不能归还登记在他人名下的设备',
  )
  assert.match(cardText(card), /无法代为归还/)
  ok('拒绝代他人归还')

  // 8c. 「查 A-001」单台详情：编号精确命中，字段齐全
  await handleFeishuEvent(eventMessage(OPEN_ID, '查 A-001'))
  card = lastCard()
  assert.match(cardText(card), /资产详情 · A-001/)
  assert.match(cardText(card), /CPU 性能/)
  assert.match(cardText(card), /应还日期/)
  assert.match(cardText(card), /采购日期/)
  assert.equal(buttons(card).find((item) => item.action === 'pick')?.assetId, 'A-001')
  ok('「查 A-001」返回单台设备完整详情')

  // 8d. 「查 戴尔」按型号模糊查详情
  await handleFeishuEvent(eventMessage(OPEN_ID, '查 戴尔'))
  card = lastCard()
  assert.match(cardText(card), /Dell R750/)
  ok('「查 戴尔」按品牌型号查到详情')

  // 9. 「借 A-002」定向申请
  await handleFeishuEvent(eventMessage(OPEN_ID, '借 A-002'))
  card = lastCard()
  assert.match(cardText(card), /确认领用/)
  assert.match(cardText(card), /Dell R750/)
  ok('「借 资产编号」直接定位设备')

  // 10. 关闭开关
  await mutateState((draft) => {
    draft.feishuSettings.enabled = false
  })
  const before = sent.length
  await handleFeishuEvent(eventMessage(OPEN_ID, '借'))
  assert.equal(sent.length, before + 1)
  assert.match(sent.at(-1).content, /已在后台关闭/, '关闭后应回提示而不是卡片')
  await mutateState((draft) => {
    draft.feishuSettings.enabled = true
  })
  ok('关闭开关后只回提示')

  // 11. 幂等：同一 event_id 重复推送只处理一次
  const dupEvent = eventMessage(OPEN_ID, '借')
  dupEvent.header.event_id = 'ev_duplicate_fixed'
  const countBefore = (await readStoredState()).state.auditLogs.length
  await handleFeishuEvent(dupEvent)
  await handleFeishuEvent(dupEvent)
  assert.equal((await readStoredState()).state.auditLogs.length, countBefore, '重复事件不应重复写审计')
  ok('重复推送的事件按 event_id 去重')

  // 12. 同一 message_id 换个 event_id 重推（实测飞书会隔几十分钟再来一次）不再重复发卡
  const replayed = eventMessage(OPEN_ID, '借', 'om_replayed_once')
  const beforeReplay = sent.length
  await handleFeishuEvent(replayed)
  assert.equal(sent.length, beforeReplay + 1, '第一次推送应正常回卡')
  replayed.header.event_id = 'ev_replayed_second'
  const replayResult = await handleFeishuEvent(replayed)
  assert.equal(sent.length, beforeReplay + 1, '同一 message_id 重推不应再回一张卡')
  assert.deepEqual(replayResult.body, {})
  ok('同一 message_id 的重复推送只回一次卡')

  // 13. 十几分钟前的旧消息被重推：直接忽略，这就是「隔一段时间又收到可领用设备」的根因
  const stale = eventMessage(OPEN_ID, '借', 'om_very_old')
  stale.event.message.create_time = String(Date.now() - 30 * 60 * 1000)
  const beforeStale = sent.length
  await handleFeishuEvent(stale)
  assert.equal(sent.length, beforeStale, '超过 10 分钟的消息被重推时不应再发卡')
  ok('过期消息被重推时不再发卡')

  // 14. 定时提醒 / 按需待办：今天到期的 A-003 归李四，待办接收人按姓名配「张三」
  await mutateState((draft) => {
    draft.feishuUserLinks ??= {}
    draft.feishuUserLinks[OPEN_ID] = { ...draft.feishuUserLinks[OPEN_ID], name: '张三' }
    draft.feishuUserLinks['ou_test_lisi_0002'] = { name: '李四', linkedAt: '', lastSeenAt: '' }
    const asset = draft.assets.find((item) => item.id === 'A-003')
    asset.feishuOpenId = 'ou_test_lisi_0002'
    asset.dueDate = today
    draft.feishuSettings.digestRecipients = ['张三']
    draft.feishuSettings.digestEnabled = true
    draft.feishuSettings.reminderDaysBefore = 1
    draft.feishuSettings.lastCronRuns = {}
    draft.feishuSettings.todoFingerprint = ''
    draft.feishuSettings.reminderFingerprint = ''
  })
  const { runLoanReminders, runDailyDigest } = await import('../server/feishu-loan.mjs')

  const beforeReminder = sent.length
  const reminderResult = await runLoanReminders({ force: true })
  assert.equal(reminderResult.sent, 1, '应给李四发一条到期提醒')
  assert.equal(reminderResult.dueSoon, 1)
  assert.equal(sent.length, beforeReminder + 1)
  assert.equal(sent.at(-1).receiveIdType, 'open_id')
  card = lastCard()
  assert.match(cardText(card), /今天到期/)
  assert.match(cardText(card), /红米Book14/)
  assert.equal(buttons(card).find((item) => item.action === 'confirmReturn')?.assetId, 'A-003')
  ok('到期提醒私信借用人，含归还按钮')

  assert.equal((await runLoanReminders()).skipped, true, '同一批到期事项重复触发必须跳过')
  ok('同一批到期事项重复推送自动跳过')

  const beforeDigest = sent.length
  const digestResult = await runDailyDigest({ force: true })
  assert.equal(digestResult.sent, 1, '待办提醒应发给张三')
  assert.deepEqual(digestResult.recipients, ['张三'])
  assert.equal(sent.length, beforeDigest + 1)
  card = lastCard()
  assert.match(cardText(card), /资产待办提醒/)
  assert.match(cardText(card), /待审批/)
  ok('待办提醒按姓名解析管理员并推送统计卡片')

  // 15. 无待办事项不推送；出现新的审批事件后才推，同一批事项不重复轰炸
  await mutateState((draft) => {
    const asset = draft.assets.find((item) => item.id === 'A-003')
    asset.dueDate = '2099-12-31'
    draft.feishuSettings.todoFingerprint = ''
    draft.feishuSettings.reminderFingerprint = ''
    draft.feishuSettings.lastCronRuns = {}
  })
  const beforeQuiet = sent.length
  const quietDigest = await runDailyDigest({ force: true })
  assert.equal(quietDigest.sent, 0, '无待办事项时不应推送空卡片')
  assert.equal(quietDigest.reason, '当前无待办事项')
  assert.equal(sent.length, beforeQuiet)
  const quietReminder = await runLoanReminders({ force: true })
  assert.equal(quietReminder.sent, 0, '没有到期事件时不应推送借用人提醒')
  assert.equal(sent.length, beforeQuiet)
  ok('无审批与到期事件时完全静默')

  await mutateState((draft) => {
    draft.loanRequests.push({
      id: 'R-NEW-1',
      assetId: 'A-002',
      assetName: '测试设备',
      borrower: '王五',
      dueDate: today,
      status: '待审批',
      source: 'feishu',
    })
  })
  const beforeNewEvent = sent.length
  const newEventDigest = await runDailyDigest()
  assert.equal(newEventDigest.sent, 1, '出现新待审批事件后应主动推送待办')
  assert.equal(newEventDigest.counts.pending, 1)
  assert.equal(sent.length, beforeNewEvent + 1)
  assert.match(cardText(lastCard()), /王五 申请 测试设备/)
  ok('新审批事件触发待办推送')

  const beforeRepeat = sent.length
  const repeatDigest = await runDailyDigest()
  assert.equal(repeatDigest.sent, 0, '同一批待办事项不应重复推送')
  assert.equal(repeatDigest.skipped, true)
  assert.equal(sent.length, beforeRepeat)
  ok('同一批待办事项不重复推送')

  // 12. HTTP 端点：challenge 放行、伪造事件 403
  process.env.FEISHU_CRON_SECRET = 'test-cron-secret'
  process.env.FEISHU_DIGEST_NAMES = '张三'
  const { spawn } = await import('node:child_process')
  let server = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: String(APP_PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr.on('data', () => {})
  server.stdout.on('data', () => {})
  const base = `http://127.0.0.1:${APP_PORT}`
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`)
      if (res.ok) break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  const challengeRes = await fetch(`${base}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'url_verification', challenge: 'http-challenge', token: VERIFY_TOKEN }),
  })
  assert.equal(challengeRes.status, 200)
  assert.equal((await challengeRes.json()).challenge, 'http-challenge')
  ok('公开端点无需登录即可完成飞书地址校验')

  const cronUnauth = await fetch(`${base}/api/feishu/cron`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ task: 'daily-digest' }),
  })
  assert.equal(cronUnauth.status, 401, '定时任务没有密钥必须拒绝')
  ok('定时任务缺少密钥返回 401')

  const cronOk = await fetch(`${base}/api/feishu/cron`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cron-secret': 'test-cron-secret' },
    body: JSON.stringify({ task: 'daily-digest', force: true }),
  })
  assert.equal(cronOk.status, 200)
  assert.equal((await cronOk.json()).task, 'daily-digest')
  ok('定时任务密钥正确时正常执行')

  const cronBadTask = await fetch(`${base}/api/feishu/cron`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cron-secret': 'test-cron-secret' },
    body: JSON.stringify({ task: 'unknown' }),
  })
  assert.equal(cronBadTask.status, 400)
  ok('定时任务拒绝未知任务类型')

  const forgedEvent = eventMessage(OPEN_ID, '借')
  forgedEvent.header.token = 'forged-token'
  const forgedRes = await fetch(`${base}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(forgedEvent),
  })
  assert.equal(forgedRes.status, 403, 'token 不匹配的事件必须拒绝')
  ok('伪造事件（token 不匹配）返回 403')

  const noTokenRes = await fetch(`${base}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ schema: '2.0', header: { event_type: 'im.message.receive_v1' }, event: {} }),
  })
  assert.equal(noTokenRes.status, 403, '不带 token 的事件必须拒绝')
  ok('缺少 Verification Token 的事件返回 403')

  const persistedEvent = eventMessage(OPEN_ID, '借', 'om_restart_persistent')
  persistedEvent.header.event_id = 'ev_restart_persistent'
  const sentBeforePersistentEvent = sent.length
  const firstDelivery = await fetch(`${base}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(persistedEvent),
  })
  assert.equal(firstDelivery.status, 200)
  assert.equal(sent.length, sentBeforePersistentEvent + 1)
  server.kill()
  await once(server, 'exit')
  server = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: String(APP_PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr.on('data', () => {})
  server.stdout.on('data', () => {})
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`)
      if (res.ok) break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  const replayAfterRestart = await fetch(`${base}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(persistedEvent),
  })
  assert.equal(replayAfterRestart.status, 200)
  assert.equal(sent.length, sentBeforePersistentEvent + 1, '进程重启后同一事件也不得再次发卡')
  ok('飞书消息幂等记录跨服务进程重启保留')

  const unauthRes = await fetch(`${base}/api/feishu/status`)
  assert.equal(unauthRes.status, 401)
  ok('状态接口未登录返回 401')

  // 12.5 姓名登记：通讯录读不到姓名时不能用「飞书用户xxxxxx」当领用人
  nameLookupFails = true
  const strangerId = 'ou_stranger_abcd12'
  await mutateState((draft) => {
    draft.assets.push({
      id: 'A-009',
      name: '旧笔记本',
      category: '笔记本电脑',
      purchaseDate: '2023-01-01',
      location: '1F',
      owner: '',
      borrower: '飞书用户abcd12',
      returned: false,
      status: '借出',
      feishuOpenId: strangerId,
    })
    return null
  })

  await handleFeishuEvent(eventMessage(strangerId, '借'))
  card = lastCard()
  assert.match(cardText(card), /需要先登记姓名/, '读不到姓名时应先要求登记')
  ok('通讯录取不到姓名时先要求登记，不再用「飞书用户xxxxxx」当领用人')

  const blocked = await handleFeishuEvent(eventCard(strangerId, { action: 'list' }))
  assert.match(String(blocked.body?.toast?.content ?? ''), /我是/, '未登记姓名时点按钮应被引导去登记')
  ok('未登记姓名的用户点按钮会被引导先登记')

  await handleFeishuEvent(eventMessage(strangerId, '我是 王五'))
  card = lastCard()
  assert.match(cardText(card), /姓名已登记/)
  let after = await readStoredState()
  assert.equal(after.state.feishuUserLinks[strangerId]?.name, '王五')
  assert.equal(
    after.state.assets.find((item) => item.id === 'A-009')?.borrower,
    '王五',
    '历史借用记录的领用人应一并改名',
  )
  ok('回复「我是 王五」登记成功，并回填历史借用记录')

  await handleFeishuEvent(eventMessage(strangerId, '我的'))
  card = lastCard()
  assert.match(cardText(card), /王五|旧笔记本/, '登记后应能正常使用「我的」')
  ok('登记姓名后机器人恢复正常使用')

  nameLookupFails = false
  server.kill()

  // 13. 加密推送（Encrypt Key）路径：这版从未被真正跑过，用真实 AES 往返验证
  const ENCRYPT_KEY = 'zcadmin-test-encrypt-key'
  const encServer = spawn(process.execPath, ['server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(APP_PORT + 1),
      HOST: '127.0.0.1',
      FEISHU_ENCRYPT_KEY: ENCRYPT_KEY,
      FEISHU_VERIFICATION_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  encServer.stderr.on('data', () => {})
  encServer.stdout.on('data', () => {})
  const encBase = `http://127.0.0.1:${APP_PORT + 1}`
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${encBase}/api/health`)
      if (res.ok) break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  const { createCipheriv, createHash, randomBytes } = await import('node:crypto')
  function feishuEncrypt(plain) {
    const key = createHash('sha256').update(ENCRYPT_KEY).digest()
    const iv = randomBytes(16)
    const cipher = createCipheriv('aes-256-cbc', key, iv)
    const body = Buffer.concat([iv, cipher.update(JSON.stringify(plain), 'utf8'), cipher.final()])
    return { encrypt: body.toString('base64') }
  }

  /**
   * 飞书生产环境的真实报文格式：明文 = random(16B) + msg_len(4B, 大端) + msg + key(16B)。
   * 之前只支持裸 JSON，接上真实飞书会解密失败（表现为后台「请求地址校验失败」或事件全 403），
   * 这条用例专门守住该格式。
   */
  function feishuEncryptOfficial(plain) {
    const keyHash = createHash('sha256').update(ENCRYPT_KEY).digest()
    const msg = Buffer.from(JSON.stringify(plain), 'utf8')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(msg.length, 0)
    const payload = Buffer.concat([randomBytes(16), lenBuf, msg, keyHash.subarray(0, 16)])
    const iv = randomBytes(16)
    const cipher = createCipheriv('aes-256-cbc', keyHash, iv)
    return { encrypt: Buffer.concat([iv, cipher.update(payload), cipher.final()]).toString('base64') }
  }

  const encChallenge = await fetch(`${encBase}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(feishuEncrypt({ type: 'url_verification', challenge: 'enc-challenge' })),
  })
  assert.equal(encChallenge.status, 200)
  assert.equal((await encChallenge.json()).challenge, 'enc-challenge')
  ok('加密推送的 challenge 能正确解密并回应')

  const plainOnEncServer = await fetch(`${encBase}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'url_verification', challenge: 'plain-should-fail' }),
  })
  assert.equal(plainOnEncServer.status, 403, '配了 Encrypt Key 后明文必须拒绝')
  ok('配了 Encrypt Key 后明文事件被拒（防绕过加密）')

  const wrongKeyBody = (() => {
    const key = createHash('sha256').update('another-key').digest()
    const iv = randomBytes(16)
    const cipher = createCipheriv('aes-256-cbc', key, iv)
    const body = Buffer.concat([iv, cipher.update(JSON.stringify({ type: 'url_verification', challenge: 'x' }), 'utf8'), cipher.final()])
    return { encrypt: body.toString('base64') }
  })()
  const wrongKeyRes = await fetch(`${encBase}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(wrongKeyBody),
  })
  assert.equal(wrongKeyRes.status, 403, '用错误的 Encrypt Key 加密应解不开')
  ok('错误 Encrypt Key 的密文被拒')

  // 加密的真实业务事件：应能落到数据库
  const encMsg = await fetch(`${encBase}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(feishuEncrypt(eventMessage('ou_enc_user_0001', '帮助'))),
  })
  assert.equal(encMsg.status, 200)
  ok('加密的消息事件被正常受理')

  // 飞书生产报文格式（带 random + 长度头 + key 尾巴）必须能解密
  const officialMsg = await fetch(`${encBase}/api/feishu/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(feishuEncryptOfficial(eventMessage('ou_enc_user_0002', '帮助'))),
  })
  assert.equal(officialMsg.status, 200, '飞书官方报文格式应能解密，返回 403 说明解密兼容性有问题')
  ok('飞书生产格式（random+长度头）的密文能正确解密')

  encServer.kill()

  // 12. 每天 18:00 的管理员「应还未还」卡
  {
    const { runDueTodayReminder } = await import('../server/feishu-loan.mjs')
    await mutateState((draft) => {
      draft.feishuUserLinks['ou_admin_0001'] = { name: '王管理', boundAt: new Date().toISOString() }
      draft.feishuSettings.digestRecipients = ['王管理']
      draft.feishuSettings.dueReminderEnabled = true
      draft.feishuSettings.lastDueReminderDate = ''
      const target = draft.assets.find((item) => item.id === 'A-003')
      Object.assign(target, {
        borrower: '李四',
        dueDate: today,
        returned: false,
        status: '借出',
        feishuOpenId: '',
      })
    })

    const first = await runDueTodayReminder({ force: true })
    assert.equal(first.sent, 1, '应给管理员推一张待还卡')
    assert.equal(first.todayDue, 1, '今天到期未还应计入')
    const payload = JSON.stringify(sent[sent.length - 1])
    assert.ok(payload.includes('待还设备提醒'), '卡片标题应体现待还')
    assert.ok(payload.includes('李四'), '卡片应列出借用人')
    assert.ok(payload.includes('A-003'), '卡片应列出资产编号')

    // 同一天再跑：已推送过就不重复轰炸
    const second = await runDueTodayReminder()
    assert.equal(second.skipped, true, '同日重复调用应跳过')
    assert.equal(second.reason, '今日已推送')

    // 今天就还了 → 18:00 不该再有内容
    await mutateState((draft) => {
      draft.feishuSettings.lastDueReminderDate = ''
      const target = draft.assets.find((item) => item.id === 'A-003')
      Object.assign(target, { returned: true, status: '在库', borrower: '' })
    })
    const third = await runDueTodayReminder()
    assert.equal(third.skipped, true, '已归还不应再提醒')
    assert.ok(
      third.reason.startsWith('今天没有应还未还的设备'),
      '空内容应说明今天与未来窗口内都没有到期',
    )

    // 明天到期也要进卡：管理员要提前一天知道该催谁
    await mutateState((draft) => {
      draft.feishuSettings.lastDueReminderDate = ''
      const target = draft.assets.find((item) => item.id === 'A-003')
      const tomorrow = new Date()
      tomorrow.setDate(tomorrow.getDate() + 1)
      const pad = (n) => String(n).padStart(2, '0')
      const dueKey = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`
      Object.assign(target, {
        borrower: '李四',
        dueDate: dueKey,
        returned: false,
        status: '借出',
        feishuOpenId: '',
      })
    })
    const soon = await runDueTodayReminder({ force: true })
    assert.equal(soon.sent, 1, '明天到期也应给管理员推卡')
    assert.equal(soon.dueSoon, 1, '明天到期应计入即将到期')
    assert.equal(soon.todayDue, 0, '明天到期不应计入今天应还')
    const soonPayload = JSON.stringify(sent[sent.length - 1])
    assert.ok(soonPayload.includes('即将到期'), '卡片应出现即将到期分区')
    ok('每天 18:00 的应还未还提醒：今天到期与即将到期都推，已归还与重复调用自动跳过')
  }

  console.log(`\n全部 ${passed} 项通过`)
}

try {
  await main()
  stub.close()
  process.exit(0)
} catch (error) {
  stub.close()
  console.error('\n测试失败：', error)
  process.exit(1)
}
