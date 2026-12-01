import type { PlatformId } from './types'

/** Public download surface. Keep this in sync with `publish` in package.json. */
export const RELEASES_URL = 'https://github.com/qianying-Yu/Hts/releases'
export const RELEASES_LATEST_URL = `${RELEASES_URL}/latest`

/** How long after launch before the silent first check, and the repeat cadence. */
export const UPDATE_FIRST_CHECK_MS = 15_000
export const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

export type UpdateStage =
  | 'unsupported' // dev build / unsupported platform
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error'

export interface UpdateState {
  stage: UpdateStage
  /** Version of the running app. */
  currentVersion: string
  /** Used by macOS-specific error wording. */
  platform: PlatformId
  /** False in dev or on platforms we do not ship installers for. */
  supported: boolean
  availableVersion?: string
  releaseDate?: string
  releaseNotes?: string
  percent?: number
  transferred?: number
  total?: number
  /** Human-readable status line shown in the UI. */
  message?: string
  /** Human-readable error line, already translated from the raw updater text. */
  error?: string
  /** Epoch ms of the last completed check. */
  checkedAt?: number
  /**
   * False when macOS refuses to install because the app is unsigned. The UI
   * must then fall back to the manual download page instead of showing a
   * dead "restart" button.
   */
  canInstall: boolean
  manualUrl: string
}

export interface AppInfo {
  version: string
  platform: PlatformId
  packaged: boolean
  electron: string
  channel: string
}

export type UpdateEvent =
  | { type: 'checking' }
  | { type: 'available'; version: string; releaseDate?: string; releaseNotes?: string }
  | { type: 'not-available' }
  | { type: 'progress'; percent: number; transferred: number; total: number }
  | { type: 'downloaded'; version: string }
  | { type: 'error'; message: string }
  | { type: 'reset' }

const SIGNATURE_HINTS = [
  'code signature',
  'could not get code signature',
  'notariz',
  'unsigned',
  'signature invalid',
  'no valid signature',
  'could not find valid'
]

const NETWORK_HINTS = [
  'net::',
  'enotfound',
  'etimedout',
  'econnreset',
  'econnrefused',
  'eai_again',
  'socket hang up',
  'network',
  'timeout',
  'http error',
  'statuscode: 5',
  'status code 5'
]

const METADATA_HINTS = [
  'latest-mac.yml',
  'latest.yml',
  'cannot find',
  'no such file',
  '404',
  'does not exist',
  'missing'
]

/** Turn the updater's raw English error into an actionable Chinese line. */
export function describeUpdateError(
  raw: string,
  platform: PlatformId
): { message: string; manualOnly: boolean } {
  const text = (raw || '').trim()
  const low = text.toLowerCase()

  if (SIGNATURE_HINTS.some((hint) => low.includes(hint))) {
    return {
      message:
        '当前安装包未签名，macOS 不允许自动安装更新。请点「打开发布页」手动下载最新版；给安装包做开发者签名与公证后即可自动更新。',
      manualOnly: true
    }
  }
  if (METADATA_HINTS.some((hint) => low.includes(hint))) {
    return {
      message:
        '没有找到该版本的更新清单（Release 可能仍是草稿，或只上传了安装包没上传 latest.yml / latest-mac.yml）。可点「打开发布页」手动下载。',
      manualOnly: true
    }
  }
  if (NETWORK_HINTS.some((hint) => low.includes(hint))) {
    return {
      message: `暂时连不上更新服务器（${text.slice(0, 120) || '网络错误'}）。稍后会自动重试，也可以点「打开发布页」手动查看。`,
      manualOnly: false
    }
  }
  if (platform === 'darwin' && low.includes('zip')) {
    return {
      message: `更新包校验失败（${text.slice(0, 120)}）。常见于未签名的 macOS 应用，请点「打开发布页」手动下载。`,
      manualOnly: true
    }
  }
  return {
    message: `检查更新失败：${text.slice(0, 180) || '未知错误'}。可以重试，或点「打开发布页」手动查看。`,
    manualOnly: false
  }
}

export function initialUpdateState(
  currentVersion: string,
  platform: PlatformId,
  supported: boolean
): UpdateState {
  return {
    stage: supported ? 'idle' : 'unsupported',
    currentVersion,
    platform,
    supported,
    canInstall: supported,
    manualUrl: RELEASES_LATEST_URL,
    message: supported
      ? '尚未检查更新'
      : '开发模式或未打包的运行方式不检查更新；发布版会自动检查。'
  }
}

/**
 * Pure reducer. Keeping this free of Electron imports lets the whole update
 * lifecycle be exercised in a plain Node test (scripts/test-updater.mjs).
 */
export function applyUpdateEvent(state: UpdateState, event: UpdateEvent): UpdateState {
  switch (event.type) {
    case 'checking':
      return {
        ...state,
        stage: 'checking',
        error: undefined,
        message: '正在检查更新…',
        canInstall: state.supported
      }

    case 'available':
      return {
        ...state,
        stage: 'available',
        availableVersion: event.version,
        releaseDate: event.releaseDate,
        releaseNotes: event.releaseNotes,
        percent: undefined,
        message: `发现新版本 v${event.version}，正在准备下载`,
        checkedAt: Date.now(),
        error: undefined,
        canInstall: state.supported
      }

    case 'not-available':
      return {
        ...state,
        stage: 'idle',
        availableVersion: undefined,
        percent: undefined,
        message: `已是最新版本 v${state.currentVersion}`,
        checkedAt: Date.now(),
        error: undefined,
        canInstall: state.supported
      }

    case 'progress':
      return {
        ...state,
        stage: 'downloading',
        percent: Math.max(0, Math.min(100, Math.round(event.percent))),
        transferred: event.transferred,
        total: event.total,
        message: `正在下载更新 ${Math.round(event.percent)}%`,
        error: undefined
      }

    case 'downloaded':
      return {
        ...state,
        stage: 'ready',
        percent: 100,
        availableVersion: event.version,
        message: `v${event.version} 已下载完成，重启即可安装`,
        checkedAt: Date.now(),
        error: undefined,
        canInstall: state.supported
      }

    case 'error': {
      const { message, manualOnly } = describeUpdateError(event.message, state.platform)
      return {
        ...state,
        stage: 'error',
        error: message,
        message: message,
        // A signature/metadata failure means automatic install is impossible
        // on this build; keep the manual download path prominent.
        canInstall: manualOnly ? false : state.supported,
        checkedAt: Date.now()
      }
    }

    case 'reset':
      return initialUpdateState(state.currentVersion, state.platform, state.supported)
  }
}

/** Human label used by the settings page and tray notification. */
export function updateStatusLabel(state: UpdateState): string {
  switch (state.stage) {
    case 'unsupported': return '当前运行方式不支持自动更新'
    case 'idle': return state.message ?? '已是最新版本'
    case 'checking': return '正在检查更新…'
    case 'available': return `发现新版本 v${state.availableVersion ?? ''}`
    case 'downloading': return `正在下载 ${state.percent ?? 0}%`
    case 'ready': return `v${state.availableVersion ?? ''} 已就绪，待重启安装`
    case 'error': return '更新检查失败'
  }
}
