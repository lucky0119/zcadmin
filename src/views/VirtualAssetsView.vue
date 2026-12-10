<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { message, Modal, type TableColumnsType } from 'ant-design-vue'
import {
  BellOutlined,
  ImportOutlined,
  PlusOutlined,
  SettingOutlined,
} from '@ant-design/icons-vue'
import ImportPreviewModal, { type ImportPreviewRow } from '../components/ImportPreviewModal.vue'
import { dataImportApi, virtualAssetApi } from '../services/assetApi'
import {
  VIRTUAL_AUTO_RENEW,
  VIRTUAL_CHECK_FREQUENCIES,
  VIRTUAL_IMPORTANCE,
  type VirtualAsset,
  type VirtualCategory,
  type VirtualStatus,
} from '../services/assetTypes'
import { daysUntil } from '../services/assetDashboard'
import { applyDerivedVirtualStatus, virtualAssetStatus } from '../services/expiryStatus'
import {
  VIRTUAL_LEDGER_FIELDS,
  virtualFieldLabels,
  virtualLedgerRow,
} from '../services/ledgerFields'
import { matchKeyword } from '../services/keywordMatch'
import { downloadCsv } from '../services/exportCsv'
import {
  hasSpreadsheetCell,
  parseSpreadsheetRows,
  readSpreadsheetRows,
  spreadsheetBoolean,
  spreadsheetCell,
  spreadsheetNumber,
  type SpreadsheetIssue,
} from '../services/spreadsheetImport'

const emit = defineEmits<{ changed: [] }>()

function exportVirtualCsv() {
  downloadCsv(
    '虚拟资产台账',
    VIRTUAL_LEDGER_FIELDS.map((field) => field.label),
    filteredRows.value.map((row) => virtualLedgerRow(row)),
  )
  void message.success(`已导出 ${filteredRows.value.length} 条虚拟资产记录`)
}

function importVirtual(file: File): false {
  importing.value = true
  void (async () => {
    try {
      const sourceRows = await readSpreadsheetRows(file)
      const seenIds = new Set<string>()
      const parsed = parseSpreadsheetRows(sourceRows, (row, rowNumber) => {
        const value = (...labels: string[]) => spreadsheetCell(row, ...labels)
        const idFromFile = value('资源编号')
        const existing = idFromFile
          ? rows.value.find((item) => item.id === idFromFile)
          : undefined
        let id = idFromFile
        if (!id) {
          let suffix = String(Date.now() + rowNumber).slice(-8)
          id = `VA-${new Date().getFullYear()}-${suffix}`
          while (rows.value.some((item) => item.id === id) || seenIds.has(id)) {
            suffix = String(Number(suffix) + 1).slice(-8)
            id = `VA-${new Date().getFullYear()}-${suffix}`
          }
        }
        if (seenIds.has(id)) throw new Error(`第 ${rowNumber} 行资源编号重复：${id}`)
        seenIds.add(id)

        const name = value('资源名称')
        if (!name) throw new Error(`第 ${rowNumber} 行缺少资源名称`)
        const categoryText = value(...virtualFieldLabels('category')) || existing?.category || '域名'
        const statusText = value(...virtualFieldLabels('status')) || existing?.status || '正常'
        if (!categories.includes(categoryText as VirtualCategory))
          throw new Error(`第 ${rowNumber} 行资源分类无效：${categoryText}`)
        if (!statuses.includes(statusText as VirtualStatus))
          throw new Error(`第 ${rowNumber} 行资产状态无效：${statusText}`)
        const fallback = (labels: string[], previous: string | undefined) =>
          labels.some((label) => hasSpreadsheetCell(row, label))
            ? value(...labels)
            : (previous ?? '')
        // 列名在生成文件时才确定，所以先找到命中的那个表头再取值：
        // 新导出用「年费用」，老文件是「年费(元)」或「年费」
        const priceLabel = virtualFieldLabels('price').find((label) => hasSpreadsheetCell(row, label))
        const price = spreadsheetNumber(
          row,
          priceLabel ?? '年费用',
          existing?.price ?? 0,
          rowNumber,
        )
        const reminderDaysLabel = virtualFieldLabels('reminder.days').find((label) =>
          hasSpreadsheetCell(row, label),
        )
        const reminderDays = spreadsheetNumber(
          row,
          reminderDaysLabel ?? '提前提醒天数',
          existing?.reminder.days ?? 30,
          rowNumber,
        )
        if (
          price < 0 ||
          !Number.isInteger(reminderDays) ||
          reminderDays < 0 ||
          reminderDays > 365
        )
          throw new Error(`第 ${rowNumber} 行费用或提醒天数无效`)
        const reminderLabel =
          virtualFieldLabels('reminder.enabled').find((label) => hasSpreadsheetCell(row, label)) ?? ''
        const reminderEnabled = reminderLabel
          ? spreadsheetBoolean(row, reminderLabel)
          : (existing?.reminder.enabled ?? true)
        const expiryDate = fallback(virtualFieldLabels('expiryDate'), existing?.expiryDate)
        // 状态不再信任表格里手填的值：以到期日 + 提醒窗口为准，只保留「已停用」这类人工终态
        const status = virtualAssetStatus({
          expiryDate,
          reminder: { enabled: reminderEnabled, days: reminderDays },
          status: statusText as VirtualStatus,
        }).status
        return {
          ...existing,
          id,
          name,
          category: categoryText as VirtualCategory,
          account: fallback(virtualFieldLabels('account'), existing?.account),
          expiryDate,
          manager: fallback(virtualFieldLabels('manager'), existing?.manager),
          business: fallback(virtualFieldLabels('business'), existing?.business),
          reminder: {
            enabled: reminderEnabled,
            days: reminderDays,
          },
          status,
          provider: fallback(virtualFieldLabels('provider'), existing?.provider),
          price,
          notes: fallback(virtualFieldLabels('notes'), existing?.notes),
          paymentMethod: fallback(virtualFieldLabels('paymentMethod'), existing?.paymentMethod),
          autoRenew: fallback(virtualFieldLabels('autoRenew'), existing?.autoRenew) as VirtualAsset['autoRenew'],
          importance: fallback(virtualFieldLabels('importance'), existing?.importance) as VirtualAsset['importance'],
          checkFrequency: fallback(virtualFieldLabels('checkFrequency'), existing?.checkFrequency) as VirtualAsset['checkFrequency'],
          entity: fallback(virtualFieldLabels('entity'), existing?.entity),
          purpose: fallback(virtualFieldLabels('purpose'), existing?.purpose),
          assignedUsers: fallback(virtualFieldLabels('assignedUsers'), existing?.assignedUsers),
        } satisfies VirtualAsset
      })
      const importedRows = parsed.records
      const updates = importedRows.filter((item) =>
        rows.value.some((row) => row.id === item.id),
      ).length
      const creates = importedRows.length - updates
      importPreview.value = {
        fileName: file.name,
        records: importedRows,
        created: creates,
        updated: updates,
        issues: parsed.issues,
        previewRows: importedRows.slice(0, 5).map((item) => ({
          key: item.id,
          id: item.id,
          name: item.name,
          operation: rows.value.some((row) => row.id === item.id) ? '更新' : '新增',
        })),
      }
      if (parsed.issues.length) {
        void message.warning(`有 ${parsed.issues.length} 行未通过校验，可下载错误明细`)
      } else if (importedRows.length === 0) {
        void message.warning('文件中没有可导入的虚拟资产')
      }
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '解析虚拟资产文件失败')
    } finally {
      importing.value = false
    }
  })()
  return false
}

async function confirmVirtualImport() {
  const preview = importPreview.value
  if (!preview || preview.records.length === 0) return
  importing.value = true
  try {
    const result = await dataImportApi.apply({ virtualAssets: preview.records })
    const importedById = new Map(preview.records.map((item) => [item.id, item]))
    const existingIds = new Set(rows.value.map((item) => item.id))
    rows.value = [
      ...preview.records.filter((item) => !existingIds.has(item.id)),
      ...rows.value.map((item) => importedById.get(item.id) ?? item),
    ]
    emit('changed')
    const counts = result.counts.virtualAssets ?? {
      created: preview.created,
      updated: preview.updated,
    }
    importPreview.value = null
    void message.success(
      `虚拟资产导入完成：新增 ${counts.created} 条，更新 ${counts.updated} 条`,
    )
  } catch (error) {
    void message.error(
      `虚拟资产导入失败，数据未写入：${
        error instanceof Error ? error.message : '服务器拒绝了导入数据'
      }`,
    )
  } finally {
    importing.value = false
  }
}

function downloadVirtualImportIssues() {
  const issues = importPreview.value?.issues ?? []
  downloadCsv(
    '虚拟资产导入错误',
    ['行号', '错误原因'],
    issues.map((issue) => [issue.row, issue.message]),
  )
}

function cancelVirtualImport() {
  importPreview.value = null
}

const rows = ref<VirtualAsset[]>([])
const loading = ref(false)
const saving = ref(false)
const keyword = ref('')
const categoryFilter = ref<VirtualCategory | 'all'>('all')
const statusFilter = ref<VirtualStatus | 'all'>('all')
const onlyReminder = ref(false)
const modalOpen = ref(false)
const editingId = ref<string | null>(null)
const importing = ref(false)
const importPreview = ref<{
  fileName: string
  records: VirtualAsset[]
  created: number
  updated: number
  previewRows: ImportPreviewRow[]
  issues: SpreadsheetIssue[]
} | null>(null)

const categories: VirtualCategory[] = [
  '域名',
  '企业邮箱',
  '云服务器',
  '云存储',
  '系统账号',
  '业务文件',
  'SSL 证书',
]
const statuses: VirtualStatus[] = ['正常', '即将到期', '已停用']

function enumOptions<T extends string>(values: readonly T[]) {
  return values.map((value) => ({ label: value, value }))
}

function createEmptyVirtual(): VirtualAsset {
  return {
    id: `VA-${new Date().getFullYear()}-${String(Date.now()).slice(-4)}`,
    name: '',
    category: '域名',
    account: '',
    expiryDate: '',
    manager: '',
    business: '',
    reminder: { enabled: true, days: 30 },
    status: '正常',
    provider: '',
    price: 0,
    notes: '',
    paymentMethod: '',
    autoRenew: '',
    importance: '',
    checkFrequency: '',
    entity: '',
    purpose: '',
    assignedUsers: '',
  }
}

const draft = reactive<VirtualAsset>(createEmptyVirtual())

/** 台账列定义（操作列单独渲染，不参与显隐配置） */
const ledgerFields = [
  { key: 'name', label: '资源名称', width: 190 },
  { key: 'account', label: '账号 / 标识', width: 190, ellipsis: true },
  { key: 'expiryDate', label: '有效期', width: 190 },
  { key: 'status', label: '状态', width: 110 },
  { key: 'autoRenew', label: '自动续费', width: 110 },
  { key: 'importance', label: '重要程度', width: 100 },
  { key: 'manager', label: '管理员', width: 100 },
  { key: 'business', label: '关联业务', width: 150 },
  { key: 'id', label: '资源编号', width: 140 },
  { key: 'category', label: '资源分类', width: 110 },
  { key: 'reminder', label: '到期提醒', width: 140 },
  { key: 'paymentMethod', label: '付费方式', width: 120 },
  { key: 'checkFrequency', label: '检点频率', width: 110 },
  { key: 'entity', label: '所属主体', width: 180, ellipsis: true },
  { key: 'purpose', label: '用途', width: 160, ellipsis: true },
  { key: 'assignedUsers', label: '使用人', width: 180, ellipsis: true },
  { key: 'notes', label: '备注', width: 220, ellipsis: true },
]

/** 默认折叠的列：元信息与人工登记项按需展开，首屏只留高频管理字段 */
const DEFAULT_HIDDEN_COLUMN_KEYS = new Set<string>([
  'id',
  'category',
  'reminder',
  'paymentMethod',
  'checkFrequency',
  'entity',
  'purpose',
  'assignedUsers',
  'notes',
])

const COLUMN_PREF_KEY = 'zcadmin.virtual-assets.columns.v1'
const allColumnKeys: string[] = ledgerFields.map((field) => field.key)

function defaultVisibleColumns() {
  return allColumnKeys.filter((key) => !DEFAULT_HIDDEN_COLUMN_KEYS.has(key))
}

function loadVisibleColumns(): string[] {
  const fallback = defaultVisibleColumns()
  try {
    const raw = localStorage.getItem(COLUMN_PREF_KEY)
    if (!raw) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return fallback
    const kept = parsed.filter(
      (key): key is string => typeof key === 'string' && allColumnKeys.includes(key),
    )
    // 资源名称是主列，被清空时回退默认值，避免出现空表头
    return kept.includes('name') ? kept : fallback
  } catch {
    return fallback
  }
}

const visibleColumns = ref<string[]>(loadVisibleColumns())
const columnPickerOpen = ref(false)

watch(visibleColumns, (next) => {
  try {
    localStorage.setItem(COLUMN_PREF_KEY, JSON.stringify(next))
  } catch {
    // 隐私模式下写入失败不影响使用
  }
})

const columnOptions = ledgerFields.map((field) => ({ label: field.label, value: field.key }))

const columns = computed<TableColumnsType<VirtualAsset>>(() => {
  const visible = new Set(visibleColumns.value)
  return [
    ...ledgerFields
      .filter((field) => visible.has(field.key))
      .map((field) => ({
        title: field.label,
        dataIndex: field.key,
        key: field.key,
        width: field.width,
        ellipsis: field.ellipsis ?? false,
      })),
    { title: '操作', key: 'actions', fixed: 'right' as const, width: 120 },
  ]
})

const tableScrollX = computed(() =>
  columns.value.reduce((total, column) => total + (Number(column.width) || 120), 0),
)

const filteredRows = computed(() => {
  const query = keyword.value.trim().toLocaleLowerCase()
  return rows.value.filter((row) => {
    const matchesText = matchKeyword(query, [
      row.id,
      row.name,
      row.account,
      row.manager,
      row.business,
      row.provider,
      row.notes,
      row.paymentMethod,
      row.entity,
      row.purpose,
      row.assignedUsers,
    ])
    const matchesCategory = categoryFilter.value === 'all' || row.category === categoryFilter.value
    const matchesStatus = statusFilter.value === 'all' || effectiveStatus(row) === statusFilter.value
    const matchesReminder = !onlyReminder.value || isReminderDue(row)
    return matchesText && matchesCategory && matchesStatus && matchesReminder
  })
})

function clearFilters() {
  keyword.value = ''
  categoryFilter.value = 'all'
  statusFilter.value = 'all'
  onlyReminder.value = false
}

/** 到期日 + 提醒窗口 → 状态，统一走 services/expiryStatus（实现只有一份） */
function effectiveStatus(row: VirtualAsset): VirtualStatus {
  return virtualAssetStatus(row).status
}

function isReminderDue(row: VirtualAsset) {
  return virtualAssetStatus(row).dueSoon
}

function expiryText(row: VirtualAsset) {
  if (!row.expiryDate) return '长期有效'
  const days = daysUntil(row.expiryDate)
  if (days === null) return row.expiryDate
  if (days < 0) return `已过期 ${Math.abs(days)} 天`
  return `${row.expiryDate}（剩 ${days} 天）`
}

function statusTagColor(row: VirtualAsset) {
  const state = virtualAssetStatus(row)
  if (state.status === '已停用') return 'default'
  if (state.status === '正常') return 'green'
  return state.expired ? 'red' : 'orange'
}

function statusHint(row: VirtualAsset) {
  const state = virtualAssetStatus(row)
  if (state.status === '已停用') return '已停用，不再纳入到期提醒'
  if (state.days === null) return '长期有效'
  if (state.days < 0) return `已过期 ${Math.abs(state.days)} 天`
  return state.status === '正常' ? `距到期还有 ${state.days} 天` : `距到期还剩 ${state.days} 天`
}

function autoRenewLabel(value: VirtualAsset['autoRenew']) {
  if (value === '是') return '自动续费'
  if (value === '否') return '手动续费'
  return ''
}

function importanceColor(value: VirtualAsset['importance']) {
  if (value === '高') return 'red'
  if (value === '中') return 'orange'
  if (value === '低') return 'blue'
  return 'default'
}

function formatCurrency(value: number | undefined) {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    maximumFractionDigits: 0,
  }).format(value ?? 0)
}

async function loadRows() {
  loading.value = true
  try {
    rows.value = await virtualAssetApi.list()
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '读取虚拟资产失败')
  } finally {
    loading.value = false
  }
}

function openCreate() {
  editingId.value = null
  Object.assign(draft, createEmptyVirtual())
  modalOpen.value = true
}

function openEdit(record: VirtualAsset) {
  editingId.value = record.id
  Object.assign(draft, createEmptyVirtual(), record, { reminder: { ...record.reminder } })
  modalOpen.value = true
}

async function saveRow() {
  if (!draft.id.trim() || !draft.name.trim()) {
    void message.warning('请填写资源编号与资源名称')
    return
  }
  if (rows.value.some((row) => row.id === draft.id && row.id !== editingId.value)) {
    void message.warning('资源编号已存在')
    return
  }
  saving.value = true
  try {
    const reminder = {
      enabled: draft.reminder.enabled,
      days: Math.max(0, Math.floor(draft.reminder.days)),
    }
    const payload = applyDerivedVirtualStatus({ ...draft, reminder }).record
    rows.value = await virtualAssetApi.save({
      ...payload,
      id: payload.id.trim(),
      name: payload.name.trim(),
      account: payload.account.trim(),
      manager: payload.manager.trim(),
      business: payload.business.trim(),
      price: Number.isFinite(payload.price) ? payload.price : 0,
    })
    modalOpen.value = false
    emit('changed')
    void message.success(editingId.value ? '虚拟资产已更新' : '虚拟资产已登记')
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '保存虚拟资产失败')
  } finally {
    saving.value = false
  }
}

function confirmDelete(record: VirtualAsset) {
  Modal.confirm({
    title: '删除虚拟资产',
    content: `确定删除「${record.name}」吗？此操作无法撤销。`,
    okText: '删除',
    okType: 'danger',
    cancelText: '取消',
    async onOk() {
      try {
        rows.value = await virtualAssetApi.remove(record.id)
        emit('changed')
        void message.success('虚拟资产已删除')
      } catch (error) {
        void message.error(error instanceof Error ? error.message : '删除虚拟资产失败')
        throw error
      }
    },
  })
}

onMounted(loadRows)
</script>

<template>
  <div class="content-heading">
    <div>
      <h1>虚拟资产</h1>
      <p>域名、企业邮箱、云资源、系统账号与证书统一纳管，到期前自动提醒。</p>
    </div>
    <a-space>
      <a-upload
        accept=".csv,.xls,.xlsx"
        :show-upload-list="false"
        :before-upload="importVirtual"
        :disabled="importing || Boolean(importPreview)"
      >
        <a-button :loading="importing">
          <template #icon><ImportOutlined /></template>导入数据
        </a-button>
      </a-upload>
      <a-button @click="exportVirtualCsv">导出台账</a-button>
      <a-button type="primary" @click="openCreate"
        ><template #icon><PlusOutlined /></template>登记资源</a-button
      >
    </a-space>
  </div>
  <a-card :bordered="false" class="card-gap">
    <div class="table-toolbar">
      <a-input
        v-model:value="keyword"
        allow-clear
        placeholder="搜索名称、账号、管理员或关联业务"
        class="toolbar-search"
      />
      <a-select v-model:value="categoryFilter" class="toolbar-filter" aria-label="资源分类筛选">
        <a-select-option value="all">全部分类</a-select-option>
        <a-select-option v-for="category in categories" :key="category" :value="category">{{
          category
        }}</a-select-option>
      </a-select>
      <a-select v-model:value="statusFilter" class="toolbar-filter" aria-label="资源状态筛选">
        <a-select-option value="all">全部状态</a-select-option>
        <a-select-option v-for="status in statuses" :key="status" :value="status">{{
          status
        }}</a-select-option>
      </a-select>
      <a-button :type="onlyReminder ? 'primary' : 'default'" @click="onlyReminder = !onlyReminder">
        <template #icon><BellOutlined /></template>
        仅看到期提醒
      </a-button>
      <a-popover
        v-model:open="columnPickerOpen"
        trigger="click"
        placement="bottomRight"
        overlay-class-name="virtual-column-popover"
      >
        <template #content>
          <div class="column-picker">
            <a-checkbox-group v-model:value="visibleColumns" :options="columnOptions" />
          </div>
        </template>
        <a-button aria-label="字段显示设置"
          ><template #icon><SettingOutlined /></template>字段显示</a-button
        >
      </a-popover>
      <a-tag>{{ filteredRows.length }} 条记录</a-tag>
      <a-button
        v-if="
          keyword ||
          categoryFilter !== 'all' ||
          statusFilter !== 'all' ||
          onlyReminder
        "
        type="link"
        @click="clearFilters"
      >
        清除筛选
      </a-button>
    </div>

    <a-table
      :columns="columns"
      :data-source="filteredRows"
      :loading="loading"
      :pagination="{
        defaultPageSize: 10,
        showSizeChanger: true,
        showTotal: (total: number) => `共 ${total} 条`,
      }"
      :scroll="{ x: tableScrollX }"
      row-key="id"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'expiryDate'">
          <span :class="{ 'text-danger': isReminderDue(record) }">{{ expiryText(record) }}</span>
          <div class="cell-hint">
            {{ record.provider || '—'
            }}<template v-if="record.price"> · {{ formatCurrency(record.price) }}/年</template>
          </div>
        </template>
        <template v-else-if="column.key === 'account'">
          <code>{{ record.account || '—' }}</code>
        </template>
        <template v-else-if="column.key === 'reminder'">
          <a-tag v-if="!record.reminder?.enabled">已关闭</a-tag>
          <a-tag v-else :color="isReminderDue(record) ? 'red' : 'blue'">
            <template #icon><BellOutlined /></template>
            提前 {{ record.reminder.days }} 天
          </a-tag>
        </template>
        <template v-else-if="column.key === 'status'">
          <a-tooltip :title="statusHint(record)">
            <a-tag :color="statusTagColor(record)">{{ effectiveStatus(record) }}</a-tag>
          </a-tooltip>
        </template>
        <template v-else-if="column.key === 'autoRenew'">
          <a-tag v-if="record.autoRenew === '是'" color="blue">{{ autoRenewLabel(record.autoRenew) }}</a-tag>
          <a-tag v-else-if="record.autoRenew === '否'">{{ autoRenewLabel(record.autoRenew) }}</a-tag>
          <span v-else class="cell-muted">—</span>
        </template>
        <template v-else-if="column.key === 'importance'">
          <a-tag v-if="record.importance" :color="importanceColor(record.importance)">
            {{ record.importance }}
          </a-tag>
          <span v-else class="cell-muted">—</span>
        </template>
        <template v-else-if="column.key === 'actions'">
          <a-space class="row-actions">
            <a-button type="link" size="small" @click="openEdit(record)">编辑</a-button>
            <a-button type="link" size="small" danger @click="confirmDelete(record)"
              >删除</a-button
            >
          </a-space>
        </template>
        <template v-else>{{ record[column.dataIndex] || '—' }}</template>
      </template>
      <template #emptyText><a-empty description="暂无虚拟资产记录" /></template>
    </a-table>
  </a-card>

  <a-modal
    v-model:open="modalOpen"
    :title="editingId ? '编辑虚拟资产' : '登记虚拟资产'"
    width="760px"
    :confirm-loading="saving"
    @ok="saveRow"
  >
    <a-form layout="vertical" class="asset-form">
      <a-row :gutter="16">
        <a-col :xs="24" :sm="12"
          ><a-form-item label="资源编号" required
            ><a-input v-model:value="draft.id" :disabled="Boolean(editingId)" /></a-form-item
        ></a-col>
        <a-col :xs="24" :sm="12"
          ><a-form-item label="资源名称" required
            ><a-input v-model:value="draft.name" placeholder="如 企业官网主域名" /></a-form-item
        ></a-col>
        <a-col :xs="24" :sm="12">
          <a-form-item label="资源分类">
            <a-select v-model:value="draft.category">
              <a-select-option v-for="category in categories" :key="category" :value="category">{{
                category
              }}</a-select-option>
            </a-select>
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="12"
          ><a-form-item label="账号 / 标识"
            ><a-input
              v-model:value="draft.account"
              placeholder="域名、账号、实例名或证书域名" /></a-form-item
        ></a-col>
        <a-col :xs="24" :sm="12"
          ><a-form-item label="有效期截止日"
            ><a-input v-model:value="draft.expiryDate" type="date" /></a-form-item
        ></a-col>
        <a-col :xs="24" :sm="12"
          ><a-form-item label="管理员"
            ><a-input v-model:value="draft.manager" placeholder="资源责任人" /></a-form-item
        ></a-col>
        <a-col :xs="24" :sm="12"
          ><a-form-item label="关联业务"
            ><a-input
              v-model:value="draft.business"
              placeholder="如 官网 / 核心业务系统" /></a-form-item
        ></a-col>
        <a-col :xs="24" :sm="12"
          ><a-form-item label="资源提供方"
            ><a-input v-model:value="draft.provider" placeholder="如 阿里云 ECS" /></a-form-item
        ></a-col>
        <a-col :xs="24" :sm="12"
          ><a-form-item label="年费用（元）"
            ><a-input-number
              v-model:value="draft.price"
              :min="0"
              :precision="2"
              class="full-width-input" /></a-form-item
        ></a-col>
        <a-col :xs="24" :sm="12">
          <a-form-item label="资产状态">
            <a-select v-model:value="draft.status">
              <a-select-option v-for="status in statuses" :key="status" :value="status">{{
                status
              }}</a-select-option>
            </a-select>
          </a-form-item>
        </a-col>
        <a-col :span="24">
          <a-form-item label="到期提醒">
            <a-space>
              <a-switch v-model:checked="draft.reminder.enabled" />
              <span>提前</span>
              <a-input-number
                v-model:value="draft.reminder.days"
                :min="0"
                :max="365"
                :disabled="!draft.reminder.enabled"
              />
              <span>天提醒</span>
            </a-space>
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="12" :lg="8">
          <a-form-item label="付费方式">
            <a-input v-model:value="draft.paymentMethod" placeholder="如对公 / 对私 / 预存" />
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="12" :lg="8">
          <a-form-item label="自动续费">
            <a-select
              v-model:value="draft.autoRenew"
              allow-clear
              placeholder="请选择"
              :options="enumOptions(VIRTUAL_AUTO_RENEW)"
            />
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="12" :lg="8">
          <a-form-item label="重要程度">
            <a-select
              v-model:value="draft.importance"
              allow-clear
              placeholder="请选择"
              :options="enumOptions(VIRTUAL_IMPORTANCE)"
            />
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="12" :lg="8">
          <a-form-item label="检点频率">
            <a-select
              v-model:value="draft.checkFrequency"
              allow-clear
              placeholder="请选择"
              :options="enumOptions(VIRTUAL_CHECK_FREQUENCIES)"
            />
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="12" :lg="16">
          <a-form-item label="所属主体">
            <a-input v-model:value="draft.entity" placeholder="如 毅弘电子商务 / 戴毅个人" />
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="12" :lg="8">
          <a-form-item label="用途">
            <a-input v-model:value="draft.purpose" placeholder="如 店铺有关邮箱 / 售后" />
          </a-form-item>
        </a-col>
        <a-col :xs="24" :sm="12" :lg="16">
          <a-form-item label="使用人">
            <a-input
              v-model:value="draft.assignedUsers"
              placeholder="多人用「、」分隔，如 张三、李四"
            />
          </a-form-item>
        </a-col>
        <a-col :span="24"
          ><a-form-item label="备注"
            ><a-textarea
              v-model:value="draft.notes"
              :rows="2"
              placeholder="账号存放位置、续费流程等" /></a-form-item
        ></a-col>
      </a-row>
    </a-form>
  </a-modal>
  <ImportPreviewModal
    :open="Boolean(importPreview)"
    title="确认导入虚拟资产"
    :file-name="importPreview?.fileName ?? ''"
    :created="importPreview?.created ?? 0"
    :updated="importPreview?.updated ?? 0"
    :preview-rows="importPreview?.previewRows ?? []"
    :issues="importPreview?.issues ?? []"
    :loading="importing"
    @cancel="cancelVirtualImport"
    @confirm="confirmVirtualImport"
    @download-issues="downloadVirtualImportIssues"
  />
</template>
