import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { antComponents, tagToComponentName } from '../../antd-components'

function walkVueFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      walkVueFiles(full, found)
    } else if (entry.name.endsWith('.vue')) {
      found.push(full)
    }
  }
  return found
}

/**
 * 漏注册的失败模式是静默的：标签被当作未知元素渲染，绑定的 props 退化成字符串属性，
 * 没有编译错误、也没有运行时异常。所以这里把模板当契约扫一遍。
 */
describe('antd 组件注册表', () => {
  const registered = new Set(antComponents.map(([name]) => name))

  it('模板里出现的每个 a-* 标签都在注册表中', () => {
    const files = walkVueFiles(resolve('src'))
    expect(files.length).toBeGreaterThan(0)

    const missing: string[] = []
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      const tags = new Set(source.match(/<a-[a-z0-9-]+/g) ?? [])
      for (const raw of tags) {
        const tag = raw.slice(1)
        const componentName = tagToComponentName(tag)
        if (!registered.has(componentName)) {
          missing.push(`${file.replace(resolve('.'), '')} → <${tag}> 需要注册 ${componentName}`)
        }
      }
    }

    expect(missing).toEqual([])
  })

  it('连字符标签能正确转成 PascalCase 组件名', () => {
    expect(tagToComponentName('a-spin')).toBe('ASpin')
    expect(tagToComponentName('a-select-option')).toBe('ASelectOption')
    expect(tagToComponentName('a-typography-text')).toBe('ATypographyText')
    expect(tagToComponentName('a-breadcrumb-item')).toBe('ABreadcrumbItem')
  })

  it('注册表里没有重名项', () => {
    const names = antComponents.map(([name]) => name)
    expect(new Set(names).size).toBe(names.length)
  })
})
