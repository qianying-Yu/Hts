import { BrowserWindow } from 'electron'
import path from 'node:path'
import { windowIconPath } from './env'

export type PageName = 'index' | 'result' | 'capture'

const isDev = !!process.env['ELECTRON_RENDERER_URL']

export function loadPage(win: BrowserWindow, page: PageName, query = ''): void {
  if (isDev) {
    const base = process.env['ELECTRON_RENDERER_URL']!.replace(/\/$/, '')
    win.loadURL(`${base}/${page}.html${query}`)
  } else {
    // out/main -> out/renderer
    const file = path.join(__dirname, '..', 'renderer', `${page}.html`)
    win.loadFile(file, { search: query.replace(/^\?/, '') })
  }
}

export const baseWindowOptions = {
  show: false,
  frame: false,
  transparent: true,
  resizable: false,
  skipTaskbar: true,
  hasShadow: false,
  // macOS takes the icon from the bundle, so this only affects Windows/Linux
  // taskbar + Alt-Tab. Without it a dev build shows the Electron atom logo.
  icon: windowIconPath,
  webPreferences: {
    preload: path.join(__dirname, '..', 'preload', 'index.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false
  }
} as const
