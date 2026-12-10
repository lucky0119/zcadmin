/**
 * 一次性数据修复：把库里与到期日矛盾的 status 拉回派生值。
 *
 * 背景：status 是「到期日 + 提醒窗口」的派生值，但历史上被当成可编辑字段存库，
 * 于是攒下一批自相矛盾的记录（列表按到期日显示「即将到期」，导出/统计读 status 却是「正常」）。
 * 新版服务端已在写入/导入时归一，这个脚本只处理存量的存量脏值。
 *
 * 用法（在 .61 上，env 由 /etc/sysconfig/zcadmin 提供）：
 *   node /tmp/repair-virtual-status.mjs           # 只报告，不写库
 *   node /tmp/repair-virtual-status.mjs --apply   # 真正写回
 */
import mysql from '/opt/zcadmin/node_modules/mysql2/promise.js'
import { withDerivedVirtualStatus } from '/opt/zcadmin/server/expiry-status.mjs'

const APPLY = process.argv.includes('--apply')

const missing = ['MYSQL_HOST', 'MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD'].filter(
  (key) => process.env[key] === undefined,
)
if (missing.length) {
  console.error(`缺少环境变量：${missing.join(', ')}（先 source /etc/sysconfig/zcadmin）`)
  process.exit(1)
}

const connection = await mysql.createConnection({
  host: process.env.MYSQL_HOST,
  port: Number(process.env.MYSQL_PORT || 3306),
  database: process.env.MYSQL_DATABASE,
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
})

const [rows] = await connection.query(
  "SELECT setting_json FROM zcadmin_settings WHERE setting_key = 'virtualAssets'",
)
if (!rows.length) {
  console.error('库里没有 virtualAssets 设置行')
  process.exit(1)
}

const raw = rows[0].setting_json
const records = typeof raw === 'string' ? JSON.parse(raw) : raw

const fixed = []
const next = records.map((record) => {
  const result = withDerivedVirtualStatus(record)
  if (result.changed) {
    fixed.push({ id: record.id, name: record.name, expiryDate: record.expiryDate, from: result.from, to: result.to })
    return result.record
  }
  return record
})

console.log(`虚拟资产总数：${records.length}`)
console.log(`status 与到期日不一致：${fixed.length}`)
for (const item of fixed) {
  console.log(`  ${item.id} ${item.name} 到期 ${item.expiryDate || '(空)'} : ${item.from} → ${item.to}`)
}

if (!fixed.length) {
  await connection.end()
  process.exit(0)
}

if (!APPLY) {
  console.log('\n[dry-run] 未写库，加 --apply 执行修复')
  await connection.end()
  process.exit(0)
}

await connection.query(
  "UPDATE zcadmin_settings SET setting_json = ? WHERE setting_key = 'virtualAssets'",
  [JSON.stringify(next)],
)
console.log(`\n[applied] 已写回 ${records.length} 条，修正 ${fixed.length} 条`)
await connection.end()
