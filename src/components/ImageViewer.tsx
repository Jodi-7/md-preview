import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
} from 'react'
import type { Theme } from '../types'
import { Icon } from './Icon'
import {
  MAX_IMAGE_SCALE,
  MIN_IMAGE_SCALE,
  clampScale,
  fitScale,
  scalePercent,
  stepImageIndex,
  type ViewerImage,
} from '../lib/imageViewer'

interface Props {
  images: ViewerImage[]
  index: number
  theme: Theme
  onIndexChange(index: number): void
  onTheme(theme: Theme): void
  onClose(): void
}

interface Natural {
  /** 记录尺寸属于哪一张图，切图后旧图 onLoad 不会污染新图 */
  index: number
  width: number
  height: number
}

interface Pan {
  x: number
  y: number
}

type ZoomMode = 'fit' | 'actual' | 'free'

const ZOOM_STEP = 1.25
const DRAG_THRESHOLD = 3
const SCALE_EPSILON = 0.001

export function ImageViewer({
  images,
  index,
  theme,
  onIndexChange,
  onTheme,
  onClose,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressRef = useRef<{ target: EventTarget | null; moved: boolean } | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    panX: number
    panY: number
  } | null>(null)

  const [natural, setNatural] = useState<Natural>({ index: -1, width: 0, height: 0 })
  const [scale, setScale] = useState(1)
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 })
  const [mode, setMode] = useState<ZoomMode>('fit')
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const current = images[index]
  const size = natural.index === index ? natural : null
  const hasImage = Boolean(size && size.width > 0 && size.height > 0 && !failed)

  const clampPan = useCallback(
    (x: number, y: number, nextScale: number): Pan => {
      const stage = stageRef.current
      if (!stage || !size) return { x: 0, y: 0 }
      const maxX = Math.max(0, (size.width * nextScale - stage.clientWidth) / 2)
      const maxY = Math.max(0, (size.height * nextScale - stage.clientHeight) / 2)
      return {
        x: Math.min(maxX, Math.max(-maxX, x)),
        y: Math.min(maxY, Math.max(-maxY, y)),
      }
    },
    [size],
  )

  const applyFit = useCallback(() => {
    const stage = stageRef.current
    if (!stage || !size) return
    setScale(fitScale(size.width, size.height, stage.clientWidth, stage.clientHeight))
    setPan({ x: 0, y: 0 })
    setMode('fit')
  }, [size])

  const applyActual = useCallback(() => {
    if (!hasImage) return
    setScale(1)
    setPan({ x: 0, y: 0 })
    setMode('actual')
  }, [hasImage])

  const zoomAt = useCallback(
    (clientX: number, clientY: number, factor: number) => {
      const stage = stageRef.current
      if (!stage || !size) return
      const next = clampScale(scale * factor)
      if (Math.abs(next - scale) < 0.0001) return

      const rect = stage.getBoundingClientRect()
      const x = clientX - rect.left - rect.width / 2
      const y = clientY - rect.top - rect.height / 2
      const ratio = next / scale
      const target = clampPan(x - (x - pan.x) * ratio, y - (y - pan.y) * ratio, next)

      setScale(next)
      setPan(target)
      setMode('free')
    },
    [clampPan, pan.x, pan.y, scale, size],
  )

  const zoomBy = useCallback(
    (factor: number) => {
      const stage = stageRef.current
      if (!stage) return
      const rect = stage.getBoundingClientRect()
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor)
    },
    [zoomAt],
  )

  const step = useCallback(
    (delta: number) => {
      if (images.length < 2) return
      onIndexChange(stepImageIndex(index, delta, images.length))
    },
    [images.length, index, onIndexChange],
  )

  // 切图时先收起旧图，等新图 onLoad 后再适应窗口
  useEffect(() => {
    setLoading(true)
    setFailed(false)
    setScale(1)
    setPan({ x: 0, y: 0 })
    setMode('fit')
  }, [index])

  const handleLoad = useCallback(
    (event: SyntheticEvent<HTMLImageElement>) => {
      const img = event.currentTarget
      // 切图后旧图的 load 事件可能晚到，不能覆盖新图状态
      if (imgRef.current !== img) return
      const width = img.naturalWidth
      const height = img.naturalHeight
      if (width <= 0 || height <= 0) {
        setLoading(false)
        setFailed(true)
        return
      }

      setNatural({ index, width, height })
      setLoading(false)
      setFailed(false)

      const stage = stageRef.current
      setScale(
        stage ? fitScale(width, height, stage.clientWidth, stage.clientHeight) : 1,
      )
      setPan({ x: 0, y: 0 })
      setMode('fit')
    },
    [index],
  )

  const handleError = useCallback((event: SyntheticEvent<HTMLImageElement>) => {
    if (imgRef.current !== event.currentTarget) return
    setLoading(false)
    setFailed(true)
  }, [])

  // 窗口尺寸变化时，仍处于“适应”状态就重新算一遍
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const observer = new ResizeObserver(() => {
      if (mode !== 'fit' || natural.index !== index || natural.width <= 0) return
      setScale(fitScale(natural.width, natural.height, stage.clientWidth, stage.clientHeight))
      setPan({ x: 0, y: 0 })
    })
    observer.observe(stage)
    return () => observer.disconnect()
  }, [index, mode, natural])

  // React 的 onWheel 在部分环境是 passive，这里用原生监听才能阻止整页滚动
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      const target = event.target as Element | null
      if (target?.closest?.('button, a')) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 1 : 0.0015
      const factor = Math.min(2, Math.max(0.5, Math.exp(-event.deltaY * unit)))
      zoomAt(event.clientX, event.clientY, factor)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (
        target?.closest?.('input, textarea, select, [contenteditable="true"]')
      ) {
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return

      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        step(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        step(1)
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        zoomBy(ZOOM_STEP)
      } else if (event.key === '-') {
        event.preventDefault()
        zoomBy(1 / ZOOM_STEP)
      } else if (event.key === '0') {
        event.preventDefault()
        applyFit()
      } else if (event.key === '1') {
        event.preventDefault()
        applyActual()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [applyActual, applyFit, onClose, step, zoomBy])

  // 打开时记住原焦点，关闭后还回去；焦点先落到关闭按钮
  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const timer = window.setTimeout(() => closeRef.current?.focus(), 0)
    return () => {
      window.clearTimeout(timer)
      const previous = previousFocusRef.current
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.target as Element | null
    if (target?.closest?.('button, a')) return

    pressRef.current = { target: event.target, moved: false }

    const stage = stageRef.current
    if (!stage || !size) return
    const canPan =
      size.width * scale > stage.clientWidth || size.height * scale > stage.clientHeight
    if (!canPan) return

    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      panX: pan.x,
      panY: pan.y,
    }
    try {
      stage.setPointerCapture(event.pointerId)
    } catch {
      /* 合成事件/部分环境不支持捕获，不影响拖动 */
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (Math.hypot(dx, dy) > DRAG_THRESHOLD && pressRef.current) {
      pressRef.current.moved = true
    }
    if (!pressRef.current?.moved) return
    setPan(clampPan(drag.panX + dx, drag.panY + dy, scale))
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    try {
      stageRef.current?.releasePointerCapture(event.pointerId)
    } catch {
      /* 没有捕获时忽略 */
    }
  }

  const onStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target !== stageRef.current) return
    const press = pressRef.current
    pressRef.current = null
    if (press?.moved) return
    onClose()
  }

  const toggleActual = () => {
    if (!hasImage) return
    if (mode === 'actual') applyFit()
    else applyActual()
  }

  if (!current) return null

  const stage = stageRef.current
  const canPan = Boolean(
    stage &&
      size &&
      (size.width * scale > stage.clientWidth || size.height * scale > stage.clientHeight),
  )
  const title = current.alt || `图片 ${index + 1}`
  const meta = [
    `图 ${index + 1} / ${images.length}`,
    size ? `${size.width} × ${size.height}` : '',
    failed ? '加载失败' : loading ? '加载中…' : '',
    size && !failed && size.width < 160 && size.height < 60 ? '原图较小' : '',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="image-viewer" role="dialog" aria-modal="true" aria-label="图片查看器">
      <header className="image-viewer-head">
        <div className="image-viewer-title">
          <strong title={title}>{title}</strong>
          <span>{meta}</span>
        </div>
        <div className="image-viewer-actions">
          {current.href && (
            <a
              className="image-viewer-link"
              href={current.href}
              target="_blank"
              rel="noreferrer"
              title="在新窗口打开图片链接"
            >
              打开链接
              <Icon name="external" size={14} />
            </a>
          )}
          <button
            type="button"
            className="image-viewer-btn"
            onClick={() => onTheme(theme === 'dark' ? 'light' : 'dark')}
            title={theme === 'dark' ? '切换到亮色' : '切换到暗色'}
            aria-label={theme === 'dark' ? '切换到亮色主题' : '切换到暗色主题'}
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
          <button
            ref={closeRef}
            type="button"
            className="image-viewer-btn"
            onClick={onClose}
            title="关闭（Esc）"
            aria-label="关闭图片查看器"
          >
            <Icon name="close" />
          </button>
        </div>
      </header>

      <div
        className={`image-viewer-stage${canPan ? ' is-pannable' : ''}`}
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={onStageClick}
      >
        <div className="image-viewer-anchor">
          <div
            className={`image-viewer-frame${hasImage ? ' is-ready' : ''}`}
            style={
              size
                ? {
                    width: `${size.width}px`,
                    height: `${size.height}px`,
                    transform: `translate(${pan.x}px, ${pan.y}px) translate(-50%, -50%) scale(${scale})`,
                  }
                : { transform: 'translate(-50%, -50%)' }
            }
            onDoubleClick={toggleActual}
          >
            <img
              key={index}
              ref={imgRef}
              src={current.src}
              alt={current.alt}
              draggable={false}
              onLoad={handleLoad}
              onError={handleError}
              onDragStart={(event) => event.preventDefault()}
            />
          </div>
        </div>

        {loading && <div className="image-viewer-status">加载中…</div>}
        {failed && <div className="image-viewer-status is-error">图片无法加载</div>}

        {images.length > 1 && (
          <>
            <button
              type="button"
              className="image-viewer-nav is-prev"
              onClick={() => step(-1)}
              onPointerDown={(event) => event.stopPropagation()}
              title="上一张（←）"
              aria-label="上一张图片"
            >
              <Icon name="chevron" size={20} style={{ transform: 'rotate(180deg)' }} />
            </button>
            <button
              type="button"
              className="image-viewer-nav is-next"
              onClick={() => step(1)}
              onPointerDown={(event) => event.stopPropagation()}
              title="下一张（→）"
              aria-label="下一张图片"
            >
              <Icon name="chevron" size={20} />
            </button>
          </>
        )}
      </div>

      <footer className="image-viewer-foot">
        <div className="image-viewer-tools">
          <button
            type="button"
            className="image-viewer-btn"
            onClick={() => zoomBy(1 / ZOOM_STEP)}
            disabled={!hasImage || scale <= MIN_IMAGE_SCALE + SCALE_EPSILON}
            title="缩小（-）"
            aria-label="缩小图片"
          >
            <Icon name="minus" />
          </button>
          <button
            type="button"
            className={`image-viewer-btn is-text${mode === 'fit' ? ' is-on' : ''}`}
            onClick={applyFit}
            disabled={!hasImage}
            title="适应窗口（0）"
          >
            适应
          </button>
          <span className="image-viewer-zoom" aria-live="polite">
            {scalePercent(scale)}%
          </span>
          <button
            type="button"
            className="image-viewer-btn"
            onClick={() => zoomBy(ZOOM_STEP)}
            disabled={!hasImage || scale >= MAX_IMAGE_SCALE - SCALE_EPSILON}
            title="放大（+）"
            aria-label="放大图片"
          >
            <Icon name="plus" />
          </button>
          <span className="image-viewer-sep" aria-hidden="true" />
          <button
            type="button"
            className={`image-viewer-btn is-text${mode === 'actual' ? ' is-on' : ''}`}
            onClick={applyActual}
            disabled={!hasImage}
            title="原始尺寸（1）"
          >
            1:1
          </button>
        </div>
        <span className="image-viewer-hint">
          滚轮缩放 · 拖动平移 · ← / → 切换图片 · 双击 1:1 / 适应 · Esc 关闭
        </span>
      </footer>
    </div>
  )
}
