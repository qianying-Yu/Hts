import type {
  CaptureDisplay,
  CaptureRect,
  HtsConfig,
  PermissionState,
  PlatformId,
  ResultPayload,
  ShortcutAction,
  ShortcutStatus,
  TranslateResult
} from './types'
import type { AppInfo, UpdateState } from './update'

export interface CaptureInitPayload {
  displays: CaptureDisplay[]
  myIndex: number
}

export interface HtsApi {
  readonly platform: PlatformId

  getConfig(): Promise<HtsConfig>
  setConfig(patch: Partial<HtsConfig>): Promise<HtsConfig>
  resetConfig(): Promise<HtsConfig>
  onConfigChanged(callback: (config: HtsConfig) => void): () => void

  getPermissions(): Promise<PermissionState>
  requestPermissions(): Promise<PermissionState>

  checkShortcut(accelerator: string): Promise<{ ok: boolean; reason?: string }>
  getShortcutStatus(): Promise<ShortcutStatus[]>
  suspendShortcuts(): Promise<boolean>
  resumeShortcuts(): Promise<boolean>
  triggerAction(action: ShortcutAction): Promise<boolean>
  testTranslate(text: string): Promise<TranslateResult>

  onCaptureInit(callback: (payload: CaptureInitPayload) => void): () => void
  getCaptureInit(): Promise<CaptureInitPayload>
  sendCaptureResult(rect: CaptureRect): void
  sendCaptureCancel(): void

  onResultShow(callback: (payload: ResultPayload) => void): () => void
  onResultUpdate(callback: (payload: ResultPayload) => void): () => void
  getResult(): Promise<ResultPayload | null>

  copy(text: string): Promise<boolean>
  speak(text: string): Promise<boolean>
  /** Translate the panel's current (possibly edited) source text. */
  translate(
    text: string,
    pair?: { sourceLang?: string; targetLang?: string }
  ): Promise<boolean>
  closeResult(): void
  pinResult(value: boolean): void

  closeWindow(): Promise<boolean>
  minimizeWindow(): Promise<boolean>
  quit(): Promise<boolean>
  openExternal(url: string): Promise<boolean>

  /** Build metadata shown in the About page (version is never hardcoded). */
  getAppInfo(): Promise<AppInfo>
  getUpdateState(): Promise<UpdateState>
  onUpdateState(callback: (state: UpdateState) => void): () => void
  checkForUpdates(): Promise<UpdateState>
  downloadUpdate(): Promise<UpdateState>
  installUpdate(): Promise<boolean>
  openReleases(): Promise<boolean>
}
