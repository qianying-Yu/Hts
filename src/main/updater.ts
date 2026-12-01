import { app, BrowserWindow, Notification, shell } from 'electron'
import { autoUpdater, type UpdateInfo, type ProgressInfo } from 'electron-updater'
import { IPC, type PlatformId } from '@shared/types'
import {
  RELEASES_LATEST_URL,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_FIRST_CHECK_MS,
  applyUpdateEvent,
  initialUpdateState,
  type UpdateEvent,
  type UpdateState
} from '@shared/update'
import { getConfig } from './config'

/**
 * Auto-update controller.
 *
 * Design rules:
 *  - Only wired in packaged builds. In dev there is no app-update.yml and
 *    electron-updater would otherwise spam "Skip checkForUpdatesAndNotify
 *    because application is not packed".
 *  - Checks are silent (no modal), throttled, and never block startup.
 *  - Downloads are explicit: a discovered version is only fetched when the
 *    user clicks Download, or when auto-download is enabled by the update
 *    being "available" and the platform can install it. We deliberately use
 *    autoDownload=false so a stranger on metered data is never surprised.
 *  - macOS refuses to install updates for unsigned apps. That error is
 *    translated in @shared/update and the UI falls back to the release page.
 */

let state: UpdateState = initialUpdateState(app.getVersion(), process.platform as PlatformId, false)
let started = false
let firstCheckTimer: NodeJS.Timeout | null = null
let intervalTimer: NodeJS.Timeout | null = null
let checking = false
let notifiedVersion = ''

const SUPPORTED_PLATFORMS: PlatformId[] = ['darwin', 'win32']

function publish(next: UpdateState): UpdateState {
  state = next
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.UPDATE_STATE, next)
  }
  return next
}

function emit(event: UpdateEvent): UpdateState {
  return publish(applyUpdateEvent(state, event))
}

function releaseNotesText(info: UpdateInfo): string | undefined {
  const notes = info.releaseNotes
  if (!notes) return undefined
  if (typeof notes === 'string') return notes.slice(0, 4000)
  if (Array.isArray(notes)) {
    return notes
      .map((item) => (typeof item === 'string' ? item : item.note ?? ''))
      .filter(Boolean)
      .join('\n')
      .slice(0, 4000)
  }
  return undefined
}

/** GitHub private-repo auth is not needed: Hts releases are public. */
function configure(): void {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowDowngrade = false
  // Do not let a stale cached "no update" answer outlive a session.
  autoUpdater.fullChangelog = false
  if (process.platform === 'darwin') {
    // Prefer the release channel; pre-releases are opt-in via a prerelease
    // version component in package.json (e.g. 0.2.0-beta.1).
    autoUpdater.allowPrerelease = /-/.test(app.getVersion())
  }
  autoUpdater.logger = {
    info: (message) => console.log('[hts] update:', message),
    warn: (message) => console.warn('[hts] update:', message),
    error: (message) => console.error('[hts] update:', message),
    debug: (message) => console.log('[hts] update debug:', message)
  }

  autoUpdater.on('checking-for-update', () => {
    emit({ type: 'checking' })
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    emit({
      type: 'available',
      version: info.version,
      releaseDate: info.releaseDate,
      releaseNotes: releaseNotesText(info)
    })
    console.log(`[hts] update available: v${info.version} (current v${app.getVersion()})`)
    // Only notify once per version, and only for a genuinely new version.
    if (info.version !== notifiedVersion && Notification.isSupported()) {
      notifiedVersion = info.version
      new Notification({
        title: 'Hts 有新版本',
        body: `v${info.version} 已发布。打开「偏好设置 → 关于」即可下载安装。`,
        silent: true
      }).show()
    }
  })

  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    if (info?.version && info.version !== app.getVersion()) {
      console.log(`[hts] update channel latest=${info.version}, keeping v${app.getVersion()}`)
    }
    emit({ type: 'not-available' })
  })

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    emit({
      type: 'progress',
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total
    })
  })

  autoUpdater.on('update-downloaded', (event: { version?: string }) => {
    const version = event?.version ?? state.availableVersion ?? 'new'
    emit({ type: 'downloaded', version })
    if (Notification.isSupported()) {
      new Notification({
        title: 'Hts 更新已就绪',
        body: `v${version} 已下载完成，点「重启并安装」即可生效。`,
        silent: true
      }).show()
    }
  })

  autoUpdater.on('error', (error: Error) => {
    // Never let a background check look like a crash. The translated message
    // also carries the "open release page" fallback for unsigned macOS.
    console.warn('[hts] update error:', error?.message ?? error)
    emit({ type: 'error', message: error?.message ?? String(error) })
  })
}

function supported(): boolean {
  return app.isPackaged && SUPPORTED_PLATFORMS.includes(process.platform as PlatformId)
}

/** Called once from bootstrap. Safe to call twice (tests / hot reload). */
export function initUpdater(): UpdateState {
  if (started) return state
  started = true

  const ok = supported()
  state = initialUpdateState(app.getVersion(), process.platform as PlatformId, ok)
  if (!ok) {
    console.log('[hts] update: disabled (dev build or unsupported platform)')
    return state
  }

  configure()

  // A silent first check shortly after launch, then a slow recurring check.
  // Offline / DNS failures are swallowed into the state, never thrown.
  firstCheckTimer = setTimeout(() => {
    if (getConfig().general.autoCheckUpdates) void checkForUpdates()
  }, UPDATE_FIRST_CHECK_MS)
  firstCheckTimer.unref?.()

  intervalTimer = setInterval(() => {
    if (getConfig().general.autoCheckUpdates) void checkForUpdates()
  }, UPDATE_CHECK_INTERVAL_MS)
  intervalTimer.unref?.()

  console.log(
    `[hts] update: enabled (v${app.getVersion()}, ${process.platform}), ` +
      `first check in ${UPDATE_FIRST_CHECK_MS / 1000}s, every ${UPDATE_CHECK_INTERVAL_MS / 3600000}h`
  )
  return state
}

export function getUpdateState(): UpdateState {
  return state
}

export async function checkForUpdates(): Promise<UpdateState> {
  if (!supported()) {
    console.log('[hts] update: check skipped (dev build or unsupported platform)')
    return state
  }
  if (checking) return state
  checking = true
  emit({ type: 'checking' })
  try {
    await autoUpdater.checkForUpdates()
  } catch (error) {
    // checkForUpdates normally emits 'error'; this catch is a belt-and-braces
    // guard so the IPC handler always resolves with a state.
    emit({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  } finally {
    checking = false
  }
  return state
}

export async function downloadUpdate(): Promise<UpdateState> {
  if (!supported()) return state
  if (!state.availableVersion) {
    return emit({ type: 'error', message: '当前没有可下载的更新，请先检查更新' })
  }
  try {
    emit({ type: 'progress', percent: 0, transferred: 0, total: 0 })
    await autoUpdater.downloadUpdate()
  } catch (error) {
    emit({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
  return state
}

/**
 * Restart into the downloaded update. Returns false when there is nothing
 * ready (the UI hides the button in that case, but keep the guard anyway).
 */
export function installUpdate(): boolean {
  if (!supported() || state.stage !== 'ready' || !state.canInstall) return false
  autoUpdater.quitAndInstall()
  return true
}

export async function openReleases(): Promise<boolean> {
  await shell.openExternal(RELEASES_LATEST_URL)
  return true
}

export function getAppInfo() {
  return {
    version: app.getVersion(),
    platform: process.platform as PlatformId,
    packaged: app.isPackaged,
    electron: process.versions.electron,
    channel: /-/.test(app.getVersion()) ? 'prerelease' : 'stable'
  }
}

/** Wired from index.ts before-quit so timers never keep the process alive. */
export function disposeUpdater(): void {
  if (firstCheckTimer) clearTimeout(firstCheckTimer)
  if (intervalTimer) clearInterval(intervalTimer)
  firstCheckTimer = null
  intervalTimer = null
}
