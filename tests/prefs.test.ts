// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PREFS, loadPrefs, savePrefs } from '../src/lib/prefs'

const KEY = 'md-preview.prefs.v1'

describe('prefs', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('没有存档时侧栏默认展开', () => {
    expect(loadPrefs().sidebarCollapsed).toBe(false)
  })

  it('收起状态能存能读', () => {
    savePrefs({ ...DEFAULT_PREFS, sidebarCollapsed: true })
    expect(loadPrefs().sidebarCollapsed).toBe(true)
  })

  it('非布尔值退回默认的展开', () => {
    localStorage.setItem(KEY, JSON.stringify({ sidebarCollapsed: 'yes' }))
    expect(loadPrefs().sidebarCollapsed).toBe(false)
  })

  it('旧存档没有 sidebarCollapsed 时其余偏好照常读出', () => {
    localStorage.setItem(KEY, JSON.stringify({ theme: 'dark', fontSize: 'lg', width: 'wide' }))
    expect(loadPrefs()).toEqual({
      theme: 'dark',
      fontSize: 'lg',
      width: 'wide',
      sidebarCollapsed: false,
    })
  })

  it('坏 JSON 不影响启动', () => {
    localStorage.setItem(KEY, '{oops')
    expect(loadPrefs()).toEqual(DEFAULT_PREFS)
  })
})
