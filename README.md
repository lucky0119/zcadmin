# zcadmin

栖点资产管理系统（Vue 3、Ant Design Vue、Node.js 与 MySQL）。前端通过 Node.js API 读写数据，MySQL 凭据仅在服务端配置，不会发送到浏览器。

## Recommended IDE Setup

[VS Code](https://code.visualstudio.com/) + [Vue (Official)](https://marketplace.visualstudio.com/items?itemName=Vue.volar) (and disable Vetur).

## Recommended Browser Setup

- Chromium-based browsers (Chrome, Edge, Brave, etc.):
  - [Vue.js devtools](https://chromewebstore.google.com/detail/vuejs-devtools/nhdogjmejiglipccpnnnanhbledajbpd)
  - [Turn on Custom Object Formatter in Chrome DevTools](http://bit.ly/object-formatters)
- Firefox:
  - [Vue.js devtools](https://addons.mozilla.org/en-US/firefox/addon/vue-js-devtools/)
  - [Turn on Custom Object Formatter in Firefox DevTools](https://fxdx.dev/firefox-devtools-custom-object-formatters/)

## Type Support for `.vue` Imports in TS

TypeScript cannot handle type information for `.vue` imports by default, so we replace the `tsc` CLI with `vue-tsc` for type checking. In editors, we need [Volar](https://marketplace.visualstudio.com/items?itemName=Vue.volar) to make the TypeScript language service aware of `.vue` types.

## Customize configuration

See [Vite Configuration Reference](https://vite.dev/config/).

## Project Setup

```sh
pnpm install
cp .env.example .env.local
```

编辑 `.env.local`，填写 MySQL 密码和 `ADMIN_PASSWORD`。MySQL 中需预先创建 `yhasset` 数据库，并确保数据库用户具有建表、查询、新增、更新及删除权限。服务首次连接时会自动创建资产、借还记录、设置、会话、飞书事件幂等、审计归档和初始化状态表；旧版 `zcadmin_state` 表或 `data/site-data.json` 会在新表为空时迁移。资产与借还记录按记录分行保存，设置按类型存储；新数据库默认从空数据开始，不会自动写入演示资产。

### Compile and Hot-Reload for Development

```sh
pnpm dev
```

`pnpm dev` 同时启动 Vite 前端和 Node.js API 服务。开发 API 默认监听 `3001` 端口，Vite 将 `/api` 请求代理到该服务；开发登录账号为 `admin`，初始密码由 `.env.local` 中的 `ADMIN_PASSWORD` 配置。

### Production Deployment

```sh
pnpm build
pnpm start
```

生产服务默认监听 `0.0.0.0:3000`，并同时提供构建后的前端和 `/api`。需要 Node.js `22.18+` 或 `24.12+`。请在运行环境或 `.env.local` 中配置 MySQL 连接变量以及强 `ADMIN_PASSWORD`（它只作为**初始密码**，生产环境缺少时会拒绝启动）。MySQL 默认端口为 `3306`；可用 `HOST`、`PORT` 和 `MYSQL_*` 变量调整服务及数据库连接。`DATA_FILE` 仅用于隔离的服务端 API 测试。

### Type-Check, Compile and Minify for Production

```sh
pnpm build
```

### Run Unit Tests with [Vitest](https://vitest.dev/)

```sh
pnpm test:unit
```

### Run Node.js API Tests

```sh
pnpm test:server
```

## 管理员密码

管理员账号固定为 `admin`，登录后可在「系统设置 → 安全设置 → 管理员密码」自助修改：

- **改完立即生效**，无需重启服务。密码以 scrypt 哈希存在数据库 `zcadmin_settings` 表的 `adminCredentials` 记录里。
- **改密只保留当前设备的会话**，其他已登录设备会被强制下线。
- 环境变量 `ADMIN_PASSWORD` 变为**兜底密码**：只有数据库里读不到自定义密码时才用它。所以首次部署后即使不配强密码也能启动（生产仍强制要求存在），但建议上线后第一件事就是去后台改掉。
- **忘记密码**：删除 `zcadmin_settings` 里 `setting_key = 'adminCredentials'` 的记录并重启，密码回退到 `ADMIN_PASSWORD`。
  ```sql
  DELETE FROM zcadmin_settings WHERE setting_key = 'adminCredentials';
  ```
- 该字段（含哈希）不会通过任何 API 下发，`GET /api/state` 等接口均会剔除。
- 服务端会话只将令牌的 SHA-256 哈希和会话信息保存到 MySQL，支持服务重启及多实例共享；明确启用的本地 JSON 测试模式使用权限为 `0600` 的独立运行时文件。

## 操作审计归档与飞书幂等

- 审计日志在一年内保留于活动设置记录；后台每日自动把更早记录转存到 `zcadmin_audit_archive`，审计页面仍会合并查询活动与归档记录。归档不会自动删除。
- 飞书事件按 `message_id`（消息）或 `event_id`（卡片事件）持久化去重，记录保留 24 小时，并使用处理租约避免多实例同时执行同一事件。
- 定时到期通知会先持久化当天推送尝试状态。网络失败时送达结果可能未知，因此当天不自动重试以避免重复消息；日志会区分网络、HTTP、响应格式和飞书业务错误。管理员可通过“测试推送”手动验证通道。

## 飞书领用（员工免登录申请借用 / 归还）

员工在飞书里跟自建应用机器人对话即可用，不用登录后台；审批仍在本系统「领用归还 → 领用审批」完成，结果私信推回申请人。

**服务端需要的环境变量**（只读环境变量，不落库、不下发前端）：

| 变量 | 必填 | 说明 |
|---|---|---|
| `FEISHU_APP_ID` | 是 | 应用 App ID（`cli_` 开头） |
| `FEISHU_APP_SECRET` | 是 | 应用 App Secret |
| `FEISHU_VERIFICATION_TOKEN` | 二选一 | 飞书开放平台「事件与回调 → 加密策略」里的 Verification Token |
| `FEISHU_ENCRYPT_KEY` | 二选一 | 同上。配了它飞书会加密推送，解密成功即证明来源 |
| `FEISHU_API_BASE` | 否 | 默认 `https://open.feishu.cn`，仅测试时指向本地假服务 |
| `FEISHU_PUBLIC_EVENTS_URL` | 否 | 反代/内网部署时显式指定公网事件地址（只影响页面展示的提示值） |

> **两项校验值都不配时，事件入口只放行飞书保存回调地址的那次 `url_verification` 请求，真实消息一律 403。** 这是防伪造申请的兜底，别当成 bug。

**飞书后台要做的三件事**

1. 「事件与回调 → 事件订阅」填请求地址：`https://<你的域名>/api/feishu/events`
2. 订阅事件：`接收消息 im.message.receive_v1`、`卡片回传交互 card.action.trigger`
3. 权限：`im:message`（发消息）、`im:message:send_as_bot`、`contact:user.base:readonly`（取姓名）；发版并开放可用范围，把机器人加进群或允许单聊

**员工指令**

| 指令 | 行为 |
|---|---|
| `借` | 列出可领用设备（按 CPU 性能降序），点「申请这台」选归还日期提交 |
| `借 A-012` | 按资产编号或名称直接定位 |
| `我的` | 查看自己借用中的设备，一键归还 |
| `帮助` | 显示说明 |

**本地验证（不需要真实凭证、不联网）**

```sh
npm run test:feishu
```

用本地 HTTP 服务冒充 `open.feishu.cn`，断言真正发出去的卡片 JSON、申请落库、审批回推、归还释放、伪造事件 403 等 16 项。

## CPU 性能评级与录入辅助

硬件资产台账的「CPU 性能」列由本地缓存的 PassMark CPU Mark 分数实时计算，**不需要往资产表里加字段**。

| 项目 | 说明 |
|---|---|
| 数据缓存 | `src/data/cpuBenchmarks.ts`（4555 款 CPU，由 PassMark 的 high/mid/low 三个榜单合并去重） |
| 匹配逻辑 | `src/services/cpuBenchmarks.ts` |
| 视觉映射 | `src/services/cpuDisplay.ts`（档位配色、刻度位置、查询缓存） |
| 共用组件 | `src/views/home/components/CpuScoreCell.vue` |
| 分档阈值 | 旗舰 ≥30000 / 高性能 ≥20000 / 良好 ≥12000 / 主流 ≥6000 / 基础 ≥3000 / 入门 <3000 |

**展示范围**：硬件资产台账（办公设备 / 服务器设备）与领用归还页（管理员台账、普通用户可领用资产）共用同一个单元格组件，同一型号在两处显示完全一致。非电脑设备（显示器、打印机等）显示 `—`；电脑设备未填 CPU 时也显示 `—`，悬浮提示补录。

**视觉表达**：分数为主、档位为辅，下方一条六段刻度条表示所处档位（点亮段数即档位），颜色由冷到暖对应由强到弱（紫、蓝、青、石板灰、琥珀、浅灰）。悬浮可看匹配到的基准型号、库内排名与数据快照日期。

**录入辅助**：登记/编辑资产时，文本字段（品牌型号、CPU、内存、存放位置、使用人等）会根据台账已有值给出自动补全候选，让新录入向既有口径收敛；CPU 字段在输入时即时评级，录对直接显示「良好 · 15,649 分」，录错提示疑似型号（例如 `75030U` → 建议核对 `7530U`），但**不自动改写用户输入**。

台账里的 CPU 是自由文本，匹配前会做归一化：纠正 `Inter(R)` 拼写、补全 `i5 1240p` → `i5-1240P`、识别 `1115G4` 这类「数字+字母+数字」型号、解析 `2 × Xeon Silver 4210` 的物理路数（性能按路数折算）。

匹配不到时显示「未收录」，悬浮可看到疑似型号提示，不做模糊猜分。

排行榜数据是**一次性本地缓存**，固化在 `src/data/cpuBenchmarks.ts` 中，不提供在线更新脚本，运行时不访问外网。需要换版时手工替换该文件后重新构建即可：

```sh
# 替换 src/data/cpuBenchmarks.ts 后
pnpm build
```

> 基准数据版权归 PassMark Software，仅作内部资产评级参考。

### Run End-to-End Tests with [Playwright](https://playwright.dev)

```sh
# Install browsers for the first run
npx playwright install

# When testing on CI, must build the project first
pnpm build

# Runs the end-to-end tests
pnpm test:e2e
# Runs the tests only on Chromium
pnpm test:e2e --project=chromium
# Runs the tests of a specific file
pnpm test:e2e tests/example.spec.ts
# Runs the tests in debug mode
pnpm test:e2e --debug
```

### Lint with [ESLint](https://eslint.org/)

```sh
pnpm lint
```
