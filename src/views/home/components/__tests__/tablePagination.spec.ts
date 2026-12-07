import { beforeAll, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { Table } from 'ant-design-vue'

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
})

const rows = Array.from({ length: 25 }, (_, i) => ({
  id: i + 1,
  name: `资产 ${i + 1}`,
}))

const columns = [
  { title: '编号', dataIndex: 'id', key: 'id' },
  { title: '名称', dataIndex: 'name', key: 'name' },
]

function mountTable(pagination: Record<string, unknown>) {
  return mount(Table, {
    props: { columns, dataSource: rows, pagination },
    global: { stubs: { transition: false } },
  })
}

function emittedPageSize(wrapper: ReturnType<typeof mountTable>) {
  return wrapper.findComponent({ name: 'Pagination' }).props('pageSize')
}

/**
 * antd-vue 的 usePagination 里 mergedPagination = { ...inner, ...props.pagination }：
 * 传 pageSize 是「受控」写法——内部切到 20 后会被 props 的 10 覆盖回去；
 * 传 defaultPageSize 才是「非受控」，由 antd 内部记住用户选的每页条数。
 * 项目里全部表格此前都误用了 pageSize，导致「选 20 条/页跳回 10」。
 */
describe('表格分页：每页条数切换', () => {
  it('受控写法 pageSize 会被 props 覆盖回 10（复现原 bug）', async () => {
    const wrapper = mountTable({ pageSize: 10, showSizeChanger: true })
    const pager = wrapper.findComponent({ name: 'Pagination' })
    pager.vm.$emit('change', 1, 20)
    await wrapper.vm.$nextTick()
    expect(emittedPageSize(wrapper)).toBe(10)
  })

  it('非受控写法 defaultPageSize 会记住用户选的 20', async () => {
    const wrapper = mountTable({ defaultPageSize: 10, showSizeChanger: true })
    const pager = wrapper.findComponent({ name: 'Pagination' })
    pager.vm.$emit('change', 1, 20)
    await wrapper.vm.$nextTick()
    expect(emittedPageSize(wrapper)).toBe(20)
  })
})
