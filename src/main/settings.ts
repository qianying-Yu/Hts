import { BrowserWindow, nativeTheme, screen } from 'electron'
import { windowIconPath } from './env'
import { baseWindowOptions, loadPage } from './windows'

const WIDTH = 880
const HEIGHT = 640

let win: BrowserWindow | null = null

export function showSettings(): void {
  if (win && !win.isDestroyed()) {
    win.show()
    win.focus()
    return
  }

  const area = screen.getPrimaryDisplay().workArea
  win = new BrowserWindow({
    ...baseWindowOptions,
    skipTaskbar: false,
    width: WIDTH,
    height: HEIGHT,
    minWidth: 720,
    minHeight: 520,
    resizable: true,
    transparent: false,
    hasShadow: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#070a12' : '#eaf0fa',
    title: 'Hts',
    icon: windowIconPath,
    x: Math.round(area.x + (area.width - WIDTH) / 2),
    y: Math.round(area.y + (area.height - HEIGHT) / 2)
  })

  win.on('closed', () => {
    if (win && win.isDestroyed()) win = null
  })
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  loadPage(win, 'index')
  win.show()
  win.focus()
}

export function toggleSettings(): void {
  if (win && !win.isDestroyed() && win.isVisible()) {
    win.hide()
    return
  }
  showSettings()
}

/**
 * Hide the settings window while a capture overlay is up. Electron activates
 * the whole app when the overlay takes focus, which otherwise drags this
 * window to the front (and bakes it into the frozen screenshot).
 *
 * There is deliberately NO restore counterpart: the settings window is a
 * tray-only surface that the user opens explicitly. A shortcut-triggered
 * capture must never surface it, so once hidden it stays hidden until the
 * user picks it from the tray menu (or presses Alt+H).
 */
export function hideSettings(): boolean {
  if (!win || win.isDestroyed() || !win.isVisible()) return false
  win.hide()
  return true
}

export function minimizeSettings(): void {
  if (win && !win.isDestroyed()) win.minimize()
}

export function closeSettings(): void {
  if (win && !win.isDestroyed()) win.close()
  win = null
}
