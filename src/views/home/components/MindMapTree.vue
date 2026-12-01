<script setup lang="ts">
import type { MindNodeData } from './mindMapData'

defineProps<{ nodes: MindNodeData[] }>()
</script>

<template>
  <ul class="mind-tree">
    <li v-for="(node, index) in nodes" :key="`${node.label}-${index}`">
      <div class="mind-node" :class="`mind-tone-${node.tone || 'gray'}`">
        <span class="mind-node-label">{{ node.label }}</span>
        <span v-if="node.detail" class="mind-node-detail">{{ node.detail }}</span>
      </div>
      <MindMapTree v-if="node.children?.length" :nodes="node.children" />
    </li>
  </ul>
</template>

<style scoped>
.mind-tree {
  display: flex;
  justify-content: center;
  align-items: flex-start;
  gap: 10px;
  margin: 0;
  padding: 22px 0 0;
  list-style: none;
  position: relative;
}

.mind-tree > li {
  display: flex;
  flex-direction: column;
  align-items: center;
  position: relative;
  padding: 22px 4px 0;
}

.mind-tree > li::before,
.mind-tree > li::after {
  content: '';
  position: absolute;
  top: 0;
  right: 50%;
  width: 50%;
  height: 22px;
  border-top: 1px solid #d6d2eb;
  box-sizing: border-box;
}

.mind-tree > li::after {
  right: auto;
  left: 50%;
  border-left: 1px solid #d6d2eb;
}

.mind-tree > li:only-child {
  padding-top: 0;
}

.mind-tree > li:only-child::before,
.mind-tree > li:only-child::after {
  display: none;
}

.mind-tree > li:first-child::before,
.mind-tree > li:last-child::after {
  border: 0 none;
}

.mind-tree > li:last-child::before {
  border-right: 1px solid #d6d2eb;
  border-radius: 0 8px 0 0;
}

.mind-tree > li:first-child::after {
  border-radius: 8px 0 0 0;
}

.mind-tree ul::before {
  content: '';
  position: absolute;
  top: 0;
  left: 50%;
  width: 0;
  height: 22px;
  border-left: 1px solid #d6d2eb;
}

.mind-node {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  min-width: 88px;
  max-width: 210px;
  padding: 9px 14px;
  border-radius: 8px;
  border: 1px solid transparent;
  text-align: center;
  box-shadow: 0 1px 3px rgba(40, 35, 90, 0.06);
}

.mind-node-label {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  white-space: normal;
}

.mind-node-detail {
  font-size: 11px;
  font-weight: 400;
  line-height: 1.45;
  opacity: 0.82;
}

.mind-tone-root {
  background: linear-gradient(135deg, #8b7ce8, #6858d6);
  color: #fff;
  border-color: #6858d6;
  min-width: 150px;
  padding: 12px 20px;
}

.mind-tone-root .mind-node-label {
  font-size: 15px;
}

.mind-tone-purple {
  background: #f0eefc;
  color: #5344b0;
  border-color: #d9d3f5;
}

.mind-tone-blue {
  background: #eaf2fb;
  color: #2b639f;
  border-color: #cddff3;
}

.mind-tone-teal {
  background: #e7f6f1;
  color: #1c7d64;
  border-color: #c9e9de;
}

.mind-tone-amber {
  background: #fdf3e2;
  color: #9a6414;
  border-color: #f2dfba;
}

.mind-tone-gray {
  background: #f6f7fb;
  color: #3a3d4d;
  border-color: #e4e6ee;
}
</style>
