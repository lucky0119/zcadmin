import './assets/main.css'
import './assets/desktop-glass.css'

import { createApp, type Component } from 'vue'
import {
  Alert,
  App as AntApp,
  AutoComplete,
  Avatar,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Card,
  Checkbox,
  CheckboxGroup,
  Col,
  ConfigProvider,
  Descriptions,
  Divider,
  DescriptionsItem,
  Empty,
  Form,
  FormItem,
  Input,
  InputNumber,
  InputPassword,
  Layout,
  LayoutContent,
  LayoutFooter,
  LayoutHeader,
  LayoutSider,
  List,
  ListItem,
  ListItemMeta,
  Menu,
  MenuItem,
  MenuItemGroup,
  SubMenu,
  Modal,
  Progress,
  Popover,
  Popconfirm,
  RadioButton,
  RadioGroup,
  Row,
  Select,
  SelectOption,
  Space,
  Statistic,
  Switch,
  Table,
  Tabs,
  TabPane,
  Tag,
  Textarea,
  Tooltip,
  TypographyParagraph,
  TypographyTitle,
  Upload,
} from 'ant-design-vue'
import 'ant-design-vue/dist/reset.css'
import './assets/apple-ui.css'

import App from './App.vue'
import router from './router'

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

const antComponents: Array<[string, Component]> = [
  ['AAlert', Alert],
  ['AApp', AntApp],
  ['AAutoComplete', AutoComplete],
  ['AAvatar', Avatar],
  ['ABadge', Badge],
  ['ABreadcrumb', Breadcrumb],
  ['ABreadcrumbItem', BreadcrumbItem],
  ['AButton', Button],
  ['ACard', Card],
  ['ACheckbox', Checkbox],
  ['ACheckboxGroup', CheckboxGroup],
  ['ACol', Col],
  ['AConfigProvider', ConfigProvider],
  ['ADescriptions', Descriptions],
  ['ADivider', Divider],
  ['ADescriptionsItem', DescriptionsItem],
  ['AEmpty', Empty],
  ['AForm', Form],
  ['AFormItem', FormItem],
  ['AInput', Input],
  ['AInputNumber', InputNumber],
  ['AInputPassword', InputPassword],
  ['ALayout', Layout],
  ['ALayoutContent', LayoutContent],
  ['ALayoutFooter', LayoutFooter],
  ['ALayoutHeader', LayoutHeader],
  ['ALayoutSider', LayoutSider],
  ['AList', List],
  ['AListItem', ListItem],
  ['AListItemMeta', ListItemMeta],
  ['AMenu', Menu],
  ['AMenuItem', MenuItem],
  ['AMenuItemGroup', MenuItemGroup],
  ['ASubMenu', SubMenu],
  ['AModal', Modal],
  ['AProgress', Progress],
  ['APopover', Popover],
  ['APopconfirm', Popconfirm],
  ['ARadioButton', RadioButton],
  ['ARadioGroup', RadioGroup],
  ['ARow', Row],
  ['ASelect', Select],
  ['ASelectOption', SelectOption],
  ['ASpace', Space],
  ['AStatistic', Statistic],
  ['ASwitch', Switch],
  ['ATable', Table],
  ['ATabs', Tabs],
  ['ATabPane', TabPane],
  ['ATag', Tag],
  ['ATextarea', Textarea],
  ['ATooltip', Tooltip],
  ['ATypographyParagraph', TypographyParagraph],
  ['ATypographyTitle', TypographyTitle],
  ['AUpload', Upload],
]

for (const [name, component] of antComponents) {
  app.component(name, component)
}

app.use(router)

app.mount('#app')
