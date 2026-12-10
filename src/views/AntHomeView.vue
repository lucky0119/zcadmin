<script setup lang="ts">
import { computed, onMounted, reactive } from 'vue'
import {
  ApiOutlined,
  AppstoreAddOutlined,
  AppstoreOutlined,
  AuditOutlined,
  BranchesOutlined,
  CloudOutlined,
  DatabaseOutlined,
  DashboardOutlined,
  DesktopOutlined,
  KeyOutlined,
  LockOutlined,
  LogoutOutlined,
  PlusOutlined,
  PrinterOutlined,
  SettingOutlined,
  SwapOutlined,
  ToolOutlined,
} from '@ant-design/icons-vue'
import { sectionTitles, type SectionKey } from './home/helpers'
import { createAssetWorkspace } from './home/workspace'
import { provideWorkspace } from './home/useWorkspace'
import OverviewSection from './home/sections/OverviewSection.vue'
import HardwareSection from './home/sections/HardwareSection.vue'
import LoansSection from './home/sections/LoansSection.vue'
import ReportsSection from './home/sections/ReportsSection.vue'
import PasswordNotesSection from './home/sections/PasswordNotesSection.vue'
import AuditSection from './home/sections/AuditSection.vue'
import LabelPrintSection from './home/sections/LabelPrintSection.vue'
import PlanSection from './home/sections/PlanSection.vue'
import AssetFormModal from './home/modals/AssetFormModal.vue'
import CheckoutModal from './home/modals/CheckoutModal.vue'
import RequestLoanModal from './home/modals/RequestLoanModal.vue'
import SettingsView from './SettingsView.vue'
import SoftwareAssetsView from './SoftwareAssetsView.vue'
import VirtualAssetsView from './VirtualAssetsView.vue'
import KeyboardMouseSection from './home/sections/KeyboardMouseSection.vue'

// 集中式工作台：所有首页板块共享的数据与操作（详见 ./home/workspace.ts）
const ws = reactive(createAssetWorkspace())
provideWorkspace(ws)

onMounted(ws.loadData)

type NavItem = { key: SectionKey; label: string; icon: unknown }
type NavGroup = { title: string; items: NavItem[] }

/** 侧边栏按「工作台 / 资产库 / 日常管理 / 系统」分组，二级入口常驻可见 */
const navGroups = computed<NavGroup[]>(() =>
  ws.canManage
    ? [
        {
          title: '工作台',
          items: [
            { key: 'overview', label: '资产总览', icon: AppstoreOutlined },
            { key: 'loans', label: '领用归还', icon: SwapOutlined },
          ],
        },
        {
          title: '资产库',
          items: [
            { key: 'hardware', label: '办公设备', icon: DesktopOutlined },
            { key: 'network', label: '网络设备', icon: ApiOutlined },
            { key: 'server', label: '服务器设备', icon: DatabaseOutlined },
            { key: 'software', label: '应用软件', icon: AppstoreAddOutlined },
            { key: 'virtual', label: '虚拟资产', icon: CloudOutlined },
          ],
        },
        {
          title: '日常管理',
          items: [
            { key: 'keyboardMouse', label: '键鼠登记', icon: KeyOutlined },
            { key: 'repairs', label: '维修记录', icon: ToolOutlined },
            { key: 'reports', label: '密码笔记', icon: LockOutlined },
            { key: 'labels', label: '标签打印', icon: PrinterOutlined },
          ],
        },
        {
          title: '系统',
          items: [
            { key: 'audit', label: '操作审计', icon: AuditOutlined },
            { key: 'plan', label: '编号规则', icon: BranchesOutlined },
            ...(ws.isAdmin
              ? ([{ key: 'settings', label: '系统设置', icon: SettingOutlined }] as NavItem[])
              : []),
          ],
        },
      ]
    : [
        {
          title: '工作台',
          items: [{ key: 'loans', label: '领用归还', icon: SwapOutlined }],
        },
      ],
)

const mobileTabs = computed<NavItem[]>(() => [
  { key: 'overview', label: '总览', icon: DashboardOutlined },
  { key: 'loans', label: '领用', icon: SwapOutlined },
  { key: 'hardware', label: '资产', icon: DesktopOutlined },
  { key: 'audit', label: '审计', icon: AuditOutlined },
  ...(ws.isAdmin ? ([{ key: 'settings', label: '设置', icon: SettingOutlined }] as NavItem[]) : []),
])

const assetSections: SectionKey[] = [
  'assets',
  'hardware',
  'network',
  'server',
  'software',
  'virtual',
  'keyboardMouse',
  'repairs',
  'reports',
  'labels',
]

function isMobileTabActive(key: SectionKey): boolean {
  if (key === 'assets') return assetSections.includes(ws.activeSection as SectionKey)
  if (key === 'audit') return ws.activeSection === 'audit' || ws.activeSection === 'plan'
  return ws.activeSection === key
}

const currentTitle = computed(() => sectionTitles[ws.activeSection as SectionKey] || '资产管理')
</script>

<template>
  <a-layout class="app-shell">
    <a-layout-sider class="app-sidebar" :width="248">
      <div class="app-brand">
        <img class="site-logo" :src="ws.sitePreferences.logoDataUrl || '/logo.svg'" alt="网站 Logo" />
        <span>{{ ws.sitePreferences.siteTitle }}</span>
      </div>

      <nav class="side-nav" aria-label="主导航">
        <div v-for="group in navGroups" :key="group.title" class="nav-group">
          <div class="nav-group-title">{{ group.title }}</div>
          <button
            v-for="item in group.items"
            :key="item.key"
            type="button"
            class="nav-item"
            :class="{ 'is-active': ws.activeSection === item.key }"
            :aria-current="ws.activeSection === item.key ? 'page' : undefined"
            @click="ws.setSection(item.key)"
          >
            <component :is="item.icon" />
            <span class="nav-label">{{ item.label }}</span>
            <span v-if="item.key === 'loans' && ws.pendingRequestCount" class="nav-badge">{{
              ws.pendingRequestCount
            }}</span>
          </button>
        </div>
      </nav>

      <div class="sidebar-locale"><span>资产管理 · 内部系统</span></div>
      <div class="sidebar-account">
        <a-avatar>{{ ws.currentUser.username.slice(0, 1).toUpperCase() }}</a-avatar>
        <div>
          <strong>{{
            ws.isAdmin ? ws.sitePreferences.adminDisplayName : ws.currentUser.username
          }}</strong>
          <small>{{ ws.roleLabel }}</small>
        </div>
        <a-button type="text" aria-label="退出登录" title="退出登录" @click="ws.logout">
          <template #icon><LogoutOutlined /></template>
        </a-button>
      </div>
    </a-layout-sider>

    <a-layout>
      <a-layout-header class="app-topbar">
        <div class="toolbar-leading">
          <a-breadcrumb class="toolbar-breadcrumb">
            <a-breadcrumb-item>资产管理</a-breadcrumb-item>
            <a-breadcrumb-item>{{ currentTitle }}</a-breadcrumb-item>
          </a-breadcrumb>
        </div>
        <div class="toolbar-trailing">
          <span class="server-badge">服务器模式</span>
          <div class="user-chip">
            <a-avatar size="small">{{ ws.currentUser.username.slice(0, 1).toUpperCase() }}</a-avatar>
            <span class="user-name">{{
              ws.isAdmin ? ws.sitePreferences.adminDisplayName : ws.currentUser.username
            }}</span>
          </div>
          <a-button v-if="ws.canManage" type="primary" @click="ws.openCreateAsset">
            <template #icon><PlusOutlined /></template>登记资产
          </a-button>
        </div>
      </a-layout-header>

      <a-layout-content class="app-content">
        <OverviewSection v-if="ws.activeSection === 'overview'" />

        <HardwareSection
          v-else-if="
            ws.activeSection === 'assets' ||
            ws.activeSection === 'hardware' ||
            ws.activeSection === 'network' ||
            ws.activeSection === 'server' ||
            ws.activeSection === 'repairs'
          "
        />

        <SoftwareAssetsView
          v-else-if="ws.activeSection === 'software'"
          @changed="ws.refreshSoftware"
        />

        <VirtualAssetsView
          v-else-if="ws.activeSection === 'virtual'"
          @changed="ws.refreshVirtual"
        />

        <LoansSection v-else-if="ws.activeSection === 'loans'" />

        <KeyboardMouseSection v-else-if="ws.activeSection === 'keyboardMouse'" />

        <PasswordNotesSection v-else-if="ws.activeSection === 'reports'" />

        <ReportsSection v-else-if="ws.activeSection === 'categories'" />

        <LabelPrintSection v-else-if="ws.activeSection === 'labels'" />
        <AuditSection v-else-if="ws.activeSection === 'audit'" />

        <PlanSection v-else-if="ws.activeSection === 'plan'" />

        <SettingsView
          v-else-if="ws.activeSection === 'settings'"
          :asset-count="ws.assets.length"
          :log-count="ws.loanLogs.length"
          :username="ws.currentUser.username"
          :role="ws.currentUser.role"
          @reload="ws.loadData"
        />
      </a-layout-content>

      <a-layout-footer class="app-footer">
        <div>资产管理系统</div>
        <a
          class="beian-link"
          href="https://beian.miit.gov.cn/"
          target="_blank"
          rel="noopener noreferrer"
          >赣ICP备19012083号-1</a
        >
      </a-layout-footer>
    </a-layout>
  </a-layout>

  <nav class="mobile-tabbar" aria-label="快捷导航">
    <button
      v-for="tab in mobileTabs"
      :key="tab.key"
      type="button"
      :class="{ 'is-active': isMobileTabActive(tab.key) }"
      :aria-current="isMobileTabActive(tab.key) ? 'page' : undefined"
      @click="ws.setSection(tab.key)"
    >
      <component :is="tab.icon" />
      <span>{{ tab.label }}</span>
    </button>
  </nav>

  <AssetFormModal />
  <CheckoutModal />
  <RequestLoanModal />
</template>
