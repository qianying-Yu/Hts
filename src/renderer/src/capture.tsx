import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SOURCE_LANGUAGES, TARGET_LANGUAGES } from '@shared/types'
import '../app.css'
import { Select } from './select'

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Loupe geometry: edge length in CSS px, magnification, and cursor offset. */
const LOUPE_SIZE = 132
const LOUPE_ZOOM = 4.2
const LOUPE_GAP = 22
const SCREEN_EDGE = 10

function CaptureApp(): React.ReactElement {
  const [background, setBackground] = useState('')
  const [rect, setRect] = useState<Rect | null>(null)
  const [pressed, setPressed] = useState(false)
  const [cursor, setCursor] = useState({ x: 0, y: 0, inside: false })
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight })
  // Auto-detect → Chinese by default; config supplies the real initial values
  // shortly after mount, and the pair is remembered for the next capture.
  const [sourceLang, setSourceLang] = useState('auto')
  const [targetLang, setTargetLang] = useState('zh-CN')
  const origin = useRef<{ x: number; y: number } | null>(null)
  const displayIndex = useRef(0)
  const langs = useRef({ sourceLang: 'auto', targetLang: 'zh-CN' })

  useEffect(() => {
    langs.current = { sourceLang, targetLang }
  }, [sourceLang, targetLang])

  useEffect(() => {
    void window.hts.getCaptureInit().then(({ displays, myIndex }) => {
      displayIndex.current = myIndex
      const display = displays.find((item) => item.index === myIndex) ?? displays[0]
      if (display) setBackground(display.imageDataUrl)
    })
    void window.hts.getConfig().then((config) => {
      setSourceLang(config.translate.sourceLang || 'auto')
      setTargetLang(config.translate.targetLang || 'zh-CN')
    })

    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return
      // The language bar is interactive; a click there must not start a selection.
      if ((event.target as HTMLElement | null)?.closest?.('.capture-bar')) return
      origin.current = { x: event.clientX, y: event.clientY }
      setPressed(true)
      setRect({ x: event.clientX, y: event.clientY, width: 0, height: 0 })
    }

    const onMouseMove = (event: MouseEvent) => {
      setCursor({ x: event.clientX, y: event.clientY, inside: true })
      const start = origin.current
      if (!start) return
      setRect({
        x: Math.min(start.x, event.clientX),
        y: Math.min(start.y, event.clientY),
        width: Math.abs(event.clientX - start.x),
        height: Math.abs(event.clientY - start.y)
      })
    }

    const onMouseUp = (event: MouseEvent) => {
      setPressed(false)
      const start = origin.current
      if (!start) return
      origin.current = null
      const width = Math.abs(event.clientX - start.x)
      const height = Math.abs(event.clientY - start.y)
      if (width < 8 || height < 8) {
        setRect(null)
        return
      }
      window.hts.sendCaptureResult({
        displayIndex: displayIndex.current,
        x: Math.min(start.x, event.clientX),
        y: Math.min(start.y, event.clientY),
        width,
        height,
        sourceLang: langs.current.sourceLang,
        targetLang: langs.current.targetLang
      })
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') window.hts.sendCaptureCancel()
    }

    const preventMenu = (event: MouseEvent) => event.preventDefault()
    const onLeave = () => setCursor((prev) => ({ ...prev, inside: false }))

    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('contextmenu', preventMenu)
    window.addEventListener('mouseleave', onLeave)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('contextmenu', preventMenu)
      window.removeEventListener('mouseleave', onLeave)
    }
  }, [])

  const { width: vw, height: vh } = viewport
  const sel = rect && rect.width > 0 && rect.height > 0 ? rect : null

  // The loupe follows the pointer, flipping to the other side near an edge so
  // it never leaves the screen or covers the pixel under the cursor.
  let loupeX = cursor.x + LOUPE_GAP
  let loupeY = cursor.y + LOUPE_GAP
  if (loupeX + LOUPE_SIZE > vw - SCREEN_EDGE) loupeX = cursor.x - LOUPE_GAP - LOUPE_SIZE
  if (loupeY + LOUPE_SIZE > vh - SCREEN_EDGE) loupeY = cursor.y - LOUPE_GAP - LOUPE_SIZE
  loupeX = Math.max(SCREEN_EDGE, Math.min(vw - LOUPE_SIZE - SCREEN_EDGE, loupeX))
  loupeY = Math.max(SCREEN_EDGE, Math.min(vh - LOUPE_SIZE - SCREEN_EDGE, loupeY))

  // Keep the pixel under the cursor at the centre of the magnified image.
  const loupeOffsetX = -(cursor.x * LOUPE_ZOOM - LOUPE_SIZE / 2)
  const loupeOffsetY = -(cursor.y * LOUPE_ZOOM - LOUPE_SIZE / 2)
  const showLoupe = cursor.inside && !pressed && !!background

  const sizeBelow = sel ? sel.y + sel.height + 40 < vh : true
  const sizeTop = sel ? (sizeBelow ? sel.y + sel.height + 10 : Math.max(4, sel.y - 34)) : 0

  return (
    <div className="capture-root">
      <div
        className="capture-bg"
        style={background ? { backgroundImage: `url(${background})` } : { background: '#0b101b' }}
      />

      {/* No dimming layer: the frozen screen stays at full brightness, exactly
          like Bob. Only the selection itself is tinted. */}
      {sel && (
        <>
          <div
            className="capture-selection"
            style={{ left: sel.x, top: sel.y, width: sel.width, height: sel.height }}
          />
          <div className="capture-size" style={{ left: sel.x, top: sizeTop }}>
            {Math.round(sel.width)} × {Math.round(sel.height)}
          </div>
        </>
      )}

      {showLoupe && (
        <div
          className="capture-loupe"
          style={{ left: loupeX, top: loupeY, width: LOUPE_SIZE, height: LOUPE_SIZE }}
        >
          <img
            className="capture-loupe-img"
            src={background}
            alt=""
            draggable={false}
            style={{
              width: vw * LOUPE_ZOOM,
              height: vh * LOUPE_ZOOM,
              transform: `translate3d(${loupeOffsetX}px, ${loupeOffsetY}px, 0)`
            }}
          />
          <span className="capture-loupe-h" />
          <span className="capture-loupe-v" />
          <span className="capture-loupe-pos">
            {Math.round(cursor.x)}, {Math.round(cursor.y)}
          </span>
        </div>
      )}

      <div className="capture-hint">
        移动查看放大区域 · 拖拽框选 · <b>ESC</b> 取消
      </div>
      <div className="capture-bar">
        <span className="capture-bar-label">翻译</span>
        <Select variant="capture"
          className="capture-select"
          value={sourceLang}
          onChange={(event) => setSourceLang(event.target.value)}
        >
          {SOURCE_LANGUAGES.map((lang) => (
            <option key={lang.value} value={lang.value}>{lang.label}</option>
          ))}
        </Select>
        <span className="capture-bar-arrow">→</span>
        <Select variant="capture"
          className="capture-select"
          value={targetLang}
          onChange={(event) => setTargetLang(event.target.value)}
        >
          {TARGET_LANGUAGES.map((lang) => (
            <option key={lang.value} value={lang.value}>{lang.label}</option>
          ))}
        </Select>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<CaptureApp />)
