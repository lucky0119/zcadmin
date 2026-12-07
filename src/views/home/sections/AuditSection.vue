<script setup lang="ts">
import { computed, h, ref } from 'vue'
import { ReloadOutlined } from '@ant-design/icons-vue'
import { useWorkspace } from '../useWorkspace'

const ws = useWorkspace()
const keyword = ref('')
const actionFilter = ref('all')

const actionOptions = computed(() => {
  const values = new Set(ws.auditLogs.map((item) => item.action))
  return [...values].sort()
})

const filteredLogs = computed(() => {
  const text = keyword.value.trim().toLowerCase()
  return ws.auditLogs.filter((item) => {
    if (actionFilter.value !== 'all' && item.action !== actionFilter.value) return false
    if (!text) return true
    return [item.action, item.operator, item.targetName, item.detail, item.targetType]
      .join(' ')
      .toLowerCase()
      .includes(text)
  })
})

const columns = [
  { title: '操作时间', dataIndex: 'eventAt', key: 'eventAt', width: 180 },
  { title: '操作人', dataIndex: 'operator', key: 'operator', width: 130 },
  { title: '角色', dataIndex: 'operatorRole', key: 'operatorRole', width: 110 },
  { title: '操作', dataIndex: 'action', key: 'action', width: 150 },
  { title: '对象', dataIndex: 'targetName', key: 'targetName' },
  { title: '详情', dataIndex: 'detail', key: 'detail' },
]

function formatTime(value: string) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { hour12: false })
}

function roleLabel(role: string) {
  return role === 'admin' ? '系统管理员' : role === 'manager' ? '资产管理员' : '普通用户'
}
</script>

<template>
  <div class="content-heading">
    <div>
      <h1>操作审计</h1>
      <p>记录资产、软件、虚拟资源、领用审批与系统设置的变更历史；一年以上的记录已归档，可继续查询。</p>
    </div>
    <a-button :icon="h(ReloadOutlined)" @click="ws.loadAuditLogs">刷新</a-button>
  </div>

  <a-card :bordered="false">
    <div class="audit-filters">
      <a-input v-model:value="keyword" allow-clear placeholder="搜索操作人、对象或详情" style="width: 260px" />
      <a-select v-model:value="actionFilter" style="width: 180px" placeholder="操作类型">
        <a-select-option value="all">全部操作</a-select-option>
        <a-select-option v-for="item in actionOptions" :key="item" :value="item">{{ item }}</a-select-option>
      </a-select>
      <span class="audit-count">共 {{ filteredLogs.length }} 条记录</span>
    </div>

    <a-table
      :columns="columns"
      :data-source="filteredLogs"
      :pagination="{ defaultPageSize: 15, showSizeChanger: true }"
      row-key="id"
      size="middle"
      :scroll="{ x: 980 }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'eventAt'">{{ formatTime(record.eventAt) }}</template>
        <template v-else-if="column.key === 'operatorRole'">
          <a-tag>{{ roleLabel(record.operatorRole) }}</a-tag>
        </template>
        <template v-else-if="column.key === 'action'">
          <a-tag color="blue">{{ record.action }}</a-tag>
        </template>
        <template v-else-if="column.key === 'targetName'">
          <span class="audit-target">{{ record.targetName || '—' }}</span>
          <span class="audit-type">{{ record.targetType }}</span>
        </template>
        <template v-else-if="column.key === 'detail'">
          <span class="audit-detail">{{ record.detail || '—' }}</span>
        </template>
      </template>
      <template #emptyText><a-empty description="暂无操作记录" /></template>
    </a-table>
  </a-card>
</template>

<style scoped>
.audit-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}
.audit-count {
  color: var(--color-text-secondary, #6b6f80);
  font-size: 13px;
}
.audit-target {
  display: block;
}
.audit-type {
  display: block;
  color: var(--color-text-tertiary, #9296a6);
  font-size: 12px;
}
.audit-detail {
  color: var(--color-text-secondary, #6b6f80);
  word-break: break-all;
}
</style>
