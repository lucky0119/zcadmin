import { config, validateConfig } from './config.mjs'
import { createAppServer } from './routes.mjs'
import { startNotificationScheduler } from './notifications.mjs'
import { startAuditArchiver } from './audit.mjs'
import { startFeishuLongConnection } from './feishu-ws.mjs'

validateConfig()

const server = createAppServer()
startNotificationScheduler()
startAuditArchiver()

server.listen(config.port, config.host, () => {
  console.info(`Asset server listening at http://${config.host}:${config.port}`)
  console.info(
    config.useFileStorage
      ? `Persistent data file: ${config.dataFile}`
      : 'Persistent storage: MySQL',
  )
  // 长连接不阻塞 HTTP 启动；失败会按 5s→60s 退避自动重连
  startFeishuLongConnection()
})
