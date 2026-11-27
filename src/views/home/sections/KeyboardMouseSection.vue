<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { message, Modal } from 'ant-design-vue'
import {
  DownloadOutlined,
  ExportOutlined,
  ImportOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons-vue'
import * as XLSX from 'xlsx'
import { keyboardMouseApi } from '../../../services/assetApi'
import type { ComputerType, KeyboardMouseRecord, MouseType } from '../../../services/assetTypes'
import { downloadCsv } from '../../../services/exportCsv'
import { formatDateTime, localDateKey } from '../helpers'

const records = ref<KeyboardMouseRecord[]>([])
const loading = ref(false)
const search = ref('')
const modalOpen = ref(false)
const saving = ref(false)
const editingId = ref<string | null>(null)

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
  const dateKey = localDateKey(new Date()).replaceAll('-', '')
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

const importing = ref(false)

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

function pickCell(row: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim()
    }
  }
  return ''
}

function normalizeComputerType(raw: string): ComputerType {
  if (raw.includes('台式')) return '台式'
  if (raw.includes('笔记本') || raw.includes('手提')) return '笔记本'
  return '笔记本'
}

function normalizeMouseType(raw: string): MouseType {
  if (raw.includes('人体')) return '人体工学款'
  if (raw.includes('常规')) return '常规无线款'
  if (raw.includes('不需要') || raw.includes('无需') || raw.includes('不用'))
    return '不需要无线鼠标'
  return '常规无线款'
}

function normalizeBoolean(raw: string): boolean {
  const text = raw.toLowerCase()
  return text === '是' || text === 'y' || text === 'yes' || text === 'true' || text === '1'
}

interface ImportResult {
  creates: KeyboardMouseRecord[]
  updates: Array<{ existing: KeyboardMouseRecord; next: KeyboardMouseRecord }>
  skipped: number
}

async function handleImportUpload(file: File): Promise<boolean> {
  importing.value = true
  try {
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? '']
    if (!sheet) throw new Error('文件中没有工作表')
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
    if (!rows.length) throw new Error('文件中没有数据行')

    const result: ImportResult = { creates: [], updates: [], skipped: 0 }
    for (const row of rows) {
      const name = pickCell(row, '姓名', '名称')
      if (!name) {
        result.skipped += 1
        continue
      }
      const computerType = normalizeComputerType(pickCell(row, '电脑类型'))
      const mouseType = normalizeMouseType(pickCell(row, '无线鼠标款式', '鼠标款式'))
      const keyboardRequested = normalizeBoolean(pickCell(row, '是否领用无线键盘', '是否领用键盘'))
      const keyboardModel = keyboardRequested
        ? pickCell(row, '无线键盘型号', '键盘型号') || '待补充'
        : ''
      const notes = pickCell(row, '备注') || undefined

      const existing = records.value.find((item) => item.name === name)
      if (existing) {
        result.updates.push({
          existing,
          next: { ...existing, computerType, mouseType, keyboardRequested, keyboardModel, notes },
        })
      } else {
        result.creates.push({
          id: '',
          name,
          computerType,
          mouseType,
          keyboardRequested,
          keyboardModel,
          notes,
          registeredAt: new Date().toISOString(),
        })
      }
    }

    if (!result.creates.length && !result.updates.length) {
      message.warning('未解析到有效数据行（姓名列不能为空），请检查导入文件')
      return false
    }
    confirmImport(file.name, result)
  } catch (error) {
    message.error(
      error instanceof Error ? error.message : '解析导入文件失败，请使用 xlsx/xls/csv 模板',
    )
  } finally {
    importing.value = false
  }
  return false
}

function confirmImport(filename: string, result: ImportResult) {
  Modal.confirm({
    title: '确认导入键鼠登记',
    width: 460,
    content: `文件「${filename}」解析完成：新增 ${result.creates.length} 条、按姓名更新 ${result.updates.length} 条、跳过 ${result.skipped} 行。是否执行？`,
    okText: '执行导入',
    cancelText: '取消',
    async onOk() {
      try {
        let seq = records.value.length
        for (const record of result.creates) {
          seq += 1
          record.id = `JS-${localDateKey(new Date()).replaceAll('-', '')}-${String(seq).padStart(3, '0')}`
          while (records.value.some((item) => item.id === record.id)) {
            seq += 1
            record.id = `JS-${localDateKey(new Date()).replaceAll('-', '')}-${String(seq).padStart(3, '0')}`
          }
          records.value = await keyboardMouseApi.save(record)
        }
        for (const { next } of result.updates) {
          records.value = await keyboardMouseApi.save(next)
        }
        message.success(
          `导入完成：新增 ${result.creates.length} 条，更新 ${result.updates.length} 条`,
        )
      } catch (error) {
        message.error(error instanceof Error ? error.message : '导入键鼠登记失败')
      }
    },
  })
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
      <a-button :loading="loading" @click="loadRecords"
        ><template #icon><ReloadOutlined /></template>刷新</a-button
      >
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
        :disabled="importing"
      >
        <a-button :loading="importing"
          ><template #icon><ImportOutlined /></template>导入</a-button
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
      :pagination="{ pageSize: 10, showTotal: (total: number) => `共 ${total} 条` }"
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
</template>
