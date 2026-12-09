<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import {
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  KeyOutlined,
  LockOutlined,
  PlusOutlined,
  SearchOutlined,
  UserOutlined,
} from '@ant-design/icons-vue'
import { passwordNoteApi, type PasswordNote } from '../../../services/assetApi'

/** 页面访问密码（仅作二次门禁，真正的权限依赖登录账号） */
const PAGE_PASSWORD = '123456'
/** 解锁状态只存在当前标签页，关掉标签或点「锁定」后需要重新输入 */
const UNLOCK_STORAGE_KEY = 'zcadmin.passwordNotes.unlocked'

const unlocked = ref(false)
const passcode = ref('')
const passError = ref('')

const notes = ref<PasswordNote[]>([])
const loading = ref(false)
const saving = ref(false)
const keyword = ref('')
const revealed = ref<Set<string>>(new Set())

const editorOpen = ref(false)
const editingId = ref<string | null>(null)
const form = ref({ title: '', account: '', password: '', url: '', remark: '' })

const filteredNotes = computed(() => {
  const kw = keyword.value.trim().toLocaleLowerCase()
  if (!kw) return notes.value
  // 只在名称/账号/网址/备注里搜索，避免通过搜索反推密码
  return notes.value.filter((note) =>
    [note.title, note.account, note.url, note.remark].some((value) =>
      (value || '').toLocaleLowerCase().includes(kw),
    ),
  )
})

const allRevealed = computed(
  () => filteredNotes.value.length > 0 && filteredNotes.value.every((note) => revealed.value.has(note.id)),
)

const editorTitle = computed(() => (editingId.value ? '编辑密码' : '新增密码'))

function formatDateTime(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (input: number) => String(input).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function cardTooltip(note: PasswordNote): string {
  const updated = formatDateTime(note.updatedAt)
  return updated ? `${note.title}｜更新于 ${updated}` : note.title
}

async function loadNotes() {
  loading.value = true
  try {
    notes.value = await passwordNoteApi.load()
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '读取密码笔记失败')
  } finally {
    loading.value = false
  }
}

function unlock() {
  if (passcode.value !== PAGE_PASSWORD) {
    passError.value = '密码不正确，请重新输入'
    passcode.value = ''
    return
  }
  unlocked.value = true
  passError.value = ''
  passcode.value = ''
  sessionStorage.setItem(UNLOCK_STORAGE_KEY, '1')
  void loadNotes()
}

function lock() {
  unlocked.value = false
  revealed.value = new Set()
  keyword.value = ''
  notes.value = []
  sessionStorage.removeItem(UNLOCK_STORAGE_KEY)
}

function toggleReveal(id: string) {
  const next = new Set(revealed.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  revealed.value = next
}

function toggleRevealAll() {
  if (allRevealed.value) {
    revealed.value = new Set()
    return
  }
  revealed.value = new Set(filteredNotes.value.filter((note) => note.password).map((note) => note.id))
}

function copyText(value: string) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(value)
  }
  // 内网 http 环境没有 clipboard API，退回 execCommand
  return new Promise<void>((resolve, reject) => {
    const textarea = document.createElement('textarea')
    textarea.value = value
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    if (ok) resolve()
    else reject(new Error('浏览器不允许自动复制'))
  })
}

async function copyPassword(note: PasswordNote) {
  if (!note.password) {
    void message.warning('该条记录没有密码')
    return
  }
  try {
    await copyText(note.password)
    void message.success(`已复制「${note.title}」的密码`)
  } catch {
    void message.error('复制失败，请点开眼睛图标后手动复制')
  }
}

async function copyAccount(note: PasswordNote) {
  if (!note.account) return
  try {
    await copyText(note.account)
    void message.success(`已复制「${note.title}」的账号`)
  } catch {
    void message.error('复制失败，请手动选中复制')
  }
}

async function persist(next: PasswordNote[]) {
  const previous = notes.value
  notes.value = next
  try {
    await passwordNoteApi.save(next)
  } catch (error) {
    notes.value = previous
    void message.error(error instanceof Error ? error.message : '保存密码笔记失败')
    throw error
  }
}

function openCreate() {
  editingId.value = null
  form.value = { title: '', account: '', password: '', url: '', remark: '' }
  editorOpen.value = true
}

function openEdit(note: PasswordNote) {
  editingId.value = note.id
  form.value = {
    title: note.title,
    account: note.account,
    password: note.password,
    url: note.url,
    remark: note.remark,
  }
  editorOpen.value = true
}

async function saveNote() {
  const title = form.value.title.trim()
  if (!title) {
    void message.warning('请填写名称，方便以后查找')
    return
  }
  saving.value = true
  try {
    const updatedAt = new Date().toISOString()
    const payload = {
      title,
      account: form.value.account.trim(),
      password: form.value.password,
      url: form.value.url.trim(),
      remark: form.value.remark.trim(),
      updatedAt,
    }
    const currentId = editingId.value
    const next = currentId
      ? notes.value.map((note) => (note.id === currentId ? { ...note, ...payload } : note))
      : [
          {
            id: `pwd-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
            ...payload,
          },
          ...notes.value,
        ]
    await persist(next)
    editorOpen.value = false
    void message.success(currentId ? '已更新' : '已保存')
  } catch {
    // persist 已提示
  } finally {
    saving.value = false
  }
}

async function removeNote(note: PasswordNote) {
  try {
    await persist(notes.value.filter((item) => item.id !== note.id))
    const next = new Set(revealed.value)
    next.delete(note.id)
    revealed.value = next
    void message.success(`已删除「${note.title}」`)
  } catch {
    // persist 已提示
  }
}

onMounted(() => {
  if (sessionStorage.getItem(UNLOCK_STORAGE_KEY) === '1') {
    unlocked.value = true
    void loadNotes()
  }
})
</script>

<template>
  <div v-if="!unlocked" class="password-gate">
    <a-card class="password-gate-card" :bordered="false">
      <div class="password-gate-icon"><LockOutlined /></div>
      <h2>密码笔记</h2>
      <p class="password-gate-hint">该页面已加密，请输入访问密码后查看</p>
      <a-input-password
        v-model:value="passcode"
        size="large"
        placeholder="请输入页面密码"
        autocomplete="off"
        @press-enter="unlock"
      />
      <p v-if="passError" class="password-gate-error">{{ passError }}</p>
      <a-button type="primary" size="large" block @click="unlock">解锁</a-button>
    </a-card>
  </div>

  <template v-else>
    <div class="content-heading">
      <div>
        <h1>密码笔记</h1>
        <p>记录系统、设备与账号密码。密码默认隐藏，点眼睛图标查看明文。</p>
      </div>
      <a-space>
        <a-input
          v-model:value="keyword"
          class="password-note-search"
          placeholder="搜索名称 / 账号 / 网址"
          allow-clear
        >
          <template #prefix><SearchOutlined /></template>
        </a-input>
        <a-button @click="lock">
          <template #icon><LockOutlined /></template>
          锁定
        </a-button>
        <a-button type="primary" @click="openCreate">
          <template #icon><PlusOutlined /></template>
          新增密码
        </a-button>
      </a-space>
    </div>

    <a-alert
      class="password-note-alert"
      type="warning"
      show-icon
      message="这里的密码保存在服务器数据库中，页面密码只是二次门禁，请勿存放银行等极高敏感凭证。"
    />

    <div class="password-notes-toolbar">
      <span class="password-notes-count">
        共 {{ filteredNotes.length }} 条{{ keyword.trim() ? '（已筛选）' : '' }}
      </span>
      <a-button size="small" :disabled="!filteredNotes.length" @click="toggleRevealAll">
        <template #icon>
          <EyeInvisibleOutlined v-if="allRevealed" />
          <EyeOutlined v-else />
        </template>
        {{ allRevealed ? '全部隐藏' : '全部显示' }}
      </a-button>
    </div>

    <p v-if="loading" class="password-notes-loading">正在读取密码…</p>

    <div v-else-if="filteredNotes.length" class="password-notes-grid">
      <div
        v-for="note in filteredNotes"
        :key="note.id"
        class="password-note-card"
        :title="cardTooltip(note)"
      >
        <div class="password-note-card-head">
          <span class="password-note-card-title">
            <KeyOutlined />
            {{ note.title }}
          </span>
          <a-space class="password-note-card-actions" :size="0">
            <a-tooltip title="编辑">
              <a-button type="text" size="small" @click="openEdit(note)">
                <template #icon><EditOutlined /></template>
              </a-button>
            </a-tooltip>
            <a-popconfirm
              title="确定删除这条密码记录？"
              ok-text="删除"
              cancel-text="取消"
              @confirm="removeNote(note)"
            >
              <a-tooltip title="删除">
                <a-button type="text" size="small" danger>
                  <template #icon><DeleteOutlined /></template>
                </a-button>
              </a-tooltip>
            </a-popconfirm>
          </a-space>
        </div>

        <div class="password-note-card-row">
          <UserOutlined class="password-note-card-icon" />
          <code
            v-if="note.account"
            class="password-note-account"
            title="点击复制账号"
            @click="copyAccount(note)"
            >{{ note.account }}</code
          >
          <span v-else class="password-note-empty">未填账号</span>
        </div>

        <div class="password-note-card-row">
          <LockOutlined class="password-note-card-icon" />
          <template v-if="note.password">
            <code
              class="password-note-secret-text"
              :class="{ 'is-plain': revealed.has(note.id) }"
              title="点击切换显示"
              @click="toggleReveal(note.id)"
              >{{ revealed.has(note.id) ? note.password : '••••••••' }}</code
            >
            <a-tooltip :title="revealed.has(note.id) ? '隐藏密码' : '显示密码'">
              <a-button type="text" size="small" @click="toggleReveal(note.id)">
                <template #icon>
                  <EyeInvisibleOutlined v-if="revealed.has(note.id)" />
                  <EyeOutlined v-else />
                </template>
              </a-button>
            </a-tooltip>
            <a-tooltip title="复制密码">
              <a-button type="text" size="small" @click="copyPassword(note)">
                <template #icon><CopyOutlined /></template>
              </a-button>
            </a-tooltip>
          </template>
          <span v-else class="password-note-empty">未填密码</span>
        </div>

        <div v-if="note.url || note.remark" class="password-note-card-meta">
          <a
            v-if="note.url"
            :href="note.url"
            target="_blank"
            rel="noopener noreferrer"
            class="password-note-url"
            >{{ note.url }}</a
          >
          <span v-if="note.url && note.remark" class="password-note-meta-dot">·</span>
          <span v-if="note.remark" class="password-note-remark">{{ note.remark }}</span>
        </div>
      </div>
    </div>

    <a-empty v-else description="还没有记录，点右上角「新增密码」开始" />

    <a-modal
      v-model:open="editorOpen"
      :title="editorTitle"
      :confirm-loading="saving"
      ok-text="保存"
      cancel-text="取消"
      destroy-on-close
      @ok="saveNote"
    >
      <a-form layout="vertical" class="password-note-form">
        <a-form-item label="名称" required>
          <a-input v-model:value="form.title" placeholder="例如：服务器 root、邮箱、ERP 后台" allow-clear />
        </a-form-item>
        <a-form-item label="账号">
          <a-input v-model:value="form.account" placeholder="登录账号 / 用户名" allow-clear />
        </a-form-item>
        <a-form-item label="密码">
          <a-input-password v-model:value="form.password" placeholder="密码内容" autocomplete="new-password" />
        </a-form-item>
        <a-form-item label="网址 / 系统">
          <a-input v-model:value="form.url" placeholder="https:// 或系统名称" allow-clear />
        </a-form-item>
        <a-form-item label="备注">
          <a-textarea
            v-model:value="form.remark"
            :rows="3"
            placeholder="端口、二次验证、注意事项等"
          />
        </a-form-item>
      </a-form>
    </a-modal>
  </template>
</template>
