<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ColumnWidthOutlined } from '@ant-design/icons-vue'
import type { TableColumnsType } from 'ant-design-vue'
import {
  conditionDotClass,
  formatDateTime,
  logColumns,
  requestColumns,
  requestStatusColor,
  userLoanColumns,
  userRequestColumns,
  withCellHierarchy,
} from '../helpers'
import type { Asset } from '../../../services/assetApi'
import { isAssetLendable, normalizeStatus } from '../../../services/assetDashboard'
import { isComputerDevice } from '../../../services/cpuDisplay'
import CpuScoreCell from '../components/CpuScoreCell.vue'
import { useWorkspace } from '../useWorkspace'

const ws = useWorkspace()

/** 飞书提交的申请 requestedBy 是内部标识 feishu:ou_xxx，直接展示对管理员没有意义 */
function requestedByLabel(record: { requestedBy?: string; borrower?: string; source?: string }) {
  if (record.source === 'feishu' || record.requestedBy?.startsWith('feishu:')) {
    return record.borrower || '飞书用户'
  }
  return record.requestedBy || '—'
}

/** 领用台账可选列：设备型号默认显示，其余按需勾选 */
const loanOptionalColumns = [
  { key: 'brandModel', label: '设备型号', width: 170 },
  { key: 'category', label: '资产类别', width: 105 },
  { key: 'department', label: '使用部门', width: 105 },
  { key: 'location', label: '存放位置', width: 150 },
  { key: 'notes', label: '备注', width: 150 },
] as const

const LOAN_EXTRA_STORAGE_KEY = 'zcadmin-loan-extra-columns'

function readStoredLoanExtras(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LOAN_EXTRA_STORAGE_KEY) ?? 'null')
    if (!Array.isArray(parsed)) return ['brandModel']
    const valid = parsed.filter(
      (item): item is string =>
        typeof item === 'string' && loanOptionalColumns.some((column) => column.key === item),
    )
    return valid.length ? valid : ['brandModel']
  } catch {
    return ['brandModel']
  }
}

const loanExtraColumns = ref<string[]>(readStoredLoanExtras())

watch(loanExtraColumns, (value) => {
  try {
    localStorage.setItem(LOAN_EXTRA_STORAGE_KEY, JSON.stringify(value))
  } catch {
    /* localStorage 不可用时忽略 */
  }
})

const visibleLoanColumns = computed<TableColumnsType<Asset>>(() =>
  withCellHierarchy([
    { title: '资产编号', dataIndex: 'id', key: 'id', width: 145 },
    { title: '资产名称', dataIndex: 'name', key: 'name', width: 170 },
    { title: '序列号', dataIndex: 'serialNumber', key: 'serialNumber', width: 160 },
    ...loanOptionalColumns
      .filter((column) => loanExtraColumns.value.includes(column.key))
      .map((column) => ({
        title: column.label,
        dataIndex: column.key,
        key: column.key,
        width: column.width,
      })),
    { title: 'CPU 性能', key: 'cpuScore', width: 126 },
    { title: '借用人', dataIndex: 'borrower', key: 'borrower', width: 110 },
    { title: '领用日期', dataIndex: 'loanDate', key: 'loanDate', width: 115 },
    { title: '预计归还', dataIndex: 'dueDate', key: 'dueDate', width: 115 },
    { title: '资产状况', dataIndex: 'condition', key: 'condition', width: 110 },
    { title: '状态', key: 'loanStatus', width: 100 },
    { title: '操作', key: 'actions', fixed: 'right', width: 120 },
  ]),
)
</script>

<template>
  <div class="content-heading">
    <div>
      <h1>领用归还</h1>
      <p>
        {{
          ws.canManage
            ? '管理资产借用状态、审批领用申请，并按操作记录查询历史日志。'
            : '选择可领用资产提交领用申请，管理员审批通过后即可领用。'
        }}
      </p>
    </div>
    <a-button v-if="ws.canManage" @click="ws.exportLoanLogsCsv">导出日志</a-button>
  </div>
  <a-card :bordered="false" class="card-gap">
    <a-tabs v-if="ws.canManage" v-model:active-key="ws.loanTab">
      <a-tab-pane key="records" tab="资产借用台账">
        <div class="table-toolbar">
          <a-input
            v-model:value="ws.loanSearch"
            allow-clear
            placeholder="搜索资产、编号、序列号或借用人"
            class="toolbar-search"
          />
          <a-select v-model:value="ws.loanFilter" class="toolbar-filter" aria-label="借用状态筛选">
            <a-select-option value="all">全部状态</a-select-option>
            <a-select-option value="available">可领用</a-select-option>
            <a-select-option value="on-loan">领用中</a-select-option>
            <a-select-option value="overdue">已逾期</a-select-option>
            <a-select-option value="repair">维修中</a-select-option>
          </a-select>
          <a-popover trigger="click" placement="bottomRight">
            <a-button
              ><template #icon><ColumnWidthOutlined /></template>显示字段</a-button
            >
            <template #content>
              <div class="loan-column-picker">
                <a-checkbox-group v-model:value="loanExtraColumns" class="loan-column-options">
                  <a-checkbox
                    v-for="column in loanOptionalColumns"
                    :key="column.key"
                    :value="column.key"
                    >{{ column.label }}</a-checkbox
                  >
                </a-checkbox-group>
                <a-divider style="margin: 8px 0" />
                <a-button size="small" block @click="loanExtraColumns = ['brandModel']"
                  >恢复默认（仅设备型号）</a-button
                >
              </div>
            </template>
          </a-popover>
        </div>
        <a-table
          :columns="visibleLoanColumns"
          :data-source="ws.filteredLoanAssets"
          :loading="ws.loading"
          :pagination="{ defaultPageSize: 10, showTotal: (total: number) => `共 ${total} 条` }"
          :scroll="{ x: 1340 }"
          row-key="id"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'serialNumber'">
              <span :class="{ 'cell-muted': !record.serialNumber }">{{
                record.serialNumber || '—'
              }}</span>
            </template>
            <template v-else-if="column.key === 'condition'">
              <span class="status-dot-text" :class="conditionDotClass(record.condition)">{{
                record.condition || '良好'
              }}</span>
            </template>
            <template v-else-if="column.key === 'cpuScore'">
              <CpuScoreCell v-if="isComputerDevice(record)" :asset="record" />
              <span v-else class="cell-muted">—</span>
            </template>
            <template v-else-if="column.key === 'loanStatus'">
              <span v-if="record.borrower && !record.returned" class="status-pill" :class="ws.isOverdue(record) ? 'overdue' : 'on-loan'">
                <i class="glyph" />{{ ws.isOverdue(record) ? '已逾期' : '领用中' }}
              </span>
              <span v-else-if="normalizeStatus(record.status) === '维修中'" class="status-pill repair">
                <i class="glyph" />维修中
              </span>
              <span v-else class="status-pill available"><i class="glyph" />可领用</span>
            </template>
            <template v-else-if="column.key === 'actions'">
              <a-space class="row-actions">
                <a-button
                  v-if="record.borrower && !record.returned"
                  type="link"
                  size="small"
                  @click="ws.confirmReturn(record)"
                  >归还</a-button
                >
                <a-button
                  v-else
                  type="link"
                  size="small"
                  :disabled="!isAssetLendable(record)"
                  :title="isAssetLendable(record) ? '' : '该资产暂不可领用'"
                  @click="ws.openCheckout(record)"
                  >领用</a-button
                >
                <a-button type="link" size="small" @click="ws.openEditAsset(record)">编辑</a-button>
              </a-space>
            </template>
          </template>
          <template #emptyText><a-empty description="没有符合条件的资产" /></template>
        </a-table>
      </a-tab-pane>
      <a-tab-pane key="approve" :tab="`领用审批（${ws.pendingRequestCount}）`">
        <a-table
          :columns="requestColumns"
          :data-source="ws.loanRequests"
          :loading="ws.loading"
          :pagination="{ defaultPageSize: 10, showTotal: (total: number) => `共 ${total} 条申请` }"
          :scroll="{ x: 1620 }"
          row-key="id"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'serialNumber'">
              <span :class="record.serialNumber ? 'cell-code' : 'cell-muted'">{{
                record.serialNumber || '—'
              }}</span>
            </template>
            <template v-else-if="column.key === 'brandModel'">
              <span :class="record.brandModel ? '' : 'cell-muted'">{{
                record.brandModel || '—'
              }}</span>
            </template>
            <template v-else-if="column.key === 'cpuScore'">
              <CpuScoreCell v-if="record.cpu" :cpu="record.cpu" />
              <span v-else class="cell-muted">—</span>
            </template>
            <template v-else-if="column.key === 'requestedAt'">{{
              formatDateTime(record.requestedAt)
            }}</template>
            <template v-else-if="column.key === 'source'">
              <a-tag :color="record.source === 'feishu' ? 'blue' : 'default'">
                {{ record.source === 'feishu' ? '飞书' : '页面' }}
              </a-tag>
            </template>
            <template v-else-if="column.key === 'requestedBy'">
              {{ requestedByLabel(record) }}
            </template>
            <template v-else-if="column.key === 'status'"
              ><a-tag :color="requestStatusColor(record.status)">{{
                record.status
              }}</a-tag></template
            >
            <template v-else-if="column.key === 'actions'">
              <a-space v-if="record.status === '待审批'">
                <a-button type="link" size="small" @click="ws.reviewLoanRequest(record, 'approve')"
                  >批准</a-button
                >
                <a-button
                  type="link"
                  danger
                  size="small"
                  @click="ws.reviewLoanRequest(record, 'reject')"
                  >拒绝</a-button
                >
              </a-space>
              <span v-else class="request-reviewed-at">{{
                record.reviewedAt ? formatDateTime(record.reviewedAt) : '—'
              }}</span>
            </template>
          </template>
          <template #emptyText><a-empty description="暂无领用申请" /></template>
        </a-table>
      </a-tab-pane>
      <a-tab-pane key="logs" tab="领用归还日志">
        <div class="table-toolbar">
          <a-input
            v-model:value="ws.logSearch"
            allow-clear
            placeholder="搜索资产、编号、借用人或操作人"
            class="toolbar-search"
          />
          <a-select
            v-model:value="ws.logActionFilter"
            class="toolbar-filter"
            aria-label="日志操作类型"
          >
            <a-select-option value="all">全部操作</a-select-option>
            <a-select-option value="领用">领用</a-select-option>
            <a-select-option value="归还">归还</a-select-option>
          </a-select>
        </div>
        <a-table
          :columns="logColumns"
          :data-source="ws.filteredLoanLogs"
          :pagination="{ defaultPageSize: 10, showTotal: (total: number) => `共 ${total} 条日志` }"
          :scroll="{ x: 900 }"
          row-key="id"
          size="middle"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'eventAt'">{{
              formatDateTime(record.eventAt)
            }}</template>
            <template v-else-if="column.key === 'action'"
              ><a-tag :color="record.action === '领用' ? 'blue' : 'green'">{{
                record.action
              }}</a-tag></template
            >
          </template>
          <template #emptyText><a-empty description="暂无操作日志" /></template>
        </a-table>
      </a-tab-pane>
    </a-tabs>
    <a-tabs v-else v-model:active-key="ws.loanTab">
      <a-tab-pane key="records" tab="可领用资产">
        <div class="table-toolbar">
          <a-input
            v-model:value="ws.loanSearch"
            allow-clear
            placeholder="搜索资产名称、编号或序列号"
            class="toolbar-search"
          />
        </div>
        <a-table
          :columns="userLoanColumns"
          :data-source="ws.userAssets"
          :loading="ws.loading"
          :pagination="{ defaultPageSize: 10, showTotal: (total: number) => `共 ${total} 项` }"
          :scroll="{ x: 1090 }"
          row-key="id"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'serialNumber'">
              <span :class="{ 'cell-muted': !record.serialNumber }">{{
                record.serialNumber || '—'
              }}</span>
            </template>
            <template v-else-if="column.key === 'loanStatus'">
              <span v-if="record.borrower && !record.returned" class="status-pill on-loan">
                <i class="glyph" />领用中
              </span>
              <span v-else-if="normalizeStatus(record.status) === '维修中'" class="status-pill repair">
                <i class="glyph" />维修中
              </span>
              <span v-else class="status-pill available"><i class="glyph" />可领用</span>
            </template>
            <template v-else-if="column.key === 'cpuScore'">
              <CpuScoreCell v-if="isComputerDevice(record)" :asset="record" />
              <span v-else class="cell-muted">—</span>
            </template>
            <template v-else-if="column.key === 'actions'">
              <a-button
                v-if="isAssetLendable(record)"
                type="link"
                size="small"
                @click="ws.openLoanRequest(record)"
                >申请领用</a-button
              >
              <span v-else class="cell-muted">—</span>
            </template>
          </template>
          <template #emptyText><a-empty description="没有符合条件的资产" /></template>
        </a-table>
      </a-tab-pane>
      <a-tab-pane
        key="requests"
        :tab="`我的申请（${ws.loanRequests.filter((item) => item.status === '待审批').length}）`"
      >
        <a-table
          :columns="userRequestColumns"
          :data-source="ws.loanRequests"
          :loading="ws.loading"
          :pagination="{ defaultPageSize: 10, showTotal: (total: number) => `共 ${total} 条申请` }"
          :scroll="{ x: 850 }"
          row-key="id"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'requestedAt'">{{
              formatDateTime(record.requestedAt)
            }}</template>
            <template v-else-if="column.key === 'status'"
              ><a-tag :color="requestStatusColor(record.status)">{{
                record.status
              }}</a-tag></template
            >
          </template>
          <template #emptyText
            ><a-empty description="暂无领用申请，可在「可领用资产」中提交"
          /></template>
        </a-table>
      </a-tab-pane>
    </a-tabs>
  </a-card>
</template>
