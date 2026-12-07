<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import QRCode from 'qrcode'
import { message } from 'ant-design-vue'
import { useWorkspace } from '../useWorkspace'
import type { Asset } from '../../../services/assetApi'

const ws = useWorkspace()
const keyword = ref('')
const selectedIds = ref<string[]>([])
const qrCache = new Map<string, string>()
const qrPending = new Map<string, Promise<string>>()
const qrVersion = ref(0)
const printing = ref(false)

function qrContent(asset: Asset) {
  return `资产编号：${asset.id}\n资产名称：${asset.name}\n使用部门：${asset.department || '—'}`
}

function getQrCode(asset: Asset) {
  const content = qrContent(asset)
  const cached = qrCache.get(content)
  if (cached) return Promise.resolve(cached)
  const pending = qrPending.get(content)
  if (pending) return pending

  const generated = QRCode.toDataURL(content, {
    width: 220,
    margin: 1,
    color: { dark: '#242338', light: '#ffffff' },
  })
    .then((dataUrl) => {
      qrCache.set(content, dataUrl)
      return dataUrl
    })
    .finally(() => {
      qrPending.delete(content)
    })
  qrPending.set(content, generated)
  return generated
}

function onSelectionChange(keys: Array<string | number>) {
  selectedIds.value = keys.map(String)
}

const searchableAssets = computed(() => {
  const text = keyword.value.trim().toLowerCase()
  if (!text) return ws.assets
  return ws.assets.filter((asset) =>
    [asset.id, asset.name, asset.brandModel, asset.owner, asset.department, asset.location]
      .join(' ')
      .toLowerCase()
      .includes(text),
  )
})

const selectedAssets = computed(() =>
  selectedIds.value
    .map((id) => ws.assets.find((asset) => asset.id === id))
    .filter((asset): asset is Asset => Boolean(asset)),
)

const labelItems = computed(() =>
  selectedAssets.value.map((asset) => ({
    ...asset,
    qr: qrCache.get(qrContent(asset)) ?? '',
    version: qrVersion.value,
  })),
)

const rowSelection = computed(() => ({
  selectedRowKeys: selectedIds.value,
  onChange: onSelectionChange,
}))

const columns = [
  { title: '资产编号', dataIndex: 'id', key: 'id', width: 150 },
  { title: '资产名称', dataIndex: 'name', key: 'name' },
  { title: '品牌型号', dataIndex: 'brandModel', key: 'brandModel' },
  { title: '使用部门', dataIndex: 'department', key: 'department' },
  { title: '状态', dataIndex: 'status', key: 'status', width: 100 },
]

watch(
  selectedAssets,
  (assets) => {
    void prepareQrs(assets).catch((error: unknown) => {
      void message.error(error instanceof Error ? `二维码生成失败：${error.message}` : '二维码生成失败')
    })
  },
  { immediate: true },
)

async function prepareQrs(assets: Asset[]) {
  await Promise.all(assets.map((asset) => getQrCode(asset)))
  qrVersion.value += 1
}

async function printLabels() {
  if (labelItems.value.length === 0) return
  printing.value = true
  try {
    await prepareQrs(selectedAssets.value)
    await nextTick()
    const images = Array.from(
      document.querySelectorAll<HTMLImageElement>('.label-print-sheet .label-qr'),
    )
    if (images.length !== selectedAssets.value.length) {
      throw new Error('二维码标签未全部准备完成，请稍后重试')
    }
    await Promise.all(images.map((image) => image.decode()))
    window.print()
  } catch (error) {
    void message.error(error instanceof Error ? `标签准备失败：${error.message}` : '标签准备失败，请重试')
  } finally {
    printing.value = false
  }
}
</script>

<template>
  <div class="content-heading">
    <div>
      <h1>标签打印</h1>
      <p>选择资产生成二维码标签，适合贴标盘点；支持 A4 纸批量打印。</p>
    </div>
    <a-space>
      <a-tag color="blue">已选 {{ selectedIds.length }} 项</a-tag>
      <a-button
        type="primary"
        :loading="printing"
        :disabled="selectedIds.length === 0"
        @click="printLabels"
      >
        打印标签
      </a-button>
    </a-space>
  </div>

  <a-row :gutter="[16, 16]">
    <a-col :xs="24" :lg="12">
      <a-card title="选择资产" :bordered="false">
        <a-input v-model:value="keyword" allow-clear placeholder="搜索编号、名称、型号或使用人" style="margin-bottom: 12px" />
        <a-table
          :columns="columns"
          :data-source="searchableAssets"
          :row-selection="rowSelection"
          :pagination="{ defaultPageSize: 10, showSizeChanger: true }"
          :scroll="{ x: 620, y: 460 }"
          row-key="id"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'status'">
              <a-tag>{{ record.status }}</a-tag>
            </template>
          </template>
          <template #emptyText><a-empty description="没有符合条件的资产" /></template>
        </a-table>
      </a-card>
    </a-col>

    <a-col :xs="24" :lg="12">
      <a-card title="标签预览" :bordered="false">
        <div class="label-sheet">
          <div v-for="item in labelItems" :key="`${item.id}-${item.version}`" class="label-card">
            <img v-if="item.qr" class="label-qr" :src="item.qr" :alt="`${item.id} 二维码`" />
            <div v-else class="label-qr label-placeholder">生成中</div>
            <div class="label-info">
              <strong :title="item.name">{{ item.name }}</strong>
              <span class="label-id">{{ item.id }}</span>
              <small>{{ item.brandModel || '—' }}</small>
              <small>{{ item.department || item.owner || '—' }}</small>
            </div>
          </div>
          <a-empty v-if="labelItems.length === 0" description="请在左侧勾选需要打印的资产" />
        </div>
      </a-card>
    </a-col>
  </a-row>

  <Teleport to="body">
    <div v-if="printing" class="label-print-sheet">
      <div v-for="item in labelItems" :key="`${item.id}-${item.version}`" class="label-card">
        <img v-if="item.qr" class="label-qr" :src="item.qr" :alt="`${item.id} 二维码`" />
        <div class="label-info">
          <strong :title="item.name">{{ item.name }}</strong>
          <span class="label-id">{{ item.id }}</span>
          <small>{{ item.brandModel || '—' }}</small>
          <small>{{ item.department || item.owner || '—' }}</small>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.label-print-sheet {
  display: none;
}
.label-sheet {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
  max-height: 560px;
  overflow: auto;
}
.label-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px dashed #b7bac6;
  border-radius: 6px;
  background: #fff;
  color: #242338;
}
.label-qr {
  width: 66px;
  height: 66px;
  object-fit: contain;
  flex: none;
}
.label-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: #8a8da0;
  border: 1px solid #e3e4ea;
}
.label-info {
  min-width: 0;
  height: 66px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  overflow: hidden;
}
.label-info strong {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.label-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}
.label-info small {
  color: #616477;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
