import { defineConfig } from 'vitepress'

const beian = '<a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">赣ICP备19012083号-1</a>'

export default defineConfig({
  title: '我的故事墙',
  description: '记录生活里的故事与 fragments',
  lang: 'zh-CN',
  lastUpdated: true,
  head: [
    ['meta', { name: 'theme-color', content: '#6858d6' }],
  ],
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: '首页', link: '/' },
      { text: '故事墙', link: '/stories/' },
      { text: '关于', link: '/about' },
    ],
    sidebar: [
      { text: '首页', link: '/' },
      { text: '故事墙', link: '/stories/' },
      { text: '关于', link: '/about' },
    ],
    socialLinks: [],
    editLink: false,
    footer: {
      message: `资产管理系统　${beian}`,
      copyright: '',
    },
  },
})
