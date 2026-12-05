import { describe, expect, it } from 'vitest'
import type { Library } from '../src/types'
import { pickRestoredActiveId, tabId } from '../src/lib/tabs'

/** 只关心 rootName / origin 的最小 Library 桩 */
function lib(rootName: string, origin?: Library['origin']): Library {
  return { rootName, origin } as Library
}

describe('tabId', () => {
  it('path 来源用绝对根路径做作用域', () => {
    expect(
      tabId(lib('README.md', { kind: 'path', root: 'D:\\docs\\a\\README.md', isDir: false }), 'README.md'),
    ).toBe('D:\\docs\\a\\README.md::README.md')
  })

  it('同名文件/同名目录不会互相顶掉', () => {
    const a = lib('README.md', { kind: 'path', root: 'D:\\docs\\a\\README.md', isDir: false })
    const b = lib('README.md', { kind: 'path', root: 'D:\\docs\\b\\README.md', isDir: false })
    expect(tabId(a, 'README.md')).not.toBe(tabId(b, 'README.md'))
  })

  it('非 path 来源退回 rootName，与历史会话一致', () => {
    expect(tabId(lib('示例文档', { kind: 'demo' }), 'Demo.md')).toBe('示例文档::Demo.md')
    expect(tabId(lib('docs', { kind: 'snapshot' }), 'a.md')).toBe('docs::a.md')
    expect(tabId(lib('docs'), 'a.md')).toBe('docs::a.md')
  })

  it('path 来源缺 root 时退回 rootName', () => {
    expect(tabId(lib('docs', { kind: 'path', isDir: true }), 'a.md')).toBe('docs::a.md')
  })
})

describe('pickRestoredActiveId', () => {
  const opened = ['A', 'B', 'C']

  it('优先上次的前台标签', () => {
    expect(pickRestoredActiveId(opened, ['A', 'B', 'C'], 'B')).toBe('B')
  })

  it('上次的前台在恢复途中被关掉时，退回最后一个仍然存在的标签', () => {
    expect(pickRestoredActiveId(opened, ['B', 'C'], 'A')).toBe('C')
    expect(pickRestoredActiveId(opened, ['A', 'C'], 'B')).toBe('C')
  })

  it('标签全部被关掉时返回 null，不会指向已关闭的 id', () => {
    expect(pickRestoredActiveId(opened, [], 'A')).toBeNull()
    expect(pickRestoredActiveId([], [], 'A')).toBeNull()
  })

  it('没有上次前台时选最后一个恢复成功的标签', () => {
    expect(pickRestoredActiveId(opened, ['A', 'B'], null)).toBe('B')
  })
})
