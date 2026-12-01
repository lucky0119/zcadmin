<script setup lang="ts">
import { ref } from 'vue'
import MindMapTree from './MindMapTree.vue'
import { cnTree, enTree } from './mindMapData'

const activeTab = ref<'cn' | 'en'>('cn')
const trees = { cn: cnTree, en: enTree } as const
</script>

<template>
  <div class="mindmap-panel">
    <div class="mindmap-toolbar">
      <div class="mindmap-tabs">
        <button
          type="button"
          class="mindmap-tab"
          :class="{ active: activeTab === 'cn' }"
          @click="activeTab = 'cn'"
        >
          中文简写版
        </button>
        <button
          type="button"
          class="mindmap-tab"
          :class="{ active: activeTab === 'en' }"
          @click="activeTab = 'en'"
        >
          英语简写版
        </button>
      </div>
      <p class="mindmap-hint">大类字母 → 中类字母 → 数字子类 → 设备码 → 设备标识 → 采购年月</p>
    </div>

    <div class="mindmap-canvas">
      <MindMapTree :nodes="trees[activeTab]" />
    </div>

    <div class="mindmap-legend">
      <span><i class="legend-dot legend-purple" />编码结构</span>
      <span><i class="legend-dot legend-blue" />硬件资产</span>
      <span><i class="legend-dot legend-teal" />软件资产</span>
      <span><i class="legend-dot legend-amber" />设备 / 标识段</span>
    </div>

    <p class="mindmap-example">
      示例：<code>{{ activeTab === 'cn' ? 'YB001A32403' : 'HO001A32403' }}</code>
      = {{ activeTab === 'cn' ? '硬件 / 办公 / 电脑设备 / 台式电脑 / MAC 尾号 A3 / 2024 年 3 月采购' : 'Hardware / Office / Computer / Desktop / MAC A3 / 2024-03' }}
    </p>
  </div>
</template>

<style scoped>
.mindmap-panel {
  padding: 8px 0 4px;
}

.mindmap-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 18px;
}

.mindmap-tabs {
  display: inline-flex;
  padding: 3px;
  border-radius: 8px;
  background: #f2f1f9;
}

.mindmap-tab {
  border: 0;
  background: transparent;
  color: #6b6e80;
  font-size: 13px;
  font-weight: 500;
  padding: 6px 16px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.18s, color 0.18s;
}

.mindmap-tab:hover {
  color: #6858d6;
}

.mindmap-tab.active {
  background: #6858d6;
  color: #fff;
  box-shadow: 0 1px 3px rgba(104, 88, 214, 0.3);
}

.mindmap-hint {
  margin: 0;
  font-size: 12px;
  color: #8b8ea0;
}

.mindmap-canvas {
  overflow-x: auto;
  padding: 6px 8px 20px;
}

.mindmap-canvas > :deep(.mind-tree) {
  min-width: 780px;
}

.mindmap-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  justify-content: center;
  font-size: 12px;
  color: #6b6e80;
  padding-top: 14px;
  border-top: 1px solid #eef0f5;
}

.mindmap-legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.legend-dot {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  display: inline-block;
}

.legend-purple { background: #8b7ce8; }
.legend-blue { background: #5a91d0; }
.legend-teal { background: #35a98a; }
.legend-amber { background: #d99b3f; }

.mindmap-example {
  margin: 16px 0 0;
  text-align: center;
  font-size: 12px;
  color: #6b6e80;
}

.mindmap-example code {
  padding: 2px 8px;
  border-radius: 4px;
  background: #f0eefc;
  color: #5344b0;
  font-size: 12px;
}
</style>
