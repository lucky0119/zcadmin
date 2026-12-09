<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import { feishuApi, type FeishuStatus } from '../services/feishuApi'

const loading = ref(false)
const saving = ref(false)
const testing = ref(false)
const sendingTo = ref('')
const status = ref<FeishuStatus | null>(null)
const draft = ref({
  enabled: true,
  notifyOnReview: true,
  notifyOnReturn: true,
  maxListSize: 8,
  digestEnabled: true,
  reminderDaysBefore: 1,
  digestRecipients: [] as string[],
})

const configured = computed(() => status.value?.configured === true)
const verified = computed(
  () => Boolean(status.value?.hasVerificationToken || status.value?.hasEncryptKey),
)
const dirty = computed(() => {
  const current = status.value?.settings
  if (!current) return false
  return (
    current.enabled !== draft.value.enabled ||
    current.notifyOnReview !== draft.value.notifyOnReview ||
    current.notifyOnReturn !== draft.value.notifyOnReturn ||
    current.maxListSize !== draft.value.maxListSize ||
    current.digestEnabled !== draft.value.digestEnabled ||
    current.reminderDaysBefore !== draft.value.reminderDaysBefore ||
    JSON.stringify(current.digestRecipients) !== JSON.stringify(draft.value.digestRecipients)
  )
})

/** 接收人下拉：用已绑定用户的姓名，不必抄 open_id */
const recipientOptions = computed(() =>
  (status.value?.boundUsers ?? [])
    .map((item) => item.name)
    .filter((name) => name && !draft.value.digestRecipients.includes(name))
    .map((name) => ({ value: name, label: name })),
)

const columns = [
  { title: '姓名', dataIndex: 'name', key: 'name', width: 140 },
  { title: '登录账号', dataIndex: 'username', key: 'username', width: 110 },
  { title: 'open_id 尾号', dataIndex: 'openIdTail', key: 'openIdTail', width: 120 },
  { title: '首次登记', dataIndex: 'linkedAt', key: 'linkedAt', width: 160 },
  { title: '最近使用', dataIndex: 'lastSeenAt', key: 'lastSeenAt', width: 160 },
  { title: '操作', key: 'action', width: 170 },
]

/** 姓名编辑弹窗：飞书通讯录权限不足时由管理员手工指定 */
const nameEdit = ref<{ openId: string; name: string; tail: string } | null>(null)
const savingName = ref(false)

function openNameEdit(record: { openId: string; openIdTail: string; name: string }) {
  nameEdit.value = { openId: record.openId, name: record.name || '', tail: record.openIdTail }
}

async function submitName() {
  if (!nameEdit.value) return
  const name = nameEdit.value.name.trim()
  if (!name) {
    void message.warning('请输入姓名')
    return
  }
  savingName.value = true
  try {
    await feishuApi.renameUser(nameEdit.value.openId, name)
    void message.success(`已改为「${name}」，其名下历史借用记录也已同步`)
    nameEdit.value = null
    await load()
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '保存姓名失败')
  } finally {
    savingName.value = false
  }
}

/**
 * 本服务端是否在用长连接收事件。
 * 内网部署没有公网入口，飞书只能通过 WS 下发事件，此时「请求地址」完全用不上。
 */
const longConnActive = computed(() => {
  const lc = status.value?.longConnection
  return Boolean(lc?.enabled && (lc.status === 'connected' || lc.status === 'reconnecting'))
})

/** 卡片按钮点击（card.action.trigger）走的是「回调配置」，和「事件配置」是两个独立的开关 */
const cardCallback = computed(() => {
  const meta = status.value?.appMeta
  const mode = String(meta?.callbackType || '')
  const subscribed = meta?.hasCardCallback === true
  if (!meta || !mode) return { state: 'unknown' as const, mode, subscribed }
  // 长连接已建立时，卡片回调同样走 WS，不再要求飞书往本站发 HTTP 请求
  if (longConnActive.value) {
    return subscribed
      ? { state: 'ok' as const, mode: 'websocket', subscribed }
      : { state: 'unsubscribed' as const, mode: 'websocket', subscribed }
  }
  if (mode === 'websocket') return { state: 'longConn' as const, mode, subscribed }
  if (!subscribed) return { state: 'unsubscribed' as const, mode, subscribed }
  return { state: 'ok' as const, mode, subscribed }
})

/**
 * 通讯录姓名自检：「获取用户基本信息」只开在用户身份时，
 * 机器人用的 tenant_access_token 读回来是没有 name 的残缺用户，会一直显示「飞书用户xxxxxx」。
 */
const nameScope = computed(() => {
  const meta = status.value?.appMeta
  if (!meta || meta.hasUserNameScopeTenant === undefined) return 'unknown' as const
  return meta.hasUserNameScopeTenant ? 'ok' as const : 'missing' as const
})

/** 飞书到底有没有推事件过来 —— 机器人「无应答」时先看这里 */
const probe = computed(() => {
  const meta = status.value?.appMeta
  const last = status.value?.lastEvent
  const lc = status.value?.longConnection
  const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString('zh-CN') : '-')
  const longConn = meta?.callbackType === 'websocket'

  // 0) 长连接模式：事件不走 HTTP，lastEvent 永远是 0，必须按 WS 自己的计数判断
  if (longConnActive.value) {
    if (lc && lc.events > 0) {
      const hint =
        last && last.received > 0
          ? `${last.lastOpenIdTail ? `，open_id …${last.lastOpenIdTail}` : ''}${last.lastText ? `，内容「${last.lastText}」` : ''}`
          : ''
      return {
        type: 'success' as const,
        message: `长连接已收到并受理 ${lc.events} 条飞书事件（最近 ${fmt(lc.lastEventAt)}）`,
        detail: `最近类型 ${lc.lastEventKind || '-'}${hint}。若机器人仍不回复，多半是回复卡片被飞书拒绝，看下方日志。`,
      }
    }
    // 重启只会清掉内存计数，持久化的历史记录仍在：此时不该报「配置可能没改」的警告
    const seenBefore = last && last.businessEvents > 0
    if (seenBefore) {
      return {
        type: 'info' as const,
        message: `长连接已建立（${fmt(lc?.connectedAt)}），本次启动后还没收到新事件`,
        detail: `上次收到飞书事件是 ${fmt(last.lastBusinessAt || last.lastAt)}，经由 ${
          last.lastTransport === 'websocket' ? '长连接' : last.lastTransport === 'http' ? 'HTTP 回调' : '历史记录'
        }。飞书侧订阅方式已是长连接，在单聊里发一句「借」即可验证，不需要重启服务。`,
      }
    }
    return {
      type: 'warning' as const,
      message: '长连接已建立，但还没收到任何飞书事件',
      detail: `服务端已连上飞书（${fmt(lc?.connectedAt)} 建立），但飞书侧「订阅方式」可能仍是「将事件发送至开发者服务器」。请到「事件与回调 → 事件配置」，把订阅方式改为「使用长连接接收事件」，并确认已添加 im.message.receive_v1；保存后在单聊里发「借」测试。`,
    }
  }

  // 1) 真正来过的业务事件：优先按结果判定
  if (last && last.businessEvents > 0) {
    if (last.lastOk) {
      return {
        type: 'success' as const,
        message: `飞书事件已正常到达并受理（最近 ${fmt(last.lastBusinessAt)}）`,
        detail: `最近类型 ${last.lastKind}${last.lastOpenIdTail ? `，open_id …${last.lastOpenIdTail}` : ''}${last.lastText ? `，内容「${last.lastText}」` : ''}，经由 ${last.lastTransport === 'websocket' ? '长连接' : 'HTTP 回调'}。累计业务事件 ${last.businessEvents} 次。若机器人仍不回复，多半是回复卡片被飞书拒绝，看下方日志。`,
      }
    }
    return {
      type: 'error' as const,
      message: `事件到达但被拒绝（HTTP ${last.lastStatus}，${fmt(last.lastAt)}）`,
      detail: `原因：${last.lastReason || '未知'}。${last.lastKind === 'encrypted-undecodable' ? '飞书后台的 Encrypt Key 与服务端 FEISHU_ENCRYPT_KEY 不一致。' : ''}`,
    }
  }

  // 2) 只收到过保存地址时的校验请求：地址通了，但事件订阅没生效
  if (last && last.received > 0) {
    return {
      type: 'error' as const,
      message: '请求地址已通过校验，但一条消息事件都没收到',
      detail: longConn
        ? '飞书侧仍报告用「长连接」接收事件。请到「事件与回调 → 事件配置」，把顶部「订阅方式」切到「将事件发送至开发者服务器」（不是「回调配置」那一栏），再在下方「已添加事件」里加上 im.message.receive_v1，保存后在单聊里发「借」。'
        : `地址校验通过了，说明网络和加密都没问题，缺的是事件本身：到「事件与回调 → 事件配置 → 已添加事件」点「添加事件」，搜索「接收消息」勾选 im.message.receive_v1 并保存。最近收到的事件类型：${(last.kinds ?? []).join('、') || '无'}。`,
    }
  }

  // 3) 一次都没到过
  return {
    type: 'warning' as const,
    message: '飞书还没有把任何请求推送到本服务',
    detail: longConn
      ? '飞书侧当前是「长连接」接收事件，永远不会请求本站。请到「事件与回调 → 事件配置」，把「订阅方式」改为「将事件发送至开发者服务器」，填入请求地址并保存。'
      : '一个请求都没到过，说明地址没保存成功或填错了。请在飞书后台重新保存请求地址（保存时飞书会立刻校验），成功后再发消息测试。',
  }
})

async function load() {
  loading.value = true
  try {
    const data = await feishuApi.status()
    status.value = data
    draft.value = { ...data.settings }
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '读取飞书配置失败')
  } finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  try {
    const settings = await feishuApi.updateSettings({ ...draft.value })
    if (status.value) status.value.settings = settings
    void message.success('飞书领用设置已保存')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '保存飞书设置失败')
  } finally {
    saving.value = false
  }
}

async function testConnection() {
  testing.value = true
  try {
    const result = await feishuApi.test()
    void message.success(result.message || '应用凭证有效')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '连通性测试失败')
  } finally {
    testing.value = false
  }
}

async function sendTestCard(openId: string) {
  sendingTo.value = openId
  try {
    await feishuApi.test(openId)
    void message.success('测试卡片已发出，请在飞书中查看')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '测试卡片发送失败')
  } finally {
    sendingTo.value = ''
  }
}

async function copyEventsUrl() {
  const url = status.value?.eventsUrl
  if (!url) return
  try {
    await navigator.clipboard.writeText(url)
    void message.success('事件订阅地址已复制')
  } catch {
    void message.warning('浏览器未允许自动复制，请手动选中地址复制')
  }
}

function formatTime(value: string) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', { hour12: false })
}

onMounted(load)
</script>

<template>
  <a-card title="飞书领用" :bordered="false" class="settings-card-gap" :loading="loading">
    <template #extra>
      <a-tag :color="configured ? 'green' : 'orange'">
        {{ configured ? '应用凭证已配置' : '未配置应用凭证' }}
      </a-tag>
    </template>

    <a-typography-paragraph type="secondary">
      员工在飞书里直接与机器人对话即可申请借用、查看自己的设备并归还，不需要登录本系统。审批仍在本页面完成，结果会私信推回给申请人。
    </a-typography-paragraph>

    <a-alert
      v-if="!configured"
      type="warning"
      show-icon
      message="服务端还没有飞书应用凭证"
      description="请设置 FEISHU_APP_ID 与 FEISHU_APP_SECRET 环境变量后重启服务。凭证只保存在服务器环境中，不会写入数据库，也不会下发给浏览器。"
      style="margin-bottom: 16px"
    />
    <a-alert
      v-else-if="!verified"
      type="warning"
      show-icon
      message="未开启来源校验，飞书推送的事件会被拒绝"
      description="服务端没有配置 FEISHU_VERIFICATION_TOKEN 或 FEISHU_ENCRYPT_KEY，事件入口只接受飞书保存地址时的那次校验请求，真实消息会返回 403。请任配一项后重启服务。"
      style="margin-bottom: 16px"
    />
    <a-alert
      v-else
      type="success"
      show-icon
      :message="`来源校验已开启（${status?.hasEncryptKey ? 'Encrypt Key 加密推送' : 'Verification Token'}）`"
      style="margin-bottom: 16px"
    >
      <template #description>
        <span v-if="status?.hasEncryptKey">
          飞书开放平台「事件与回调 → 加密策略」里的 Encrypt Key 必须与服务端
          <code>FEISHU_ENCRYPT_KEY</code> 完全一致，否则事件解密失败会被拒绝（403）。
        </span>
        <span v-else>
          Verification Token 需与飞书开放平台「事件与回调 → 加密策略」中的值一致。
        </span>
      </template>
    </a-alert>

    <a-descriptions :column="2" size="small" bordered>
      <a-descriptions-item label="App ID">
        {{ status?.appId || '未配置' }}
      </a-descriptions-item>
      <a-descriptions-item label="事件校验">
        <a-space :size="4">
          <a-tag :color="status?.hasEncryptKey ? 'blue' : 'default'">
            Encrypt Key {{ status?.hasEncryptKey ? '已配置' : '未配置' }}
          </a-tag>
          <a-tag :color="status?.hasVerificationToken ? 'blue' : 'default'">
            Token {{ status?.hasVerificationToken ? '已配置' : '未配置' }}
          </a-tag>
        </a-space>
      </a-descriptions-item>
      <a-descriptions-item label="飞书提交的申请" :span="1">
        待审批 {{ status?.stats.pending ?? 0 }} 条 / 累计 {{ status?.stats.total ?? 0 }} 条
      </a-descriptions-item>
      <a-descriptions-item label="已登记飞书用户" :span="1">
        {{ status?.boundUsers.length ?? 0 }} 人
      </a-descriptions-item>
    </a-descriptions>

    <a-alert
      :type="probe.type"
      show-icon
      :message="probe.message"
      style="margin-top: 12px"
    >
      <template #description>
        <div>{{ probe.detail }}</div>
        <div v-if="status?.lastEvent?.persisted && probe.type !== 'info'" class="feishu-probe-note">
          注：以上为上次服务运行时的记录；本次启动后还没收到新请求。
        </div>
      </template>
    </a-alert>

    <a-alert
      v-if="cardCallback.state === 'longConn'"
      type="error"
      show-icon
      style="margin-top: 12px"
      message="卡片按钮点击走的是「长连接」，但服务端的长连接没有连上，点按钮会提示「当前回调服务未在线」"
      :description="
        status?.longConnection?.enabled
          ? `服务端已开启长连接（FEISHU_LONG_CONNECTION=1），当前状态 ${status?.longConnection?.status || '-'}${status?.longConnection?.lastError ? `，原因：${status.longConnection.lastError}` : ''}。请确认服务器能访问 open.feishu.cn，改完配置后重启服务。`
          : '飞书侧是「长连接」接收回调，而本服务端没有开启长连接（FEISHU_LONG_CONNECTION），永远收不到按钮点击。内网部署请在服务端开启长连接；有公网入口则到「事件与回调 → 回调配置」把订阅方式改为「将回调发送至开发者服务器」并订阅 card.action.trigger。'
      "
    />
    <a-alert
      v-else-if="cardCallback.state === 'unsubscribed'"
      type="warning"
      show-icon
      style="margin-top: 12px"
      message="按钮点击的回调已接通，但没有订阅「卡片回传交互」"
      description="到「事件与回调 → 回调配置 → 已订阅的回调」里添加 card.action.trigger，否则点按钮不会有任何反应。"
    />

    <a-divider style="margin: 16px 0" />

    <a-form layout="vertical">
      <div v-if="longConnActive" class="feishu-field">
        <span class="feishu-field-label">事件接收方式</span>
        <a-alert
          type="success"
          show-icon
          message="已启用长连接（WebSocket），不需要填写回调地址"
          :description="`服务端主动连到飞书，事件和卡片回调都从这条连接下发，因此内网部署、没有公网 IP 也能用。飞书后台「事件与回调 → 事件配置 → 订阅方式」必须选「使用长连接接收事件」，「回调配置」同样选长连接，否则事件仍会走 HTTP 推送到一个外网访问不到的地址。当前连接状态：${status?.longConnection?.status || '-'}，累计收到 ${status?.longConnection?.events ?? 0} 条事件。`"
        />
      </div>
      <div v-else class="feishu-field">
        <span class="feishu-field-label">事件订阅请求地址（不是 Webhook）</span>
        <a-space wrap class="feishu-events-row">
          <a-input
            :value="status?.eventsUrl || ''"
            readonly
            class="feishu-events-input"
            placeholder="加载中…"
          />
          <a-button @click="copyEventsUrl">复制</a-button>
        </a-space>
        <span class="feishu-hint">
          这一栏填到「事件与回调 → <b>事件配置</b>」的<b>请求地址</b>，「订阅方式」必须选<b>「将事件发送至开发者服务器」</b>（不能是「长连接」），并在下方「已添加事件」里加上 <code>im.message.receive_v1</code>。同页面的「<b>回调配置</b>」管的是卡片按钮点击，要把<b>同一个地址</b>再填一遍、订阅方式同样选「发送至开发者服务器」，否则点「申请」会提示「当前回调服务未在线」。只填一边都不完整。
        </span>
      </div>

      <a-row :gutter="16">
        <a-col :xs="24" :sm="6">
          <a-form-item label="启用飞书领用">
            <a-switch v-model:checked="draft.enabled" />
            <span class="feishu-hint">关闭后机器人只回提示，不再受理申请</span>
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="6">
          <a-form-item label="审批结果私信通知">
            <a-switch v-model:checked="draft.notifyOnReview" />
            <span class="feishu-hint">批准或拒绝后推一张卡片给申请人</span>
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="6">
          <a-form-item label="归还通知管理员">
            <a-switch v-model:checked="draft.notifyOnReturn" />
            <span class="feishu-hint">有人点归还后私信待办接收人，告知谁还了什么</span>
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="6">
          <a-form-item label="单次展示设备数">
            <a-input-number
              v-model:value="draft.maxListSize"
              :min="1"
              :max="20"
              style="width: 100%"
            />
            <span class="feishu-hint">列表按 CPU 性能排序，超出部分用「借 资产编号」定位</span>
          </a-form-item>
        </a-col>
      </a-row>

      <a-row :gutter="16" style="margin-top: 4px">
        <a-col :xs="24" :sm="8">
          <a-form-item label="管理员待办提醒">
            <a-switch v-model:checked="draft.digestEnabled" />
            <span class="feishu-hint"
              >有待审批或到期/逾期时才推送；每天 {{ status?.settings.dueReminder?.hour ?? 18 }}:00
              另推一张「应还未还」卡给接收人</span
            >
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="8">
          <a-form-item label="提前提醒天数">
            <a-input-number
              v-model:value="draft.reminderDaysBefore"
              :min="0"
              :max="30"
              style="width: 100%"
            />
            <span class="feishu-hint">到期前 N 天开始私信提醒借用人</span>
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="8">
          <a-form-item label="待办接收人">
            <a-select
              v-model:value="draft.digestRecipients"
              mode="tags"
              :options="recipientOptions"
              placeholder="输入姓名后回车"
              style="width: 100%"
            />
            <span class="feishu-hint"
              >按姓名配置；已绑定优先，未绑定的会尝试从飞书通讯录自动匹配（需在开放平台把该成员纳入应用可用范围）</span
            >
          </a-form-item>
        </a-col>
      </a-row>
      <a-alert
        v-if="status"
        type="info"
        show-icon
        banner
        style="margin-bottom: 12px"
        message="定时提醒运行状态"
        :description="`最近到期提醒：${status?.settings.lastCronRuns?.reminders || '未执行'}；最近待办提醒：${status?.settings.lastCronRuns?.digest || '未执行'}。每天 ${status?.settings.dueReminder?.hour ?? 18}:00 先私信提醒借用人，再给待办接收人推「应还未还」汇总${status?.settings.dueReminder?.lastDate ? `（最近推送 ${status.settings.dueReminder.lastDate}）` : '（尚未推送过）'}。`"
      />

      <a-space>
        <a-button type="primary" :loading="saving" :disabled="!dirty" @click="save">
          保存飞书设置
        </a-button>
        <a-button :loading="testing" :disabled="!configured" @click="testConnection">
          测试应用连通性
        </a-button>
        <a-button v-if="dirty" type="text" @click="load">放弃修改</a-button>
      </a-space>
    </a-form>

    <a-divider style="margin: 16px 0" />

    <a-typography-title :level="5">员工使用方式</a-typography-title>
    <a-typography-paragraph type="secondary" style="margin-bottom: 8px">
      把机器人加进群或直接单聊，以下指令都可用（首次对话会自动登记飞书身份）：
    </a-typography-paragraph>
    <a-descriptions :column="1" size="small" bordered>
      <a-descriptions-item label="借">查看可领用设备，点按钮选归还日期后直接提交申请</a-descriptions-item>
      <a-descriptions-item label="查 A-012">查看单台设备详情：型号、CPU 性能、状态、领用人、应还日期、位置等</a-descriptions-item>
      <a-descriptions-item label="借 A-012">按资产编号或名称定位某一台设备</a-descriptions-item>
      <a-descriptions-item label="我的">查看自己借用中的设备，一键归还</a-descriptions-item>
      <a-descriptions-item label="我是 张三">登记/修改自己的姓名（审批单上的领用人）</a-descriptions-item>
      <a-descriptions-item label="帮助">重新显示使用说明</a-descriptions-item>
    </a-descriptions>

    <a-typography-title :level="5" style="margin-top: 20px">已登记的飞书用户</a-typography-title>
    <a-alert
      v-if="nameScope === 'missing'"
      type="warning"
      show-icon
      style="margin-bottom: 12px"
      message="机器人还读不到员工姓名"
      description="「获取用户基本信息」（contact:user.base:readonly）目前只开通了「用户身份」，而机器人调用接口用的是「应用身份」。请到开放平台 → 开发配置 → 权限管理 → 顶部切到「应用身份权限」开通该项，再创建版本并发布。在此之前，每位同事第一次使用都要回一句「我是 张三」。"
    />
    <a-table
      :columns="columns"
      :data-source="status?.boundUsers ?? []"
      :pagination="false"
      row-key="openId"
      size="small"
      :locale="{ emptyText: '还没有员工使用过机器人' }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'">
          <span v-if="record.name">{{ record.name }}</span>
          <a-tag v-else color="orange">未登记</a-tag>
        </template>
        <template v-else-if="column.key === 'linkedAt'">{{ formatTime(record.linkedAt) }}</template>
        <template v-else-if="column.key === 'lastSeenAt'">{{ formatTime(record.lastSeenAt) }}</template>
        <template v-else-if="column.key === 'action'">
          <a-space :size="0">
            <a-button type="link" size="small" @click="openNameEdit(record)">改姓名</a-button>
            <a-button
              type="link"
              size="small"
              :loading="sendingTo === record.openId"
              :disabled="!configured"
              @click="sendTestCard(record.openId)"
            >
              发测试卡片
            </a-button>
          </a-space>
        </template>
      </template>
    </a-table>

    <a-alert
      type="info"
      show-icon
      style="margin-top: 12px"
      message="「未登记」是飞书没返回用户姓名造成的"
      description="读取姓名需要 contact:user.base:readonly 权限（并设置通讯录权限范围），开通后用户下次发消息会自动补上。没开通也不要紧：员工在机器人里回复一次「我是 张三」即可登记，或者你在这里直接点「改姓名」。改名会同时回填该员工名下已有的借用记录。"
    />

    <a-modal
      :visible="Boolean(nameEdit)"
      title="修改飞书用户姓名"
      :confirm-loading="savingName"
      ok-text="保存"
      @ok="submitName"
      @cancel="nameEdit = null"
    >
      <a-form layout="vertical">
        <a-form-item label="姓名（借用、归还、审批单都会显示这个名字）">
          <a-input
            :value="nameEdit?.name"
            :maxlength="20"
            placeholder="例如 张三"
            @update:value="(value: string) => nameEdit && (nameEdit.name = value)"
            @press-enter="submitName"
          />
        </a-form-item>
        <a-typography-text type="secondary">
          open_id 尾号 {{ nameEdit?.tail }}；保存后其名下历史借用记录的领用人一并更新。
        </a-typography-text>
      </a-form>
    </a-modal>
  </a-card>
</template>

<style scoped>
.feishu-field {
  margin-bottom: 16px;
}

.feishu-field-label {
  display: block;
  margin-bottom: 6px;
  font-size: 14px;
}

.feishu-hint {
  display: block;
  margin-top: 4px;
  color: #83869a;
  font-size: 12px;
  line-height: 1.5;
}

.feishu-probe-note {
  margin-top: 6px;
  color: #83869a;
  font-size: 12px;
}
.feishu-events-row {
  max-width: 100%;
}
.feishu-events-input {
  width: 420px;
  max-width: min(100%, 420px);
}
</style>
