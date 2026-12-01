<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import { getServerState } from '../services/assetApi'
import { apiRequest, jsonRequest } from '../services/apiClient'

const emit = defineEmits<{ reload: [] }>()
const busy = ref(false)
const draft = ref({
  enabled: false,
  webhookUrl: '',
  daysBefore: 7,
  lastSentDate: '',
  lastAttemptDate: '',
  lastAttemptStatus: '',
  lastAttemptError: '',
})

onMounted(async () => {
  try {
    const state = await getServerState()
    if (state.notificationPreferences) Object.assign(draft.value, state.notificationPreferences)
  } catch {
    // 读取失败时保留默认值
  }
})

async function save() {
  busy.value = true
  try {
    await apiRequest(
      '/api/state',
      jsonRequest('PATCH', {
        notificationPreferences: {
          enabled: draft.value.enabled,
          webhookUrl: draft.value.webhookUrl.trim(),
          daysBefore: Number(draft.value.daysBefore) || 7,
          lastSentDate: draft.value.lastSentDate,
        },
      }),
    )
    void message.success('提醒推送配置已保存')
    emit('reload')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '保存提醒配置失败')
  } finally {
    busy.value = false
  }
}

async function test() {
  busy.value = true
  try {
    await apiRequest('/api/notifications/test', jsonRequest('POST', {}))
    void message.success('测试消息已推送，请查看飞书群')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '测试推送失败')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <a-card title="到期提醒推送" :bordered="false" class="settings-card-gap">
    <template #extra><a-tag>群机器人</a-tag></template>
    <a-typography-paragraph type="secondary">
      开启后服务每天检查一次资产归还、软件授权与虚拟资源的到期情况，并推送到飞书群。多台服务器请只在主服务器开启，避免重复推送。推送失败后当天不会自动重试，避免网络超时但消息已送达时重复通知。
    </a-typography-paragraph>
    <a-alert
      v-if="draft.lastAttemptStatus === 'failed'"
      class="notification-result"
      type="error"
      show-icon
      message="上次推送失败；系统当天不会自动重试"
      :description="draft.lastAttemptError || '未记录详细错误'"
    />
    <a-alert
      v-else-if="draft.lastAttemptStatus === 'sending'"
      class="notification-result"
      type="warning"
      show-icon
      message="推送结果尚未确认；系统当天不会自动重试"
      :description="`尝试日期：${draft.lastAttemptDate || '未知'}。可先检查飞书群，再手动发送测试消息。`"
    />
    <a-alert
      v-else-if="draft.lastAttemptStatus === 'sent'"
      class="notification-result"
      type="success"
      show-icon
      message="最近一次定时推送成功"
      :description="`尝试日期：${draft.lastAttemptDate || '未知'}`"
    />
    <a-form layout="vertical">
      <a-row :gutter="16">
        <a-col :xs="24" :sm="8">
          <a-form-item label="启用推送">
            <a-switch v-model:checked="draft.enabled" />
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="10">
          <a-form-item label="提前提醒天数">
            <a-input-number v-model:value="draft.daysBefore" :min="0" :max="365" style="width: 100%" />
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="6">
          <a-form-item label="上次推送日期">
            <span class="notification-hint">{{ draft.lastSentDate || '尚未推送' }}</span>
          </a-form-item>
        </a-col>
      </a-row>
      <a-form-item label="飞书群机器人 Webhook">
        <a-input
          v-model:value="draft.webhookUrl"
          placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
        />
        <template #extra>
          这是<b>群机器人</b>地址，只用于推送到期提醒，和下方的「飞书领用」不是同一套配置。
          领用机器人不需要填 Webhook，它靠下方的事件订阅请求地址接收消息。
        </template>
      </a-form-item>
      <a-space>
        <a-button type="primary" :loading="busy" @click="save">保存提醒配置</a-button>
        <a-button :loading="busy" @click="test">发送测试消息</a-button>
      </a-space>
    </a-form>
  </a-card>
</template>

<style scoped>
.notification-hint {
  color: #83869a;
  font-size: 12px;
}
.notification-result {
  margin-bottom: 16px;
}
</style>
