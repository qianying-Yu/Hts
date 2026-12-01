import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IPC,
  type CaptureRect,
  type HtsConfig,
  type ResultPayload,
  type ShortcutAction
} from '@shared/types'
import type { CaptureInitPayload, HtsApi } from '@shared/api'
import type { UpdateState } from '@shared/update'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: HtsApi = {
  platform: process.platform,

  getConfig: () => ipcRenderer.invoke(IPC.CONFIG_GET),
  setConfig: (patch: Partial<HtsConfig>) => ipcRenderer.invoke(IPC.CONFIG_SET, patch),
  resetConfig: () => ipcRenderer.invoke(IPC.CONFIG_RESET),
  onConfigChanged: (callback) => subscribe<HtsConfig>(IPC.CONFIG_CHANGED, callback),

  getPermissions: () => ipcRenderer.invoke(IPC.PERMISSIONS_GET),
  requestPermissions: () => ipcRenderer.invoke(IPC.PERMISSIONS_REQUEST),

  checkShortcut: (accelerator: string) => ipcRenderer.invoke(IPC.SHORTCUT_CHECK, accelerator),
  getShortcutStatus: () => ipcRenderer.invoke(IPC.SHORTCUT_STATUS),
  suspendShortcuts: () => ipcRenderer.invoke(IPC.SHORTCUT_SUSPEND),
  resumeShortcuts: () => ipcRenderer.invoke(IPC.SHORTCUT_RESUME),
  triggerAction: (action: ShortcutAction) => ipcRenderer.invoke(IPC.ACTION_TRIGGER, action),
  testTranslate: (text: string) => ipcRenderer.invoke(IPC.TRANSLATE_TEST, text),

  onCaptureInit: (callback) => subscribe<CaptureInitPayload>(IPC.CAPTURE_INIT, callback),
  getCaptureInit: () => ipcRenderer.invoke(IPC.CAPTURE_GET_INIT),
  sendCaptureResult: (rect: CaptureRect) => ipcRenderer.send(IPC.CAPTURE_RESULT, rect),
  sendCaptureCancel: () => ipcRenderer.send(IPC.CAPTURE_CANCEL),

  onResultShow: (callback) => subscribe<ResultPayload>(IPC.RESULT_SHOW, callback),
  onResultUpdate: (callback) => subscribe<ResultPayload>(IPC.RESULT_UPDATE, callback),
  getResult: () => ipcRenderer.invoke(IPC.RESULT_GET),

  copy: (text: string) => ipcRenderer.invoke(IPC.RESULT_COPY, text),
  speak: (text: string) => ipcRenderer.invoke(IPC.RESULT_SPEAK, text),
  translate: (text: string, pair?: { sourceLang?: string; targetLang?: string }) =>
    ipcRenderer.invoke(IPC.PANEL_TRANSLATE, text, pair),
  closeResult: () => ipcRenderer.send(IPC.RESULT_CLOSE),
  pinResult: (value: boolean) => ipcRenderer.send(IPC.RESULT_PIN, value),

  closeWindow: () => ipcRenderer.invoke(IPC.WINDOW_CLOSE),
  minimizeWindow: () => ipcRenderer.invoke(IPC.WINDOW_MINIMIZE),
  quit: () => ipcRenderer.invoke(IPC.APP_QUIT),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.OPEN_EXTERNAL, url),

  getAppInfo: () => ipcRenderer.invoke(IPC.APP_INFO),
  getUpdateState: () => ipcRenderer.invoke(IPC.UPDATE_GET_STATE),
  onUpdateState: (callback) => subscribe<UpdateState>(IPC.UPDATE_STATE, callback),
  checkForUpdates: () => ipcRenderer.invoke(IPC.UPDATE_CHECK),
  downloadUpdate: () => ipcRenderer.invoke(IPC.UPDATE_DOWNLOAD),
  installUpdate: () => ipcRenderer.invoke(IPC.UPDATE_INSTALL),
  openReleases: () => ipcRenderer.invoke(IPC.UPDATE_OPEN_RELEASES)
}

contextBridge.exposeInMainWorld('hts', api)
