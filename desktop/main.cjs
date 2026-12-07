const { app, BrowserWindow, dialog, Menu, ipcMain } = require('electron')
const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')

const DEV = !app.isPackaged
const ROOT = DEV ? path.resolve(__dirname, '..') : process.resourcesPath
const WEB_DIR = path.join(ROOT, 'dist')
const SERVER_DIR = DEV ? path.join(ROOT, 'server') : path.join(ROOT, 'server')
const NODE_MODULES = DEV ? path.join(ROOT, 'node_modules') : path.join(ROOT, 'node_modules')

const PORT = 3000 + Math.floor(Math.random() * 2000)
const HOST = '127.0.0.1'

let backend = null
let mainWindow = null

ipcMain.handle('desktop:minimize', () => {
  mainWindow?.minimize()
})

ipcMain.handle('desktop:toggle-maximize', () => {
  if (!mainWindow) return false
  if (mainWindow.isMaximized()) mainWindow.unmaximize()
  else mainWindow.maximize()
  return mainWindow.isMaximized()
})

ipcMain.handle('desktop:is-maximized', () => Boolean(mainWindow?.isMaximized()))

ipcMain.handle('desktop:close', () => {
  mainWindow?.close()
})

function log(...args) {
  console.log('[zcadmin-desktop]', ...args)
}

function configPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json')
}

function loadConfig() {
  const defaults = {
    MYSQL_HOST: '192.168.99.61',
    MYSQL_PORT: '3306',
    MYSQL_DATABASE: 'yhasset',
    MYSQL_USER: 'zcadmin_desktop',
    MYSQL_PASSWORD: 'ZcAdmin@Desktop2026',
    ADMIN_PASSWORD: 'admin',
    NODE_ENV: 'production',
  }
  try {
    const file = configPath()
    if (fs.existsSync(file)) return { ...defaults, ...JSON.parse(fs.readFileSync(file, 'utf8')) }
  } catch (error) {
    log('读取配置失败，使用默认配置:', error.message)
  }
  return defaults
}

function startBackend() {
  const config = loadConfig()
  const env = {
    ...process.env,
    ...config,
    PORT: String(PORT),
    HOST,
    NODE_PATH: NODE_MODULES,
    // process.execPath 在 Electron 里是 Electron 本体；必须切成 Node 模式，
    // 否则会把 server/start.mjs 当成另一个桌面应用再次启动，形成递归。
    ELECTRON_RUN_AS_NODE: '1',
  }
  delete env.ALLOW_FILE_STORAGE
  delete env.DATA_FILE
  delete env.NODE_OPTIONS

  const entry = path.join(SERVER_DIR, 'start.mjs')
  if (!fs.existsSync(entry)) {
    throw new Error(`后端入口不存在: ${entry}`)
  }

  log('启动内置后端', `http://${HOST}:${PORT}`, `数据库 ${config.MYSQL_HOST}/${config.MYSQL_DATABASE}`)
  backend = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  backend.stdout.on('data', (chunk) => log('backend:', chunk.toString().trim()))
  backend.stderr.on('data', (chunk) => log('backend err:', chunk.toString().trim()))
  backend.on('exit', (code, signal) => {
    log('后端进程退出', { code, signal })
    backend = null
  })
}

async function waitForBackend(retries = 40) {
  for (let i = 0; i < retries; i += 1) {
    try {
      const res = await fetch(`http://${HOST}:${PORT}/api/health`)
      if (res.ok) return true
    } catch {
      // 尚未就绪
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return false
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    frame: false,
    title: '资产管理系统 · 桌面版',
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: '#eef1f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })

  Menu.setApplicationMenu(null)
  mainWindow.loadURL(`http://${HOST}:${PORT}/`)
  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(async () => {
  try {
    if (!fs.existsSync(WEB_DIR)) throw new Error(`前端资源不存在: ${WEB_DIR}`)
    startBackend()
    const ready = await waitForBackend()
    if (!ready) throw new Error('内置后端启动超时，请检查数据库配置')
    createWindow()
  } catch (error) {
    log('启动失败:', error.message)
    dialog.showErrorBox('启动失败', error.message)
    app.quit()
  }
})

app.on('window-all-closed', () => {
  if (backend && !backend.killed) backend.kill('SIGTERM')
  app.quit()
})

app.on('before-quit', () => {
  if (backend && !backend.killed) backend.kill('SIGTERM')
})
