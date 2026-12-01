import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  languageLabel,
  type HtsConfig,
  type ResultKind,
  type ResultPayload
} from '@shared/types'
import '../app.css'
import { HLogo } from './HLogo'
import { Icon } from './icons'
import { Select } from './select'
import { initTheme } from './theme'

const KIND_LABEL: Record<ResultKind, string> = {
  selection: '划词翻译',
  screenshot: '截图翻译',
  ocr: '截图识别',
  manual: '翻译框'
}

interface LangPair {
  sourceLang: string
  targetLang: string
}

/**
 * The single translation surface. Selection, capture OCR and Alt+M all land
 * here: the source text is always editable, the language pair is always
 * selectable, and the window can be pinned. Editing + Enter re-translates,
 * which is exactly the manual-translation flow without a second window.
 */
function TranslatePanel(): React.ReactElement {
  const [payload, setPayload] = useState<ResultPayload | null>(null)
  const [config, setLocalConfig] = useState<HtsConfig | null>(null)
  const [pair, setPair] = useState<LangPair>({ sourceLang: 'auto', targetLang: 'zh-CN' })
  const [draft, setDraft] = useState('')
  const [pinned, setPinned] = useState(false)
  const [copied, setCopied] = useState(false)
  const dirtyRef = useRef(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const busy = !!payload?.loading

  const applyPayload = useCallback((next: ResultPayload, reset: boolean) => {
    setPayload(next)
    if (reset) {
      // A fresh result (new id) replaces the editor contents.
      dirtyRef.current = false
      setDraft(next.sourceText ?? '')
      if (next.sourceLang && next.targetLang) {
        setPair({ sourceLang: next.sourceLang, targetLang: next.targetLang })
      }
    } else if (next.sourceText) {
      // OCR fills the source after the panel is already open. Only mirror it
      // into the editor while the user has not started typing.
      setDraft((prev) => (dirtyRef.current || prev ? prev : next.sourceText))
    }
  }, [])

  useEffect(() => {
    void window.hts.getConfig().then((next) => {
      setLocalConfig(next)
      setPair({
        sourceLang: next.translate.sourceLang || 'auto',
        targetLang: next.translate.targetLang || 'zh-CN'
      })
      inputRef.current?.focus()
    })
    void window.hts.getResult().then((initial) => {
      if (initial) applyPayload(initial, true)
    })
    const offShow = window.hts.onResultShow((next) => applyPayload(next, true))
    const offUpdate = window.hts.onResultUpdate((next) => applyPayload(next, false))
    const offConfig = window.hts.onConfigChanged((next) => {
      setLocalConfig(next)
      setPair({
        sourceLang: next.translate.sourceLang || 'auto',
        targetLang: next.translate.targetLang || 'zh-CN'
      })
    })
    return () => {
      offShow()
      offUpdate()
      offConfig()
    }
  }, [applyPayload])

  const run = useCallback(() => {
    const input = draft.trim()
    if (!input || busy) return
    void window.hts.translate(input, pair)
  }, [draft, busy, pair])

  // Bound once, so the key handler reads the latest `run` through a ref.
  const runRef = useRef(run)
  useEffect(() => {
    runRef.current = run
  }, [run])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        window.hts.closeResult()
        return
      }
      // App-wide rule: plain Enter submits. Shift+Enter inserts a newline, and
      // Enter is never stolen from an IME candidate list or a select / button.
      if (
        event.key === 'Enter' &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.isComposing &&
        event.keyCode !== 229
      ) {
        const target = event.target as HTMLElement | null
        if (target instanceof HTMLButtonElement || target instanceof HTMLSelectElement) return
        event.preventDefault()
        runRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const patchLang = async (patch: Partial<LangPair>): Promise<void> => {
    const next = { ...pair, ...patch }
    setPair(next)
    if (!config) return
    // Shared with the capture overlay and settings, so the pair sticks across
    // every entry point.
    const saved = await window.hts.setConfig({
      translate: { ...config.translate, ...next }
    })
    setLocalConfig(saved)
  }

  const swap = (): void => {
    if (pair.sourceLang === 'auto') return
    void patchLang({ sourceLang: pair.targetLang, targetLang: pair.sourceLang })
  }

  const clear = (): void => {
    dirtyRef.current = false
    setDraft('')
    setPayload((prev) =>
      prev
        ? { ...prev, translated: undefined, error: undefined, phase: undefined, loading: false }
        : prev
    )
    inputRef.current?.focus()
  }

  const copy = async (text: string): Promise<void> => {
    if (!text) return
    await window.hts.copy(text)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  const togglePin = (): void => {
    const next = !pinned
    setPinned(next)
    window.hts.pinResult(next)
  }

  const meta = payload?.provider?.replace(/（[^）]*）/g, '') ?? ''
  const kindLabel = payload ? KIND_LABEL[payload.kind] : '翻译框'

  return (
    <div className="manual-shell">
      <header className="result-head">
        <HLogo size={19} className="icon" />
        <span className="title">Hts</span>
        <span className="kind">{kindLabel}</span>
        <span className="spacer" />
        <div className="result-tools">
          {pinned && <span className="pin-flag">已固定</span>}
          <button
            className={`icon-btn pin-btn ${pinned ? 'active' : ''}`}
            onClick={togglePin}
            aria-pressed={pinned}
            title={pinned ? '已固定：失焦不关闭，位置保持不动' : '固定窗口：失焦不关闭，位置保持不动'}
          >
            <Icon name="pin" size={13} />
          </button>
          <button className="icon-btn" onClick={() => window.hts.closeResult()} title="关闭 (ESC)">
            <Icon name="close" size={13} />
          </button>
        </div>
      </header>

      <div className="manual-langs">
        <Select variant="panel"
          className="manual-select"
          value={pair.sourceLang}
          onChange={(event) => void patchLang({ sourceLang: event.target.value })}
          aria-label="源语言"
        >
          {SOURCE_LANGUAGES.map((lang) => (
            <option key={lang.value} value={lang.value}>{lang.label}</option>
          ))}
        </Select>
        <button
          className="manual-swap"
          onClick={swap}
          disabled={pair.sourceLang === 'auto'}
          title={pair.sourceLang === 'auto' ? '自动检测时无法交换' : '交换语言'}
        >
          <Icon name="swap" size={15} />
        </button>
        <Select variant="panel"
          className="manual-select"
          value={pair.targetLang}
          onChange={(event) => void patchLang({ targetLang: event.target.value })}
          aria-label="目标语言"
        >
          {TARGET_LANGUAGES.map((lang) => (
            <option key={lang.value} value={lang.value}>{lang.label}</option>
          ))}
        </Select>
      </div>

      <div className="panel-source-head">
        <span>原文 / 识别结果 · 可编辑</span>
        <span className="spacer" />
        <button
          className="icon-btn"
          onClick={() => void copy(draft)}
          disabled={!draft}
          title="复制原文"
        >
          <Icon name="copy" size={13} />
        </button>
      </div>

      <textarea
        ref={inputRef}
        className="manual-input"
        value={draft}
        placeholder="粘贴或输入要翻译的文字…（Enter 翻译 · Shift+Enter 换行）"
        spellCheck={false}
        onChange={(event) => {
          dirtyRef.current = true
          setDraft(event.target.value)
        }}
      />

      <div className="manual-actions">
        <button className="btn primary" onClick={run} disabled={!draft.trim() || busy}>
          {busy ? '翻译中…' : '翻译'}
          {!busy && <span className="kbd-hint">Enter</span>}
        </button>
        <button
          className="btn ghost"
          onClick={clear}
          disabled={busy || (!draft && !payload?.translated && !payload?.error)}
        >
          清空
        </button>
        <span className="spacer" />
        <span className="manual-count">{draft.trim().length} 字</span>
      </div>

      <div className="manual-result">
        {busy && (
          <div>
            <div className="loading">
              <span className="spinner" />
              {payload?.phase ?? '处理中…'}
            </div>
            <div className="shimmer-line" style={{ width: '90%' }} />
            <div className="shimmer-line" style={{ width: '68%' }} />
          </div>
        )}
        {!busy && payload?.error && <div className="error-text">{payload.error}</div>}
        {!busy && !payload?.error && payload?.translated && (
          <>
            <div className="manual-meta">
              <span>{meta}</span>
              <span className="spacer" />
              {payload.to && <span>→ {languageLabel(payload.to)}</span>}
              <button
                className={`icon-btn ${copied ? 'copied' : ''}`}
                onClick={() => void copy(payload.translated ?? '')}
                title="复制译文"
              >
                <Icon name={copied ? 'check' : 'copy'} size={14} />
              </button>
              <button
                className="icon-btn"
                onClick={() => void window.hts.speak(payload.translated ?? '')}
                title="朗读译文"
              >
                <Icon name="speaker" size={14} />
              </button>
            </div>
            <div className="manual-translated">{payload.translated}</div>
          </>
        )}
        {!busy && !payload?.error && !payload?.translated && (
          <div className="manual-empty">
            {payload?.phase ? payload.phase : '译文会显示在这里'}
          </div>
        )}
      </div>
    </div>
  )
}

void initTheme({ glow: false })
createRoot(document.getElementById('root')!).render(<TranslatePanel />)
