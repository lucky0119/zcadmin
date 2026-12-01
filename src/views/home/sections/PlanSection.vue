<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import AssetNumberingMindMap from '../components/AssetNumberingMindMap.vue'

const BASE_TITLE = '毅弘资产云 · 资产管理'
const PAGE_TITLE = '编号规则 · 毅弘资产云'

onMounted(() => {
  document.title = PAGE_TITLE
})
onBeforeUnmount(() => {
  document.title = BASE_TITLE
})
</script>

<template>
  <div class="content-heading">
    <div>
      <h1>编号规则</h1>
      <p>资产编号规则：中文简写版与英语简写版对照思维导图（横向）。</p>
    </div>
  </div>

  <a-card :bordered="false" class="plan-mindmap-card">
    <AssetNumberingMindMap />
  </a-card>
</template>
