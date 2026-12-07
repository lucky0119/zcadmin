<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { message, Modal } from 'ant-design-vue'
import {
  DownloadOutlined,
  ExportOutlined,
  ImportOutlined,
  PlusOutlined,
} from '@ant-design/icons-vue'
import ImportPreviewModal, {
  type ImportPreviewRow,
} from '../../../components/ImportPreviewModal.vue'
import { dataImportApi, keyboardMouseApi } from '../../../services/assetApi'
import type { ComputerType, KeyboardMouseRecord, MouseType } from '../../../services/assetTypes'
import { downloadCsv } from '../../../services/exportCsv'
import { formatDateTime, localDateKey } from '../helpers'
import {
  parseSpreadsheetRows,
  readSpreadsheetRows,
  spreadsheetCell,
  type SpreadsheetIssue,
} from '../../../services/spreadsheetImport'

const records = ref<KeyboardMouseRecord[]>([])
const loading = ref(false)
const search = ref('')
const modalOpen = ref(false)
const saving = ref(false)
const editingId = ref<string | null>(null)
const importing = ref(false)
const importPreview = ref<{
  fileName: string
  records: KeyboardMouseRecord[]
  created: number
  updated: number
  previewRows: ImportPreviewRow[]
  issues: SpreadsheetIssue[]
} | null>(null)

const draft = reactive({
  name: '',
  computerType: '笔记本' as ComputerType,
  mouseType: '常规无线款' as MouseType,
  keyboardRequested: false,
  keyboardModel: '',
  notes: '',
})

const filteredRecords = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  if (!keyword) return records.value
  return records.value.filter(
    (item) =>
      item.name.toLowerCase().includes(keyword) ||
      item.keyboardModel.toLowerCase().includes(keyword) ||
      item.computerType.includes(keyword),
  )
})

const columns = [
  { title: '姓名', dataIndex: 'name', key: 'name', width: 110 },
  { title: '电脑类型', dataIndex: 'computerType', key: 'computerType', width: 100 },
  { title: '无线鼠标款式', dataIndex: 'mouseType', key: 'mouseType', width: 140 },
  { title: '是否领用无线键盘', key: 'keyboardRequested', width: 150 },
  { title: '无线键盘型号', dataIndex: 'keyboardModel', key: 'keyboardModel', width: 180 },
  { title: '备注', dataIndex: 'notes', key: 'notes', width: 160 },
  { title: '登记时间', key: 'registeredAt', width: 170 },
  { title: '操作', key: 'actions', fixed: 'right' as const, width: 120 },
]

async function loadRecords() {
  loading.value = true
  try {
    records.value = await keyboardMouseApi.list()
  } catch (error) {
    message.error(error instanceof Error ? error.message : '加载键鼠登记数据失败')
  } finally {
    loading.value = false
  }
}

function nextRecordId(): string {
  const dateKey = localDateKey(new Date()).replace(/-/g, '')
  let seq = records.value.length + 1
  let id = `JS-${dateKey}-${String(seq).padStart(3, '0')}`
  while (records.value.some((item) => item.id === id)) {
    seq += 1
    id = `JS-${dateKey}-${String(seq).padStart(3, '0')}`
  }
  return id
}

function openCreate() {
  editingId.value = null
  Object.assign(draft, {
    name: '',
    computerType: '笔记本',
    mouseType: '常规无线款',
    keyboardRequested: false,
    keyboardModel: '',
    notes: '',
  })
  modalOpen.value = true
}

function openEdit(record: KeyboardMouseRecord) {
  editingId.value = record.id
  Object.assign(draft, {
    name: record.name,
    computerType: record.computerType,
    mouseType: record.mouseType,
    keyboardRequested: record.keyboardRequested,
    keyboardModel: record.keyboardModel,
    notes: record.notes ?? '',
  })
  modalOpen.value = true
}

async function saveRecord() {
  const name = draft.name.trim()
  if (!name) {
    message.warning('请填写姓名')
    return
  }
  if (draft.keyboardRequested && !draft.keyboardModel.trim()) {
    message.warning('已选择领用无线键盘，请填写键盘型号')
    return
  }
  saving.value = true
  try {
    const record: KeyboardMouseRecord = {
      id: editingId.value ?? nextRecordId(),
      name,
      computerType: draft.computerType,
      mouseType: draft.mouseType,
      keyboardRequested: draft.keyboardRequested,
      keyboardModel: draft.keyboardRequested ? draft.keyboardModel.trim() : '',
      notes: draft.notes.trim() || undefined,
      registeredAt: new Date().toISOString(),
    }
    records.value = await keyboardMouseApi.save(record)
    modalOpen.value = false
    message.success(editingId.value ? '登记信息已更新' : '键鼠登记已完成')
  } catch (error) {
    message.error(error instanceof Error ? error.message : '保存键鼠登记失败')
  } finally {
    saving.value = false
  }
}

function confirmDelete(record: KeyboardMouseRecord) {
  Modal.confirm({
    title: '删除键鼠登记',
    content: `确定删除「${record.name}」的登记记录吗？`,
    okText: '删除',
    okType: 'danger',
    cancelText: '取消',
    onOk: async () => {
      try {
        records.value = await keyboardMouseApi.remove(record.id)
        message.success('登记记录已删除')
      } catch (error) {
        message.error(error instanceof Error ? error.message : '删除失败')
      }
    },
  })
}

function exportCsvFile() {
  downloadCsv(
    '键鼠登记',
    ['姓名', '电脑类型', '无线鼠标款式', '是否领用无线键盘', '无线键盘型号', '备注', '登记时间'],
    filteredRecords.value.map((item) => [
      item.name,
      item.computerType,
      item.mouseType,
      item.keyboardRequested ? '是' : '否',
      item.keyboardModel || '—',
      item.notes ?? '',
      item.registeredAt ? formatDateTime(item.registeredAt) : '',
    ]),
  )
  message.success('已导出当前筛选结果')
}

/* ------------------------- 导入 ------------------------- */

const IMPORT_HEADERS = [
  '姓名',
  '电脑类型',
  '无线鼠标款式',
  '是否领用无线键盘',
  '无线键盘型号',
  '备注',
]

function downloadImportTemplate() {
  downloadCsv('键鼠登记导入模板', IMPORT_HEADERS, [
    ['张三', '笔记本', '人体工学款', '是', '罗技 K380', '示例行，可删除'],
    ['李四', '台式', '不需要无线鼠标', '否', '', ''],
  ])
  message.success('模板已下载，按列填写后即可导入')
}

function normalizeComputerType(raw: string): ComputerType | null {
  if (raw.includes('台式')) return '台式'
  if (raw.includes('笔记本') || raw.includes('手提')) return '笔记本'
  return null
}

function normalizeMouseType(raw: string): MouseType | null {
  if (raw.includes('人体')) return '人体工学款'
  if (raw.includes('常规')) return '常规无线款'
  if (raw.includes('不需要') || raw.includes('无需') || raw.includes('不用'))
    return '不需要无线鼠标'
  return null
}

function parseImportBoolean(raw: string): boolean | null {
  const text = raw.toLowerCase()
  if (['是', 'y', 'yes', 'true', '1'].includes(text)) return true
  if (['否', 'n', 'no', 'false', '0'].includes(text)) return false
  return text ? null : false
}

function downloadImportIssues() {
  const issues = importPreview.value?.issues ?? []
  downloadCsv(
    '键鼠登记导入错误',
    ['行号', '错误原因'],
    issues.map((issue) => [issue.row, issue.message]),
  )
}

function cancelImport() {
  importPreview.value = null
}

async function handleImportUpload(file: File): Promise<boolean> {
  importing.value = true
  try {
    const sourceRows = await readSpreadsheetRows(file)
    const seenNames = new Set<string>()
    const usedIds = new Set(records.value.map((record) => record.id))
    let sequence = records.value.length
    const parsed = parseSpreadsheetRows(sourceRows, (row, rowNumber) => {
      const value = (...headers: string[]) => spreadsheetCell(row, ...headers)
      const name = value('姓名', '名称')
      if (!name) throw new Error(`第 ${rowNumber} 行缺少姓名`)
      if (name.length > 30) throw new Error(`第 ${rowNumber} 行姓名不能超过 30 个字符`)
      const normalizedName = name.toLocaleLowerCase()
      if (seenNames.has(normalizedName)) throw new Error(`第 ${rowNumber} 行姓名重复：${name}`)
      seenNames.add(normalizedName)

      const existing = records.value.find(
        (record) => record.name.trim().toLocaleLowerCase() === normalizedName,
      )
      const computerText = value('电脑类型')
      const computerType = computerText
        ? normalizeComputerType(computerText)
        : (existing?.computerType ?? '笔记本')
      if (!computerType) throw new Error(`第 ${rowNumber} 行电脑类型无效：${computerText}`)

      const mouseText = value('无线鼠标款式', '鼠标款式')
      const mouseType = mouseText
        ? normalizeMouseType(mouseText)
        : (existing?.mouseType ?? '常规无线款')
      if (!mouseType) throw new Error(`第 ${rowNumber} 行无线鼠标款式无效：${mouseText}`)

      const requestedText = value('是否领用无线键盘', '是否领用键盘')
      const parsedRequested = parseImportBoolean(requestedText)
      if (parsedRequested === null) {
        throw new Error(`第 ${rowNumber} 行是否领用无线键盘应填写是或否`)
      }
      const keyboardRequested = requestedText
        ? parsedRequested
        : (existing?.keyboardRequested ?? false)
      const keyboardModelText = value('无线键盘型号', '键盘型号')
      const keyboardModel = keyboardRequested
        ? keyboardModelText || existing?.keyboardModel || ''
        : ''
      if (keyboardRequested && !keyboardModel.trim()) {
        throw new Error(`第 ${rowNumber} 行已选择领用无线键盘，请填写键盘型号`)
      }
      if (keyboardModel.length > 100) {
        throw new Error(`第 ${rowNumber} 行键盘型号不能超过 100 个字符`)
      }
      const notes = value('备注') || existing?.notes || undefined
      if (notes && notes.length > 2000) {
        throw new Error(`第 ${rowNumber} 行备注不能超过 2000 个字符`)
      }
      let id = existing?.id
      if (!id) {
        do {
          sequence += 1
          id = `JS-${localDateKey(new Date()).replace(/-/g, '')}-${String(sequence).padStart(3, '0')}`
        } while (usedIds.has(id))
        usedIds.add(id)
      }
      return {
        id,
        name,
        computerType,
        mouseType,
        keyboardRequested,
        keyboardModel,
        notes,
        registeredAt: existing?.registeredAt ?? new Date().toISOString(),
      }
    })

    const importedRows = parsed.records
    const updatedIds = new Set(
      importedRows
        .filter((record) =>
          records.value.some((current) => current.id === record.id),
        )
        .map((record) => record.id),
    )
    importPreview.value = {
      fileName: file.name,
      records: importedRows,
      created: importedRows.length - updatedIds.size,
      updated: updatedIds.size,
      issues: parsed.issues,
      previewRows: importedRows.slice(0, 5).map((record) => ({
        key: record.id,
        id: record.id,
        name: record.name,
        operation: updatedIds.has(record.id) ? '更新' : '新增',
      })),
    }
    if (parsed.issues.length) {
      message.warning(`有 ${parsed.issues.length} 行未通过校验，可下载错误明细`)
    } else if (!importedRows.length) {
      message.warning('文件中没有可导入的键鼠登记')
    }
  } catch (error) {
    message.error(
      error instanceof Error ? error.message : '解析导入文件失败，请使用 xlsx/xls/csv 模板',
    )
  } finally {
    importing.value = false
  }
  return false
}

async function confirmImport() {
  const preview = importPreview.value
  if (!preview || !preview.records.length) return
  importing.value = true
  try {
    const result = await dataImportApi.apply({ keyboardMouseRecords: preview.records })
    const importedById = new Map(preview.records.map((record) => [record.id, record]))
    const existingIds = new Set(records.value.map((record) => record.id))
    records.value = [
      ...preview.records.filter((record) => !existingIds.has(record.id)),
      ...records.value.map((record) => importedById.get(record.id) ?? record),
    ]
    const counts = result.counts.keyboardMouseRecords ?? {
      created: preview.created,
      updated: preview.updated,
    }
    importPreview.value = null
    message.success(`导入完成：新增 ${counts.created} 条，更新 ${counts.updated} 条`)
  } catch (error) {
    message.error(
      `导入失败，数据未写入：${error instanceof Error ? error.message : '服务器拒绝了导入数据'}`,
    )
  } finally {
    importing.value = false
  }
}

onMounted(loadRecords)
</script>

<template>
  <div class="content-heading">
    <div>
      <h1>键鼠登记</h1>
      <p>登记员工键鼠领用需求：无线鼠标款式、无线键盘与电脑类型，便于统一采购与发放。</p>
    </div>
    <a-space>
      <a-button @click="exportCsvFile"
        ><template #icon><ExportOutlined /></template>导出 CSV</a-button
      >
      <a-button @click="downloadImportTemplate"
        ><template #icon><DownloadOutlined /></template>导入模板</a-button
      >
      <a-upload
        accept=".xlsx,.xls,.csv"
        :show-upload-list="false"
        :before-upload="handleImportUpload"
        :disabled="importing || Boolean(importPreview)"
      >
        <a-button :loading="importing"
          ><template #icon><ImportOutlined /></template>导入数据</a-button
        >
      </a-upload>
      <a-button type="primary" @click="openCreate"
        ><template #icon><PlusOutlined /></template>键鼠登记</a-button
      >
    </a-space>
  </div>

  <a-card :bordered="false" class="card-gap">
    <div class="table-toolbar">
      <a-input
        v-model:value="search"
        allow-clear
        placeholder="搜索姓名、键盘型号或电脑类型"
        class="toolbar-search"
      />
    </div>
    <a-table
      :columns="columns"
      :data-source="filteredRecords"
      :loading="loading"
      :pagination="{ defaultPageSize: 10, showTotal: (total: number) => `共 ${total} 条` }"
      :scroll="{ x: 1120 }"
      row-key="id"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'computerType'">
          <a-tag :color="record.computerType === '台式' ? 'blue' : 'purple'">{{
            record.computerType
          }}</a-tag>
        </template>
        <template v-else-if="column.key === 'mouseType'">
          <a-tag
            :color="
              record.mouseType === '人体工学款'
                ? 'geekblue'
                : record.mouseType === '常规无线款'
                  ? 'cyan'
                  : 'default'
            "
            >{{ record.mouseType }}</a-tag
          >
        </template>
        <template v-else-if="column.key === 'keyboardRequested'">
          <a-tag v-if="record.keyboardRequested" color="green"
            >是 · {{ record.keyboardModel }}</a-tag
          >
          <a-tag v-else>否</a-tag>
        </template>
        <template v-else-if="column.key === 'keyboardModel'">
          {{ record.keyboardRequested ? record.keyboardModel : '—' }}
        </template>
        <template v-else-if="column.key === 'notes'">{{ record.notes || '—' }}</template>
        <template v-else-if="column.key === 'registeredAt'">
          {{ record.registeredAt ? formatDateTime(record.registeredAt) : '—' }}
        </template>
        <template v-else-if="column.key === 'actions'">
          <a-space class="row-actions">
            <a-button type="link" size="small" @click="openEdit(record)">编辑</a-button>
            <a-button type="link" size="small" danger @click="confirmDelete(record)"
              >删除</a-button
            >
          </a-space>
        </template>
      </template>
      <template #emptyText
        ><a-empty description="暂无键鼠登记，点击右上角「键鼠登记」开始"
      /></template>
    </a-table>
  </a-card>

  <a-modal
    v-model:open="modalOpen"
    :title="editingId ? '编辑键鼠登记' : '键鼠登记'"
    :confirm-loading="saving"
    ok-text="保存"
    cancel-text="取消"
    @ok="saveRecord"
  >
    <a-form layout="vertical" class="keyboard-mouse-form">
      <a-form-item label="姓名" required>
        <a-input v-model:value="draft.name" :maxlength="30" placeholder="员工姓名" />
      </a-form-item>
      <a-form-item label="电脑类型" required>
        <a-radio-group v-model:value="draft.computerType">
          <a-radio-button value="台式">台式</a-radio-button>
          <a-radio-button value="笔记本">笔记本</a-radio-button>
        </a-radio-group>
      </a-form-item>
      <a-form-item label="无线鼠标款式" required>
        <a-radio-group v-model:value="draft.mouseType">
          <a-radio-button value="人体工学款">人体工学款</a-radio-button>
          <a-radio-button value="常规无线款">常规无线款</a-radio-button>
          <a-radio-button value="不需要无线鼠标">不需要无线鼠标</a-radio-button>
        </a-radio-group>
      </a-form-item>
      <a-form-item label="是否领用无线键盘">
        <a-switch
          v-model:checked="draft.keyboardRequested"
          checked-children="领用"
          un-checked-children="不领用"
        />
      </a-form-item>
      <a-form-item v-if="draft.keyboardRequested" label="无线键盘型号" required>
        <a-input
          v-model:value="draft.keyboardModel"
          :maxlength="100"
          placeholder="如 罗技 K380 / 雷柏 E9350G"
        />
      </a-form-item>
      <a-form-item label="备注">
        <a-textarea v-model:value="draft.notes" :rows="2" :maxlength="200" placeholder="选填" />
      </a-form-item>
    </a-form>
  </a-modal>
  <ImportPreviewModal
    :open="Boolean(importPreview)"
    title="确认导入键鼠登记"
    :file-name="importPreview?.fileName ?? ''"
    :created="importPreview?.created ?? 0"
    :updated="importPreview?.updated ?? 0"
    :preview-rows="importPreview?.previewRows ?? []"
    :issues="importPreview?.issues ?? []"
    :loading="importing"
    @cancel="cancelImport"
    @confirm="confirmImport"
    @download-issues="downloadImportIssues"
  />
</template>
