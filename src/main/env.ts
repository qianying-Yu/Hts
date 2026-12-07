import { app } from 'electron'
import path from 'node:path'

/** Repo root in dev, asar root when packaged. */
export const projectRoot = path.resolve(__dirname, '..', '..')

export function resourcePath(...parts: string[]): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, ...parts)
    : path.join(projectRoot, 'resources', ...parts)
}

export const helperPath = resourcePath('ocr', 'hts-helper')
export const tessdataPath = resourcePath('tessdata')
export const trayIconPath = resourcePath('tray', 'tray.png')
export const trayTemplatePath = resourcePath('tray', 'trayTemplate.png')
export const appIconPath = resourcePath('icon.png')
export const windowIconPath = process.platform === 'win32'
  ? resourcePath('icon.ico')
  : appIconPath

export function tempImagePath(name = 'capture'): string {
  return path.join(app.getPath('temp'), `hts-${name}-${Date.now()}.png`)
}
