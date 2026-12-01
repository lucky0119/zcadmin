<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { message, Modal } from 'ant-design-vue'
import {
  BellOutlined,
  BgColorsOutlined,
  CloudDownloadOutlined,
  CloudUploadOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  FileExcelOutlined,
  LockOutlined,
  LogoutOutlined,
  SafetyCertificateOutlined,
  ShopOutlined,
  TeamOutlined,
  UploadOutlined,
  UserOutlined,
} from '@ant-design/icons-vue'
import { useRouter } from 'vue-router'
import { authApi } from '../services/authApi'
import { assetStorageApi, type AssetSnapshot } from '../services/assetApi'
import { apiRequest } from '../services/apiClient'
import NotificationSettings from './NotificationSettings.vue'
import FeishuSettings from './FeishuSettings.vue'
import SecuritySettings from './SecuritySettings.vue'
import { exportSnapshotXlsx, parseSnapshotFromXlsx } from '../services/xlsxBackup'
import { userApi, type ManagedRole, type ManagedUser } from '../services/userApi'
import {
  displayPreferences,
  displayPreferencesApi,
  sitePreferences,
  sitePreferencesApi,
  type DisplayDensity,
  type ThemeMode,
} from '../services/settingsApi'

const props = defineProps<{
  assetCount: number
  logCount: number
  username?: string
  role?: 'admin' | 'manager' | 'user'
}>()
const emit = defineEmits<{ reload: [] }>()
const router = useRouter()

type SettingsKey = 'site' | 'security' | 'users' | 'integration' | 'data' | 'appearance'

const allSections: Array<{
  key: SettingsKey
  label: string
  desc: string
  icon: unknown
  adminOnly?: boolean
}> = [
  { key: 'site', label: '站点信息', desc: '标题、Logo 与管理员名称', icon: ShopOutlined },
  { key: 'security', label: '安全设置', desc: '管理员密码与登录方式', icon: LockOutlined, adminOnly: true },
  { key: 'users', label: '用户与权限', desc: '账号、角色与访问范围', icon: TeamOutlined, adminOnly: true },
  { key: 'integration', label: '通知与集成', desc: '到期提醒、飞书领用', icon: BellOutlined },
  { key: 'data', label: '数据管理', desc: '备份、导入与清空', icon: DatabaseOutlined },
  { key: 'appearance', label: '界面偏好', desc: '主题与界面密度', icon: BgColorsOutlined },
]

const isAdmin = computed(() => props.role === 'admin')
const sections = computed(() => allSections.filter((item) => !item.adminOnly || isAdmin.value))
const activeSection = ref<SettingsKey>('site')
const storageLabel = ref('服务端数据库')
const storageTone = ref<'green' | 'orange'>('green')

const users = ref<ManagedUser[]>([])
const userBusy = ref(false)
const userDraft = reactive<{
  username: string
  displayName: string
  password: string
  role: ManagedRole
}>({
  username: '',
  displayName: '',
  password: '',
  role: 'user',
})
const roleLabels: Record<ManagedRole, string> = { manager: '资产管理员', user: '普通用户' }
const roleLabel = computed(() => {
  if (props.role === 'admin') return '系统管理员'
  if (props.role === 'manager') return '资产管理员'
  return '普通用户'
})
const accountInitial = computed(() => (props.username ?? 'admin').slice(0, 1).toUpperCase())
const preferenceError = ref('')
const backupBusy = ref(false)
const pendingRestore = ref<{ fileName: string; snapshot: AssetSnapshot } | null>(null)
const siteDraft = reactive({ ...sitePreferences })
const pendingRestoreCounts = computed(() => {
  const snapshot = pendingRestore.value?.snapshot
  if (!snapshot) return []
  return [
    { label: '硬件资产', count: snapshot.assets.length },
    { label: '软件资产', count: snapshot.softwareAssets.length },
    { label: '虚拟资产', count: snapshot.virtualAssets.length },
    { label: '键鼠登记', count: snapshot.keyboardMouseRecords?.length ?? 0 },
    { label: '借还日志', count: snapshot.loanLogs.length },
  ]
})
const density = computed({
  get: () => displayPreferences.density,
  set: (value: DisplayDensity) => updatePreferences({ density: value }),
})
const theme = computed({
  get: () => displayPreferences.theme,
  set: (value: ThemeMode) => updatePreferences({ theme: value }),
})

onMounted(async () => {
  void loadStorageInfo()
  preferenceError.value = (await displayPreferencesApi.load()) ?? ''
  const siteError = await sitePreferencesApi.load()
  if (siteError) void message.error(siteError)
  Object.assign(siteDraft, sitePreferences)
  if (isAdmin.value) await loadUsers()
})

async function loadStorageInfo() {
  try {
    const health = await apiRequest<{ storage?: string }>('/api/health')
    if (health.storage === 'file') {
      storageLabel.value = 'JSON 数据文件（开发模式）'
      storageTone.value = 'orange'
    } else {
      storageLabel.value = 'MySQL 数据库'
      storageTone.value = 'green'
    }
  } catch {
    storageLabel.value = '服务端存储'
    storageTone.value = 'orange'
  }
}

async function loadUsers() {
  try {
    users.value = await userApi.list()
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '读取用户列表失败')
  }
}

async function createUser() {
  if (
    !userDraft.username.trim() ||
    !userDraft.displayName.trim() ||
    userDraft.password.length < 4
  ) {
    void message.warning('请填写账号（2-30 字符）、姓名，密码至少 4 位')
    return
  }
  userBusy.value = true
  try {
    await userApi.create(
      userDraft.username.trim(),
      userDraft.password,
      userDraft.displayName.trim(),
      userDraft.role,
    )
    Object.assign(userDraft, { username: '', displayName: '', password: '', role: 'user' })
    await loadUsers()
    void message.success('用户已创建，可使用该账号登录系统')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '创建用户失败')
  } finally {
    userBusy.value = false
  }
}

function confirmRemoveUser(user: ManagedUser) {
  Modal.confirm({
    title: '删除用户',
    content: `确定删除账号「${user.username}」吗？该用户将无法再登录。`,
    okText: '删除',
    okType: 'danger',
    cancelText: '取消',
    async onOk() {
      try {
        users.value = await userApi.remove(user.username)
        void message.success('用户已删除')
      } catch (error) {
        void message.error(error instanceof Error ? error.message : '删除用户失败')
        throw error
      }
    },
  })
}

async function saveSiteSettings() {
  try {
    await sitePreferencesApi.save(siteDraft)
    void message.success('站点信息已保存')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '保存站点设置失败')
  }
}

function beforeLogoUpload(file: File) {
  if (!file.type.startsWith('image/')) {
    void message.error('请选择图片文件')
    return false
  }
  if (file.size > 2 * 1024 * 1024) {
    void message.error('Logo 图片不能超过 2MB')
    return false
  }
  const reader = new FileReader()
  reader.onload = () => {
    siteDraft.logoDataUrl = String(reader.result || '')
  }
  reader.readAsDataURL(file)
  return false
}

async function updatePreferences(change: Partial<{ theme: ThemeMode; density: DisplayDensity }>) {
  try {
    await displayPreferencesApi.save({ ...displayPreferences, ...change })
    preferenceError.value = ''
    void message.success('显示偏好已保存')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '保存显示偏好失败')
  }
}

async function exportData() {
  backupBusy.value = true
  try {
    const snapshot = await assetStorageApi.exportSnapshot()
    downloadSnapshot(snapshot, `毅弘资产云备份-${new Date().toISOString().slice(0, 10)}.json`)
    void message.success(
      `已导出 ${snapshot.assets.length} 条资产、${snapshot.loanLogs.length} 条日志与 ${
        snapshot.keyboardMouseRecords?.length ?? 0
      } 条键鼠登记`,
    )
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '导出服务器数据失败')
  } finally {
    backupBusy.value = false
  }
}

function downloadSnapshot(snapshot: AssetSnapshot, filename: string) {
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function exportDataXlsx() {
  backupBusy.value = true
  try {
    const snapshot = await assetStorageApi.exportSnapshot()
    exportSnapshotXlsx(snapshot)
    void message.success(
      `已导出 xlsx：资产 ${snapshot.assets.length}、软件 ${snapshot.softwareAssets.length}、虚拟资产 ${
        snapshot.virtualAssets.length
      }、键鼠 ${snapshot.keyboardMouseRecords?.length ?? 0}、日志 ${snapshot.loanLogs.length}`,
    )
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '导出 xlsx 失败')
  } finally {
    backupBusy.value = false
  }
}

async function importDataXlsx(file: File) {
  backupBusy.value = true
  try {
    const snapshot = parseSnapshotFromXlsx(await file.arrayBuffer())
    if (
      !snapshot.assets.length &&
      !snapshot.loanLogs.length &&
      !snapshot.softwareAssets.length &&
      !snapshot.virtualAssets.length &&
      !snapshot.keyboardMouseRecords.length
    ) {
      void message.warning('xlsx 中未解析到可恢复的数据，请使用系统导出的备份文件')
      return false
    }
    pendingRestore.value = {
      fileName: file.name,
      snapshot: assetStorageApi.validateSnapshot(snapshot),
    }
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '导入 xlsx 失败')
  } finally {
    backupBusy.value = false
  }
  return false
}

async function importData(file: File) {
  backupBusy.value = true
  try {
    const snapshot: unknown = JSON.parse(await file.text())
    pendingRestore.value = {
      fileName: file.name,
      snapshot: assetStorageApi.validateSnapshot(snapshot),
    }
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '导入备份失败')
  } finally {
    backupBusy.value = false
  }
  return false
}

async function confirmRestore() {
  const pending = pendingRestore.value
  if (!pending) return
  backupBusy.value = true
  try {
    const recoveryPoint = await assetStorageApi.exportSnapshot()
    downloadSnapshot(
      recoveryPoint,
      `毅弘恢复前备份-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
    )
    const imported = await assetStorageApi.importSnapshot(pending.snapshot)
    pendingRestore.value = null
    emit('reload')
    void message.success(
      `已从 ${pending.fileName} 恢复：资产 ${imported.assets.length}、软件 ${
        imported.softwareAssets.length
      }、虚拟资产 ${imported.virtualAssets.length}、键鼠 ${
        imported.keyboardMouseRecords?.length ?? 0
      }、日志 ${imported.loanLogs.length}`,
    )
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '恢复备份失败')
  } finally {
    backupBusy.value = false
  }
}

function confirmReset() {
  Modal.confirm({
    title: '清空数据库资产数据？',
    okText: '清空数据',
    okType: 'danger',
    cancelText: '取消',
    content:
      '这会永久删除数据库中的全部资产和借还日志，但保留站点设置。此操作无法撤销，请先导出备份。',
    async onOk() {
      try {
        await assetStorageApi.clearAll()
        emit('reload')
        void message.success('数据库资产和借还记录已清空')
      } catch (error) {
        void message.error(error instanceof Error ? error.message : '重置服务器数据失败')
        throw error
      }
    },
  })
}

async function logout() {
  try {
    await authApi.logout()
    await router.replace({ name: 'login' })
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '退出登录失败')
  }
}
</script>

<template>
  <div class="settings-shell">
    <header class="settings-hero">
      <div class="settings-hero-text">
        <h1>系统设置</h1>
        <p>站点信息、账号安全、用户权限、通知集成与数据备份，都在这一页。</p>
      </div>
      <a-tag :color="storageTone" class="settings-hero-tag">
        <SafetyCertificateOutlined />
        {{ storageLabel }}
      </a-tag>
    </header>

    <a-alert
      v-if="preferenceError"
      type="warning"
      show-icon
      closable
      class="settings-banner"
      :message="preferenceError"
      description="当前使用默认显示设置。选择新的偏好后会覆盖无效配置。"
      @close="preferenceError = ''"
    />

    <div class="settings-layout">
      <aside class="settings-side">
        <nav class="settings-nav" aria-label="设置分组">
          <button
            v-for="item in sections"
            :key="item.key"
            type="button"
            class="settings-nav-item"
            :class="{ 'is-active': activeSection === item.key }"
            @click="activeSection = item.key"
          >
            <span class="settings-nav-icon"><component :is="item.icon" /></span>
            <span class="settings-nav-body">
              <span class="settings-nav-title">{{ item.label }}</span>
              <span class="settings-nav-desc">{{ item.desc }}</span>
            </span>
          </button>
        </nav>
      </aside>

      <div class="settings-main">
        <!-- 站点信息 -->
        <section v-show="activeSection === 'site'" class="settings-section">
          <a-card title="站点信息" :bordered="false">
            <template #extra><ShopOutlined /></template>
            <a-form layout="vertical">
              <a-row :gutter="16">
                <a-col :xs="24" :sm="12">
                  <a-form-item label="网站标题" required>
                    <a-input
                      v-model:value="siteDraft.siteTitle"
                      :maxlength="50"
                      placeholder="请输入网站标题"
                    />
                  </a-form-item>
                </a-col>
                <a-col :xs="24" :sm="12">
                  <a-form-item label="管理员显示名称" required>
                    <a-input
                      v-model:value="siteDraft.adminDisplayName"
                      :maxlength="30"
                      placeholder="请输入管理员显示名称"
                    />
                  </a-form-item>
                </a-col>
              </a-row>
              <a-form-item label="站点 Logo">
                <a-space wrap>
                  <img
                    v-if="siteDraft.logoDataUrl"
                    class="settings-logo-preview"
                    :src="siteDraft.logoDataUrl"
                    alt="Logo 预览"
                  />
                  <a-upload
                    :before-upload="beforeLogoUpload"
                    :show-upload-list="false"
                    accept="image/*"
                  >
                    <a-button><template #icon><UploadOutlined /></template>上传 Logo</a-button>
                  </a-upload>
                  <a-button v-if="siteDraft.logoDataUrl" type="text" @click="siteDraft.logoDataUrl = ''"
                    >恢复默认</a-button
                  >
                  <span class="settings-hint">建议 PNG/SVG，不超过 2MB；上传后需保存站点设置才生效。</span>
                </a-space>
              </a-form-item>
              <a-button type="primary" @click="saveSiteSettings">保存站点设置</a-button>
            </a-form>
          </a-card>
        </section>

        <!-- 安全设置 -->
        <section v-show="activeSection === 'security'" class="settings-section">
          <a-card title="当前账号" :bordered="false">
            <template #extra><UserOutlined /></template>
            <div class="settings-account">
              <a-avatar :size="52" class="settings-account-avatar">{{ accountInitial }}</a-avatar>
              <div class="settings-account-body">
                <strong>{{ props.username ?? 'admin' }}</strong>
                <div class="settings-account-meta">
                  <a-tag color="blue">{{ roleLabel }}</a-tag>
                  <a-badge status="success" text="已登录" />
                </div>
              </div>
              <a-button danger @click="logout">
                <template #icon><LogoutOutlined /></template>
                退出登录
              </a-button>
            </div>
            <a-descriptions :column="{ xs: 1, sm: 3 }" size="small" class="settings-account-facts">
              <a-descriptions-item label="认证方式">HttpOnly 服务端会话</a-descriptions-item>
              <a-descriptions-item label="登录账号">admin（固定）</a-descriptions-item>
              <a-descriptions-item label="数据存储">{{ storageLabel }}</a-descriptions-item>
            </a-descriptions>
          </a-card>

          <SecuritySettings />
        </section>

        <!-- 用户与权限 -->
        <section v-show="activeSection === 'users'" class="settings-section">
          <a-card title="用户管理" :bordered="false">
            <template #extra><TeamOutlined /></template>
            <a-typography-paragraph type="secondary">
              资产管理员可维护资产台账并审批领用申请；普通用户仅可查看「领用归还」页面，提交领用申请后由管理员审批。
            </a-typography-paragraph>
            <a-form layout="inline" class="user-create-form">
              <a-form-item
                ><a-input
                  v-model:value="userDraft.username"
                  placeholder="账号（2-30 字符）"
                  style="width: 170px"
              /></a-form-item>
              <a-form-item
                ><a-input
                  v-model:value="userDraft.displayName"
                  placeholder="姓名"
                  :maxlength="30"
                  style="width: 130px"
              /></a-form-item>
              <a-form-item
                ><a-input-password
                  v-model:value="userDraft.password"
                  placeholder="密码（至少 4 位）"
                  style="width: 160px"
              /></a-form-item>
              <a-form-item>
                <a-select v-model:value="userDraft.role" style="width: 130px">
                  <a-select-option value="user">普通用户</a-select-option>
                  <a-select-option value="manager">资产管理员</a-select-option>
                </a-select>
              </a-form-item>
              <a-form-item
                ><a-button type="primary" :loading="userBusy" @click="createUser"
                  >添加用户</a-button
                ></a-form-item
              >
            </a-form>
            <a-table
              :data-source="users"
              :pagination="false"
              row-key="username"
              size="small"
              :scroll="{ x: 'max-content' }"
              :columns="[
                { title: '账号', dataIndex: 'username', key: 'username' },
                { title: '姓名', dataIndex: 'displayName', key: 'displayName' },
                { title: '角色', key: 'role', width: 110 },
                { title: '操作', key: 'actions', width: 80 },
              ]"
            >
              <template #bodyCell="{ column, record }">
                <template v-if="column.key === 'role'">
                  <a-tag :color="record.role === 'manager' ? 'blue' : 'default'">{{
                    roleLabels[record.role as ManagedRole] ?? '普通用户'
                  }}</a-tag>
                </template>
                <template v-else-if="column.key === 'actions'">
                  <a-button type="link" danger size="small" @click="confirmRemoveUser(record)"
                    >删除</a-button
                  >
                </template>
              </template>
              <template #emptyText>暂无普通用户，添加后用户即可登录提交领用申请</template>
            </a-table>
          </a-card>
        </section>

        <!-- 通知与集成 -->
        <section v-show="activeSection === 'integration'" class="settings-section">
          <NotificationSettings @reload="emit('reload')" />
          <FeishuSettings />
        </section>

        <!-- 数据管理 -->
        <section v-show="activeSection === 'data'" class="settings-section">
          <a-card title="服务器数据管理" :bordered="false">
            <template #extra><CloudDownloadOutlined /></template>
            <a-descriptions bordered size="small" :column="{ xs: 1, sm: 2 }">
              <a-descriptions-item label="资产记录">{{ props.assetCount }}</a-descriptions-item>
              <a-descriptions-item label="借还日志">{{ props.logCount }}</a-descriptions-item>
            </a-descriptions>
            <a-space wrap class="settings-actions">
              <a-button type="primary" :loading="backupBusy" @click="exportData">
                <template #icon><CloudDownloadOutlined /></template>
                导出 JSON 备份
              </a-button>
              <a-button :loading="backupBusy" @click="exportDataXlsx">
                <template #icon><FileExcelOutlined /></template>
                导出 xlsx
              </a-button>
              <a-upload
                accept=".json,application/json"
                :show-upload-list="false"
                :before-upload="importData"
                :disabled="backupBusy || Boolean(pendingRestore)"
              >
                <a-tooltip title="导入 JSON 备份（完整替换当前数据）">
                  <a-button :loading="backupBusy">
                    <template #icon><CloudUploadOutlined /></template>
                    导入 JSON
                  </a-button>
                </a-tooltip>
              </a-upload>
              <a-upload
                accept=".xlsx,.xls"
                :show-upload-list="false"
                :before-upload="importDataXlsx"
                :disabled="backupBusy || Boolean(pendingRestore)"
              >
                <a-tooltip title="导入 xlsx 备份（完整替换当前数据）">
                  <a-button :loading="backupBusy">
                    <template #icon><FileExcelOutlined /></template>
                    导入 xlsx
                  </a-button>
                </a-tooltip>
              </a-upload>
              <a-button danger :disabled="backupBusy" @click="confirmReset">
                <template #icon><DeleteOutlined /></template>
                清空资产数据
              </a-button>
            </a-space>
            <a-alert
              class="settings-safety-note"
              type="info"
              show-icon
              :message="`资产、借还记录和站点设置保存在 ${storageLabel} 中。导入备份将完整替换当前数据，请定期导出备份。`"
            />
          </a-card>
        </section>

        <!-- 界面偏好 -->
        <section v-show="activeSection === 'appearance'" class="settings-section">
          <a-card title="显示偏好" :bordered="false">
            <template #extra><BgColorsOutlined /></template>
            <a-form layout="vertical">
              <a-form-item label="主题">
                <a-radio-group v-model:value="theme" button-style="solid">
                  <a-radio-button value="light">浅色</a-radio-button>
                  <a-radio-button value="dark">深色</a-radio-button>
                </a-radio-group>
              </a-form-item>
              <a-form-item label="界面密度">
                <a-radio-group v-model:value="density" button-style="solid">
                  <a-radio-button value="comfortable">标准</a-radio-button>
                  <a-radio-button value="compact">紧凑</a-radio-button>
                </a-radio-group>
              </a-form-item>
            </a-form>
            <p class="settings-hint">偏好保存在服务端，换设备登录后依然生效。</p>
          </a-card>
        </section>
      </div>
    </div>

    <a-modal
      :open="pendingRestore !== null"
      title="确认恢复备份"
      ok-text="备份当前数据并恢复"
      cancel-text="取消"
      :confirm-loading="backupBusy"
      :closable="!backupBusy"
      :mask-closable="!backupBusy"
      :cancel-button-props="{ disabled: backupBusy }"
      @ok="confirmRestore"
      @cancel="pendingRestore = null"
    >
      <template v-if="pendingRestore">
        <p>文件：{{ pendingRestore.fileName }}</p>
        <a-descriptions bordered size="small" :column="1">
          <a-descriptions-item
            v-for="item in pendingRestoreCounts"
            :key="item.label"
            :label="item.label"
          >
            {{ item.count }} 条
          </a-descriptions-item>
        </a-descriptions>
        <a-alert
          class="settings-safety-note"
          type="warning"
          show-icon
          message="恢复会完整替换服务器中的上述数据。确认前将自动下载当前数据恢复点；请勿关闭或刷新页面。"
        />
      </template>
    </a-modal>
  </div>
</template>

<style scoped>
.settings-shell {
  --settings-panel: #ffffff;
  --settings-border: rgba(5, 5, 5, 0.06);
  --settings-text: rgba(0, 0, 0, 0.88);
  --settings-text-secondary: rgba(0, 0, 0, 0.45);
  --settings-hover: rgba(0, 0, 0, 0.035);
  --settings-active-bg: #e8f3ff;
  --settings-active-fg: #1677ff;

  display: flex;
  flex-direction: column;
  gap: 18px;
  color: var(--settings-text);
}

.settings-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.settings-hero-text h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.2px;
}

.settings-hero-text p {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--settings-text-secondary);
}

.settings-hero-tag {
  margin-inline-end: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.settings-banner {
  margin-bottom: 0;
}

.settings-layout {
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}

.settings-side {
  position: sticky;
  top: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.settings-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
  background: var(--settings-panel);
  border: 1px solid var(--settings-border);
  border-radius: 12px;
}

.settings-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.18s ease;
}

.settings-nav-item:hover {
  background: var(--settings-hover);
}

.settings-nav-item.is-active {
  background: var(--settings-active-bg);
}

.settings-nav-item.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  height: 18px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  transform: translateY(-50%);
  background: var(--settings-active-fg);
}

.settings-nav-icon {
  display: inline-flex;
  flex: none;
  font-size: 15px;
  color: var(--settings-text-secondary);
}

.settings-nav-item.is-active .settings-nav-icon,
.settings-nav-item.is-active .settings-nav-title {
  color: var(--settings-active-fg);
}

.settings-nav-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.settings-nav-title {
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.3;
}

.settings-nav-desc {
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--settings-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}


.settings-main {
  min-width: 0;
}

.settings-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.settings-section :deep(.settings-card-gap) {
  margin-top: 0;
}

.settings-logo-preview {
  width: 40px;
  height: 40px;
  object-fit: contain;
  border: 1px solid #e3e4ea;
  border-radius: 6px;
  padding: 3px;
  background: #fff;
}

.settings-hint {
  color: var(--settings-text-secondary);
  font-size: 12px;
}

.settings-account {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.settings-account-avatar {
  background: #1677ff;
  flex: none;
}

.settings-account-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1 1 160px;
  min-width: 0;
}

.settings-account-body strong {
  font-size: 15px;
  font-weight: 600;
}

.settings-account-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.settings-account-facts {
  margin-top: 16px;
}

.dark-theme .settings-shell {
  --settings-panel: #1c1d23;
  --settings-border: #2b2d36;
  --settings-text: #e6e7eb;
  --settings-text-secondary: #8f93a3;
  --settings-hover: rgba(255, 255, 255, 0.05);
  --settings-active-bg: rgba(22, 119, 255, 0.18);
  --settings-active-fg: #5aa2ff;
}

.dark-theme .settings-logo-preview {
  border-color: #30323b;
  background: #14151a;
}

@media (max-width: 1080px) {
  .settings-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }

  .settings-side {
    position: static;
  }

  .settings-nav {
    flex-direction: row;
    overflow-x: auto;
    gap: 6px;
    padding: 8px;
    scrollbar-width: none;
  }

  .settings-nav::-webkit-scrollbar {
    display: none;
  }

  .settings-nav-item {
    width: auto;
    flex: none;
    gap: 8px;
    padding: 7px 12px;
  }

  .settings-nav-item.is-active::before {
    display: none;
  }

  .settings-nav-desc {
    display: none;
  }

}
</style>
