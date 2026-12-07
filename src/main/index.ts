import {
  app,
  Menu,
  net,
  nativeImage,
  nativeTheme,
  Notification,
  systemPreferences,
  Tray,
  type MenuItemConstructorOptions
} from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import {
  SHORTCUT_META,
  type HtsConfig,
  type ShortcutAction
} from '@shared/types'
import { triggerAction } from './actions'
import { loadConfig, getConfig, onConfigChange } from './config'
import { cancelCapture, initCaptureIpc } from './capture'
import { appIconPath, helperPath, trayIconPath, trayTemplatePath } from './env'
import { broadcastConfig, registerIpc } from './ipc'
import { getPermissions } from './permissions'
import { destroyResult, initResultIpc, prewarmResultWindow } from './result'
import { initShortcuts, releaseShortcuts } from './shortcuts'
import { showSettings } from './settings'
import { clearTranslateCache, setHttpFetch } from './translate'
import { disposeUpdater, initUpdater, checkForUpdates } from './updater'

/**
 * Pin the app identity before anything reads app paths. A dev build runs inside
 * Electron.app, so it reports itself as "Electron" everywhere (menu bar, About
 * panel, Dock label). Naming it here fixes the labels without a package step.
 * userData is set explicitly so the rename can never orphan the existing
 * config that already lives at .../hts.
 */
app.setName('Hts')
app.setPath('userData', path.join(app.getPath('appData'), 'hts'))

let tray: Tray | null = null
let dockIcon: Electron.NativeImage | null = null

/**
 * In dev the Dock icon comes from Electron.app, not from our bundle, so it must
 * be replaced at runtime. Packaged builds get it from icon.icns instead.
 */
function applyDockIcon(): void {
  if (process.platform !== 'darwin' || !app.dock) return
  if (!dockIcon) {
    const image = nativeImage.createFromPath(appIconPath)
    if (image.isEmpty()) {
      console.warn(`[hts] app icon unreadable: ${appIconPath}`)
      return
    }
    dockIcon = image
    const { width, height } = image.getSize()
    console.log(`[hts] app icon: dock ${width}x${height}`)
  }
  app.dock.setIcon(dockIcon)
}

function applyAppearance(config: HtsConfig): void {
  nativeTheme.themeSource = config.appearance.theme
  try {
    app.setLoginItemSettings({ openAtLogin: config.general.launchAtLogin })
  } catch (error) {
    console.warn('[hts] login item:', error)
  }
  if (process.platform === 'darwin' && app.dock) {
    if (config.general.showDockIcon) {
      app.dock.show()
      // Set after show(): the icon is ignored while the Dock entry is hidden.
      applyDockIcon()
    } else {
      app.dock.hide()
    }
  }
}

function updateTrayMenu(): void {
  if (!tray) return
  const shortcuts = getConfig().shortcuts
  const item = (action: ShortcutAction): MenuItemConstructorOptions => ({
    label: SHORTCUT_META[action].label,
    accelerator: shortcuts[action],
    click: () => void triggerAction(action)
  })

  const template: MenuItemConstructorOptions[] = [
    { label: 'Hts', enabled: false },
    { type: 'separator' },
    item('selection'),
    item('screenshot'),
    item('ocr'),
    item('capture'),
    { type: 'separator' },
    item('manual'),
    { type: 'separator' },
    { label: '偏好设置…', click: () => showSettings() }
  ]

  if (process.platform === 'darwin') {
    template.push({
      label: '检查辅助功能权限…',
      click: () => {
        systemPreferences.isTrustedAccessibilityClient(true)
        showSettings()
      }
    })
  }

  template.push(
    { type: 'separator' },
    {
      label: '检查更新…',
      click: () => {
        showSettings()
        void checkForUpdates()
      }
    },
    { type: 'separator' },
    { label: '退出 Hts', click: () => app.quit() }
  )
  tray.setContextMenu(Menu.buildFromTemplate(template))
}

function createTray(): void {
  const isMac = process.platform === 'darwin'
  const image = nativeImage.createFromPath(isMac ? trayTemplatePath : trayIconPath)
  if (isMac) image.setTemplateImage(true)
  tray = new Tray(image)
  tray.setToolTip('Hts · 划词 / 截图翻译')
  updateTrayMenu()
  if (!isMac) tray.on('click', () => showSettings())
}

async function bootstrap(): Promise<void> {
  // The About panel otherwise falls back to the Electron artwork.
  app.setAboutPanelOptions({
    applicationName: 'Hts',
    applicationVersion: app.getVersion(),
    iconPath: appIconPath,
    copyright: 'Copyright © 2026 Elo'
  })
  if (process.platform === 'win32') {
    // Must match electron-builder's appId, otherwise taskbar grouping and
    // toast notifications point at the wrong shortcut.
    app.setAppUserModelId('com.hts.desktop')
  }
  // Node's fetch ignores Electron's Windows system proxy configuration.
  setHttpFetch((input, init) =>
    net.fetch(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, init)
  )

  const configFile = path.join(app.getPath('userData'), 'config.json')
  const firstRun = !fs.existsSync(configFile)
  console.log(
    `[hts] bootstrap: v${app.getVersion()} electron=${process.versions.electron} platform=${process.platform} firstRun=${firstRun}`
  )
  console.log(`[hts] config: ${configFile}`)
  const config = await loadConfig()

  // extraResources copies can drop the executable bit on the native helper.
  if (process.platform === 'darwin') {
    try {
      fs.chmodSync(helperPath, 0o755)
    } catch {
      /* helper may not exist yet in dev */
    }
  }

  applyAppearance(config)
  registerIpc()
  initCaptureIpc()
  initResultIpc()
  initUpdater()

  const perms = getPermissions()
  console.log(
    `[hts] permissions: accessibility=${perms.accessibility} screenRecording=${perms.screenRecording} helper=${perms.nativeHelper} tessdata=${perms.tessdata}`
  )
  if (process.platform === 'darwin' && !perms.accessibility) {
    console.warn(
      '[hts] 辅助功能未授权：划词取词会失败。系统设置 → 隐私与安全性 → 辅助功能'
    )
  }

  const status = initShortcuts((action) => {
    // Async actions must not fail silently — an unhandled rejection here looks
    // exactly like "the shortcut does nothing".
    triggerAction(action).catch((error) => {
      console.error(`[hts] action ${action} failed:`, error)
    })
  })
  const conflicts = status.filter((s) => !s.ok)
  if (conflicts.length) {
    console.warn(
      `[hts] ${conflicts.length} 个快捷键未生效：${conflicts
        .map((s) => `${s.action}(${s.accelerator || '空'}) ${s.reason ?? ''}`)
        .join(' / ')}`
    )
    if (Notification.isSupported()) {
      new Notification({
        title: 'Hts · 快捷键未完全生效',
        body: conflicts
          .map((s) => `${SHORTCUT_META[s.action].label}: ${s.reason}`)
          .join('\n'),
        silent: true
      }).show()
    }
  } else {
    console.log('[hts] all shortcuts registered')
  }

  createTray()

  let lastTranslateConfig = JSON.stringify(getConfig().translate)
  onConfigChange((next) => {
    applyAppearance(next)
    broadcastConfig(next)
    updateTrayMenu()
    // A changed provider / model / key / language pair invalidates every cached
    // answer: serving them would look like the new setting had no effect.
    const translateConfig = JSON.stringify(next.translate)
    if (translateConfig !== lastTranslateConfig) {
      lastTranslateConfig = translateConfig
      clearTranslateCache()
      console.log('[hts] translate: cache cleared (settings changed)')
    }
  })

  // Hts is a tray-only tool: a normal start opens NO window. The settings
  // "main UI" is surfaced only by an explicit user action (tray menu entry,
  // Alt+H, or a second instance). This is deliberate — a shortcut-triggered
  // capture must never pop the persistent settings window. Only a genuine
  // first run gets one onboarding window.
  if (firstRun) showSettings()

  // Warm the translation panel in the background. Booting the renderer takes
  // 150-400ms; paying it here (invisible, after the tray is up) means the first
  // selection of the session is as fast as the tenth. Delayed so it never
  // competes with shortcut registration on a cold start.
  setTimeout(() => {
    try {
      prewarmResultWindow()
    } catch (error) {
      console.warn('[hts] prewarm failed:', error)
    }
  }, 1_200).unref?.()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showSettings())

  app.whenReady().then(bootstrap).catch((error) => {
    console.error('[hts] bootstrap failed:', error)
  })

  app.on('window-all-closed', () => {
    // Hts lives in the tray; registering this listener (without calling quit)
    // overrides Electron's default "quit when all windows close" behaviour.
  })

  app.on('before-quit', () => {
    releaseShortcuts()
    cancelCapture()
    disposeUpdater()
    destroyResult()
  })
}
