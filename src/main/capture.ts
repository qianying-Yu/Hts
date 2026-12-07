import {
  BrowserWindow,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  ipcMain,
  screen,
  systemPreferences,
  type Display,
  type NativeImage
} from 'electron'
import fs from 'node:fs/promises'
import {
  captureErrorText,
  captureFailureMessage,
  type ScreenPermission
} from '@shared/capture-error'
import { IPC, type CaptureDisplay, type CaptureRect } from '@shared/types'
import { tempImagePath } from './env'
import { hideResultForCapture, restoreResultAfterCapture } from './result'
import { hideSettings } from './settings'
import { baseWindowOptions, loadPage } from './windows'

export interface CapturedImage {
  path: string
  image: NativeImage
  /** Language pair chosen in the capture bar, if the overlay supplied one. */
  sourceLang?: string
  targetLang?: string
}

const log = (message: string): void => console.log(`[hts] ${message}`)

/**
 * Screen Recording is a TCC grant evaluated when the process starts. Reading
 * it here separates "checkbox not ticked" from "grant exists but the bundle
 * has no code identity for TCC to bind to" — two failures with the same raw
 * desktopCapturer error.
 */
function screenPermission(): ScreenPermission {
  if (process.platform !== 'darwin') return 'not-required'
  try {
    return systemPreferences.getMediaAccessStatus('screen') as ScreenPermission
  } catch {
    return 'unknown'
  }
}

let active = false
let windows: BrowserWindow[] = []
let pending: ((rect: CaptureRect | null) => void) | null = null
let displayList: Display[] = []
let thumbnails = new Map<number, NativeImage>()
let currentDisplays: CaptureDisplay[] = []
const displayIndexByWebContents = new Map<number, number>()

interface SuspendedWindows {
  settingsHidden: boolean
  resultHidden: boolean
}
let suspended: SuspendedWindows | null = null

/**
 * Only the capture overlay may be on screen while the user drags a region.
 * Electron activates the whole app when the overlay takes focus, which would
 * otherwise drag the settings window and any pinned/keepalive result panel to
 * the front — and desktopCapturer would bake them into the frozen background.
 * All four capture entry points (Alt+S / Alt+O / Alt+C / no-selection) funnel
 * through startCapture(), so this is the single place to enforce it.
 *
 * The settings window is hidden but NEVER restored here. Opening it is an
 * explicit tray action; a shortcut must not pop the persistent "main UI".
 */
function suspendHtsWindows(): SuspendedWindows {
  suspended = {
    settingsHidden: hideSettings(),
    resultHidden: hideResultForCapture()
  }
  return suspended
}

/** Idempotent: called from the startCapture finally and from cancelCapture(). */
function resumeHtsWindows(): void {
  if (!suspended) return
  // Only a pinned/keepalive translation panel comes back. The settings window
  // stays hidden on purpose (see suspendHtsWindows).
  if (suspended.resultHidden) restoreResultAfterCapture()
  suspended = null
}

export function initCaptureIpc(): void {
  // The overlay pulls its screenshot after mount, avoiding a push race.
  ipcMain.handle(IPC.CAPTURE_GET_INIT, (event) => ({
    displays: currentDisplays,
    myIndex: displayIndexByWebContents.get(event.sender.id) ?? 0
  }))
  ipcMain.on(IPC.CAPTURE_RESULT, (_event, rect: CaptureRect) => {
    pending?.(rect)
    pending = null
  })
  ipcMain.on(IPC.CAPTURE_CANCEL, () => {
    pending?.(null)
    pending = null
  })
}

function closeAll(): void {
  for (const win of windows) {
    if (!win.isDestroyed()) win.destroy()
  }
  windows = []
}

function matchSource(
  display: Display,
  index: number,
  sources: Electron.DesktopCapturerSource[]
): Electron.DesktopCapturerSource | undefined {
  const byId = sources.find((s) => s.display_id === String(display.id))
  return byId ?? sources[index]
}

export async function startCapture(): Promise<CapturedImage | null> {
  if (active) {
    log('capture: already active, ignoring request')
    return null
  }
  active = true
  displayList = screen.getAllDisplays()
  const permission = screenPermission()
  log(`capture: start, ${displayList.length} display(s), screen permission=${permission}`)

  const state = suspendHtsWindows()
  if (state.settingsHidden || state.resultHidden) {
    // win.hide() is async at the compositor level; without a short wait the
    // just-hidden windows still show up in the desktopCapturer snapshot.
    await new Promise((resolve) => setTimeout(resolve, 140))
    log(`capture: hid Hts windows (settings=${state.settingsHidden}, result=${state.resultHidden})`)
  }

  try {
    const maxWidth = Math.max(...displayList.map((d) => Math.round(d.bounds.width * d.scaleFactor)))
    const maxHeight = Math.max(...displayList.map((d) => Math.round(d.bounds.height * d.scaleFactor)))

    let sources: Electron.DesktopCapturerSource[]
    try {
      sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: maxWidth, height: maxHeight },
        fetchWindowIcons: false
      })
    } catch (error) {
      const detail = captureErrorText(error)
      log(`capture: desktopCapturer failed (permission=${permission}): ${detail}`)
      throw new Error(captureFailureMessage(permission, detail))
    }

    if (!sources.length) {
      log(`capture: getSources returned no sources (permission=${permission})`)
      throw new Error(captureFailureMessage(permission, '未返回任何屏幕源'))
    }

    thumbnails = new Map()
    const primaryId = screen.getPrimaryDisplay().id
    const displays: CaptureDisplay[] = []

    for (let i = 0; i < displayList.length; i++) {
      const display = displayList[i]
      const source = matchSource(display, i, sources)
      if (!source) continue
      const thumb = source.thumbnail
      if (thumb.isEmpty()) continue
      thumbnails.set(i, thumb)
      displays.push({
        index: i,
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        scaleFactor: display.scaleFactor,
        imageDataUrl: thumb.toDataURL(),
        primary: display.id === primaryId
      })
    }

    if (!displays.length) {
      throw new Error(`屏幕画面为空（屏幕录制权限：${permission}），请检查权限后彻底退出应用再重开`)
    }
    currentDisplays = displays

    for (const display of displays) {
      const win = new BrowserWindow({
        ...baseWindowOptions,
        x: display.x,
        y: display.y,
        width: display.width,
        height: display.height,
        // Cover the Windows taskbar so it does not look like a second bottom bar.
        fullscreen: process.platform === 'win32',
        movable: false,
        enableLargerThanScreen: true,
        alwaysOnTop: true,
        title: `Hts Capture ${display.index}`
      })
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      displayIndexByWebContents.set(win.webContents.id, display.index)
      // Reveal only once the frozen screenshot is painted, otherwise the user
      // stares at a transparent overlay and assumes the shortcut did nothing.
      const reveal = (): void => {
        if (win.isDestroyed() || win.isVisible()) return
        win.show()
        win.focus()
      }
      win.once('ready-to-show', reveal)
      // Fallback: never let a missed event leave the screen without an overlay.
      setTimeout(reveal, 1200)
      loadPage(win, 'capture', `?index=${display.index}`)
      windows.push(win)
    }
    log(`capture: overlay created on ${windows.length} display(s), waiting for drag`)

    const rect = await new Promise<CaptureRect | null>((resolve) => {
      pending = resolve
      // Never leave the overlay stuck on screen if the renderer fails to load.
      setTimeout(() => {
        if (pending === resolve) {
          pending = null
          resolve(null)
        }
      }, 90_000)
    })

    if (!rect || rect.width < 8 || rect.height < 8) {
      log('capture: no region selected')
      return null
    }
    log(`capture: region ${Math.round(rect.width)}x${Math.round(rect.height)} on display ${rect.displayIndex}`)

    const thumb = thumbnails.get(rect.displayIndex)
    const display = displayList[rect.displayIndex]
    if (!thumb || !display) return null

    const size = thumb.getSize()
    const scaleX = size.width / display.bounds.width
    const scaleY = size.height / display.bounds.height
    const x = Math.max(0, Math.min(size.width - 1, Math.round(rect.x * scaleX)))
    const y = Math.max(0, Math.min(size.height - 1, Math.round(rect.y * scaleY)))
    const width = Math.max(1, Math.min(size.width - x, Math.round(rect.width * scaleX)))
    const height = Math.max(1, Math.min(size.height - y, Math.round(rect.height * scaleY)))

    const cropped = thumb.crop({ x, y, width, height })
    const file = tempImagePath()
    await fs.writeFile(file, cropped.toPNG())
    log(`capture: cropped ${cropped.getSize().width}x${cropped.getSize().height}`)
    return {
      path: file,
      image: cropped,
      sourceLang: rect.sourceLang,
      targetLang: rect.targetLang
    }
  } finally {
    resumeHtsWindows()
    pending = null
    closeAll()
    active = false
    thumbnails = new Map()
    currentDisplays = []
    displayIndexByWebContents.clear()
  }
}

export function cancelCapture(): void {
  pending?.(null)
  pending = null
  closeAll()
  active = false
  currentDisplays = []
  displayIndexByWebContents.clear()
  resumeHtsWindows()
}

export async function writeImageToClipboard(image: NativeImage): Promise<void> {
  const blob = new Blob([image.toPNG()], { type: 'image/png' })
  await clipboard.write([new ClipboardItem({ 'image/png': blob })])
}
