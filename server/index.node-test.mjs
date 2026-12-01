import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { appendAudit } from './audit.mjs'
import { postWebhook } from './notifications.mjs'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

async function findPort() {
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('Unable to allocate a test port')
  await new Promise((resolveClose, rejectClose) => listener.close((error) => error ? rejectClose(error) : resolveClose()))
  return address.port
}

async function startServer(port, dataFile) {
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_FILE: dataFile,
      ALLOW_FILE_STORAGE: '1',
      ADMIN_PASSWORD: 'test-password',
    },
    stdio: 'ignore',
  })
  const baseUrl = `http://127.0.0.1:${port}`
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Test server exited with code ${child.exitCode}`)
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      if (response.ok) return { child, baseUrl }
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50))
    }
  }
  child.kill()
  throw new Error('Test server did not start')
}

async function stopServer(child) {
  if (child.exitCode !== null) return
  child.kill('SIGTERM')
  await once(child, 'exit')
}

async function login(baseUrl) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'test-password' }),
  })
  assert.equal(response.status, 200)
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie)
  return cookie
}

test('authenticated API persists JSON data across server restarts', async () => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'zcadmin-server-test-'))
  const dataFile = join(dataDirectory, 'site-data.json')
  const port = await findPort()
  let running = await startServer(port, dataFile)

  try {
    const unauthenticatedSession = await fetch(`${running.baseUrl}/api/auth/session`)
    assert.deepEqual(await unauthenticatedSession.json(), { authenticated: false })
    const unauthorizedState = await fetch(`${running.baseUrl}/api/state`)
    assert.equal(unauthorizedState.status, 401)

    const badLogin = await fetch(`${running.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong' }),
    })
    assert.equal(badLogin.status, 401)

    let cookie = await login(running.baseUrl)
    const initialized = await fetch(`${running.baseUrl}/api/state/initialize`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assets: [],
        loanLogs: [],
        displayPreferences: { theme: 'light', density: 'comfortable' },
        sitePreferences: { siteTitle: '测试资产站点', logoDataUrl: '', adminDisplayName: '测试管理员' },
        assetColumnPreferences: { hardware: ['id'], network: ['id'], server: ['id'] },
      }),
    })
    assert.equal(initialized.status, 200)

    const asset = {
      id: 'SRV-TEST-1',
      name: '持久化测试服务器',
      category: '服务器',
      assetClass: 'server',
      location: '测试机房',
      owner: '平台组',
      purchaseDate: '2025-01-01',
      price: 2000,
      status: '在用',
    }
    const created = await fetch(`${running.baseUrl}/api/assets`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(asset),
    })
    assert.equal(created.status, 200)

    const updatedAsset = { ...asset, name: '已更新测试服务器' }
    const updated = await fetch(`${running.baseUrl}/api/assets`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(updatedAsset),
    })
    assert.equal(updated.status, 200)

    const checkoutAsset = {
      ...updatedAsset,
      borrower: '测试借用人',
      loanDate: '2026-11-11',
      dueDate: '2026-11-20',
      returned: false,
    }
    const checkout = await fetch(`${running.baseUrl}/api/asset-transactions`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset: checkoutAsset, action: '领用', borrower: '测试借用人' }),
    })
    assert.equal(checkout.status, 200)

    const duplicateCheckout = await fetch(`${running.baseUrl}/api/asset-transactions`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset: checkoutAsset, action: '领用', borrower: '测试借用人' }),
    })
    assert.equal(duplicateCheckout.status, 409)

    const returnedAsset = { ...checkoutAsset, borrower: '', loanDate: '', dueDate: '', returned: true }
    const returned = await fetch(`${running.baseUrl}/api/asset-transactions`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset: returnedAsset, action: '归还', borrower: '测试借用人' }),
    })
    assert.equal(returned.status, 200)

    const settings = await fetch(`${running.baseUrl}/api/state`, {
      method: 'PATCH',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sitePreferences: {
          siteTitle: '已更新资产站点',
          logoDataUrl: '',
          adminDisplayName: '测试管理员',
        },
      }),
    })
    assert.equal(settings.status, 200)

    const stateFile = JSON.parse(await readFile(dataFile, 'utf8'))
    assert.deepEqual(stateFile.assets, [returnedAsset])
    assert.equal(stateFile.loanLogs.length, 2)

    await stopServer(running.child)
    const cookieBeforeRestart = cookie
    running = await startServer(port, dataFile)
    assert.equal(
      (
        await fetch(`${running.baseUrl}/api/state`, {
          headers: { Cookie: cookieBeforeRestart },
        })
      ).status,
      200,
      '服务重启后原会话应仍有效',
    )
    cookie = await login(running.baseUrl)
    const persistedResponse = await fetch(`${running.baseUrl}/api/state`, { headers: { Cookie: cookie } })
    assert.equal(persistedResponse.status, 200)
    const persisted = await persistedResponse.json()
    assert.equal(persisted.sitePreferences.siteTitle, '已更新资产站点')
    assert.deepEqual(persisted.assets, [returnedAsset])
    assert.equal(persisted.loanLogs.length, 2)

    const deleted = await fetch(`${running.baseUrl}/api/assets/${asset.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    })
    assert.equal(deleted.status, 200)
    const finalState = await fetch(`${running.baseUrl}/api/state`, { headers: { Cookie: cookie } })
    assert.deepEqual((await finalState.json()).assets, [])

    const userCreated = await fetch(`${running.baseUrl}/api/users`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'delete-session-user',
        password: 'test-password',
        displayName: '待删除用户',
        role: 'user',
      }),
    })
    assert.equal(userCreated.status, 200)
    const userLogin = await fetch(`${running.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'delete-session-user', password: 'test-password' }),
    })
    assert.equal(userLogin.status, 200)
    const userCookie = userLogin.headers.get('set-cookie')?.split(';', 1)[0]
    assert.ok(userCookie)
    assert.equal(
      (await fetch(`${running.baseUrl}/api/user/state`, { headers: { Cookie: userCookie } })).status,
      200,
    )
    assert.equal(
      (
        await fetch(`${running.baseUrl}/api/users/delete-session-user`, {
          method: 'DELETE',
          headers: { Cookie: cookie },
        })
      ).status,
      200,
    )
    assert.equal(
      (await fetch(`${running.baseUrl}/api/user/state`, { headers: { Cookie: userCookie } })).status,
      401,
      '删除用户应立即撤销其会话',
    )
  } finally {
    await stopServer(running.child)
    await rm(dataDirectory, { recursive: true, force: true })
  }
})

test('audit history is not truncated at 500 entries', () => {
  const state = { users: [], auditLogs: [] }
  for (let index = 0; index < 501; index += 1) {
    appendAudit(state, { username: 'admin', role: 'admin' }, 'test', 'test', String(index))
  }
  assert.equal(state.auditLogs.length, 501)
})

test('webhook failures distinguish transport, HTTP and business errors', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => {
      throw new TypeError('connection refused')
    }
    await assert.rejects(postWebhook('https://webhook.invalid', 'test'), {
      kind: 'network',
    })

    globalThis.fetch = async () => new Response('upstream unavailable', { status: 503 })
    await assert.rejects(postWebhook('https://webhook.invalid', 'test'), {
      kind: 'http',
      status: 503,
    })

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: 19021, msg: 'rate limited' }), { status: 200 })
    await assert.rejects(postWebhook('https://webhook.invalid', 'test'), {
      kind: 'business',
      code: 19021,
    })

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ StatusCode: 0, StatusMessage: 'success' }), { status: 200 })
    await assert.doesNotReject(postWebhook('https://webhook.invalid', 'test'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('admin password change persists, drops other sessions and hides the hash', async () => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'zcadmin-admin-password-'))
  const dataFile = join(dataDirectory, 'site-data.json')
  const port = await findPort()
  const running = await startServer(port, dataFile)

  const NEW_PASSWORD = 'zcadmin-Strong-2026'

  async function changePassword(cookie, body) {
    return fetch(`${running.baseUrl}/api/admin/password`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async function loginWith(password) {
    return fetch(`${running.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password }),
    })
  }

  try {
    const anonymous = await fetch(`${running.baseUrl}/api/admin/security`)
    assert.equal(anonymous.status, 401)

    const currentCookie = await login(running.baseUrl)
    const otherCookie = await login(running.baseUrl)

    const before = await (
      await fetch(`${running.baseUrl}/api/admin/security`, { headers: { Cookie: currentCookie } })
    ).json()
    assert.equal(before.hasCustomPassword, false, '初始状态应沿用环境变量密码')
    assert.equal(before.minLength, 8)

    assert.equal(
      (await changePassword(currentCookie, { currentPassword: 'wrong', newPassword: NEW_PASSWORD })).status,
      400,
    )
    assert.equal(
      (await changePassword(currentCookie, { currentPassword: 'test-password', newPassword: 'short' })).status,
      400,
    )
    assert.equal(
      (
        await changePassword(currentCookie, {
          currentPassword: 'test-password',
          newPassword: 'test-password',
        })
      ).status,
      400,
    )

    const changed = await changePassword(currentCookie, {
      currentPassword: 'test-password',
      newPassword: NEW_PASSWORD,
    })
    assert.equal(changed.status, 200)
    assert.equal((await changed.json()).revokedSessions, 1, '另一台设备应被踢下线')

    // 当前会话保留，其他会话立即失效
    assert.equal((await fetch(`${running.baseUrl}/api/state`, { headers: { Cookie: currentCookie } })).status, 200)
    assert.equal((await fetch(`${running.baseUrl}/api/state`, { headers: { Cookie: otherCookie } })).status, 401)

    const state = await (await fetch(`${running.baseUrl}/api/state`, { headers: { Cookie: currentCookie } })).json()
    assert.equal('adminCredentials' in state, false, '下发 state 不能包含管理员密码哈希')

    const after = await (
      await fetch(`${running.baseUrl}/api/admin/security`, { headers: { Cookie: currentCookie } })
    ).json()
    assert.equal(after.hasCustomPassword, true)
    assert.ok(after.updatedAt)

    assert.equal((await loginWith('test-password')).status, 401, '旧密码必须失效')
    assert.equal((await loginWith(NEW_PASSWORD)).status, 200)
  } finally {
    await stopServer(running.child)
  }

  // 重启后新密码依然有效（已落库，不再依赖环境变量）
  const restartedPort = await findPort()
  const restarted = await startServer(restartedPort, dataFile)
  try {
    const newPasswordLogin = await fetch(`http://127.0.0.1:${restartedPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: NEW_PASSWORD }),
    })
    assert.equal(newPasswordLogin.status, 200)
    const envPasswordLogin = await fetch(`http://127.0.0.1:${restartedPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password' }),
    })
    assert.equal(envPasswordLogin.status, 401)
  } finally {
    await stopServer(restarted.child)
    await rm(dataDirectory, { recursive: true, force: true })
  }
})
