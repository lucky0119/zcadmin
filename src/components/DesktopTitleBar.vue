<script setup lang="ts">
import { onMounted, ref } from 'vue'

interface DesktopBridge {
  platform: string
  version: string
  minimize?: () => Promise<void> | void
  toggleMaximize?: () => Promise<boolean>
  isMaximized?: () => Promise<boolean>
  close?: () => Promise<void> | void
}

const bridge = (window as unknown as { desktopApi?: DesktopBridge }).desktopApi
const maximized = ref(false)

onMounted(async () => {
  if (bridge?.isMaximized) maximized.value = await bridge.isMaximized()
})

async function toggleMaximize() {
  if (!bridge?.toggleMaximize) return
  maximized.value = await bridge.toggleMaximize()
}
</script>

<template>
  <div class="desktop-titlebar">
    <div class="desktop-titlebar__dots" aria-hidden="true">
      <span></span><span></span><span></span>
    </div>
    <div class="desktop-titlebar__title">资产管理系统 <em>桌面版</em></div>
    <div class="desktop-titlebar__spacer"></div>
    <div class="desktop-titlebar__controls">
      <button type="button" title="最小化" @click="bridge?.minimize?.()">
        <span aria-hidden="true">−</span>
      </button>
      <button type="button" :title="maximized ? '还原' : '最大化'" @click="toggleMaximize">
        <span aria-hidden="true">{{ maximized ? '❐' : '□' }}</span>
      </button>
      <button type="button" class="is-close" title="关闭" @click="bridge?.close?.()">
        <span aria-hidden="true">×</span>
      </button>
    </div>
  </div>
</template>
