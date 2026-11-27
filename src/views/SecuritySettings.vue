<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { message } from 'ant-design-vue'
import { KeyOutlined, LockOutlined, SafetyCertificateOutlined } from '@ant-design/icons-vue'
import { adminApi, type AdminSecurityInfo } from '../services/authApi'

const loading = ref(false)
const saving = ref(false)
const info = ref<AdminSecurityInfo | null>(null)
const form = reactive({ currentPassword: '', newPassword: '', confirmPassword: '' })

const minLength = computed(() => info.value?.minLength ?? 8)
const maxLength = computed(() => info.value?.maxLength ?? 64)

const strength = computed(() => {
  const value = form.newPassword
  if (!value) return { level: 0, label: '', tone: '' }
  let score = 0
  if (value.length >= 8) score += 1
  if (value.length >= 12) score += 1
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1
  if (/\d/.test(value)) score += 1
  if (/[^A-Za-z0-9]/.test(value)) score += 1
  if (score <= 2) return { level: 1, label: '偏弱', tone: '#cf1322' }
  if (score <= 3) return { level: 2, label: '一般', tone: '#d46b08' }
  return { level: 3, label: '较强', tone: '#389e0d' }
})

const canSubmit = computed(
  () =>
    form.currentPassword.length > 0 &&
    form.newPassword.length >= minLength.value &&
    form.newPassword === form.confirmPassword &&
    form.newPassword !== form.currentPassword,
)

const passwordSource = computed(() =>
  info.value?.hasCustomPassword
    ? '本系统数据库（后台修改）'
    : '服务器环境变量 ADMIN_PASSWORD',
)

const updatedLabel = computed(() => {
  if (!info.value?.updatedAt) return '尚未在后台修改过'
  const at = new Date(info.value.updatedAt)
  if (Number.isNaN(at.getTime())) return '尚未在后台修改过'
  return `${at.toLocaleString('zh-CN', { hour12: false })}${info.value.updatedBy ? ` · ${info.value.updatedBy}` : ''}`
})

onMounted(loadSecurity)

async function loadSecurity() {
  loading.value = true
  try {
    info.value = await adminApi.security()
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '读取账号安全信息失败')
  } finally {
    loading.value = false
  }
}

function resetForm() {
  form.currentPassword = ''
  form.newPassword = ''
  form.confirmPassword = ''
}

async function submit() {
  if (form.newPassword.length < minLength.value) {
    void message.warning(`新密码至少 ${minLength.value} 位`)
    return
  }
  if (form.newPassword !== form.confirmPassword) {
    void message.warning('两次输入的新密码不一致')
    return
  }
  if (form.newPassword === form.currentPassword) {
    void message.warning('新密码不能与当前密码相同')
    return
  }
  saving.value = true
  try {
    const result = await adminApi.changePassword(form.currentPassword, form.newPassword)
    resetForm()
    await loadSecurity()
    void message.success(
      result.revokedSessions > 0
        ? `密码已更新，其他 ${result.revokedSessions} 台设备的登录已失效`
        : '密码已更新，下次登录请使用新密码',
    )
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '修改密码失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <a-card title="管理员密码" :bordered="false" class="settings-card-gap">
    <template #extra><LockOutlined /></template>

    <a-alert
      type="info"
      show-icon
      class="security-intro"
      message="管理员账号固定为 admin，密码保存在本系统数据库中"
      description="首次修改后，服务器环境变量 ADMIN_PASSWORD 只在数据库读取不到密码时作为兜底，不再决定登录密码。"
    />

    <a-row :gutter="[28, 16]">
      <a-col :xs="24" :lg="13">
        <a-form layout="vertical" @submit.prevent="submit">
          <a-form-item label="当前密码" required>
            <a-input-password
              v-model:value="form.currentPassword"
              autocomplete="current-password"
              placeholder="请输入正在使用的管理员密码"
            />
          </a-form-item>
          <a-form-item :label="`新密码（${minLength}-${maxLength} 位）`" required>
            <a-input-password
              v-model:value="form.newPassword"
              autocomplete="new-password"
              :maxlength="maxLength"
              placeholder="建议混合大小写字母、数字与符号"
            />
            <div v-if="form.newPassword" class="security-strength">
              <span class="security-strength-bars">
                <i
                  v-for="index in 3"
                  :key="index"
                  :style="{
                    background: index <= strength.level ? strength.tone : 'rgba(140, 140, 140, 0.25)',
                  }"
                />
              </span>
              <span :style="{ color: strength.tone }">强度{{ strength.label }}</span>
            </div>
          </a-form-item>
          <a-form-item label="确认新密码" required>
            <a-input-password
              v-model:value="form.confirmPassword"
              autocomplete="new-password"
              :maxlength="maxLength"
              placeholder="再输入一次新密码"
            />
            <div
              v-if="form.confirmPassword && form.confirmPassword !== form.newPassword"
              class="security-mismatch"
            >
              两次输入的密码不一致
            </div>
          </a-form-item>
          <a-space>
            <a-button type="primary" :loading="saving" :disabled="!canSubmit" @click="submit">
              <template #icon><KeyOutlined /></template>
              保存新密码
            </a-button>
            <a-button :disabled="saving" @click="resetForm">清空</a-button>
          </a-space>
        </a-form>
      </a-col>

      <a-col :xs="24" :lg="11">
        <div class="security-facts">
          <div class="security-fact">
            <span class="security-fact-label">密码来源</span>
            <a-tag :color="info?.hasCustomPassword ? 'blue' : 'default'" class="security-fact-value">
              {{ passwordSource }}
            </a-tag>
          </div>
          <div class="security-fact">
            <span class="security-fact-label">最近修改</span>
            <span class="security-fact-value">
              <a-spin v-if="loading" size="small" />
              <template v-else>{{ updatedLabel }}</template>
            </span>
          </div>
          <div class="security-fact">
            <span class="security-fact-label">会话机制</span>
            <span class="security-fact-value security-fact-note">
              HttpOnly 服务端会话，改密后其他设备立即失效
            </span>
          </div>

          <a-alert
            type="warning"
            show-icon
            class="security-tip"
            message="改密后无需重启服务"
            description="新密码已写入数据库。若日后忘记密码，删除 zcadmin_settings 表中 setting_key 为 adminCredentials 的记录即可回退到环境变量 ADMIN_PASSWORD。"
          />
        </div>
      </a-col>
    </a-row>
  </a-card>
</template>

<style scoped>
.security-intro {
  margin-bottom: 18px;
}
.security-strength {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
}
.security-strength-bars {
  display: inline-flex;
  gap: 4px;
}
.security-strength-bars i {
  display: block;
  width: 26px;
  height: 4px;
  border-radius: 2px;
  transition: background 0.2s ease;
}
.security-mismatch {
  margin-top: 6px;
  color: #cf1322;
  font-size: 12px;
}
.security-facts {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.security-fact {
  display: flex;
  align-items: baseline;
  gap: 12px;
}
.security-fact-label {
  flex: none;
  width: 64px;
  font-size: 12.5px;
  color: #83869a;
}
.security-fact-value {
  min-width: 0;
  padding-top: 3px;
  font-size: 13px;
  word-break: break-word;
}
.security-fact-note {
  color: #83869a;
  line-height: 1.6;
}
.security-tip {
  margin-bottom: 0;
}
</style>
