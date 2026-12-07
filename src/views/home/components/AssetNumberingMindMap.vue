<script setup lang="ts">
import { ref } from 'vue'
import HorizontalMindMap from './HorizontalMindMap.vue'
import { cnTree, enTree } from './mindMapData'

const activeTab = ref<'cn' | 'en'>('cn')
const trees = { cn: cnTree, en: enTree } as const
const mapRef = ref<InstanceType<typeof HorizontalMindMap> | null>(null)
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

      <p class="mindmap-hint">大类字母 → 中类字母 → 数字子类 → 设备码 → MAC 后两位 → 采购年月</p>

      <div class="mindmap-actions">
        <button type="button" class="mindmap-btn" title="放大" @click="mapRef?.zoomIn()">＋</button>
        <button type="button" class="mindmap-btn" title="缩小" @click="mapRef?.zoomOut()">－</button>
        <button type="button" class="mindmap-btn mindmap-btn-text" @click="mapRef?.actualSize()">100%</button>
        <button type="button" class="mindmap-btn mindmap-btn-text" @click="mapRef?.fitView()">适应窗口</button>
        <button type="button" class="mindmap-btn mindmap-btn-text" @click="mapRef?.expandAll()">全部展开</button>
        <button type="button" class="mindmap-btn mindmap-btn-text" @click="mapRef?.collapseAll()">收起</button>
      </div>
    </div>

    <div class="mindmap-canvas">
      <HorizontalMindMap ref="mapRef" :nodes="trees[activeTab]" />
    </div>

    <div class="mindmap-legend">
      <span><i class="legend-dot legend-purple" />编码结构</span>
      <span><i class="legend-dot legend-blue" />硬件资产</span>
      <span><i class="legend-dot legend-teal" />软件资产</span>
      <span><i class="legend-dot legend-amber" />设备 / 标识段</span>
      <span class="legend-tip">点击节点 ＋/− 展开收起 · 拖拽平移 · Ctrl+滚轮缩放</span>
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
  margin-bottom: 14px;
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

.mindmap-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.mindmap-btn {
  min-width: 28px;
  height: 28px;
  padding: 0 7px;
  border: 1px solid #e2e0ee;
  border-radius: 6px;
  background: #fff;
  color: #5b5e70;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: border-color 0.18s, color 0.18s, background 0.18s;
}

.mindmap-btn:hover {
  border-color: #b9aeea;
  color: #6858d6;
  background: #f8f6ff;
}

.mindmap-btn-text {
  padding: 0 9px;
}

.mindmap-canvas {
  width: 100%;
}

.mindmap-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  justify-content: center;
  align-items: center;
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

.legend-tip {
  color: #9a9daf;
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
