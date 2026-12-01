<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { MindNodeData } from './mindMapData'

const props = defineProps<{ nodes: MindNodeData[] }>()

// 横向布局常量：左 → 右逐层展开，父节点垂直居中于其子节点
const NODE_W = 176
const NODE_H = 58
const GAP_X = 52
const GAP_Y = 12
const PAD_X = 24
const PAD_Y = 24
const MIN_SCALE = 0.35
const MAX_SCALE = 2

interface PlacedNode {
  key: string
  parentKey?: string
  node: MindNodeData
  depth: number
  x: number
  y: number
  hasChildren: boolean
  expanded: boolean
}

interface LayoutResult {
  height: number
  firstY: number
  lastY: number
}

const viewport = ref<HTMLElement | null>(null)
const expanded = ref<Set<string>>(new Set())
const scale = ref(1)
const panX = ref(0)
const panY = ref(0)
const userZoomed = ref(false)

function defaultExpanded(nodes: MindNodeData[]): Set<string> {
  const set = new Set<string>()
  const walk = (list: MindNodeData[], parentKey: string, depth: number): void => {
    list.forEach((node, index) => {
      const key = parentKey ? `${parentKey}-${index}` : String(index)
      if (depth <= 1 && node.children?.length) set.add(key)
      if (node.children?.length) walk(node.children, key, depth + 1)
    })
  }
  walk(nodes, '', 0)
  return set
}

function allExpandedKeys(nodes: MindNodeData[]): Set<string> {
  const set = new Set<string>()
  const walk = (list: MindNodeData[], parentKey: string): void => {
    list.forEach((node, index) => {
      const key = parentKey ? `${parentKey}-${index}` : String(index)
      if (node.children?.length) {
        set.add(key)
        walk(node.children, key)
      }
    })
  }
  walk(nodes, '')
  return set
}

const layout = computed(() => {
  const placed: PlacedNode[] = []
  let maxDepth = 0

  const walk = (
    list: MindNodeData[],
    parentKey: string,
    depth: number,
    startY: number,
    parent?: PlacedNode,
  ): LayoutResult => {
    if (depth > maxDepth) maxDepth = depth
    let cursor = startY
    let firstY = startY
    let lastY = startY

    list.forEach((node, index) => {
      const key = parentKey ? `${parentKey}-${index}` : String(index)
      const hasChildren = !!node.children?.length
      const isExpanded = hasChildren && expanded.value.has(key)
      const self: PlacedNode = {
        key,
        parentKey: parent?.key,
        node,
        depth,
        x: PAD_X + depth * (NODE_W + GAP_X),
        y: cursor,
        hasChildren,
        expanded: isExpanded,
      }
      let height = NODE_H
      if (isExpanded) {
        const child = walk(node.children!, key, depth + 1, cursor, self)
        height = child.height
        self.y = (child.firstY + child.lastY) / 2
      }
      placed.push(self)
      lastY = self.y
      if (index === 0) firstY = self.y
      cursor += height + (index < list.length - 1 ? GAP_Y : 0)
    })

    return { height: cursor - startY, firstY, lastY }
  }

  const root = walk(props.nodes, '', 0, PAD_Y)
  const byKey = new Map(placed.map((p) => [p.key, p]))
  const connectors = placed
    .filter((p) => p.parentKey)
    .map((p) => {
      const parent = byKey.get(p.parentKey!)!
      const x1 = parent.x + NODE_W
      const y1 = parent.y + NODE_H / 2
      const x2 = p.x
      const y2 = p.y + NODE_H / 2
      const c = (x2 - x1) * 0.5
      return {
        key: `${parent.key}>${p.key}`,
        d: `M ${x1} ${y1} C ${x1 + c} ${y1}, ${x2 - c} ${y2}, ${x2} ${y2}`,
      }
    })

  return {
    placed,
    connectors,
    width: PAD_X * 2 + (maxDepth + 1) * NODE_W + maxDepth * GAP_X,
    height: root.height + PAD_Y * 2,
  }
})

const contentW = computed(() => layout.value.width)
const contentH = computed(() => layout.value.height)

const stageStyle = computed(() => ({
  width: `${contentW.value}px`,
  height: `${contentH.value}px`,
  transform: `translate(${panX.value}px, ${panY.value}px) scale(${scale.value})`,
  transformOrigin: '0 0',
}))

function nodeStyle(p: PlacedNode) {
  return {
    left: `${p.x}px`,
    top: `${p.y}px`,
    width: `${NODE_W}px`,
    height: `${NODE_H}px`,
  }
}

function toneClass(node: MindNodeData): string {
  return `hm-tone-${node.tone || 'gray'}`
}

function fullText(node: MindNodeData): string {
  return node.detail ? `${node.label}｜${node.detail}` : node.label
}

function toggle(p: PlacedNode): void {
  if (!p.hasChildren || moved) return
  const next = new Set(expanded.value)
  if (next.has(p.key)) next.delete(p.key)
  else next.add(p.key)
  expanded.value = next
  if (!userZoomed.value) nextTick(() => fitView())
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function fitView(): void {
  const el = viewport.value
  if (!el) return
  const vw = el.clientWidth
  const vh = el.clientHeight
  if (!vw || !vh || !contentW.value || !contentH.value) return
  const s = clamp(
    Math.min((vw - 16) / contentW.value, (vh - 16) / contentH.value),
    MIN_SCALE,
    1,
  )
  scale.value = s
  panX.value = Math.max(0, (vw - contentW.value * s) / 2)
  panY.value = Math.max(0, (vh - contentH.value * s) / 2)
  userZoomed.value = false
}

function zoomBy(factor: number): void {
  const el = viewport.value
  if (!el) return
  const next = clamp(scale.value * factor, MIN_SCALE, MAX_SCALE)
  if (next === scale.value) return
  const cx = el.clientWidth / 2
  const cy = el.clientHeight / 2
  const ratio = next / scale.value
  panX.value = cx - (cx - panX.value) * ratio
  panY.value = cy - (cy - panY.value) * ratio
  scale.value = next
  userZoomed.value = true
}

function actualSize(): void {
  scale.value = 1
  panX.value = 0
  panY.value = 0
  userZoomed.value = true
}

function expandAll(): void {
  expanded.value = allExpandedKeys(props.nodes)
  if (!userZoomed.value) nextTick(() => fitView())
}

function collapseAll(): void {
  // 收起到只剩根节点的一级分支
  expanded.value = new Set(props.nodes.length ? ['0'] : [])
  if (!userZoomed.value) nextTick(() => fitView())
}

function reset(): void {
  expanded.value = defaultExpanded(props.nodes)
  userZoomed.value = false
  nextTick(() => fitView())
}

defineExpose({ zoomIn: () => zoomBy(1.15), zoomOut: () => zoomBy(1 / 1.15), fitView, actualSize, expandAll, collapseAll, reset })

// ===== 拖拽平移 =====
let dragging = false
let moved = false
let startX = 0
let startY = 0
let originX = 0
let originY = 0

function onMouseDown(e: MouseEvent): void {
  if ((e.target as HTMLElement).closest('button')) return
  dragging = true
  moved = false
  startX = e.clientX
  startY = e.clientY
  originX = panX.value
  originY = panY.value
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', onMouseUp)
}

function onMouseMove(e: MouseEvent): void {
  if (!dragging) return
  const dx = e.clientX - startX
  const dy = e.clientY - startY
  if (Math.abs(dx) + Math.abs(dy) > 4) moved = true
  panX.value = originX + dx
  panY.value = originY + dy
  userZoomed.value = true
}

function onMouseUp(): void {
  dragging = false
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', onMouseUp)
  window.setTimeout(() => {
    moved = false
  }, 0)
}

function onWheel(e: WheelEvent): void {
  if (!e.ctrlKey) return
  e.preventDefault()
  zoomBy(e.deltaY > 0 ? 0.92 : 1.08)
}

let observer: ResizeObserver | null = null

watch(
  () => props.nodes,
  (nodes) => {
    expanded.value = defaultExpanded(nodes)
    userZoomed.value = false
    nextTick(() => fitView())
  },
)

onMounted(() => {
  expanded.value = defaultExpanded(props.nodes)
  nextTick(() => fitView())
  if (viewport.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => {
      if (!userZoomed.value) fitView()
    })
    observer.observe(viewport.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', onMouseUp)
})
</script>

<template>
  <div
    ref="viewport"
    class="hm-viewport"
    @mousedown="onMouseDown"
    @wheel="onWheel"
  >
    <div class="hm-stage" :style="stageStyle">
      <svg class="hm-links" :width="contentW" :height="contentH" aria-hidden="true">
        <path
          v-for="link in layout.connectors"
          :key="link.key"
          :d="link.d"
          fill="none"
          stroke="#d6d2eb"
          stroke-width="1.6"
          stroke-linecap="round"
        />
      </svg>
      <div
        v-for="p in layout.placed"
        :key="p.key"
        class="hm-node"
        :class="[toneClass(p.node), { 'hm-node-branch': p.hasChildren }]"
        :style="nodeStyle(p)"
        :title="fullText(p.node)"
        @click="toggle(p)"
      >
        <span class="hm-label">{{ p.node.label }}</span>
        <span v-if="p.node.detail" class="hm-detail">{{ p.node.detail }}</span>
        <span v-if="p.hasChildren" class="hm-toggle">{{ p.expanded ? '−' : '+' }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hm-viewport {
  position: relative;
  width: 100%;
  height: clamp(460px, calc(100vh - 300px), 700px);
  overflow: hidden;
  cursor: grab;
  background:
    radial-gradient(circle at 1px 1px, #e9e7f4 1px, transparent 0) 0 0 / 22px 22px,
    #fcfcff;
  border: 1px solid #eef0f5;
  border-radius: 10px;
  user-select: none;
}

.hm-viewport:active {
  cursor: grabbing;
}

.hm-stage {
  position: absolute;
  top: 0;
  left: 0;
}

.hm-links {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}

.hm-node {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  box-sizing: border-box;
  padding: 6px 20px;
  border-radius: 9px;
  border: 1px solid transparent;
  text-align: center;
  box-shadow: 0 1px 3px rgba(40, 35, 90, 0.08);
  cursor: pointer;
  transition: box-shadow 0.18s, transform 0.18s;
  overflow: hidden;
}

.hm-node:hover {
  box-shadow: 0 3px 10px rgba(40, 35, 90, 0.16);
  transform: translateY(-1px);
}

.hm-label {
  width: 100%;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.hm-detail {
  width: 100%;
  font-size: 10.5px;
  font-weight: 400;
  line-height: 1.3;
  opacity: 0.82;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.hm-toggle {
  position: absolute;
  right: 5px;
  bottom: 3px;
  width: 15px;
  height: 15px;
  line-height: 14px;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 700;
  background: rgba(255, 255, 255, 0.75);
  color: #6858d6;
  border: 1px solid #d9d3f5;
}

.hm-tone-root {
  background: linear-gradient(135deg, #8b7ce8, #6858d6);
  color: #fff;
  border-color: #6858d6;
}

.hm-tone-root .hm-label {
  font-size: 14px;
}

.hm-tone-root .hm-toggle {
  color: #6858d6;
}

.hm-tone-purple {
  background: #f0eefc;
  color: #5344b0;
  border-color: #d9d3f5;
}

.hm-tone-blue {
  background: #eaf2fb;
  color: #2b639f;
  border-color: #cddff3;
}

.hm-tone-teal {
  background: #e7f6f1;
  color: #1c7d64;
  border-color: #c9e9de;
}

.hm-tone-amber {
  background: #fdf3e2;
  color: #9a6414;
  border-color: #f2dfba;
}

.hm-tone-gray {
  background: #f6f7fb;
  color: #3a3d4d;
  border-color: #e4e6ee;
}

@media (max-width: 900px) {
  .hm-viewport {
    height: 460px;
  }
}
</style>
