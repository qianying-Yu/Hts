import { app, BrowserWindow, clipboard, ipcMain, shell } from 'electron'
import { IPC, type HtsConfig, type ShortcutAction } from '@shared/types'
import { translateCurrent, triggerAction, type LangPair } from './actions'
import { getConfig, resetConfig, setConfig } from './config'
import { getPermissions, requestAccessibility } from './permissions'
import { closeResult, setPinned, speak } from './result'
import { closeSettings, minimizeSettings } from './settings'
import { applyShortcuts, checkShortcut, getShortcutStatus, releaseShortcuts } from './shortcuts'
import { translateText } from './translate'
import {
  checkForUpdates,
  downloadUpdate,
  getAppInfo,
  getUpdateState,
  installUpdate,
  openReleases
} from './updater'

export function broadcastConfig(config: HtsConfig): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.CONFIG_CHANGED, config)
  }
}

export function registerIpc(): void {
  ipcMain.handle(IPC.TRANSLATE_TEST, (_event, text: string) =>
    translateText(text, getConfig())
  )
  ipcMain.handle(IPC.CONFIG_GET, () => getConfig())
  ipcMain.handle(IPC.CONFIG_SET, (_event, patch: Partial<HtsConfig>) => setConfig(patch))
  ipcMain.handle(IPC.CONFIG_RESET, () => resetConfig())

  ipcMain.handle(IPC.PERMISSIONS_GET, () => getPermissions())
  ipcMain.handle(IPC.PERMISSIONS_REQUEST, () => {
    requestAccessibility()
    return getPermissions()
  })

  ipcMain.handle(IPC.SHORTCUT_CHECK, (_event, accelerator: string) =>
    checkShortcut(accelerator)
  )
  ipcMain.handle(IPC.SHORTCUT_SUSPEND, () => {
    releaseShortcuts()
    return true
  })
  ipcMain.handle(IPC.SHORTCUT_RESUME, () => {
    applyShortcuts()
    return true
  })
  ipcMain.handle(IPC.SHORTCUT_STATUS, () => getShortcutStatus())
  ipcMain.handle(IPC.ACTION_TRIGGER, (_event, action: ShortcutAction) => {
    void triggerAction(action)
    return true
  })

  ipcMain.handle(IPC.RESULT_COPY, async (_event, text: string) => {
    await clipboard.writeText(text)
    return true
  })
  ipcMain.handle(IPC.RESULT_SPEAK, (_event, text: string) => {
    void speak(text)
    return true
  })
  ipcMain.handle(IPC.PANEL_TRANSLATE, (_event, text: string, pair?: LangPair) => {
    void translateCurrent(text, pair)
    return true
  })
  ipcMain.on(IPC.RESULT_CLOSE, () => closeResult())
  ipcMain.on(IPC.RESULT_PIN, (_event, value: boolean) => setPinned(value))

  ipcMain.handle(IPC.WINDOW_CLOSE, () => {
    closeSettings()
    return true
  })
  ipcMain.handle(IPC.WINDOW_MINIMIZE, () => {
    minimizeSettings()
    return true
  })
  ipcMain.handle(IPC.APP_QUIT, () => {
    app.quit()
    return true
  })
  ipcMain.handle(IPC.OPEN_EXTERNAL, (_event, url: string) => {
    void shell.openExternal(url)
    return true
  })

  ipcMain.handle(IPC.APP_INFO, () => getAppInfo())
  ipcMain.handle(IPC.UPDATE_GET_STATE, () => getUpdateState())
  ipcMain.handle(IPC.UPDATE_CHECK, () => checkForUpdates())
  ipcMain.handle(IPC.UPDATE_DOWNLOAD, () => downloadUpdate())
  ipcMain.handle(IPC.UPDATE_INSTALL, () => installUpdate())
  ipcMain.handle(IPC.UPDATE_OPEN_RELEASES, () => openReleases())
}
