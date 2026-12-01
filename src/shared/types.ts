export type PlatformId =
  | 'aix'
  | 'android'
  | 'darwin'
  | 'freebsd'
  | 'haiku'
  | 'linux'
  | 'openbsd'
  | 'sunos'
  | 'win32'
  | 'cygwin'
  | 'netbsd'

export type ShortcutAction = 'selection' | 'screenshot' | 'ocr' | 'capture' | 'manual' | 'panel'

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  'selection',
  'screenshot',
  'ocr',
  'capture',
  'manual',
  'panel'
]

export interface ShortcutMeta {
  label: string
  description: string
  accelerator: string
}

/** Live registration result for one shortcut, straight from the main process. */
export interface ShortcutStatus {
  action: ShortcutAction
  accelerator: string
  ok: boolean
  reason?: string
}

/** One key combination per feature, all rebindable from the settings page. */
export const SHORTCUT_META: Record<ShortcutAction, ShortcutMeta> = {
  selection: {
    label: '划词 / 框选翻译',
    description: '有选中文字直接翻译；没有选区时自动进入框选模式',
    accelerator: 'Alt+T'
  },
  screenshot: {
    label: '截图翻译',
    description: '框选屏幕 → OCR → 翻译',
    accelerator: 'Alt+S'
  },
  ocr: {
    label: '截图识别',
    description: '框选屏幕 → OCR → 文字复制到剪贴板',
    accelerator: 'Alt+O'
  },
  capture: {
    label: '截图复制',
    description: '框选屏幕 → 图片复制到剪贴板',
    accelerator: 'Alt+C'
  },
  manual: {
    label: '打开翻译框',
    description: '唤起统一翻译框：可编辑划词 / 截图得到的原文、选择语言、直接输入文字；Enter 翻译，Shift+Enter 换行',
    accelerator: 'Alt+M'
  },
  panel: {
    label: '打开 / 隐藏面板',
    description: '显示 Hts 设置窗口',
    accelerator: 'Alt+H'
  }
}

export type ProviderId = 'google' | 'openai' | 'selfhost'

export const PROVIDER_LIST: Array<{ id: ProviderId; label: string; note: string }> = [
  { id: 'google', label: 'Google 翻译', note: '免密钥、不消耗额度；也是其他通道失败时的兜底（需能访问境外网络）' },
  { id: 'openai', label: 'OpenAI 兼容接口', note: '可填任意兼容 baseURL / 模型，直连各家大模型' },
  { id: 'selfhost', label: '自建翻译服务', note: '粘贴服务器生成的一枚密钥即可接入；国内直连、无需 VPN，密钥可暂停 / 作废' }
]

/** One-click fills for the OpenAI-compatible provider. Model names drift — check the console. */
export const OPENAI_PRESETS: Array<{
  id: string
  label: string
  baseURL: string
  model: string
  fallbackModel?: string
  note: string
}> = [
  {
    id: 'zhipu',
    label: '智谱 GLM · 免费',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.5-flash',
    fallbackModel: 'glm-4-flash',
    note: 'Flash 档免费、国内直连；Key 在 open.bigmodel.cn → API Keys 生成。免费档约 1 并发，划词翻译正好够用；主模型高峰限流（1305）时自动切备用模型'
  },
  {
    id: 'gemini',
    label: 'Gemini · 免费层',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    note: 'AI Studio 免费层只覆盖 Flash 系列，Pro 不在免费层；需能访问境外网络'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek · 按量付费',
    baseURL: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    note: '官方 API 无免费层，需先充值（价格很低）；网页版免费不等于 API 免费'
  },
  {
    id: 'siliconflow',
    label: '硅基流动 · 有免费额度',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    note: '新用户赠额度，9B 以下小模型长期免费；模型名以控制台当期列表为准'
  }
]

export const TARGET_LANGUAGES = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'zh-TW', label: '繁体中文' },
  { value: 'en', label: '英语' },
  { value: 'ja', label: '日语' },
  { value: 'ko', label: '韩语' },
  { value: 'fr', label: '法语' },
  { value: 'de', label: '德语' },
  { value: 'es', label: '西班牙语' },
  { value: 'ru', label: '俄语' }
]

/** Source side additionally allows detection, since OCR often does not know the language. */
export const SOURCE_LANGUAGES = [{ value: 'auto', label: '自动检测' }, ...TARGET_LANGUAGES]

/** Human label for a language code, falling back to the raw code. */
export function languageLabel(code: string | undefined): string {
  if (!code) return ''
  return (
    TARGET_LANGUAGES.find((item) => item.value === code)?.label ??
    (code === 'auto' ? '自动检测' : code)
  )
}

export interface TranslateConfig {
  provider: ProviderId
  targetLang: string
  sourceLang: string
  /** Merge OCR line breaks into one paragraph before translating. */
  joinOcrLines: boolean
  /**
   * Stable per-install id, sent to the relay so a license key can be activated
   * exactly once (bound to the first machine that uses it). Generated on first
   * launch by config.ts; an empty value is never sent.
   */
  deviceId: string
  /**
   * When the chosen channel fails for a transient reason (overload / rate limit /
   * quota / network), retry through the keyless Google endpoint instead of just
   * showing an error. Free LLM tiers (e.g. Zhipu flash) hit 1305 every afternoon,
   * and a slightly worse translation beats no translation.
   */
  autoFallback: boolean
  openai: {
    baseURL: string
    apiKey: string
    model: string
    /** Used automatically when the primary model hits overload / rate limits. Empty = disabled. */
    fallbackModel: string
    systemPrompt: string
  }
  /**
   * A privately operated translation relay. The client holds exactly ONE
   * license key issued by the relay; that key already encodes the relay origin,
   * so there is no Base URL / model to configure. The paid upstream API key
   * lives on the server only. This is the channel for machines without a VPN.
   */
  selfhost: {
  /** Access key supplied by the self-host translation service administrator. */
    licenseKey: string
  }
}

/** Placeholder shown in the single self-host settings input. */
export const SELFHOST_HINT = '粘贴 hts1. 开头的接入密钥'

export interface HtsConfig {
  shortcuts: Record<ShortcutAction, string>
  translate: TranslateConfig
  ocr: {
    engine: 'auto' | 'vision' | 'tesseract'
    langs: string
  }
  general: {
    launchAtLogin: boolean
    autoHideResult: boolean
    showDockIcon: boolean
    soundOnComplete: boolean
    /** Silently check GitHub Releases on launch and every few hours. */
    autoCheckUpdates: boolean
  }
  appearance: {
    theme: 'dark' | 'light' | 'system'
  }
}

export const DEFAULT_CONFIG: HtsConfig = {
  shortcuts: {
    selection: SHORTCUT_META.selection.accelerator,
    screenshot: SHORTCUT_META.screenshot.accelerator,
    ocr: SHORTCUT_META.ocr.accelerator,
    capture: SHORTCUT_META.capture.accelerator,
    manual: SHORTCUT_META.manual.accelerator,
    panel: SHORTCUT_META.panel.accelerator
  },
  translate: {
    provider: 'google',
    targetLang: 'zh-CN',
    sourceLang: 'auto',
    joinOcrLines: true,
    deviceId: '',
    autoFallback: true,
    openai: {
      baseURL: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      fallbackModel: '',
      systemPrompt:
        'You are a professional translation engine. Translate the user text into the requested language. Output ONLY the translation, no explanations, no quotes, no notes. Preserve line breaks and formatting.'
    },
    selfhost: {
      licenseKey: ''
    }
  },
  ocr: { engine: 'auto', langs: 'chi_sim+eng' },
  general: {
    launchAtLogin: false,
    autoHideResult: true,
    showDockIcon: true,
    soundOnComplete: false,
    autoCheckUpdates: true
  },
  appearance: { theme: 'dark' }
}

export type ResultKind = 'selection' | 'screenshot' | 'ocr' | 'manual'

export interface ResultPayload {
  id: string
  kind: ResultKind
  sourceText: string
  translated?: string
  provider?: string
  from?: string
  to?: string
  phase?: string
  loading?: boolean
  error?: string
  imagePath?: string
  engine?: string
  /** Language pair used for this run; mirrors the panel's selectors. */
  sourceLang?: string
  targetLang?: string
}

export interface CaptureDisplay {
  index: number
  x: number
  y: number
  width: number
  height: number
  scaleFactor: number
  imageDataUrl: string
  primary: boolean
}

export interface CaptureRect {
  displayIndex: number
  x: number
  y: number
  width: number
  height: number
  /** Language pair picked in the capture bar; overrides config for this run. */
  sourceLang?: string
  targetLang?: string
}

export interface PermissionState {
  platform: PlatformId
  accessibility: boolean
  screenRecording: string
  nativeHelper: boolean
  tessdata: boolean
}

export const IPC = {
  TRANSLATE_TEST: 'hts:translate:test',

  CONFIG_GET: 'hts:config:get',
  CONFIG_SET: 'hts:config:set',
  CONFIG_RESET: 'hts:config:reset',
  CONFIG_CHANGED: 'hts:config:changed',

  PERMISSIONS_GET: 'hts:permissions:get',
  PERMISSIONS_REQUEST: 'hts:permissions:request',

  SHORTCUT_CHECK: 'hts:shortcut:check',
  SHORTCUT_SUSPEND: 'hts:shortcut:suspend',
  SHORTCUT_RESUME: 'hts:shortcut:resume',
  SHORTCUT_STATUS: 'hts:shortcut:status',
  ACTION_TRIGGER: 'hts:action:trigger',

  CAPTURE_INIT: 'hts:capture:init',
  CAPTURE_GET_INIT: 'hts:capture:get-init',
  CAPTURE_RESULT: 'hts:capture:result',
  CAPTURE_CANCEL: 'hts:capture:cancel',

  RESULT_SHOW: 'hts:result:show',
  RESULT_GET: 'hts:result:get',
  RESULT_UPDATE: 'hts:result:update',
  RESULT_COPY: 'hts:result:copy',
  RESULT_SPEAK: 'hts:result:speak',
  RESULT_CLOSE: 'hts:result:close',
  RESULT_PIN: 'hts:result:pin',
  PANEL_TRANSLATE: 'hts:panel:translate',

  WINDOW_CLOSE: 'hts:window:close',
  WINDOW_MINIMIZE: 'hts:window:minimize',
  APP_QUIT: 'hts:app:quit',
  OPEN_EXTERNAL: 'hts:open:external',

  APP_INFO: 'hts:app:info',
  UPDATE_GET_STATE: 'hts:update:get-state',
  UPDATE_CHECK: 'hts:update:check',
  UPDATE_DOWNLOAD: 'hts:update:download',
  UPDATE_INSTALL: 'hts:update:install',
  UPDATE_OPEN_RELEASES: 'hts:update:open-releases',
  UPDATE_STATE: 'hts:update:state'
} as const

export interface TranslateResult {
  text: string
  provider: string
  from?: string
  to?: string
}
