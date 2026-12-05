import type { RefObject } from 'react'

interface Props {
  value: string
  dirty: boolean
  onChange(value: string): void
  onSave(): void
  /** 粘贴图片：由上层负责写盘并把 Markdown 插回源码 */
  onPasteImage(file: File, range: { start: number; end: number }): void
  textareaRef: RefObject<HTMLTextAreaElement | null>
  mirrorRef: RefObject<HTMLDivElement | null>
}

export function Editor({ value, dirty, onChange, onSave, onPasteImage, textareaRef, mirrorRef }: Props) {
  const lines = value.split('\n')

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    // 截图/复制的图片在剪贴板里是 file 项；getAsFile 必须在事件同步阶段调用
    let file: File | null = null
    for (const item of Array.from(event.clipboardData?.items ?? [])) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
      file = item.getAsFile()
      if (file) break
    }
    if (!file) {
      file =
        Array.from(event.clipboardData?.files ?? []).find((entry) =>
          entry.type.startsWith('image/'),
        ) ?? null
    }
    if (!file) return

    event.preventDefault()
    const element = event.currentTarget
    onPasteImage(file, { start: element.selectionStart, end: element.selectionEnd })
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      onSave()
      return
    }

    if (event.key === 'Tab') {
      event.preventDefault()
      const element = event.currentTarget
      const start = element.selectionStart
      const end = element.selectionEnd
      onChange(`${value.slice(0, start)}  ${value.slice(end)}`)
      requestAnimationFrame(() => {
        element.selectionStart = start + 2
        element.selectionEnd = start + 2
      })
    }
  }

  return (
    <section className="editor" aria-label="Markdown 源码">
      <header className="editor-head">
        <span className="editor-title">源码</span>
        {dirty && <span className="editor-dirty">未保存</span>}
        <span className="editor-hint">
          可粘贴图片 · <kbd>Ctrl</kbd> / <kbd>⌘</kbd> + <kbd>S</kbd> 保存
        </span>
      </header>

      <div className="editor-body">
        <textarea
          ref={textareaRef}
          className="editor-input"
          value={value}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          aria-label="Markdown 源码编辑区"
        />
        <div className="editor-mirror" ref={mirrorRef} aria-hidden="true">
          {lines.map((line, index) => (
            <div key={index}>{line === '' ? '\u200b' : line}</div>
          ))}
        </div>
      </div>
    </section>
  )
}
