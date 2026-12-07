import { app, BrowserWindow, ipcMain, nativeTheme, screen } from 'electron'
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { IPC, type ResultPayload } from '@shared/types'
import { getConfig } from './config'
import { baseWindowOptions, loadPage } from './windows'

// One panel for every translation source: selection, capture OCR and manual input.
const WIDTH = 520
const HEIGHT = 470

let win: BrowserWindow | null = null
let lastPayload: ResultPayload | null = null
let pinned = false
// An Alt+M panel stays up when focus moves away, so text can be copied from
// another window. A result pushed by a shortcut keeps the old auto-hide behaviour.
let keepalive = false
// hide() fires blur. While a capture overlay is up that must not trigger the
// auto-hide path, otherwise the panel is destroyed and cannot be restored.
let captureSuspend = false
// Kept warm after the first use: booting a renderer costs ~150-400ms, which is
// a large share of a selection translation. The window is hidden, not destroyed.
let warm = false

const newId = (): string => crypto.randomUUID()
const log = (message: string): void => console.log(`[hts] ${message}`)

/** The window pulls its first payload after mount, avoiding a push race. */
export function initResultIpc(): void {
  ipcMain.handle(IPC.RESULT_GET, () => lastPayload)
}

function createWindow(): BrowserWindow {
  const startedAt = Date.now()
  const created = new BrowserWindow({
    ...baseWindowOptions,
    // Show Hts in the Windows taskbar while a translation result is visible.
    skipTaskbar: process.platform !== 'win32',
    width: WIDTH,
    height: HEIGHT,
    minWidth: 420,
    minHeight: 340,
    resizable: true,
    transparent: false,
    hasShadow: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e1524' : '#f6f9fe',
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    title: 'Hts 翻译'
  })
  created.setAlwaysOnTop(true, 'floating')
  created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  created.webContents.once('did-finish-load', () => {
    if (!created.isDestroyed() && lastPayload) {
      created.webContents.send(IPC.RESULT_SHOW, lastPayload)
    }
  })
  created.once('ready-to-show', () => {
    warm = true
    log(`window: renderer ready in ${Date.now() - startedAt}ms (kept warm)`)
  })
  created.on('blur', () => {
    if (captureSuspend) return
    if (pinned || keepalive || !getConfig().general.autoHideResult) return
    if (!created.isDestroyed()) closeResult()
  })
  created.on('closed', () => {
    if (win === created) win = null
    warm = false
    pinned = false
    keepalive = false
  })

  loadPage(created, 'result')
  return created
}

function placeNearCursor(target: BrowserWindow): void {
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const area = display.workArea
  let x = cursor.x + 18
  let y = cursor.y + 18
  if (x + WIDTH > area.x + area.width) x = cursor.x - WIDTH - 18
  if (y + HEIGHT > area.y + area.height) y = cursor.y - HEIGHT - 18
  x = Math.max(area.x + 8, Math.min(x, area.x + area.width - WIDTH - 8))
  y = Math.max(area.y + 8, Math.min(y, area.y + area.height - HEIGHT - 8))
  target.setPosition(Math.round(x), Math.round(y))
}

export function showResult(
  payload: ResultPayload,
  options: { keepalive?: boolean } = {}
): void {
  // Every payload carries the active language pair so the panel's language
  // selectors always match the pair used for this translation.
  const cfg = getConfig().translate
  lastPayload = { ...payload }
  if (!lastPayload.sourceLang) lastPayload.sourceLang = cfg.sourceLang
  if (!lastPayload.targetLang) lastPayload.targetLang = cfg.targetLang
  keepalive = options.keepalive === true

  // A real pin: while pinned the window keeps both its position and its pinned
  // level until the user releases it. Only un-pinned results follow the cursor.
  const keepPosition = pinned
  const isNew = !win || win.isDestroyed()
  // Showing a result ends any capture-hide state; otherwise the panel would be
  // immune to auto-hide for the rest of the session.
  captureSuspend = false
  if (isNew) win = createWindow()
  const target = win!
  if (isNew) log('window: created for first result')
  else log(`window: reused (warm=${warm})`)
  if (keepPosition) log('result: pinned, keeping window position')
  else placeNearCursor(target)
  target.setAlwaysOnTop(true, keepPosition ? 'screen-saver' : 'floating')

  // Not warm yet (fresh window, or the prewarm is still booting): wait for the
  // first paint so the window never flashes empty, but never hang forever if
  // the renderer failed to load.
  if (!warm) {
    let revealed = false
    const reveal = (): void => {
      if (revealed || target.isDestroyed()) return
      revealed = true
      target.show()
      target.focus()
    }
    target.once('ready-to-show', reveal)
    setTimeout(reveal, 1_200).unref?.()
    return
  }

  if (!target.webContents.isLoading()) {
    target.webContents.send(IPC.RESULT_SHOW, lastPayload)
  }
  target.show()
  target.focus()
}

/**
 * Alt+M: bring up the same panel for manual input. If it is already open we
 * only focus it — never wipe text the user is editing. If it was closed, open
 * a fresh empty panel that survives focus changes.
 */
export function showPanel(): void {
  // Only reuse what the user can actually see: a hidden window may still hold
  // the previous translation, and Alt+M is meant to open an empty panel.
  if (win && !win.isDestroyed() && win.isVisible()) {
    keepalive = true
    win.show()
    win.focus()
    log('panel: brought forward')
    return
  }
  showResult({ id: newId(), kind: 'manual', sourceText: '' }, { keepalive: true })
}

/**
 * A pinned or keepalive translation panel is always-on-top and would float
 * above the frozen screen during a capture. Hide it for the duration of the
 * overlay; showResult() brings it forward again on a successful translation.
 */
export function hideResultForCapture(): boolean {
  if (!win || win.isDestroyed() || !win.isVisible()) return false
  captureSuspend = true
  win.hide()
  return true
}

export function restoreResultAfterCapture(): void {
  captureSuspend = false
  if (win && !win.isDestroyed() && !win.isVisible()) win.showInactive()
}

export function updateResult(patch: Partial<ResultPayload>): void {
  if (!lastPayload) return
  lastPayload = { ...lastPayload, ...patch }
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) {
    win.webContents.send(IPC.RESULT_UPDATE, lastPayload)
  }
}

export function getLastResult(): ResultPayload | null {
  return lastPayload
}

export function setPinned(value: boolean): void {
  pinned = value
  // Pinning also raises the window a level, so it stays readable above other
  // floating panels while the user keeps working underneath.
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(true, value ? 'screen-saver' : 'floating')
  }
  log(`result: pinned=${value}`)
}

export function closeResult(): void {
  pinned = false
  keepalive = false
  captureSuspend = false
  if (!win || win.isDestroyed()) {
    win = null
    return
  }
  // Hide, do not destroy: booting a renderer (load index.html + parse ~570KB of
  // JS + React mount) costs 150-400ms, and that cost lands exactly on the next
  // shortcut press. Keeping one hidden window alive trades ~60-90MB of RAM for
  // an instant second translation.
  win.hide()
}

/** Real teardown, used when the process is going away. */
export function destroyResult(): void {
  if (win && !win.isDestroyed()) win.destroy()
  win = null
  warm = false
  pinned = false
  keepalive = false
  captureSuspend = false
}

/**
 * Build the result window invisibly at startup so the very first selection is
 * already warm. Called from bootstrap after the app is ready; failures are
 * harmless (the window is simply created on demand).
 */
export function prewarmResultWindow(): void {
  if (win && !win.isDestroyed()) return
  win = createWindow()
  log('window: prewarming hidden result window')
}

/** System TTS; best-effort, never blocks the translation flow. */
export async function speak(text: string): Promise<void> {
  if (!text.trim()) return
  const file = path.join(app.getPath('temp'), `hts-speak-${Date.now()}.txt`)
  await fs.writeFile(file, text, 'utf-8')
  const cleanup = () => fs.unlink(file).catch(() => {})

  if (process.platform === 'darwin') {
    execFile('say', ['-v', 'Ting-Ting', '-f', file], (error) => {
      if (error) execFile('say', ['-f', file], () => cleanup())
      else cleanup()
    })
    return
  }
  if (process.platform === 'win32') {
    const script =
      'Add-Type -AssemblyName System.Speech; ' +
      `$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ` +
      `$s.Speak([IO.File]::ReadAllText('${file.replace(/'/g, "''")}'));`
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], () => cleanup())
    return
  }
  cleanup()
}
