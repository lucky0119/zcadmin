import './assets/main.css'
import './assets/desktop-glass.css'

import { createApp } from 'vue'
import 'ant-design-vue/dist/reset.css'

import App from './App.vue'
import router from './router'
import { antComponents } from './antd-components'

// 桌面端专用皮肤只在 Electron 注入 desktopApi 时启用，浏览器访问保持原样。
const desktopBridge = (window as unknown as { desktopApi?: unknown }).desktopApi
if (desktopBridge) {
  const root = document.documentElement
  root.classList.add('desktop-liquid-glass')

  // 液态玻璃高光跟随鼠标：用 rAF 合并 mousemove，避免高频写样式。
  let pointerX = -1000
  let pointerY = -1000
  let pointerFrame = 0
  const paintPointer = () => {
    root.style.setProperty('--glass-pointer-x', `${pointerX}px`)
    root.style.setProperty('--glass-pointer-y', `${pointerY}px`)
    pointerFrame = 0
  }
  window.addEventListener(
    'mousemove',
    (event: MouseEvent) => {
      pointerX = event.clientX
      pointerY = event.clientY
      if (!pointerFrame) pointerFrame = window.requestAnimationFrame(paintPointer)
    },
    { passive: true },
  )
}

const app = createApp(App)

for (const [name, component] of antComponents) {
  app.component(name, component)
}

app.use(router)

app.mount('#app')
