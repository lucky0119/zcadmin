<script setup lang="ts">
import type { SpreadsheetIssue } from '../services/spreadsheetImport'

export interface ImportPreviewRow {
  key: string
  id: string
  name: string
  operation: '新增' | '更新'
}

defineProps<{
  open: boolean
  title: string
  fileName: string
  created: number
  updated: number
  previewRows: ImportPreviewRow[]
  issues: SpreadsheetIssue[]
  loading: boolean
}>()

defineEmits<{
  cancel: []
  confirm: []
  downloadIssues: []
}>()

const columns = [
  { title: '编号', dataIndex: 'id', key: 'id', width: 180 },
  { title: '名称', dataIndex: 'name', key: 'name' },
  { title: '导入方式', dataIndex: 'operation', key: 'operation', width: 90 },
]
</script>

<template>
  <a-modal
    :open="open"
    :title="title"
    width="720px"
    :confirm-loading="loading"
    :ok-button-props="{ disabled: created + updated === 0 }"
    ok-text="导入有效行"
    cancel-text="取消"
    @cancel="$emit('cancel')"
    @ok="$emit('confirm')"
  >
    <p class="import-file-name">文件：{{ fileName }}</p>
    <a-alert
      type="info"
      show-icon
      :message="`将新增 ${created} 条、按编号更新 ${updated} 条；其他记录不变。`"
      style="margin-bottom: 12px"
    />
    <a-table
      :columns="columns"
      :data-source="previewRows"
      :pagination="false"
      :scroll="{ y: 220 }"
      row-key="key"
      size="small"
    />
    <a-alert
      v-if="issues.length"
      type="warning"
      show-icon
      style="margin-top: 12px"
      :message="`${issues.length} 行未通过校验；确认后只导入有效行。`"
    >
      <template #description>
        <div class="import-issue-list">
          <div v-for="issue in issues.slice(0, 5)" :key="`${issue.row}-${issue.message}`">
            第 {{ issue.row }} 行：{{ issue.message }}
          </div>
          <a-button type="link" size="small" @click="$emit('downloadIssues')">
            下载全部错误明细
          </a-button>
        </div>
      </template>
    </a-alert>
    <p v-else class="import-file-name">预览最多显示前 5 条，导入采用单次事务提交。</p>
  </a-modal>
</template>

<style scoped>
.import-file-name {
  margin-bottom: 10px;
  color: #777b8d;
  font-size: 12px;
}

.import-issue-list {
  display: grid;
  gap: 4px;
}
</style>
