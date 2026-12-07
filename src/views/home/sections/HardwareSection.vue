<script setup lang="ts">
import { reactive, ref } from 'vue'
import { message } from 'ant-design-vue'
import { ImportOutlined, PlusOutlined, SettingOutlined } from '@ant-design/icons-vue'
import ImportPreviewModal, { type ImportPreviewRow } from '../../../components/ImportPreviewModal.vue'
import { formatCurrency, statuses, statusColor } from '../helpers'
import { brandModelOf } from '../../../services/hardwareFields'
import { useWorkspace } from '../useWorkspace'
import CpuScoreCell from '../components/CpuScoreCell.vue'
import {
  dataImportApi,
  type Asset,
  type AssetStatus,
} from '../../../services/assetApi'
import { downloadCsv } from '../../../services/exportCsv'
import {
  hasSpreadsheetCell,
  parseSpreadsheetRows,
  readSpreadsheetRows,
  spreadsheetCell,
  spreadsheetNumber,
  type SpreadsheetIssue,
} from '../../../services/spreadsheetImport'

const ws = useWorkspace()

const selectedIds = ref<string[]>([])
const batchModalOpen = ref(false)
const batchBusy = ref(false)
const importing = ref(false)
const importPreview = ref<{
  fileName: string
  records: Asset[]
  created: number
  updated: number
  previewRows: ImportPreviewRow[]
  issues: SpreadsheetIssue[]
} | null>(null)
const batchDraft = reactive<{
  status: AssetStatus | ''
  department: string
  owner: string
  location: string
}>({ status: '', department: '', owner: '', location: '' })
const batchStatuses: AssetStatus[] = [
  '在用',
  '闲置',
  '维修中',
  '已报废',
  '报废',
  '在库',
  '已领用',
  '借出',
]

function onSelectionChange(keys: (string | number)[]) {
  selectedIds.value = keys.map(String)
}

function clearFilters() {
  ws.assetSearch = ''
  ws.statusFilter = 'all'
  ws.supplierFilter = 'all'
}

function importHardware(file: File): false {
  importing.value = true
  void (async () => {
    try {
      const sourceRows = await readSpreadsheetRows(file)
      const seenIds = new Set<string>()
      const parsed = parseSpreadsheetRows(sourceRows, (row, rowNumber) => {
        const field = (label: string, previous: string | undefined, aliases: string[] = []) => {
          const labels = [label, ...aliases]
          const found = labels.find((key) => hasSpreadsheetCell(row, key))
          return found ? spreadsheetCell(row, found) : (previous ?? '')
        }
        const id = field('资产编号', undefined)
        const name = field('资产名称', undefined)
        if (!id || !name) throw new Error(`第 ${rowNumber} 行缺少资产编号或资产名称`)
        if (seenIds.has(id)) throw new Error(`第 ${rowNumber} 行资产编号重复：${id}`)
        seenIds.add(id)
        const existing = ws.assets.find((asset) => asset.id === id)
        const category = field('资产类别', existing?.category) || '办公设备'
        const status = field('资产状态', existing?.status) || '在用'
        const condition = field('资产状况', existing?.condition)
        if (!batchStatuses.includes(status as AssetStatus))
          throw new Error(`第 ${rowNumber} 行资产状态无效：${status}`)
        if (condition && !['良好', '维修中', '已报废', '报废'].includes(condition))
          throw new Error(`第 ${rowNumber} 行资产状况无效：${condition}`)
        const priceLabel = hasSpreadsheetCell(row, '采购金额')
          ? '采购金额'
          : '采购金额（元）'
        const price = spreadsheetNumber(row, priceLabel, existing?.price ?? 0, rowNumber)
        if (price < 0) throw new Error(`第 ${rowNumber} 行采购金额不能为负数`)
        const borrower = field('借用人', existing?.borrower)
        const lendableText = field('可借用', existing?.lendable)
        const lendable =
          lendableText === '不可借用'
            ? '不可借用'
            : lendableText === '可借用'
              ? '可借用'
              : existing?.lendable
        const assetClass: Asset['assetClass'] = category.includes('网络')
          ? 'network'
          : category.includes('服务器')
            ? 'server'
            : category.includes('办公家具')
              ? 'general'
              : 'hardware'
        const brand = field('品牌', existing?.brand)
        const model = field('型号', existing?.model)
        const brandModel = hasSpreadsheetCell(row, '品牌型号')
          ? field('品牌型号', existing?.brandModel)
          : hasSpreadsheetCell(row, '品牌') || hasSpreadsheetCell(row, '型号')
            ? [brand, model].filter(Boolean).join(' ')
            : existing?.brandModel
        return {
          ...existing,
          id,
          name,
          category,
          assetClass,
          brand,
          model,
          brandModel: brandModel || undefined,
          deviceType: field('设备类型', existing?.deviceType),
          serialNumber: field('序列号', existing?.serialNumber, ['序列号 SN']),
          hostname: field('主机名', existing?.hostname),
          managementIp: field('管理IP', existing?.managementIp, ['管理 IP']),
          macAddress: field('MAC地址', existing?.macAddress, ['MAC 地址']),
          owner: field('使用人', existing?.owner, ['当前使用人']),
          department: field('使用部门', existing?.department),
          location: field('存放位置', existing?.location),
          supplier: field('供应商', existing?.supplier),
          purchaseDate:
            field('采购日期', existing?.purchaseDate) || new Date().toISOString().slice(0, 10),
          price,
          status: status as AssetStatus,
          condition: (condition === '报废'
            ? '已报废'
            : condition || existing?.condition || '良好') as Asset['condition'],
          borrower: borrower || undefined,
          loanDate: field('领用日期', existing?.loanDate) || undefined,
          dueDate: field('预计归还', existing?.dueDate) || undefined,
          returned: borrower ? false : true,
          lendable: lendable as Asset['lendable'],
          notes: field('备注', existing?.notes) || undefined,
          warrantyExpiry: field('保修到期日', existing?.warrantyExpiry) || undefined,
          assetLocation:
            field('资产位置', existing?.assetLocation, ['资产位置（安装位置）']) || undefined,
          networkRole: field('设备类型', existing?.networkRole),
          cpu: field('CPU', existing?.cpu, ['CPU 配置']),
          memory: field('内存', existing?.memory, ['内存配置']),
          storage: field('存储', existing?.storage, ['存储配置']),
          graphicsCard: field('显卡配置', existing?.graphicsCard),
          operatingSystem: field('操作系统', existing?.operatingSystem),
          vlan: field('VLAN', existing?.vlan),
          ports: field('端口数', existing?.ports),
          bandwidth: field('带宽', existing?.bandwidth),
          rackLocation: field('机柜位置', existing?.rackLocation, ['机柜编号']),
        } satisfies Asset
      })
      const importedRows = parsed.records
      const updates = importedRows.filter((item) =>
        ws.assets.some((asset) => asset.id === item.id),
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
          operation: ws.assets.some((asset) => asset.id === item.id) ? '更新' : '新增',
        })),
      }
      if (parsed.issues.length) {
        void message.warning(`有 ${parsed.issues.length} 行未通过校验，可下载错误明细`)
      } else if (importedRows.length === 0) {
        void message.warning('文件中没有可导入的硬件资产')
      }
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '解析硬件资产文件失败')
    } finally {
      importing.value = false
    }
  })()
  return false
}

async function confirmHardwareImport() {
  const preview = importPreview.value
  if (!preview || preview.records.length === 0) return
  importing.value = true
  try {
    const result = await dataImportApi.apply({ assets: preview.records })
    const importedById = new Map(preview.records.map((item) => [item.id, item]))
    const existingIds = new Set(ws.assets.map((item) => item.id))
    ws.assets = [
      ...preview.records.filter((item) => !existingIds.has(item.id)),
      ...ws.assets.map((item) => importedById.get(item.id) ?? item),
    ]
    const counts = result.counts.assets ?? {
      created: preview.created,
      updated: preview.updated,
    }
    importPreview.value = null
    void message.success(
      `硬件资产导入完成：新增 ${counts.created} 条，更新 ${counts.updated} 条`,
    )
  } catch (error) {
    void message.error(
      `硬件资产导入失败，数据未写入：${
        error instanceof Error ? error.message : '服务器拒绝了导入数据'
      }`,
    )
  } finally {
    importing.value = false
  }
}

function downloadHardwareImportIssues() {
  const issues = importPreview.value?.issues ?? []
  downloadCsv(
    '硬件资产导入错误',
    ['行号', '错误原因'],
    issues.map((issue) => [issue.row, issue.message]),
  )
}

function cancelHardwareImport() {
  importPreview.value = null
}

function openBatchModal() {
  batchDraft.status = ''
  batchDraft.department = ''
  batchDraft.owner = ''
  batchDraft.location = ''
  batchModalOpen.value = true
}

async function submitBatch() {
  const patch: Partial<Pick<(typeof ws.assets)[number], 'status' | 'department' | 'owner' | 'location'>> = {}
  if (batchDraft.status) patch.status = batchDraft.status
  for (const field of ['department', 'owner', 'location'] as const) {
    if (batchDraft[field].trim()) patch[field] = batchDraft[field].trim()
  }
  if (Object.keys(patch).length === 0) {
    void message.warning('请至少填写一个需要修改的字段')
    return
  }
  batchBusy.value = true
  try {
    const count = await ws.batchUpdateAssets([...selectedIds.value], patch)
    void message.success(`已更新 ${count} 项资产`)
    selectedIds.value = []
    batchModalOpen.value = false
  } catch (error) {
    void message.error(error instanceof Error ? error.message : '批量修改失败')
  } finally {
    batchBusy.value = false
  }
}
</script>

<template>
  <div class="content-heading">
    <div>
      <h1>{{ ws.activeSection === 'repairs' ? '维修记录' : '硬件资产' }}</h1>
      <p>
        {{
          ws.activeSection === 'repairs'
            ? '查看维修中资产并更新维修状态。'
            : '按办公设备 / 网络设备 / 服务器设备分类维护硬件资产全量字段。'
        }}
      </p>
    </div>
    <a-space>
      <a-upload
        accept=".csv,.xls,.xlsx"
        :show-upload-list="false"
        :before-upload="importHardware"
        :disabled="importing || Boolean(importPreview)"
      >
        <a-button :loading="importing">
          <template #icon><ImportOutlined /></template>导入数据
        </a-button>
      </a-upload>
      <a-button @click="ws.exportHardwareCsv">导出台账</a-button>
      <a-button v-if="selectedIds.length" @click="openBatchModal"
        >批量修改（{{ selectedIds.length }}）</a-button
      >
      <a-button type="primary" @click="ws.openCreateAsset"
        ><template #icon><PlusOutlined /></template>新增资产</a-button
      >
    </a-space>
  </div>
  <a-card :bordered="false">
    <a-tabs
      v-if="ws.activeSection === 'assets'"
      :active-key="ws.assetCategory"
      @change="ws.setAssetCategory"
    >
      <a-tab-pane key="all" :tab="`全部资产（${ws.assets.length}）`" />
      <a-tab-pane
        key="hardware"
        :tab="`办公设备（${ws.assets.filter((asset) => asset.assetClass !== 'network' && asset.assetClass !== 'server').length}）`"
      />
      <a-tab-pane
        key="network"
        :tab="`网络设备（${ws.assets.filter((asset) => asset.assetClass === 'network').length}）`"
      />
      <a-tab-pane
        key="server"
        :tab="`服务器设备（${ws.assets.filter((asset) => asset.assetClass === 'server').length}）`"
      />
    </a-tabs>
    <div class="table-toolbar">
      <a-input
        v-model:value="ws.assetSearch"
        allow-clear
        placeholder="搜索编号、名称、品牌型号、SN、供应商或位置"
        class="toolbar-search"
      />
      <a-select v-model:value="ws.statusFilter" class="toolbar-filter" aria-label="资产状态筛选">
        <a-select-option value="all">全部状态</a-select-option>
        <a-select-option v-for="status in statuses" :key="status" :value="status">{{
          status
        }}</a-select-option>
      </a-select>
      <a-select
        v-if="ws.supplierOptions.length"
        v-model:value="ws.supplierFilter"
        class="toolbar-filter"
        aria-label="供应商筛选"
      >
        <a-select-option value="all">全部供应商</a-select-option>
        <a-select-option v-for="supplier in ws.supplierOptions" :key="supplier" :value="supplier">{{
          supplier
        }}</a-select-option>
      </a-select>
      <a-popover v-model:open="ws.columnPickerOpen" trigger="click" placement="bottomRight">
        <template #content>
          <div class="column-picker">
            <a-checkbox-group
              :value="ws.visibleColumnsByClass[ws.assetColumnClass]"
              :options="ws.columnOptions"
              @change="ws.updateVisibleColumns"
            />
            <a-button type="link" size="small" @click="ws.resetVisibleColumns">恢复默认</a-button>
          </div>
        </template>
        <a-button aria-label="字段显示设置">
          <template #icon><SettingOutlined /></template>
          字段显示
        </a-button>
      </a-popover>
      <a-tag>{{ ws.filteredAssets.length }} 条记录</a-tag>
      <a-button
        v-if="ws.assetSearch || ws.statusFilter !== 'all' || ws.supplierFilter !== 'all'"
        type="link"
        @click="clearFilters"
      >
        清除筛选
      </a-button>
    </div>
    <a-table
      :columns="ws.moduleColumns"
      :data-source="ws.filteredAssets"
      :loading="ws.loading"
      :pagination="{
        defaultPageSize: 10,
        showSizeChanger: true,
        showTotal: (total: number) => `共 ${total} 条`,
      }"
      :scroll="{ x: Math.max(1200, ws.moduleColumns.length * 140) }"
      :row-selection="{ selectedRowKeys: selectedIds, onChange: onSelectionChange }"
      row-key="id"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'status'"
          ><a-tag :color="statusColor(record.status)">{{ record.status }}</a-tag></template
        >
        <template v-else-if="column.key === 'cpuScore'">
          <CpuScoreCell :asset="record" />
        </template>
        <template v-else-if="column.key === 'price'">{{ formatCurrency(record.price) }}</template>
        <template v-else-if="column.key === 'brandModel'">{{ brandModelOf(record) }}</template>
        <template v-else-if="column.key === 'warrantyExpiry'">
          <span>{{ record.warrantyExpiry || '—' }}</span>
          <div
            v-if="record.warrantyExpiry && record.warrantyExpiry < ws.today"
            class="cell-hint text-danger"
          >
            已过保
          </div>
        </template>
        <template v-else-if="column.key === 'actions'">
          <a-space class="row-actions">
            <a-button type="link" size="small" @click="ws.openEditAsset(record)">编辑</a-button>
            <a-button type="link" size="small" danger @click="ws.confirmDelete(record)"
              >删除</a-button
            >
          </a-space>
        </template>
        <template v-else>{{ record[column.dataIndex] || '—' }}</template>
      </template>
      <template #emptyText><a-empty description="暂无资产记录" /></template>
    </a-table>
  </a-card>

  <a-modal
    v-model:open="batchModalOpen"
    title="批量修改资产"
    :confirm-loading="batchBusy"
    ok-text="确认修改"
    cancel-text="取消"
    @ok="submitBatch"
  >
    <a-alert
      type="info"
      show-icon
      :message="`将对已选的 ${selectedIds.length} 项资产应用以下字段，留空的字段保持不变。`"
      style="margin-bottom: 16px"
    />
    <a-form layout="vertical">
      <a-form-item label="资产状态">
        <a-select v-model:value="batchDraft.status" allow-clear placeholder="不修改">
          <a-select-option v-for="status in batchStatuses" :key="status" :value="status">{{
            status
          }}</a-select-option>
        </a-select>
      </a-form-item>
      <a-form-item label="使用部门">
        <a-input v-model:value="batchDraft.department" placeholder="不修改" />
      </a-form-item>
      <a-form-item label="使用人">
        <a-input v-model:value="batchDraft.owner" placeholder="不修改" />
      </a-form-item>
      <a-form-item label="存放位置">
        <a-input v-model:value="batchDraft.location" placeholder="不修改" />
      </a-form-item>
    </a-form>
  </a-modal>
  <ImportPreviewModal
    :open="Boolean(importPreview)"
    title="确认导入硬件资产"
    :file-name="importPreview?.fileName ?? ''"
    :created="importPreview?.created ?? 0"
    :updated="importPreview?.updated ?? 0"
    :preview-rows="importPreview?.previewRows ?? []"
    :issues="importPreview?.issues ?? []"
    :loading="importing"
    @cancel="cancelHardwareImport"
    @confirm="confirmHardwareImport"
    @download-issues="downloadHardwareImportIssues"
  />
</template>
