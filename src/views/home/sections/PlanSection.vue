<script setup lang="ts">
import AssetNumberingMindMap from '../components/AssetNumberingMindMap.vue'
</script>

<template>
  <div class="content-heading">
    <div>
      <h1>资产管理方案</h1>
      <p>资产编号规则：中文简写版与英语简写版对照思维导图。</p>
    </div>
  </div>

  <a-card :bordered="false" class="plan-mindmap-card">
    <AssetNumberingMindMap />
  </a-card>
</template>
