// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  clampScale,
  collectViewerImages,
  fitScale,
  isAbsoluteImageSource,
  scalePercent,
  stepImageIndex,
} from '../src/lib/imageViewer'

describe('isAbsoluteImageSource', () => {
  it('识别网络图、data/blob/file 和协议相对地址', () => {
    expect(isAbsoluteImageSource('https://img.shields.io/badge/a.svg')).toBe(true)
    expect(isAbsoluteImageSource('data:image/png;base64,aaa')).toBe(true)
    expect(isAbsoluteImageSource('blob:http://localhost/abc')).toBe(true)
    expect(isAbsoluteImageSource('file:///D:/a.png')).toBe(true)
    expect(isAbsoluteImageSource('//cdn.example.com/a.png')).toBe(true)
  })

  it('相对本地路径仍交给 resolveAsset 解析', () => {
    expect(isAbsoluteImageSource('docs/assets/a.png')).toBe(false)
    expect(isAbsoluteImageSource('./a.png')).toBe(false)
    expect(isAbsoluteImageSource('')).toBe(false)
  })
})

describe('clampScale', () => {
  it('限制在 10%–400%', () => {
    expect(clampScale(0.01)).toBe(0.1)
    expect(clampScale(9)).toBe(4)
    expect(clampScale(1.5)).toBe(1.5)
  })

  it('非法数字回落到 100%', () => {
    expect(clampScale(Number.NaN)).toBe(1)
    expect(clampScale(Number.POSITIVE_INFINITY)).toBe(1)
  })
})

describe('fitScale', () => {
  it('按较紧的一边缩放并留出边距', () => {
    expect(fitScale(1600, 900, 1178, 620)).toBeCloseTo((620 - 48) / 900, 5)
  })

  it('小图不放大，保持原始尺寸', () => {
    expect(fitScale(480, 320, 1178, 620)).toBe(1)
  })

  it('尺寸无效时回落到 1', () => {
    expect(fitScale(0, 900, 1178, 620)).toBe(1)
    expect(fitScale(1600, 900, 0, 620)).toBe(1)
  })
})

describe('stepImageIndex', () => {
  it('首尾循环', () => {
    expect(stepImageIndex(0, -1, 3)).toBe(2)
    expect(stepImageIndex(2, 1, 3)).toBe(0)
    expect(stepImageIndex(1, 1, 3)).toBe(2)
  })

  it('空图集返回 0', () => {
    expect(stepImageIndex(2, 1, 0)).toBe(0)
  })
})

describe('scalePercent', () => {
  it('四舍五入成整数百分比', () => {
    expect(scalePercent(0.736)).toBe(74)
    expect(scalePercent(1)).toBe(100)
  })
})

describe('collectViewerImages', () => {
  it('跳过缺图占位和公式/图表内部图片，保留外链信息', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <p><img src="data:image/png;base64,aaa" alt="第一张"></p>
      <p><a href="https://example.com/a"><img src="data:image/png;base64,bbb" alt="带链接"></a></p>
      <p><a href="./local.md"><img src="data:image/png;base64,ccc" alt="站内链接"></a></p>
      <p><img class="is-missing" src="missing.png" alt="缺图"></p>
      <div class="katex"><img src="data:image/png;base64,ddd" alt="公式"></div>
      <div class="mermaid-figure"><img src="data:image/png;base64,eee" alt="图表"></div>
    `

    const images = collectViewerImages(root)
    expect(images.map((image) => image.alt)).toEqual(['第一张', '带链接', '站内链接'])
    expect(images[0].href).toBeUndefined()
    expect(images[1].href).toBe('https://example.com/a')
    expect(images[2].href).toBeUndefined()
    expect(images[0].element.tagName).toBe('IMG')
  })

  it('没有 src 的图片不进图集', () => {
    const root = document.createElement('div')
    root.innerHTML = '<img alt="空">'
    expect(collectViewerImages(root)).toEqual([])
  })
})
