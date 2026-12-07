import { describe, expect, it } from 'vitest'
import { buildFindRegex, findTextMatches, isWholeWord } from '../src/lib/find'

describe('buildFindRegex', () => {
  it('普通关键字按字面量处理，特殊字符不生效', () => {
    const { regex, error } = buildFindRegex('a.b(c)')
    expect(error).toBeNull()
    expect(findTextMatches('a.b(c) 和 axbxc', regex!)).toEqual([{ start: 0, end: 6 }])
  })

  it('默认不区分大小写，可切换为区分', () => {
    const loose = buildFindRegex('Hello')
    expect(findTextMatches('hello HELLO', loose.regex!)).toHaveLength(2)

    const strict = buildFindRegex('Hello', { caseSensitive: true })
    expect(findTextMatches('hello HELLO', strict.regex!)).toEqual([])
  })

  it('正则模式生效，非法正则返回中文错误', () => {
    const ok = buildFindRegex('v\\d+', { regex: true })
    expect(findTextMatches('v1 v22 vx', ok.regex!)).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 6 },
    ])

    const bad = buildFindRegex('([a-z', { regex: true })
    expect(bad.regex).toBeNull()
    expect(bad.error).toBe('正则表达式无效')
  })

  it('空关键字返回 null 且不算错误', () => {
    expect(buildFindRegex('   ')).toEqual({ regex: null, error: null })
  })

  it('零长度正则不会死循环', () => {
    const { regex } = buildFindRegex('(?=a)', { regex: true })
    const matches = findTextMatches('aaa', regex!)
    expect(matches).toEqual([])
  })
})

describe('findTextMatches', () => {
  it('返回全部命中，包括重叠以外的连续出现', () => {
    const { regex } = buildFindRegex('接口')
    expect(findTextMatches('接口一、接口二、接口三', regex!)).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 6 },
      { start: 8, end: 10 },
    ])
  })

  it('忽略大小写时保留原文偏移', () => {
    const { regex } = buildFindRegex('abc')
    expect(findTextMatches('xxABCyy', regex!)).toEqual([{ start: 2, end: 5 }])
  })

  it('整词匹配排除英文单词内部命中', () => {
    const { regex } = buildFindRegex('cat', { wholeWord: true })
    expect(findTextMatches('cat concatenate cat-like', regex!, true)).toEqual([
      { start: 0, end: 3 },
      { start: 16, end: 19 },
    ])
  })

  it('中文按普通子串处理，不受整词开关影响', () => {
    const { regex } = buildFindRegex('接口', { wholeWord: true })
    expect(findTextMatches('系统接口说明', regex!)).toEqual([{ start: 2, end: 4 }])
  })
})

describe('isWholeWord', () => {
  it('检查首尾是否紧邻英文/数字/下划线', () => {
    expect(isWholeWord('cat', 0, 3)).toBe(true)
    expect(isWholeWord('concatenate', 3, 6)).toBe(false)
    expect(isWholeWord('_cat', 1, 4)).toBe(false)
    expect(isWholeWord('cat_', 0, 3)).toBe(false)
  })
})
