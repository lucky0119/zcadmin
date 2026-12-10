import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { config, isFeishuConfigured } from './config.mjs'
import { httpError, isRecord, parseCookies, readJson, sendJson } from './http-helpers.mjs'
import { appendAudit, operatorName } from './audit.mjs'
import {
  createSession,
  destroySession,
  getSession,
  hashPassword,
  revokeSessions,
  verifyAdminPassword,
  verifyPassword,
} from './auth.mjs'
import {
  defaultState,
  initializeStoredState,
  mutateState,
  readAuditLogs,
  readStoredState,
} from './state-store.mjs'
import {
  describeAssetListProblem,
  describeAssetProblem,
  describeLendableProblem,
  isAsset,
  isKeyboardMouseRecord,
  isLendableAsset,
  isValidDateOnly,
  localDateKey,
  validAssets,
  validDisplayPreferences,
  validKeyboardMouseRecords,
  validLogs,
  validPasswordNotes,
  validSitePreferences,
  validSoftwareAssets,
  validUsername,
  validVirtualAssets,
} from './validation.mjs'
import { serveStatic } from './static.mjs'
import { withDerivedSoftwareStatus, withDerivedVirtualStatus } from './expiry-status.mjs'
import { sendTestNotification } from './notifications.mjs'
import { checkFeishuConnection, decodeEventBody, getAppCallbackInfo } from './feishu.mjs'
import { getFeishuLongConnectionState } from './feishu-ws.mjs'
import {
  feishuEventProbe,
  noteEventKind,
  scheduleProbePersist,
  setEventProbePersistHook,
} from './feishu-probe.mjs'
import {
  handleFeishuEvent,
  isPlaceholderName,
  notifyLoanRequestReviewed,
  runCronTask,
  runDailyDigest,
  saveUserName,
  sendFeishuTestCard,
  unbindFeishuUser,
} from './feishu-loan.mjs'

function sessionCookieHeader(token, request) {
  const secure =
    request.socket.encrypted || request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
  return `${config.sessionCookie}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800${secure}`
}

/** 操作人显示名：优先取用户档案里的 displayName，缺失时回退登录账号 */

async function handleHealth(response) {
  try {
    if (!config.useFileStorage) await readStoredState()
    // storage 供设置页展示真实存储方式，避免前端写死「MySQL」（开发模式下是 JSON 文件）
    sendJson(response, 200, { ok: true, storage: config.useFileStorage ? 'file' : 'mysql' })
  } catch (error) {
    console.error('Storage health check failed:', error)
    sendJson(response, 503, { ok: false, error: '数据库连接失败，请检查 MySQL 配置和数据库权限' })
  }
}

async function handlePublicSitePreferences(response) {
  try {
    const current = await readStoredState()
    sendJson(response, 200, {
      siteTitle: current.state.sitePreferences.siteTitle,
      logoDataUrl: current.state.sitePreferences.logoDataUrl,
    })
  } catch (error) {
    console.error('Unable to read public site settings:', error)
    sendJson(response, 500, { error: '读取网站设置失败' })
  }
}

async function handleLogin(request, response) {
  try {
    const body = await readJson(request)
    if (!isRecord(body) || typeof body.username !== 'string' || typeof body.password !== 'string') {
      sendJson(response, 401, { error: '账号或密码不正确，请重试' })
      return
    }
    const username = body.username.trim()
    let role = null
    if (username === 'admin') {
      // 后台改过密码就用库里的哈希，否则回退环境变量 ADMIN_PASSWORD
      const current = await readStoredState()
      if (verifyAdminPassword(body.password, current.state.adminCredentials?.passwordHash)) {
        role = 'admin'
      }
    } else {
      const current = await readStoredState()
      const user = (current.state.users || []).find((item) => item.username === username)
      if (user && verifyPassword(body.password, user.passwordHash)) {
        role = user.role === 'manager' ? 'manager' : 'user'
      }
    }
    if (!role) {
      sendJson(response, 401, { error: '账号或密码不正确，请重试' })
      return
    }
    const token = await createSession(username, role)
    sendJson(
      response,
      200,
      { authenticated: true, role, username },
      {
        'Set-Cookie': sessionCookieHeader(token, request),
      },
    )
  } catch (error) {
    sendJson(response, error.statusCode || 400, { error: error.message })
  }
}

const MIN_ADMIN_PASSWORD_LENGTH = 8
const MAX_ADMIN_PASSWORD_LENGTH = 64

/** 管理员账号的安全现状：密码来自环境变量还是后台改过，什么时候改的 */
async function handleAdminSecurityGet(response) {
  const current = await readStoredState()
  const credentials = current.state.adminCredentials || {}
  sendJson(response, 200, {
    hasCustomPassword: Boolean(credentials.passwordHash),
    updatedAt: typeof credentials.updatedAt === 'string' ? credentials.updatedAt : '',
    updatedBy: typeof credentials.updatedBy === 'string' ? credentials.updatedBy : '',
    minLength: MIN_ADMIN_PASSWORD_LENGTH,
    maxLength: MAX_ADMIN_PASSWORD_LENGTH,
  })
}

async function handleAdminPasswordChange(request, response, session) {
  try {
    const body = await readJson(request)
    if (
      !isRecord(body) ||
      typeof body.currentPassword !== 'string' ||
      typeof body.newPassword !== 'string'
    ) {
      sendJson(response, 400, { error: '请填写当前密码与新密码' })
      return
    }
    const { currentPassword, newPassword } = body
    if (
      newPassword.length < MIN_ADMIN_PASSWORD_LENGTH ||
      newPassword.length > MAX_ADMIN_PASSWORD_LENGTH
    ) {
      sendJson(response, 400, {
        error: `新密码长度需在 ${MIN_ADMIN_PASSWORD_LENGTH}-${MAX_ADMIN_PASSWORD_LENGTH} 位之间`,
      })
      return
    }
    if (newPassword !== newPassword.trim()) {
      sendJson(response, 400, { error: '新密码不能以空格开头或结尾' })
      return
    }
    if (newPassword === currentPassword) {
      sendJson(response, 400, { error: '新密码不能与当前密码相同' })
      return
    }
    const current = await readStoredState()
    if (!verifyAdminPassword(currentPassword, current.state.adminCredentials?.passwordHash)) {
      sendJson(response, 400, { error: '当前密码不正确' })
      return
    }
    const passwordHash = hashPassword(newPassword)
    await mutateState((draft) => {
      draft.adminCredentials = {
        passwordHash,
        updatedAt: new Date().toISOString(),
        updatedBy: session.username,
      }
      appendAudit(draft, session, '修改管理员密码', '设置', session.username)
      return draft.adminCredentials
    })
    // 只保留当前这台设备的会话，其他设备的登录立刻失效，避免旧密码的会话残留
    const revokedSessions = await revokeSessions('admin', session.token)
    sendJson(response, 200, { ok: true, revokedSessions })
  } catch (error) {
    sendJson(response, error.statusCode || 400, { error: error.message })
  }
}

async function handleSessionStatus(request, response) {
  const session = await getSession(request)
  if (!session) {
    sendJson(response, 200, { authenticated: false })
    return
  }
  sendJson(response, 200, { authenticated: true, role: session.role, username: session.username })
}

async function handleLogout(request, response) {
  const token = parseCookies(request.headers.cookie)[config.sessionCookie]
  await destroySession(token)
  sendJson(
    response,
    200,
    { authenticated: false },
    {
      'Set-Cookie': `${config.sessionCookie}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
    },
  )
}

// ---- 需要登录的 API（普通用户可访问） ----

async function handleUserState(response) {
  const current = await readStoredState()
  // 普通用户只看设备可用性与归属，价格、供应商等敏感字段一律不下发。
  // cpu / deviceType 属于设备规格，且是「可领用资产」列表判断 CPU 性能的依据，因此放行。
  // serialNumber 是领用归还页按序列号搜索、核对实物的依据，同样放行。
  const assets = current.state.assets.map(
    ({
      id,
      name,
      category,
      assetClass,
      status,
      condition,
      borrower,
      loanDate,
      dueDate,
      returned,
      location,
      department,
      cpu,
      deviceType,
      serialNumber,
    }) => ({
      id,
      name,
      category,
      assetClass,
      status,
      condition,
      borrower,
      loanDate,
      dueDate,
      returned,
      location,
      department,
      cpu,
      deviceType,
      serialNumber,
    }),
  )
  sendJson(response, 200, {
    assets,
    loanRequests: current.state.loanRequests,
    sitePreferences: current.state.sitePreferences,
    displayPreferences: current.state.displayPreferences,
  })
}

async function handleLoanRequests(request, response, session, canManage) {
  if (request.method === 'GET') {
    const current = await readStoredState()
    const requests = canManage
      ? current.state.loanRequests
      : current.state.loanRequests.filter((item) => item.requestedBy === session?.username)
    sendJson(response, 200, requests)
    return
  }

  const body = await readJson(request)
  if (!isRecord(body) || typeof body.assetId !== 'string' || !body.assetId.trim()) {
    sendJson(response, 400, { error: '领用申请数据无效' })
    return
  }
  const borrower = typeof body.borrower === 'string' ? body.borrower.trim() : ''
  if (!borrower || borrower.length > 30) {
    sendJson(response, 400, { error: '请填写领用人姓名（不超过 30 字）' })
    return
  }
  if (!isValidDateOnly(body.dueDate) || body.dueDate < localDateKey()) {
    sendJson(response, 400, { error: '预计归还时间无效，不能早于今天' })
    return
  }
  const result = await mutateState((draft) => {
    const asset = draft.assets.find((item) => item.id === body.assetId.trim())
    if (!asset) throw httpError('资产不存在或已被删除', 404)
    if (!isLendableAsset(asset)) throw httpError('该资产当前不可申请领用', 409)
    if (draft.loanRequests.some((item) => item.assetId === asset.id && item.status === '待审批')) {
      throw httpError('该资产已有待审批的领用申请', 409)
    }
    const requestRecord = {
      id: `${Date.now()}-${randomBytes(4).toString('hex')}`,
      assetId: asset.id,
      assetName: asset.name,
      // 审批表格展示用快照：资产后续变更不影响历史申请记录
      serialNumber: typeof asset.serialNumber === 'string' ? asset.serialNumber : '',
      brandModel: typeof asset.brandModel === 'string' && asset.brandModel.trim()
        ? asset.brandModel.trim()
        : [asset.brand, asset.model].filter((item) => typeof item === 'string' && item.trim()).join(' '),
      cpu: typeof asset.cpu === 'string' ? asset.cpu : '',
      borrower,
      dueDate: body.dueDate,
      requestedBy: session?.username || '',
      requestedAt: new Date().toISOString(),
      status: '待审批',
      reviewedAt: '',
    }
    draft.loanRequests.unshift(requestRecord)
    return requestRecord
  })
  sendJson(response, 200, result)
  // 页面提交的领用申请也即时通知飞书管理员；推送失败不影响申请结果
  void runDailyDigest().catch((error) => {
    console.error('[feishu] 新申请待办推送失败：', error.message)
  })
}

async function handleLoanReview(request, response, loanReview, session) {
  const body = await readJson(request)
  if (!isRecord(body) || !['approve', 'reject'].includes(body.action)) {
    sendJson(response, 400, { error: '审批操作无效' })
    return
  }
  const id = decodeURIComponent(loanReview[1])
  const result = await mutateState((draft) => {
    const record = draft.loanRequests.find((item) => item.id === id)
    if (!record) throw httpError('领用申请不存在', 404)
    if (record.status !== '待审批') throw httpError('该申请已审批完成', 409)
    record.status = body.action === 'approve' ? '已批准' : '已拒绝'
    record.reviewedAt = new Date().toISOString()
    record.reviewedBy = operatorName(draft, session)
    appendAudit(
      draft,
      session,
      body.action === 'approve' ? '批准领用申请' : '拒绝领用申请',
      '领用申请',
      record.borrower,
      record.id,
    )
    if (body.action !== 'approve') return record
    const index = draft.assets.findIndex((asset) => asset.id === record.assetId)
    if (index < 0) throw httpError('资产已不存在，无法批准该申请', 409)
    const asset = draft.assets[index]
    if (!isLendableAsset(asset)) throw httpError('资产当前状态已变化，无法批准该申请', 409)
    const approved = {
      ...asset,
      borrower: record.borrower,
      loanDate: localDateKey(),
      dueDate: record.dueDate,
      returned: false,
      status: '借出',
      // 记录飞书 open_id，归还时按 open_id 精确匹配本人，避免重名误判
      feishuOpenId: record.feishuOpenId || '',
    }
    draft.assets[index] = approved
    draft.loanLogs.unshift({
      id: `${Date.now()}-${randomBytes(4).toString('hex')}`,
      action: '领用',
      assetId: approved.id,
      assetName: approved.name,
      borrower: record.borrower,
      operator: operatorName(draft, session),
      eventAt: new Date().toISOString(),
      dueDate: record.dueDate,
    })
    return record
  })
  // 飞书来源的申请把审批结果私信回推给申请人；失败只记日志，不影响审批结果
  if (result?.source === 'feishu') {
    void notifyLoanRequestReviewed(result, body.action)
  }
  sendJson(response, 200, result)
}

async function handleUserCreate(request, response, session) {
  const body = await readJson(request)
  const requestedRole = body.role === 'manager' ? 'manager' : 'user'
  if (
    !validUsername(body.username) ||
    !isRecord(body) ||
    typeof body.password !== 'string' ||
    body.password.length < 4 ||
    body.password.length > 100 ||
    typeof body.displayName !== 'string' ||
    !body.displayName.trim() ||
    body.displayName.length > 30
  ) {
    sendJson(response, 400, {
      error: '用户数据无效：账号 2-30 字符且不能为 admin，密码至少 4 位，姓名不能为空',
    })
    return
  }
  const username = body.username.trim()
  const created = await mutateState((draft) => {
    if (draft.users.some((item) => item.username === username)) {
      throw httpError('该账号已存在', 409)
    }
    const user = {
      username,
      displayName: body.displayName.trim(),
      passwordHash: hashPassword(body.password),
      role: requestedRole,
    }
    draft.users.push(user)
    appendAudit(draft, session, '创建用户', '用户', user.displayName, user.username)
    return user
  })
  const { passwordHash: _hash, ...safeUser } = created
  sendJson(response, 200, safeUser)
}

/**
 * 下发 state 前剔除管理员凭据。
 * passwordHash 是 scrypt 哈希，但没有理由让它出现在任何响应体里。
 */
function stripAdminSecrets(state) {
  const { adminCredentials: _adminCredentials, ...rest } = state
  return rest
}

async function handleStateGet(response) {
  const current = await readStoredState()
  const state = stripAdminSecrets(current.state)
  sendJson(response, 200, {
    ...state,
    softwareAssets: Array.isArray(state.softwareAssets) ? state.softwareAssets : [],
    virtualAssets: Array.isArray(state.virtualAssets) ? state.virtualAssets : [],
    keyboardMouseRecords: Array.isArray(state.keyboardMouseRecords)
      ? state.keyboardMouseRecords
      : [],
    initialized: current.initialized,
  })
}

async function handleStateInitialize(request, response) {
  const body = await readJson(request)
  const current = await readStoredState()
  if (!current.initialized) {
    if (
      !isRecord(body) ||
      !validAssets(body.assets) ||
      !validLogs(body.loanLogs) ||
      !validDisplayPreferences(body.displayPreferences) ||
      !validSitePreferences(body.sitePreferences) ||
      (body.softwareAssets !== undefined && !validSoftwareAssets(body.softwareAssets)) ||
      (body.virtualAssets !== undefined && !validVirtualAssets(body.virtualAssets)) ||
      (body.keyboardMouseRecords !== undefined &&
        !validKeyboardMouseRecords(body.keyboardMouseRecords))
    ) {
      sendJson(response, 400, { error: '初始化数据格式无效' })
      return
    }
    const next = {
      ...defaultState(),
      assets: body.assets,
      loanLogs: body.loanLogs,
      softwareAssets: body.softwareAssets ?? [],
      virtualAssets: body.virtualAssets ?? [],
      keyboardMouseRecords: body.keyboardMouseRecords ?? [],
      displayPreferences: body.displayPreferences,
      sitePreferences: body.sitePreferences,
      assetColumnPreferences: isRecord(body.assetColumnPreferences)
        ? body.assetColumnPreferences
        : defaultState().assetColumnPreferences,
    }
    const initialized = await initializeStoredState(next)
    sendJson(response, 200, { ...stripAdminSecrets(initialized.state), initialized: true })
    return
  }
  sendJson(response, 200, { ...stripAdminSecrets(current.state), initialized: true })
}

async function handleStatePatch(request, response, session) {
  const body = await readJson(request)
  if (!isRecord(body)) {
    sendJson(response, 400, { error: '设置格式无效' })
    return
  }
  for (const [key, value] of Object.entries(body)) {
    if (key === 'displayPreferences' && !validDisplayPreferences(value)) {
      sendJson(response, 400, { error: '显示偏好格式无效' })
      return
    }
    if (key === 'sitePreferences' && !validSitePreferences(value)) {
      sendJson(response, 400, { error: '站点设置格式无效' })
      return
    }
    if (key === 'assetColumnPreferences' && !isRecord(value)) {
      sendJson(response, 400, { error: '字段显示设置格式无效' })
      return
    }
    if (key === 'passwordNotes' && !validPasswordNotes(value)) {
      sendJson(response, 400, { error: '密码笔记格式无效' })
      return
    }
    if (
      key === 'notificationPreferences' &&
      (!isRecord(value) ||
        typeof value.enabled !== 'boolean' ||
        typeof value.webhookUrl !== 'string' ||
        typeof value.daysBefore !== 'number' ||
        !Number.isInteger(value.daysBefore) ||
        value.daysBefore < 0 ||
        value.daysBefore > 365)
    ) {
      sendJson(response, 400, { error: '提醒推送设置格式无效' })
      return
    }
    if (
      !['displayPreferences', 'sitePreferences', 'assetColumnPreferences', 'notificationPreferences', 'passwordNotes'].includes(key)
    ) {
      sendJson(response, 400, { error: `不支持更新字段：${key}` })
      return
    }
  }
  const next = await mutateState((draft) => {
    const { notificationPreferences, ...otherPreferences } = body
    Object.assign(draft, otherPreferences)
    if (notificationPreferences) {
      draft.notificationPreferences = {
        ...draft.notificationPreferences,
        ...notificationPreferences,
      }
    }
    appendAudit(draft, session, '修改系统设置', '设置', Object.keys(body).join('、'))
    return draft
  })
  sendJson(response, 200, stripAdminSecrets(next))
}

async function handleAssetUpsert(request, response, session) {
  const body = await readJson(request)
  if (!isAsset(body)) {
    sendJson(response, 400, { error: describeAssetProblem(body) || '资产数据格式无效' })
    return
  }
  const assets = await mutateState((draft) => {
    const index = draft.assets.findIndex((asset) => asset.id === body.id)
    if (index < 0) draft.assets.unshift(body)
    else draft.assets[index] = body
    appendAudit(draft, session, index < 0 ? '新增资产' : '编辑资产', '资产', body.name, body.id)
    return draft.assets
  })
  sendJson(response, 200, assets)
}

async function handleAssetDelete(id, response, session) {
  const assets = await mutateState((draft) => {
    const index = draft.assets.findIndex((asset) => asset.id === id)
    if (index < 0) throw httpError('资产不存在或已被删除', 404)
    const [removed] = draft.assets.splice(index, 1)
    appendAudit(draft, session, '删除资产', '资产', removed?.name ?? id, id)
    return draft.assets
  })
  sendJson(response, 200, assets)
}

async function handleAssetBatchUpdate(request, response, session) {
  const body = await readJson(request)
  if (
    !isRecord(body) ||
    !Array.isArray(body.ids) ||
    body.ids.length === 0 ||
    body.ids.length > 200 ||
    !body.ids.every((id) => typeof id === 'string' && id) ||
    !isRecord(body.patch)
  ) {
    sendJson(response, 400, { error: '批量更新参数无效' })
    return
  }
  const allowedStatuses = ['在用', '闲置', '维修中', '已报废', '报废', '在库', '已领用', '借出']
  const patch = {}
  if (allowedStatuses.includes(body.patch.status)) patch.status = body.patch.status
  for (const field of ['department', 'owner', 'location']) {
    if (typeof body.patch[field] !== 'string') continue
    const value = body.patch[field].trim()
    // 批量修改会一次影响几十上百条记录，禁止把已有的 owner/location 抹成空值，避免误操作丢数据；
    // 单条新建/编辑允许为空（公共设备无固定负责人），两者的口径差异是刻意的。department 允许清空
    if (!value && field !== 'department') {
      sendJson(response, 400, {
        error: `${field === 'owner' ? '负责人' : '存放位置'}不能为空`,
      })
      return
    }
    patch[field] = value.slice(0, 100)
  }
  if (Object.keys(patch).length === 0) {
    sendJson(response, 400, { error: '没有可更新的字段' })
    return
  }
  const result = await mutateState((draft) => {
    const ids = new Set(body.ids)
    let count = 0
    draft.assets = draft.assets.map((asset) => {
      if (!ids.has(asset.id)) return asset
      count += 1
      return { ...asset, ...patch }
    })
    appendAudit(draft, session, '批量更新资产', '资产', `${count} 项资产`, JSON.stringify(patch))
    return { assets: draft.assets, count }
  })
  sendJson(response, 200, result)
}

async function handleAssetTransaction(request, response, session) {
  const body = await readJson(request)
  if (
    !isRecord(body) ||
    !isAsset(body.asset) ||
    !['领用', '归还'].includes(body.action) ||
    typeof body.borrower !== 'string'
  ) {
    sendJson(response, 400, { error: '资产借还数据格式无效' })
    return
  }
  const borrower = body.borrower.trim()
  if (!borrower) {
    sendJson(response, 400, { error: '借用人不能为空' })
    return
  }
  const result = await mutateState((draft) => {
    const index = draft.assets.findIndex((asset) => asset.id === body.asset.id)
    const current = index < 0 ? undefined : draft.assets[index]
    let transactionAsset
    if (body.action === '领用') {
      // 与 isLendableAsset 同口径：returned 缺省（历史/导入数据）也按「未归还」处理
      if (current?.borrower?.trim() && current.returned !== true) {
        throw httpError('该资产已被领用，请刷新后重试', 409)
      }
      if (body.asset.borrower?.trim() !== borrower) {
        throw httpError('领用人信息与资产档案不一致', 400)
      }
      // 领用资格只有一份规则（server/lendable.mjs）。判定时把「本次要写入的借用人」摘掉，
      // 否则即将借出的记录会被自己判成「已被占用」；owner（独占使用人）等条件照常生效。
      const lendableProblem = describeLendableProblem({
        ...(current ?? body.asset),
        borrower: '',
        returned: true,
      })
      if (lendableProblem) throw httpError(lendableProblem, 409)
      if (
        !isValidDateOnly(body.asset.loanDate) ||
        (body.asset.dueDate &&
          (!isValidDateOnly(body.asset.dueDate) || body.asset.dueDate < body.asset.loanDate))
      ) {
        throw httpError('领用日期或预计归还日期无效', 400)
      }
      transactionAsset = body.asset
    } else {
      if (!current?.borrower?.trim() || current.returned) {
        throw httpError('该资产当前没有未归还的领用记录', 409)
      }
      if (current.borrower.trim() !== borrower) {
        throw httpError('借用人信息已变更，请刷新后重试', 409)
      }
      transactionAsset = {
        ...current,
        borrower: '',
        loanDate: '',
        dueDate: '',
        returned: true,
        // 归还后状态要跟着回去，否则台账会出现「状态借出但领用人空白」的鬼记录
        status: current.status === '借出' ? '在库' : current.status,
        // 原本没有这个字段就别新增（undefined 会被 JSON 序列化丢弃），保持接口形状不变
        feishuOpenId: current.feishuOpenId === undefined ? undefined : '',
      }
    }
    if (index < 0) draft.assets.unshift(transactionAsset)
    else draft.assets[index] = transactionAsset
    const log = {
      id: `${Date.now()}-${randomBytes(4).toString('hex')}`,
      action: body.action,
      assetId: transactionAsset.id,
      assetName: transactionAsset.name,
      borrower,
      operator: operatorName(draft, session),
      eventAt: new Date().toISOString(),
      dueDate: body.action === '领用' ? transactionAsset.dueDate || '' : '',
    }
    draft.loanLogs.unshift(log)
    appendAudit(draft, session, `${body.action}资产`, '资产', transactionAsset.name, transactionAsset.id)
    return { assets: draft.assets, log }
  })
  sendJson(response, 200, result)
}

async function handleSoftwareAssetUpsert(request, response, session) {
  const body = await readJson(request)
  if (!isRecord(body)) {
    sendJson(response, 400, { error: '软件资产数据格式无效' })
    return
  }
  if (!validSoftwareAssets([body])) {
    sendJson(response, 400, {
      error: '软件资产数据格式无效：请检查授权总数、已用授权与到期日',
    })
    return
  }
  const softwareAssets = await mutateState((draft) => {
    if (!Array.isArray(draft.softwareAssets)) draft.softwareAssets = []
    const index = draft.softwareAssets.findIndex((item) => item.id === body.id)
    if (index < 0) draft.softwareAssets.unshift(body)
    else draft.softwareAssets[index] = body
    appendAudit(draft, session, index < 0 ? '新增软件资产' : '编辑软件资产', '软件资产', body.name, body.id)
    return draft.softwareAssets
  })
  sendJson(response, 200, softwareAssets)
}

async function handleSoftwareAssetDelete(id, response, session) {
  const softwareAssets = await mutateState((draft) => {
    const removed = (draft.softwareAssets ?? []).find((item) => item.id === id)
    draft.softwareAssets = (draft.softwareAssets ?? []).filter((item) => item.id !== id)
    appendAudit(draft, session, '删除软件资产', '软件资产', removed?.name ?? id, id)
    return draft.softwareAssets
  })
  sendJson(response, 200, softwareAssets)
}

async function handleVirtualAssetUpsert(request, response, session) {
  const body = await readJson(request)
  if (!isRecord(body)) {
    sendJson(response, 400, { error: '虚拟资产数据格式无效' })
    return
  }
  if (!validVirtualAssets([body])) {
    sendJson(response, 400, {
      error: '虚拟资产数据格式无效：请检查分类、有效期与到期提醒设置',
    })
    return
  }
  // 状态是「到期日 + 提醒窗口」的派生值，不接受调用方自报；写入前统一归一，
  // 避免把与到期日矛盾的状态存进库（历史上攒了 17 条这种记录）
  const record = withDerivedVirtualStatus(body).record
  const virtualAssets = await mutateState((draft) => {
    if (!Array.isArray(draft.virtualAssets)) draft.virtualAssets = []
    const index = draft.virtualAssets.findIndex((item) => item.id === record.id)
    if (index < 0) draft.virtualAssets.unshift(record)
    else draft.virtualAssets[index] = record
    appendAudit(
      draft,
      session,
      index < 0 ? '新增虚拟资产' : '编辑虚拟资产',
      '虚拟资产',
      record.name,
      record.id,
    )
    return draft.virtualAssets
  })
  sendJson(response, 200, virtualAssets)
}

async function handleVirtualAssetDelete(id, response, session) {
  const virtualAssets = await mutateState((draft) => {
    const removed = (draft.virtualAssets ?? []).find((item) => item.id === id)
    draft.virtualAssets = (draft.virtualAssets ?? []).filter((item) => item.id !== id)
    appendAudit(draft, session, '删除虚拟资产', '虚拟资产', removed?.name ?? id, id)
    return draft.virtualAssets
  })
  sendJson(response, 200, virtualAssets)
}

async function handleKeyboardMouseUpsert(request, response, session) {
  const body = await readJson(request)
  if (!isKeyboardMouseRecord(body)) {
    sendJson(response, 400, {
      error: '键鼠登记数据格式无效：请检查姓名、鼠标款式、键盘型号与电脑类型',
    })
    return
  }
  const records = await mutateState((draft) => {
    if (!Array.isArray(draft.keyboardMouseRecords)) draft.keyboardMouseRecords = []
    const index = draft.keyboardMouseRecords.findIndex((item) => item.id === body.id)
    if (index < 0) draft.keyboardMouseRecords.unshift(body)
    else draft.keyboardMouseRecords[index] = body
    appendAudit(draft, session, index < 0 ? '新增键鼠登记' : '编辑键鼠登记', '键鼠登记', body.name, body.id)
    return draft.keyboardMouseRecords
  })
  sendJson(response, 200, records)
}

async function handleKeyboardMouseDelete(id, response, session) {
  const records = await mutateState((draft) => {
    const removed = (draft.keyboardMouseRecords ?? []).find((item) => item.id === id)
    draft.keyboardMouseRecords = (draft.keyboardMouseRecords ?? []).filter((item) => item.id !== id)
    appendAudit(draft, session, '删除键鼠登记', '键鼠登记', removed?.name ?? id, id)
    return draft.keyboardMouseRecords
  })
  sendJson(response, 200, records)
}

/**
 * 批量导入与恢复备份共用的归一：status 由到期日派生，不信任文件里带的值。
 * 只对虚拟资产/软件资产生效，其他台账没有派生状态。
 */
function normalizeExpiryStatusList(records, field) {
  if (!Array.isArray(records)) return records
  const normalizers = {
    virtualAssets: withDerivedVirtualStatus,
    softwareAssets: withDerivedSoftwareStatus,
  }
  const derive = normalizers[field]
  if (!derive) return records
  return records.map((record) => derive(record).record)
}

function mergeImportedRecords(current, incoming) {
  const next = [...current]
  const created = []
  let updated = 0
  for (const record of incoming) {
    const index = next.findIndex((item) => item.id === record.id)
    if (index < 0) created.push(record)
    else {
      next[index] = record
      updated += 1
    }
  }
  return { records: [...created, ...next], created: created.length, updated }
}

async function handleDataImport(request, response, session) {
  const body = await readJson(request)
  const allowedFields = new Set([
    'assets',
    'softwareAssets',
    'virtualAssets',
    'keyboardMouseRecords',
  ])
  if (
    !isRecord(body) ||
    Object.keys(body).length === 0 ||
    Object.keys(body).some((key) => !allowedFields.has(key))
  ) {
    sendJson(response, 400, { error: '导入数据格式无效' })
    return
  }
  const validators = [
    ['assets', validAssets, '硬件资产'],
    ['softwareAssets', validSoftwareAssets, '软件资产'],
    ['virtualAssets', validVirtualAssets, '虚拟资产'],
    ['keyboardMouseRecords', validKeyboardMouseRecords, '键鼠登记'],
  ]
  for (const [field, validate, label] of validators) {
    if (body[field] === undefined) continue
    if (!Array.isArray(body[field])) {
      sendJson(response, 400, { error: `${label}列表格式无效` })
      return
    }
    if (body[field].length > 1000) {
      sendJson(response, 413, { error: `${label}单次最多导入 1000 条` })
      return
    }
    if (!validate(body[field])) {
      sendJson(response, 400, { error: `${label}数据无效或编号重复，请检查字段、日期和数量` })
      return
    }
  }
  if (!validators.some(([field]) => Array.isArray(body[field]) && body[field].length > 0)) {
    sendJson(response, 400, { error: '没有可导入的数据行' })
    return
  }

  const result = await mutateState((draft) => {
    const counts = {}
    for (const [field, label] of [
      ['assets', '硬件资产'],
      ['softwareAssets', '软件资产'],
      ['virtualAssets', '虚拟资产'],
      ['keyboardMouseRecords', '键鼠登记'],
    ]) {
      const incoming = normalizeExpiryStatusList(body[field], field)
      if (!incoming?.length) continue
      const collection = Array.isArray(draft[field]) ? draft[field] : []
      const merged = mergeImportedRecords(collection, incoming)
      draft[field] = merged.records
      counts[field] = { created: merged.created, updated: merged.updated }
      appendAudit(
        draft,
        session,
        `批量导入${label}`,
        label,
        `${incoming.length} 条记录`,
        `新增 ${merged.created} 条，更新 ${merged.updated} 条`,
      )
    }
    return { counts }
  })
  sendJson(response, 200, result)
}

async function handleSnapshot(request, response, session) {
  const body = await readJson(request)
  if (!isRecord(body) || !validAssets(body.assets) || !validLogs(body.loanLogs)) {
    const problem = isRecord(body) ? describeAssetListProblem(body.assets) : ''
    sendJson(response, 400, {
      error: problem ? `备份数据格式无效：${problem}` : '备份数据格式无效',
    })
    return
  }
  if (body.softwareAssets !== undefined && !validSoftwareAssets(body.softwareAssets)) {
    sendJson(response, 400, { error: '备份数据中的软件资产格式无效' })
    return
  }
  if (body.virtualAssets !== undefined && !validVirtualAssets(body.virtualAssets)) {
    sendJson(response, 400, { error: '备份数据中的虚拟资产格式无效' })
    return
  }
  if (
    body.keyboardMouseRecords !== undefined &&
    !validKeyboardMouseRecords(body.keyboardMouseRecords)
  ) {
    sendJson(response, 400, { error: '备份数据中的键鼠登记格式无效' })
    return
  }
  const next = await mutateState((draft) => {
    draft.assets = body.assets
    draft.loanLogs = body.loanLogs
    if (body.softwareAssets !== undefined) draft.softwareAssets = normalizeExpiryStatusList(body.softwareAssets, 'softwareAssets')
    if (body.virtualAssets !== undefined) draft.virtualAssets = normalizeExpiryStatusList(body.virtualAssets, 'virtualAssets')
    if (body.keyboardMouseRecords !== undefined)
      draft.keyboardMouseRecords = body.keyboardMouseRecords
    appendAudit(draft, session, '导入备份', '系统', '全量数据', `${body.assets.length} 条资产`)
    return draft
  })
  sendJson(response, 200, stripAdminSecrets(next))
}

async function handleReset(response, session) {
  const next = await mutateState((draft) => {
    appendAudit(draft, session, '清空业务数据', '系统', '全部台账')
    draft.assets = []
    draft.loanLogs = []
    draft.softwareAssets = []
    draft.virtualAssets = []
    draft.keyboardMouseRecords = []
    return draft.assets
  })
  sendJson(response, 200, next)
}

// ---- 飞书领用 ----

/**
 * 飞书事件到达探针。
 *
 * 「机器人发消息无应答」有两大类原因：飞书根本没推（后台没配事件/没发版/群里没@），
 * 或者推到了但被我们拒掉。前者在服务端毫无痕迹，只能靠这个探针把「有没有到过」
 * 变成一个可观测事实，否则每次排查都要翻 Caddy 日志猜。
 *
 * 探针本体在 feishu-probe.mjs：HTTP 回调与长连接共用，否则切到长连接后这里永远是 0。
 */

/**
 * 把探针快照写进 feishuSettings.probe（节流 500ms，fire-and-forget）。
 * 纯内存的探针一重启就归零，用户第二天回来看会以为「一直没推送过」，误导排查。
 */
setEventProbePersistHook(() => {
  mutateState((draft) => {
    if (!draft.feishuSettings || typeof draft.feishuSettings !== 'object') draft.feishuSettings = {}
    draft.feishuSettings.probe = {
      received: feishuEventProbe.received,
      businessEvents: feishuEventProbe.businessEvents,
      lastAt: feishuEventProbe.lastAt,
      lastBusinessAt: feishuEventProbe.lastBusinessAt,
      lastKind: feishuEventProbe.lastKind,
      lastOk: feishuEventProbe.lastOk,
      lastStatus: feishuEventProbe.lastStatus,
      lastReason: feishuEventProbe.lastReason,
      lastTransport: feishuEventProbe.lastTransport,
      kinds: feishuEventProbe.kinds.slice(-10),
      updatedAt: new Date().toISOString(),
    }
    return draft.feishuSettings.probe
  }).catch(() => {})
})

/** 触发落库；节流计时器在 feishu-probe.mjs 内，两条链路共用同一个 500ms 窗口 */
function persistEventProbe() {
  scheduleProbePersist()
}

function describeEventKind(payload) {
  if (payload?.type === 'url_verification') return 'url_verification'
  return payload?.header?.event_type || payload?.event?.type || payload?.type || 'unknown'
}

/**
 * 飞书事件推送入口。**不能依赖用户会话**：请求来自飞书服务器，没有 Cookie。
 * 安全性由 decodeEventBody（Verification Token + 可选 Encrypt Key 解密）保证。
 */
async function handleFeishuEventPush(request, response) {
  const forwarded = request.headers['x-forwarded-for']
  const ip = String(forwarded || request.socket?.remoteAddress || '')
    .split(',')[0]
    .trim()
  feishuEventProbe.received += 1
  feishuEventProbe.lastAt = new Date().toISOString()
  feishuEventProbe.lastIp = ip
  feishuEventProbe.lastTransport = 'http'
  feishuEventProbe.lastOpenIdTail = ''
  feishuEventProbe.lastText = ''
  feishuEventProbe.lastReason = ''

  let body
  try {
    body = await readJson(request)
  } catch (error) {
    feishuEventProbe.lastOk = false
    feishuEventProbe.lastStatus = 400
    feishuEventProbe.lastKind = 'invalid-json'
    feishuEventProbe.lastReason = error.message || '请求体格式无效'
    console.warn(`[feishu] 事件请求体无效（ip=${ip}）：${feishuEventProbe.lastReason}`)
    persistEventProbe()
    sendJson(response, 400, { error: error.message || '请求体格式无效' })
    return
  }
  const decoded = decodeEventBody(body, request.headers)
  if (!decoded.ok) {
    feishuEventProbe.lastOk = false
    feishuEventProbe.lastStatus = 403
    feishuEventProbe.lastKind = body?.encrypt ? 'encrypted-undecodable' : 'plaintext'
    feishuEventProbe.lastReason = decoded.reason
    console.warn(`[feishu] 事件校验失败（ip=${ip}）：${decoded.reason}`)
    persistEventProbe()
    sendJson(response, 403, { error: decoded.reason })
    return
  }
  // 安全兜底：一个校验手段都没配时，只放行飞书保存回调地址用的 challenge 请求。
  // 否则任何人只要 POST 这个公开端点就能凭空创建领用申请。
  const canVerify = Boolean(config.feishu.verificationToken || config.feishu.encryptKey)
  if (!canVerify && decoded.payload?.type !== 'url_verification') {
    console.warn('飞书事件被拒绝：未配置 FEISHU_VERIFICATION_TOKEN 或 FEISHU_ENCRYPT_KEY')
    sendJson(response, 403, {
      error: '服务端未配置 Verification Token 或 Encrypt Key，事件入口仅接受地址校验',
    })
    return
  }
  const payload = decoded.payload
  feishuEventProbe.lastKind = describeEventKind(payload)
  noteEventKind(feishuEventProbe.lastKind)
  feishuEventProbe.lastOpenIdTail = String(
    payload?.event?.sender?.sender_id?.open_id || payload?.event?.operator?.open_id || '',
  ).slice(-6)
  feishuEventProbe.lastText = String(
    (() => {
      try {
        return JSON.parse(payload?.event?.message?.content ?? '{}')?.text ?? ''
      } catch {
        return ''
      }
    })(),
  ).slice(0, 20)

  const result = await handleFeishuEvent(payload)
  const status = result.status ?? 200
  feishuEventProbe.lastOk = status < 400
  feishuEventProbe.lastStatus = status
  console.log(
    `[feishu] 收到事件 kind=${feishuEventProbe.lastKind} status=${status} ip=${ip} ` +
      `openId=…${feishuEventProbe.lastOpenIdTail || '-'} text="${feishuEventProbe.lastText}"`,
  )
  persistEventProbe()
  sendJson(response, status, result.body ?? {})
}

async function handleFeishuStatus(request, response) {
  const current = await readStoredState()
  const state = current.state
  const settings = state.feishuSettings ?? {}
  const proto = request.headers['x-forwarded-proto'] || (request.socket.encrypted ? 'https' : 'http')
  const host = request.headers['x-forwarded-host'] || request.headers.host || 'localhost'
  const links = state.feishuUserLinks && typeof state.feishuUserLinks === 'object' ? state.feishuUserLinks : {}
  const feishuRequests = (state.loanRequests ?? []).filter((item) => item.source === 'feishu')
  // 设置页每次刷新都要看到飞书后台的最新状态（改完配置不用等服务端重启）
  const appMeta = await getAppCallbackInfo({ fresh: true })
  sendJson(response, 200, {
    configured: isFeishuConfigured(),
    appId: config.feishu.appId ? `${config.feishu.appId.slice(0, 6)}****` : '',
    hasVerificationToken: Boolean(config.feishu.verificationToken),
    hasEncryptKey: Boolean(config.feishu.encryptKey),
    eventsUrl: config.feishu.publicEventsUrl || `${proto}://${host}${config.feishu.eventsPath}`,
    /** 飞书侧的回调配置；callbackType=websocket 时不会有任何 HTTP 推送 */
    appMeta,
    /** 本服务端的长连接状态：内网部署靠它收事件，和 appMeta.callbackType 必须对上 */
    longConnection: getFeishuLongConnectionState(),
    settings: {
      enabled: settings.enabled !== false,
      notifyOnReview: settings.notifyOnReview !== false,
      notifyOnReturn: settings.notifyOnReturn !== false,
      maxListSize: Number(settings.maxListSize) || 8,
      digestEnabled: settings.digestEnabled !== false,
      reminderDaysBefore:
        Number.isInteger(Number(settings.reminderDaysBefore)) &&
        Number(settings.reminderDaysBefore) >= 0 &&
        Number(settings.reminderDaysBefore) <= 30
          ? Number(settings.reminderDaysBefore)
          : 1,
      digestRecipients: Array.isArray(settings.digestRecipients)
        ? settings.digestRecipients.filter((item) => typeof item === 'string')
        : [],
      lastCronRuns: settings.lastCronRuns ?? {},
      /** 每天固定时点给管理员推「应还未还」卡（服务内置调度，不依赖 crontab） */
      dueReminder: {
        hour: config.feishu.dueReminderHour,
        enabled: settings.dueReminderEnabled !== false,
        lastDate: settings.lastDueReminderDate || '',
        lastAt: settings.lastDueReminderAt || '',
      },
    },
    boundUsers: Object.entries(links).map(([openId, link]) => ({
      // 仅系统管理员可见；open_id 是本应用内的用户标识，不含敏感信息
      openId,
      openIdTail: openId.slice(-6),
      // 占位名（飞书用户xxxxxx）等同于「未登记」，不要当成真实姓名展示
      name: isPlaceholderName(link?.name) ? '' : link.name,
      username: link?.username ?? '',
      linkedAt: link?.linkedAt ?? '',
      lastSeenAt: link?.lastSeenAt ?? '',
    })),
    stats: {
      total: feishuRequests.length,
      pending: feishuRequests.filter((item) => item.status === '待审批').length,
    },
    /** 飞书到底有没有把事件推过来 —— 排查「机器人无应答」的第一手证据 */
    lastEvent:
      feishuEventProbe.received > 0
        ? { ...feishuEventProbe, persisted: false }
        : settings.probe && typeof settings.probe === 'object'
          ? { ...settings.probe, persisted: true }
          : { ...feishuEventProbe, persisted: false },
  })
}

async function handleFeishuSettingsPatch(request, response, session) {
  const body = await readJson(request)
  if (!isRecord(body)) {
    sendJson(response, 400, { error: '参数格式无效' })
    return
  }
  const patch = {}
  for (const key of ['enabled', 'notifyOnReview', 'notifyOnReturn']) {
    if (body[key] === undefined) continue
    if (typeof body[key] !== 'boolean') {
      sendJson(response, 400, { error: `${key} 必须是布尔值` })
      return
    }
    patch[key] = body[key]
  }
  if (body.maxListSize !== undefined) {
    const size = Number(body.maxListSize)
    if (!Number.isInteger(size) || size < 1 || size > 20) {
      sendJson(response, 400, { error: '单次展示设备数量需为 1-20 之间的整数' })
      return
    }
    patch.maxListSize = size
  }
  if (body.digestEnabled !== undefined) {
    if (typeof body.digestEnabled !== 'boolean') {
      sendJson(response, 400, { error: 'digestEnabled 必须是布尔值' })
      return
    }
    patch.digestEnabled = body.digestEnabled
  }
  if (body.reminderDaysBefore !== undefined) {
    const days = Number(body.reminderDaysBefore)
    if (!Number.isInteger(days) || days < 0 || days > 30) {
      sendJson(response, 400, { error: '提醒提前天数需为 0-30 之间的整数' })
      return
    }
    patch.reminderDaysBefore = days
  }
  if (body.digestRecipients !== undefined) {
    if (
      !Array.isArray(body.digestRecipients) ||
      body.digestRecipients.some((item) => typeof item !== 'string' || !item.trim())
    ) {
      sendJson(response, 400, { error: '待办接收人必须是非空字符串数组' })
      return
    }
    patch.digestRecipients = [...new Set(body.digestRecipients.map((item) => item.trim()))].slice(0, 20)
  }
  if (Object.keys(patch).length === 0) {
    sendJson(response, 400, { error: '没有可更新的字段' })
    return
  }
  const next = await mutateState((draft) => {
    if (!draft.feishuSettings || typeof draft.feishuSettings !== 'object') draft.feishuSettings = {}
    Object.assign(draft.feishuSettings, patch)
    appendAudit(draft, session, '修改飞书领用设置', '设置', '飞书领用', JSON.stringify(patch))
    return draft.feishuSettings
  })
  sendJson(response, 200, { settings: next })
}

/** 定时任务入口：独立密钥鉴权，不依赖管理员 Cookie，供服务器 crontab 直接调用 */
async function handleFeishuCron(request, response) {
  if (!config.feishu.cronSecret) {
    sendJson(response, 503, { error: '未配置 FEISHU_CRON_SECRET，定时任务不可用' })
    return
  }
  if (String(request.headers['x-cron-secret'] ?? '') !== config.feishu.cronSecret) {
    sendJson(response, 401, { error: '定时任务密钥无效' })
    return
  }
  const body = await readJson(request).catch(() => ({}))
  const task = isRecord(body) && typeof body.task === 'string' ? body.task : 'all'
  if (!['all', 'loan-reminders', 'daily-digest', 'due-today'].includes(task)) {
    sendJson(response, 400, { error: 'task 必须是 all / loan-reminders / daily-digest / due-today' })
    return
  }
  try {
    const result = await runCronTask(task, { force: isRecord(body) && body.force === true })
    console.log(`[feishu-cron] task=${task} result=${JSON.stringify(result)}`)
    sendJson(response, 200, result)
  } catch (error) {
    console.error(`[feishu-cron] task=${task} 失败：`, error)
    sendJson(response, 500, { error: error.message })
  }
}

async function handleFeishuTest(request, response) {
  const body = await readJson(request).catch(() => ({}))
  const openId = isRecord(body) && typeof body.openId === 'string' ? body.openId.trim() : ''
  try {
    await checkFeishuConnection()
  } catch (error) {
    sendJson(response, 400, { error: error.message, connected: false })
    return
  }
  if (!openId) {
    sendJson(response, 200, {
      connected: true,
      sent: false,
      message: '应用凭证有效，可正常获取 tenant_access_token',
    })
    return
  }
  try {
    await sendFeishuTestCard(openId)
    sendJson(response, 200, { connected: true, sent: true })
  } catch (error) {
    sendJson(response, 400, { connected: true, sent: false, error: `卡片发送失败：${error.message}` })
  }
}

/**
 * 飞书用户姓名维护。飞书通讯录读取姓名需要额外权限，拿不到时管理员在这里手工指定，
 * 同时回填该 open_id 名下已有的借用记录，避免台账里一直挂着「飞书用户xxxxxx」。
 */
async function handleFeishuUserMaintain(request, response, openId, method, session) {
  if (!openId || !openId.startsWith('ou_')) {
    sendJson(response, 400, { error: 'open_id 格式不正确' })
    return true
  }
  if (method === 'DELETE') {
    await unbindFeishuUser(openId)
    await mutateState((draft) => {
      appendAudit(draft, session, '解除飞书用户绑定', '飞书用户', openId, openId)
    })
    sendJson(response, 200, { ok: true })
    return true
  }

  const body = await readJson(request).catch(() => ({}))
  const name = isRecord(body) && typeof body.name === 'string' ? body.name : ''
  try {
    const link = await saveUserName(openId, name, { by: session?.username || 'admin' })
    await mutateState((draft) => {
      appendAudit(draft, session, '修改飞书用户姓名', '飞书用户', link?.name || name, openId)
    })
    sendJson(response, 200, { ok: true, name: link?.name || name })
  } catch (error) {
    sendJson(response, 400, { error: error.message || '姓名保存失败' })
  }
  return true
}

// ---- 路由入口 ----

async function handleApiRequest(request, response) {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`)
  const method = request.method || 'GET'
  const pathname = url.pathname

  if (pathname === '/api/health' && method === 'GET') return handleHealth(response)
  if (pathname === '/api/public/site-preferences' && method === 'GET')
    return handlePublicSitePreferences(response)
  if (pathname === '/api/auth/login' && method === 'POST') return handleLogin(request, response)
  if (pathname === '/api/auth/session' && method === 'GET')
    return handleSessionStatus(request, response)
  if (pathname === '/api/auth/logout' && method === 'POST') return handleLogout(request, response)

  // 飞书事件推送必须早于会话校验：请求来自飞书服务器，不带 Cookie。
  if (pathname === config.feishu.eventsPath && method === 'POST') {
    return handleFeishuEventPush(request, response)
  }
  // 定时任务同样不带 Cookie，用独立密钥鉴权（在 handleFeishuCron 内部完成）
  if (pathname === '/api/feishu/cron' && method === 'POST') {
    return handleFeishuCron(request, response)
  }

  if (!pathname.startsWith('/api/')) return false

  const session = await getSession(request)
  if (!session) {
    sendJson(response, 401, { error: '登录已失效，请重新登录' })
    return true
  }
  const isAdmin = session.role === 'admin'
  // 资产管理员与系统管理员拥有资产维护权限；普通用户仅可自助申领
  const canManage = isAdmin || session.role === 'manager'

  try {
    if (pathname === '/api/user/state' && method === 'GET') return await handleUserState(response)
    if (pathname === '/api/loan-requests' && ['GET', 'POST'].includes(method))
      return await handleLoanRequests(request, response, session, canManage)

    // 管理员密码只能由系统管理员本人修改，资产管理员无权
    if (pathname === '/api/admin/security' && method === 'GET') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可查看账号安全信息' })
        return true
      }
      return await handleAdminSecurityGet(response)
    }
    if (pathname === '/api/admin/password' && method === 'POST') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可修改管理员密码' })
        return true
      }
      return await handleAdminPasswordChange(request, response, session)
    }

    const loanReview = pathname.match(/^\/api\/loan-requests\/([^/]+)\/review$/)
    if (loanReview && method === 'POST') {
      if (!canManage) {
        sendJson(response, 403, { error: '仅管理员或资产管理员可审批领用申请' })
        return true
      }
      return await handleLoanReview(request, response, loanReview, session)
    }

    // 飞书领用：状态查询与设置仅系统管理员可见（含 open_id 尾号等账号线索）
    if (pathname === '/api/feishu/status' && method === 'GET') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可查看飞书配置' })
        return true
      }
      return await handleFeishuStatus(request, response)
    }
    if (pathname === '/api/feishu/settings' && method === 'PATCH') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可修改飞书设置' })
        return true
      }
      return await handleFeishuSettingsPatch(request, response, session)
    }
    if (pathname === '/api/feishu/test' && method === 'POST') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可测试飞书连接' })
        return true
      }
      return await handleFeishuTest(request, response)
    }

    // 飞书用户姓名：通讯录权限不足时由管理员手工修正，同时回填历史借用记录
    const feishuUserMatch = pathname.match(/^\/api\/feishu\/users\/([^/]+)$/)
    if (feishuUserMatch && (method === 'PATCH' || method === 'DELETE')) {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可维护飞书用户' })
        return true
      }
      return await handleFeishuUserMaintain(request, response, decodeURIComponent(feishuUserMatch[1]), method, session)
    }

    if (pathname === '/api/users' && method === 'GET') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅管理员可查看用户列表' })
        return true
      }
      const current = await readStoredState()
      sendJson(
        response,
        200,
        current.state.users.map(({ passwordHash: _hash, ...rest }) => rest),
      )
      return true
    }
    if (pathname === '/api/users' && method === 'POST') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅管理员可添加用户' })
        return true
      }
      return await handleUserCreate(request, response, session)
    }
    const userDelete = pathname.match(/^\/api\/users\/([^/]+)$/)
    if (userDelete && method === 'DELETE') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅管理员可删除用户' })
        return true
      }
      const username = decodeURIComponent(userDelete[1])
      if (username !== 'admin') await revokeSessions(username)
      const users = await mutateState((draft) => {
        const removed = draft.users.find((item) => item.username === username)
        draft.users = draft.users.filter((item) => item.username !== username)
        appendAudit(draft, session, '删除用户', '用户', removed?.displayName ?? username, username)
        return draft.users
      })
      sendJson(
        response,
        200,
        users.map(({ passwordHash: _hash, ...rest }) => rest),
      )
      return true
    }

    if (!canManage) {
      sendJson(response, 403, { error: '普通用户无权访问该接口' })
      return true
    }

    if (pathname === '/api/audit-logs' && method === 'GET') {
      sendJson(response, 200, await readAuditLogs())
      return true
    }
    if (pathname === '/api/notifications/test' && method === 'POST') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可测试推送' })
        return true
      }
      try {
        sendJson(response, 200, await sendTestNotification())
      } catch (error) {
        sendJson(response, 400, { error: error.message })
      }
      return true
    }
    if (pathname === '/api/state' && method === 'GET') return await handleStateGet(response)
    if (pathname === '/api/state/initialize' && method === 'POST') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可初始化数据' })
        return true
      }
      return await handleStateInitialize(request, response)
    }
    if (pathname === '/api/state' && method === 'PATCH') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可修改系统设置' })
        return true
      }
      return await handleStatePatch(request, response, session)
    }
    if (pathname === '/api/assets' && method === 'POST')
      return await handleAssetUpsert(request, response, session)
    if (pathname === '/api/assets/batch-update' && method === 'POST')
      return await handleAssetBatchUpdate(request, response, session)
    const assetDelete = pathname.match(/^\/api\/assets\/([^/]+)$/)
    if (assetDelete && method === 'DELETE')
      return await handleAssetDelete(decodeURIComponent(assetDelete[1]), response, session)
    if (pathname === '/api/asset-transactions' && method === 'POST')
      return await handleAssetTransaction(request, response, session)
    if (pathname === '/api/software-assets' && method === 'POST')
      return await handleSoftwareAssetUpsert(request, response, session)
    const softwareDelete = pathname.match(/^\/api\/software-assets\/([^/]+)$/)
    if (softwareDelete && method === 'DELETE')
      return await handleSoftwareAssetDelete(decodeURIComponent(softwareDelete[1]), response, session)
    if (pathname === '/api/virtual-assets' && method === 'POST')
      return await handleVirtualAssetUpsert(request, response, session)
    const virtualDelete = pathname.match(/^\/api\/virtual-assets\/([^/]+)$/)
    if (virtualDelete && method === 'DELETE')
      return await handleVirtualAssetDelete(decodeURIComponent(virtualDelete[1]), response, session)
    if (pathname === '/api/keyboard-mouse' && method === 'POST')
      return await handleKeyboardMouseUpsert(request, response, session)
    const keyboardMouseDelete = pathname.match(/^\/api\/keyboard-mouse\/([^/]+)$/)
    if (keyboardMouseDelete && method === 'DELETE')
      return await handleKeyboardMouseDelete(decodeURIComponent(keyboardMouseDelete[1]), response, session)
    if (pathname === '/api/data-import' && method === 'POST') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可批量导入' })
        return true
      }
      return await handleDataImport(request, response, session)
    }
    if (pathname === '/api/snapshot' && method === 'PUT') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可导入备份' })
        return true
      }
      return await handleSnapshot(request, response, session)
    }
    if (pathname === '/api/reset' && method === 'POST') {
      if (!isAdmin) {
        sendJson(response, 403, { error: '仅系统管理员可清空数据' })
        return true
      }
      return await handleReset(response, session)
    }

    sendJson(response, 404, { error: 'API 不存在' })
    return true
  } catch (error) {
    console.error(`API ${method} ${pathname} failed:`, error)
    sendJson(response, error.statusCode || 500, {
      error: error.statusCode
        ? error.message
        : '服务器数据读写失败，请检查 MySQL 连接、数据库权限和数据格式',
    })
    return true
  }
}

export function createAppServer() {
  return createServer(async (request, response) => {
    try {
      // handleApiRequest 命中 /api 路径即视为已处理；各 handler 自己负责写出响应。
      const isApi = (request.url || '/').startsWith('/api/') || (request.url || '') === '/api'
      if (isApi) {
        await handleApiRequest(request, response)
        return
      }
      const method = request.method || 'GET'
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`)
      if (method === 'GET' || method === 'HEAD') {
        // serveStatic 自身负责写出响应（成功/400/404），返回值仅表示已处理。
        await serveStatic(url.pathname, response)
        return
      }
      sendJson(response, 405, { error: '不支持的请求方法' })
    } catch (error) {
      console.error('Unhandled request failure:', error)
      if (!response.headersSent) {
        sendJson(response, 500, { error: '服务器内部错误' })
      } else {
        response.end()
      }
    }
  })
}
