import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../app.css'
import { HLogo } from './HLogo'
import { Icon, type IconName } from './icons'
import { parseLicenseKey } from '@shared/license'
import { Select } from './select'
import { initTheme } from './theme'
import {
  DEFAULT_CONFIG,
  OPENAI_PRESETS,
  PROVIDER_LIST,
  SELFHOST_HINT,
  SHORTCUT_ACTIONS,
  SHORTCUT_META,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  type HtsConfig,
  type PermissionState,
  type ProviderId,
  type ShortcutAction,
  type ShortcutStatus
} from '@shared/types'
import {
  RELEASES_URL,
  initialUpdateState,
  updateStatusLabel,
  type AppInfo,
  type UpdateState
} from '@shared/update'

type Tab = 'shortcuts' | 'translate' | 'ocr' | 'general' | 'about'

const TABS: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'shortcuts', label: '快捷键', icon: 'shortcuts' },
  { id: 'translate', label: '翻译服务', icon: 'translate' },
  { id: 'ocr', label: '识别与截图', icon: 'ocr' },
  { id: 'general', label: '通用', icon: 'general' },
  { id: 'about', label: '关于', icon: 'about' }
]

/** iOS segmented control with a spring-sliding glass thumb. */
function Segmented<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (value: T) => void
}): React.ReactElement {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState({ left: 3, width: 0 })

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const active = wrap.querySelector<HTMLButtonElement>(`[data-value="${value}"]`)
    if (active) setThumb({ left: active.offsetLeft, width: active.offsetWidth })
  }, [value, options.length])

  return (
    <div className="segmented" ref={wrapRef} role="group">
      <span className="segmented-thumb" style={{ left: thumb.left, width: thumb.width }} />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-value={option.value}
          className={`segmented-btn ${value === option.value ? 'active' : ''}`}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/* ---------- small reusable controls ---------- */
function Switch({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }): React.ReactElement {
  return (
    <button
      type="button"
      className={`switch ${value ? 'on' : ''}`}
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
    />
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div className="field">
      <label className="field-label">{label}</label>
      {children}
    </div>
  )
}

function formatKey(part: string): string {
  const map: Record<string, string> = {
    CommandOrControl: '⌘ / Ctrl',
    Alt: '⌥ / Alt',
    Shift: '⇧ / Shift',
    Space: 'Space',
    Return: 'Enter'
  }
  return map[part] ?? part
}

function normalizeKey(event: KeyboardEvent): string | null {
  const code = event.code
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^F([1-9]|1[0-2])$/.test(code)) return code
  const map: Record<string, string> = {
    Space: 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Semicolon: ';',
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backslash: '\\',
    BracketLeft: '[',
    BracketRight: ']',
    Minus: '-',
    Equal: '=',
    Quote: "'",
    Backquote: '`',
    Enter: 'Return',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown'
  }
  return map[code] ?? null
}

function toAccelerator(event: KeyboardEvent): string | null {
  const parts: string[] = []
  if (event.ctrlKey || event.metaKey) parts.push('CommandOrControl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  const key = normalizeKey(event)
  if (!key || parts.length === 0) return null
  parts.push(key)
  return parts.join('+')
}

/* ---------- shortcut row ---------- */
function ShortcutRow({
  action,
  value,
  status,
  onSave,
  onTest
}: {
  action: ShortcutAction
  value: string
  status?: ShortcutStatus
  onSave: (accelerator: string) => Promise<void>
  onTest: () => void
}): React.ReactElement {
  const [recording, setRecording] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const meta = SHORTCUT_META[action]
  const conflicted = !!status && !status.ok
  const recordingRef = useRef(false)
  recordingRef.current = recording

  // Leaving the page mid-recording must not leave global shortcuts suspended.
  useEffect(
    () => () => {
      if (recordingRef.current) void window.hts.resumeShortcuts()
    },
    []
  )

  const stop = useCallback(async () => {
    setRecording(false)
    await window.hts.resumeShortcuts()
  }, [])

  useEffect(() => {
    if (!recording) return
    const onKeyDown = async (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setMessage({ ok: true, text: '已取消录制' })
        await stop()
        return
      }
      const accelerator = toAccelerator(event)
      if (!accelerator) {
        setMessage({ ok: false, text: '需要至少一个修饰键（⌘/Ctrl、⌥/Alt、⇧/Shift）加一个主键' })
        return
      }
      const result = await window.hts.checkShortcut(accelerator)
      if (!result.ok) {
        setMessage({ ok: false, text: result.reason ?? '该组合不可用' })
        return
      }
      await onSave(accelerator)
      setMessage({ ok: true, text: '已保存' })
      await stop()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [recording, onSave, stop])

  const start = async () => {
    setMessage(null)
    await window.hts.suspendShortcuts()
    setRecording(true)
  }

  return (
    <div className="row">
      <div className="row-main">
        <div className="row-label">
          {meta.label}
          {status && (
            status.ok ? (
              <span className="badge badge-ok">已启用</span>
            ) : (
              <button
                type="button"
                className="badge badge-bad badge-fix"
                title={`${status.reason ?? '未生效'} — 点击立刻重新录制`}
                onClick={() => { if (!recording) void start() }}
              >
                {status.reason ?? '未生效'} · 点击修改
              </button>
            )
          )}
        </div>
        <div className="row-desc">{meta.description}</div>
        {message && (
          <div className={`status-line`} style={{ color: message.ok ? 'var(--success)' : 'var(--danger)' }}>
            <span className={`dot ${message.ok ? 'on' : 'off'}`} />
            {message.text}
          </div>
        )}
      </div>
      <div className="row-control">
        <div className={`keycap ${recording ? 'recording' : ''} ${!value ? 'empty' : ''}`}>
          {(recording ? ['按下新组合…'] : value ? value.split('+') : ['未设置']).map((part) => (
            <span key={part}>{formatKey(part)}</span>
          ))}
        </div>
        <button
          className={`btn tiny ${recording || conflicted ? 'primary' : ''}`}
          onClick={recording ? stop : start}
        >
          {recording ? '取消' : conflicted ? '更换' : '录制'}
        </button>
        <button className="btn tiny ghost" onClick={onTest} title="立即执行该功能">
          测试
        </button>
        {value !== meta.accelerator && (
          <button className="btn tiny ghost" onClick={() => void onSave(meta.accelerator)} title="恢复默认">
            重置
          </button>
        )}
      </div>
    </div>
  )
}

/* ---------- app ---------- */
function SettingsApp(): React.ReactElement {
  const [config, setConfig] = useState<HtsConfig>(DEFAULT_CONFIG)
  const [tab, setTab] = useState<Tab>('shortcuts')
  const [permissions, setPermissions] = useState<PermissionState | null>(null)
  const [shortcutStatus, setShortcutStatus] = useState<ShortcutStatus[]>([])
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [update, setUpdate] = useState<UpdateState>(() =>
    initialUpdateState('0.0.0', window.hts.platform, false)
  )
  const [ready, setReady] = useState(false)
  const configRef = useRef(config)
  configRef.current = config

  const refreshShortcutStatus = useCallback(async () => {
    try {
      setShortcutStatus(await window.hts.getShortcutStatus())
    } catch {
      /* main process not ready yet */
    }
  }, [])

  useEffect(() => {
    void window.hts.getConfig().then((value) => {
      setConfig(value)
      setReady(true)
    })
    void window.hts.getPermissions().then(setPermissions)
    void refreshShortcutStatus()
    void window.hts.getAppInfo().then(setAppInfo)
    void window.hts.getUpdateState().then(setUpdate)
    const offUpdate = window.hts.onUpdateState(setUpdate)
    const offConfig = window.hts.onConfigChanged((next) => {
      setConfig(next)
      void refreshShortcutStatus()
    })
    return () => {
      offConfig()
      offUpdate()
    }
  }, [refreshShortcutStatus])

  const patch = useCallback(async (partial: Partial<HtsConfig>) => {
    const next = await window.hts.setConfig(partial)
    setConfig(next)
  }, [])

  const patchTranslate = useCallback(
    (partial: Partial<HtsConfig['translate']>) => {
      const current = configRef.current.translate
      void patch({ translate: { ...current, ...partial } })
    },
    [patch]
  )

  const patchNested = useCallback(
    <K extends keyof HtsConfig['translate']>(
      key: K,
      partial: Partial<HtsConfig['translate'][K]>
    ) => {
      const current = configRef.current.translate
      const merged = { ...(current[key] as object), ...partial }
      void patch({ translate: { ...current, [key]: merged } as HtsConfig['translate'] })
    },
    [patch]
  )

  const saveShortcut = useCallback(
    async (action: ShortcutAction, accelerator: string) => {
      await patch({ shortcuts: { ...configRef.current.shortcuts, [action]: accelerator } })
      void window.hts.getPermissions().then(setPermissions)
    },
    [patch]
  )

  if (!ready) return <div className="settings" />

  return (
    <div className="settings">
      <div className="bg-flow" aria-hidden="true">
        <div className="ambient-blob blob-a" />
        <div className="ambient-blob blob-b" />
        <div className="ambient-blob blob-c" />
        <div className="ambient-blob blob-d" />
        <div className="ambient-blob blob-e" />
        <div className="ambient-sheen" />
        <div className="ambient-grid" />
        <div className="ambient-grain" />
      </div>
      <div className="titlebar">
        <div className="titlebar-left">
          <HLogo size={22} className="titlebar-logo" />
          <span className="titlebar-name">Hts</span>
          <span className="titlebar-sub">划词 / 截图翻译</span>
        </div>
        <div className="titlebar-actions">
          {window.hts.platform !== 'darwin' && (
            <button className="win-btn" onClick={() => void window.hts.minimizeWindow()} title="最小化">
              ─
            </button>
          )}
          <button className="win-btn danger" onClick={() => void window.hts.closeWindow()} title="关闭">
            ✕
          </button>
        </div>
      </div>

      <div className="settings-body">
        <nav className="sidebar">
          <div className="sidebar-label">设置</div>
          {TABS.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="nav-icon"><Icon name={item.icon} size={17} /></span>
              {item.label}
            </button>
          ))}
          <div className="sidebar-footer">
            Hts v{appInfo?.version ?? '—'}<br />
            常驻菜单栏 / 托盘
          </div>
        </nav>

        <main className="content">
          <div className="page-enter" key={tab}>
            {tab === 'shortcuts' && (
              <ShortcutsTab config={config} onSave={saveShortcut} status={shortcutStatus} />
            )}
            {tab === 'translate' && (
              <TranslateTab config={config} patch={patchTranslate} patchNested={patchNested} />
            )}
            {tab === 'ocr' && (
              <OcrTab config={config} permissions={permissions} patch={patch} onPermissions={setPermissions} />
            )}
            {tab === 'general' && <GeneralTab config={config} patch={patch} />}
            {tab === 'about' && (
              <AboutTab config={config} patch={patch} appInfo={appInfo} update={update} />
            )}
          </div>
        </main>
      </div>
    </div>
  )
}

/* ---------- tabs ---------- */
function ShortcutsTab({
  config,
  onSave,
  status
}: {
  config: HtsConfig
  onSave: (action: ShortcutAction, value: string) => Promise<void>
  status: ShortcutStatus[]
}): React.ReactElement {
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">快捷键</h1>
        <p className="page-desc">
          默认组合是 <span className="inline-code">Alt</span> + 一个字母，单手就能按。
          点击「录制」后直接按下新组合即可保存；若被系统或其他应用占用，
          红色标签会写明原因，点一下标签就能立刻重新录制。
        </p>
      </div>
      <div className="card">
        <div className="card-title">全局快捷键 <span className="tag">{SHORTCUT_ACTIONS.length} 项</span></div>
        {SHORTCUT_ACTIONS.map((action) => (
          <ShortcutRow
            key={action}
            action={action}
            value={config.shortcuts[action]}
            status={status.find((s) => s.action === action)}
            onSave={(value) => onSave(action, value)}
            onTest={() => void window.hts.triggerAction(action)}
          />
        ))}
      </div>
      <div className="banner">
        <b style={{ color: 'var(--text)' }}>划词 / 框选翻译怎么用：</b>
        选中文字后按快捷键会直接翻译；<b style={{ color: 'var(--text)' }}>没有选区时会自动进入框选模式</b>
        ——屏幕静止不动，按住鼠标左键拖出一个矩形，松开后自动识别框内文字并翻译。
        <br />
        macOS 首次使用需在「系统设置 → 隐私与安全性」里授权辅助功能与屏幕录制，勾选后要重启应用。
        每行右侧徽标显示的是主进程真实注册结果，显示「已启用」才代表这个组合真的生效。
      </div>
    </>
  )
}

function TranslateTab({
  config,
  patch,
  patchNested
}: {
  config: HtsConfig
  patch: (p: Partial<HtsConfig['translate']>) => void
  patchNested: <K extends keyof HtsConfig['translate']>(
    key: K,
    p: Partial<HtsConfig['translate'][K]>
  ) => void
}): React.ReactElement {
  const t = config.translate
  // Read-only feedback for the single self-host input: the key carries the
  // relay origin, so show the user where it will connect without asking for it.
  const licenseInfo = (() => {
    const raw = t.selfhost.licenseKey.trim()
    if (!raw) return { state: 'empty' as const, baseURL: '', message: '' }
    try {
      return { state: 'ok' as const, baseURL: parseLicenseKey(raw).baseURL, message: '' }
    } catch (error) {
      return {
        state: 'bad' as const,
        baseURL: '',
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })()
  const [sample, setSample] = useState('Hello, world. This is a test of the Hts translation pipeline.')
  const [testResult, setTestResult] = useState<{ text: string; error?: string } | null>(null)
  const [testing, setTesting] = useState(false)

  const runTest = async () => {
    if (testing || !sample.trim()) return
    setTesting(true)
    setTestResult(null)
    try {
      const result = await window.hts.testTranslate(sample)
      setTestResult({ text: `【${result.provider}】\n${result.text}` })
    } catch (error) {
      const cleaned = (error as Error).message
        .replace(/^Error invoking remote method '[^']+':\s*/, '')
        .replace(/^Error:\s*/, '')
      setTestResult({ text: '', error: cleaned })
    } finally {
      setTesting(false)
    }
  }

  // App-wide rule (same as the translation panel): plain Enter sends.
  // Never steal Enter from an IME candidate list or a ⌘/Ctrl/Alt/Shift chord.
  const onSampleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault()
      void runTest()
    }
  }

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">翻译服务</h1>
        <p className="page-desc">不锁定供应商。要给不能翻墙的电脑用，选「自建翻译服务」并粘贴服务器生成的一枚密钥即可。</p>
      </div>

      <div className="card">
        <div className="card-title">当前服务</div>
        <div className="provider-grid">
          {PROVIDER_LIST.map((provider) => (
            <button
              key={provider.id}
              className={`provider ${t.provider === provider.id ? 'active' : ''}`}
              onClick={() => patch({ provider: provider.id as ProviderId })}
            >
              <div className="provider-name">
                <span className={`dot ${t.provider === provider.id ? 'on' : ''}`} />
                {provider.label}
                {t.provider === provider.id && (
                  <span className="provider-check"><Icon name="check" size={11} /></span>
                )}
              </div>
              <div className="provider-note">{provider.note}</div>
            </button>
          ))}
        </div>

        <div className="field-grid">
          <Field label="目标语言">
            <Select
              className="select"
              value={t.targetLang}
              onChange={(e) => patch({ targetLang: e.target.value })}
            >
              {TARGET_LANGUAGES.map((lang) => (
                <option key={lang.value} value={lang.value}>{lang.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="源语言">
            <Select
              className="select"
              value={t.sourceLang}
              onChange={(e) => patch({ sourceLang: e.target.value })}
            >
              {SOURCE_LANGUAGES.map((lang) => (
                <option key={lang.value} value={lang.value}>{lang.label}</option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">合并 OCR 换行</div>
            <div className="row-desc">截图识别出的多行文本合并成一段后再翻译，通常译文更连贯</div>
          </div>
          <div className="row-control">
            <Switch value={t.joinOcrLines} onChange={(v) => patch({ joinOcrLines: v })} />
          </div>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">失败时自动兜底</div>
            <div className="row-desc">
              {t.provider === 'google'
                ? '当前已是免密钥通道，无需兜底'
                : t.provider === 'selfhost'
                  ? '自建服务失败时不走 Google（无 VPN 环境不可达，只会白等）；若已配置 OpenAI 兼容通道且填了 Key，则改用它兜底。配置错误仍直接报错'
                  : '主通道过载 / 限流 / 余额不足时自动改用 Google 免密钥翻译，先给出译文；Key 无效、Base URL 写错这类配置问题仍直接报错'}
            </div>
          </div>
          <div className="row-control">
            <Switch value={t.autoFallback !== false} onChange={(v) => patch({ autoFallback: v })} />
          </div>
        </div>
      </div>

      {t.provider === 'openai' && (
        <div className="card">
          <div className="card-title">OpenAI 兼容接口</div>
          <div className="preset-row">
            {OPENAI_PRESETS.map((preset) => (
              <button
                key={preset.id}
                className="btn tiny ghost"
                title={preset.note}
                onClick={() =>
                  patchNested('openai', {
                    baseURL: preset.baseURL,
                    model: preset.model,
                    fallbackModel: preset.fallbackModel ?? ''
                  })
                }
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="row-desc" style={{ marginBottom: 10 }}>
            一键填入 Base URL 与模型名，API Key 仍需到对应平台生成；模型名以各平台控制台当期列表为准。
          </div>
          <Field label="Base URL">
            <input className="input" value={t.openai.baseURL} placeholder="https://api.openai.com/v1"
              onChange={(e) => patchNested('openai', { baseURL: e.target.value })} />
          </Field>
          <div className="field-grid">
            <Field label="API Key">
              <input className="input" type="password" value={t.openai.apiKey} placeholder="sk-…"
                onChange={(e) => patchNested('openai', { apiKey: e.target.value })} />
            </Field>
            <Field label="模型">
              <input className="input" value={t.openai.model} placeholder="gpt-4o-mini"
                onChange={(e) => patchNested('openai', { model: e.target.value })} />
            </Field>
          </div>
          <Field label="备用模型（可选）">
            <input className="input" value={t.openai.fallbackModel} placeholder="主模型限流时自动切换，如 glm-4-flash"
              onChange={(e) => patchNested('openai', { fallbackModel: e.target.value })} />
          </Field>
          <div className="row-desc">
            主模型遇到限流 / 过载（如智谱免费模型高峰期 429）时自动换这个模型重试，与主模型不同即可；留空则不降级。
          </div>
          <Field label="System Prompt">
            <input className="input" value={t.openai.systemPrompt}
              onChange={(e) => patchNested('openai', { systemPrompt: e.target.value })} />
          </Field>
          <div className="row-desc" style={{ marginTop: 10, lineHeight: 1.7 }}>
            返回 429 一般有两种情况：账户额度 / 余额用尽（配额耗尽，需充值或换 Key），或短时调用频率超限（稍后重试即可）。错误详情里会直接给出服务端原始说明。
          </div>
        </div>
      )}

      {t.provider === 'selfhost' && (
        <div className="card">
          <div className="card-title">自建翻译服务</div>
          <div className="row-desc" style={{ marginBottom: 12, lineHeight: 1.7 }}>
            向你的翻译服务管理员获取接入密钥，粘贴到下面就能使用划词 / 截图翻译。
            服务地址由密钥提供；客户端不保存付费 API Key。
          </div>
          <Field label="接入密钥">
            <input
              className="input"
              type="password"
              value={t.selfhost.licenseKey}
              placeholder={SELFHOST_HINT}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => patchNested('selfhost', { licenseKey: e.target.value })}
            />
          </Field>
          <div className="row-desc" style={{ marginTop: 10, lineHeight: 1.7 }}>
            {licenseInfo.state === 'ok' && (
              <>服务地址：<span className="inline-code">{licenseInfo.baseURL}</span>（由密钥解析，无需填写）</>
            )}
            {licenseInfo.state === 'bad' && (
              <span style={{ color: 'var(--danger)' }}>密钥无法识别：{licenseInfo.message}</span>
            )}
            {licenseInfo.state === 'empty' && (
              '还未填写密钥。密钥的有效期和设备使用范围由你的翻译服务管理员设置。'
            )}
          </div>
          <div className="row-desc" style={{ marginTop: 8, lineHeight: 1.7 }}>
            请只在你信任的设备上保存密钥；如遇到密钥或连接问题，请联系翻译服务管理员。
          </div>
        </div>
      )}

      {t.provider === 'google' && (
        <div className="banner">
          Google 翻译为免密钥端点，需在可访问境外网络的环境使用。国内无 VPN 的电脑请切换到「自建翻译服务」，或选 OpenAI 兼容接口并填国内可直连的服务商。
        </div>
      )}

      <div className="test-box">
        <div className="test-head">
          <div className="card-title" style={{ margin: 0 }}>测试翻译</div>
          <button className="btn primary tiny" onClick={() => void runTest()} disabled={testing || !sample.trim()}>
            {testing ? '请求中…' : '发送测试'}
            {!testing && <span className="kbd-hint">Enter</span>}
          </button>
        </div>
        <div className="row-desc" style={{ marginBottom: 8 }}>
          当前：{PROVIDER_LIST.find((p) => p.id === t.provider)?.label ?? t.provider}
          {t.provider === 'openai' && ` · ${t.openai.baseURL} · ${t.openai.model || 'gpt-4o-mini'}`}
          {t.provider === 'selfhost' && ` · ${licenseInfo.state === 'ok' ? licenseInfo.baseURL : licenseInfo.state === 'empty' ? '未填写密钥' : '密钥格式不正确'}`}
        </div>
        <input
          className="input"
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          onKeyDown={onSampleKeyDown}
          placeholder="输入一段测试文本…（Enter 发送）"
        />
        {testResult && (
          <div className={`test-result ${testResult.error ? 'error' : ''}`}>
            {testResult.error ?? testResult.text}
          </div>
        )}
      </div>
    </>
  )
}

function OcrTab({
  config,
  permissions,
  patch,
  onPermissions
}: {
  config: HtsConfig
  permissions: PermissionState | null
  patch: (p: Partial<HtsConfig>) => void
  onPermissions: (p: PermissionState) => void
}): React.ReactElement {
  const isMac = window.hts.platform === 'darwin'
  const refresh = async (request = false) => {
    const state = request
      ? await window.hts.requestPermissions()
      : await window.hts.getPermissions()
    onPermissions(state)
  }

  const statusRow = (label: string, ok: boolean, hint: string) => (
    <div className="status-line">
      <span className={`dot ${ok ? 'on' : 'off'}`} />
      <span style={{ minWidth: 108 }}>{label}</span>
      <span style={{ color: 'var(--faint)' }}>{ok ? '已就绪' : hint}</span>
    </div>
  )

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">识别与截图</h1>
        <p className="page-desc">
          macOS 优先使用系统 Vision 框架（离线）；Windows 使用 tesseract.js + 随包语言数据。
          截图时会按框选栏选的源语言自动调整识别优先级（中 / 英 / 日 / 韩 / 法 / 德 / 西 / 俄）。
          源语言默认为「自动检测」，会先按文字脚本判定语种再识别，比指定语言多约 1–2 秒。
          划词取词直接读取系统文本，任何语言都能完整获取，不受下方识别语言影响。
        </p>
      </div>

      <div className="card">
        <div className="card-title">识别引擎</div>
        <Field label="引擎">
          <Select className="select" value={config.ocr.engine}
            onChange={(e) => patch({ ocr: { ...config.ocr, engine: e.target.value as HtsConfig['ocr']['engine'] } })}>
            <option value="auto">自动（推荐）</option>
            <option value="vision">仅 Vision（macOS）</option>
            <option value="tesseract">仅 tesseract.js</option>
          </Select>
        </Field>
        <Field label="tesseract 语言">
          <Select className="select" value={config.ocr.langs}
            onChange={(e) => patch({ ocr: { ...config.ocr, langs: e.target.value } })}>
            <option value="chi_sim+eng">简体中文 + 英文</option>
            <option value="chi_sim">简体中文</option>
            <option value="eng">英文</option>
            <option value="jpn">日语</option>
            <option value="jpn+eng">日语 + 英文</option>
            <option value="kor">韩语</option>
            <option value="fra">法语</option>
            <option value="deu">德语</option>
            <option value="spa">西班牙语</option>
            <option value="rus">俄语</option>
            <option value="fra+eng">法语 + 英文</option>
            <option value="deu+eng">德语 + 英文</option>
            <option value="spa+eng">西班牙语 + 英文</option>
            <option value="rus+eng">俄语 + 英文</option>
            <option value="chi_sim+eng+jpn">中 / 英 / 日</option>
            <option value="chi_sim+eng+jpn+kor">中 / 英 / 日 / 韩</option>
            <option value="chi_sim+eng+jpn+kor+fra+deu+spa+rus">全部语种（最慢）</option>
          </Select>
        </Field>
        <div className="row-desc" style={{ marginTop: 10 }}>
          语言包对照：日语 <span className="inline-code">jpn</span>、韩语 <span className="inline-code">kor</span>、
          法语 <span className="inline-code">fra</span>、德语 <span className="inline-code">deu</span>、
          西班牙语 <span className="inline-code">spa</span>、俄语 <span className="inline-code">rus</span>，
          首次使用需运行 <span className="inline-code">npm run ocr:tessdata</span> 下载。
          一次加载的语言越多，识别越慢；只截单一语种时选该语种最快。
        </div>
      </div>

      <div className="card">
        <div className="card-title">运行环境</div>
        {statusRow('原生组件', permissions?.nativeHelper ?? false, isMac ? '运行 npm run ocr:helper' : 'Windows 不需要')}
        {statusRow('OCR 语言包', permissions?.tessdata ?? false, '运行 npm run ocr:tessdata')}
        {isMac && (
          <>
            {statusRow('辅助功能权限', permissions?.accessibility ?? false, '用于划词取词')}
            {statusRow('屏幕录制权限', permissions?.screenRecording === 'granted', '用于截图识别')}
          </>
        )}
        <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
          <button className="btn tiny" onClick={() => void refresh(false)}>刷新状态</button>
          {isMac && (
            <button className="btn tiny primary" onClick={() => void refresh(true)}>检查并请求权限</button>
          )}
        </div>
      </div>

      <div className="banner ok">
        截图流程：按快捷键 → 屏幕定格 → 拖拽框选 → 松开即识别。按 <span className="inline-code">ESC</span> 取消，框选小于 8px 视为无效。
      </div>
    </>
  )
}

function GeneralTab({
  config,
  patch
}: {
  config: HtsConfig
  patch: (p: Partial<HtsConfig>) => void
}): React.ReactElement {
  const [confirmReset, setConfirmReset] = useState(false)
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">通用</h1>
        <p className="page-desc">启动行为、结果浮窗与外观。</p>
      </div>
      <div className="card">
        <div className="card-title">行为</div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">开机自动启动</div>
            <div className="row-desc">登录系统后在后台常驻</div>
          </div>
          <div className="row-control">
            <Switch value={config.general.launchAtLogin}
              onChange={(v) => patch({ general: { ...config.general, launchAtLogin: v } })} />
          </div>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">失焦自动隐藏结果</div>
            <div className="row-desc">点击其他应用时自动关闭翻译浮窗；图钉可固定</div>
          </div>
          <div className="row-control">
            <Switch value={config.general.autoHideResult}
              onChange={(v) => patch({ general: { ...config.general, autoHideResult: v } })} />
          </div>
        </div>
        {window.hts.platform === 'darwin' && (
          <div className="row">
            <div className="row-main">
              <div className="row-label">显示 Dock 图标</div>
              <div className="row-desc">关闭后仅保留菜单栏图标，更接近 Bob 的常驻方式</div>
            </div>
            <div className="row-control">
              <Switch value={config.general.showDockIcon}
                onChange={(v) => patch({ general: { ...config.general, showDockIcon: v } })} />
            </div>
          </div>
        )}
        <div className="row">
          <div className="row-main">
            <div className="row-label">外观</div>
            <div className="row-desc">切换玻璃材质与明暗配色，所有窗口实时同步</div>
          </div>
          <div className="row-control">
            <Segmented
              value={config.appearance.theme}
              options={[
                { value: 'dark', label: '深色' },
                { value: 'light', label: '浅色' },
                { value: 'system', label: '自动' }
              ]}
              onChange={(value) => patch({ appearance: { theme: value } })}
            />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">维护</div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">恢复默认设置</div>
            <div className="row-desc">快捷键、翻译服务与全部开关都会重置</div>
          </div>
          <div className="row-control">
            {confirmReset ? (
              <>
                <button className="btn tiny primary" onClick={async () => {
                  await window.hts.resetConfig()
                  setConfirmReset(false)
                }}>确认重置</button>
                <button className="btn tiny ghost" onClick={() => setConfirmReset(false)}>取消</button>
              </>
            ) : (
              <button className="btn tiny" onClick={() => setConfirmReset(true)}>重置</button>
            )}
          </div>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">退出 Hts</div>
            <div className="row-desc">结束后台常驻</div>
          </div>
          <div className="row-control">
            <button className="btn tiny" onClick={() => void window.hts.quit()}>退出</button>
          </div>
        </div>
      </div>
    </>
  )
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  const mb = bytes / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function AboutTab({
  config,
  patch,
  appInfo,
  update
}: {
  config: HtsConfig
  patch: (p: Partial<HtsConfig>) => void
  appInfo: AppInfo | null
  update: UpdateState
}): React.ReactElement {
  const [busy, setBusy] = useState(false)
  const version = appInfo?.version ?? update.currentVersion
  const stage = update.stage
  const busyStage = stage === 'checking' || stage === 'downloading'
  const canCheck = update.supported && !busy && !busyStage
  const tone = stage === 'error' ? 'bad' : stage === 'ready' ? 'ok' : 'plain'

  const act = async (run: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await run()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">关于 Hts</h1>
        <p className="page-desc">版本信息、更新与按键分工。</p>
      </div>

      <div className="card about-card">
        <HLogo size={76} className="about-logo" />
        <h2 className="about-name">Hts</h2>
        <div className="about-version">
          v{version} · {appInfo?.platform === 'darwin' ? 'macOS' : 'Windows'}
          {appInfo && !appInfo.packaged ? ' · 开发构建' : ''}
        </div>
        <div className="about-text">
          划词翻译与截图 OCR 翻译。图标为原创几何化 H 艺术字，未使用任何第三方素材。
        </div>
      </div>

      <div className="card">
        <div className="card-title">软件更新</div>

        <div className="row">
          <div className="row-main">
            <div className="row-label">当前版本</div>
            <div className="row-desc">
              v{version} ·{' '}
              {appInfo?.channel === 'prerelease' ? '预览通道' : '稳定通道'} · Electron{' '}
              {appInfo?.electron ?? '—'}
            </div>
          </div>
          <div className="row-control">
            <button
              className="btn tiny"
              disabled={!canCheck}
              onClick={() => void act(() => window.hts.checkForUpdates())}
            >
              {stage === 'checking' ? '检查中…' : '检查更新'}
            </button>
          </div>
        </div>

        <div className={`update-status ${tone}`}>
          <span className="dot" />
          <span>{update.error ?? updateStatusLabel(update)}</span>
        </div>

        {stage === 'downloading' && (
          <>
            <div
              className="update-progress"
              role="progressbar"
              aria-valuenow={update.percent ?? 0}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span style={{ width: `${update.percent ?? 0}%` }} />
            </div>
            <div className="update-meta">
              {formatBytes(update.transferred)}
              {update.total ? ` / ${formatBytes(update.total)}` : ''}
            </div>
          </>
        )}

        {(stage === 'available' || stage === 'ready' || stage === 'error') && (
          <div className="update-actions">
            {stage === 'available' && update.canInstall && (
              <button
                className="btn tiny primary"
                disabled={busy}
                onClick={() => void act(() => window.hts.downloadUpdate())}
              >
                下载 v{update.availableVersion}
              </button>
            )}
            {stage === 'ready' && update.canInstall && (
              <button
                className="btn tiny primary"
                onClick={() => void window.hts.installUpdate()}
              >
                重启并安装
              </button>
            )}
            {stage === 'error' && (
              <button
                className="btn tiny"
                disabled={!canCheck}
                onClick={() => void act(() => window.hts.checkForUpdates())}
              >
                重试
              </button>
            )}
            <button className="btn tiny ghost" onClick={() => void window.hts.openReleases()}>
              打开发布页
            </button>
          </div>
        )}

        {update.releaseNotes && (stage === 'available' || stage === 'ready') && (
          <pre className="update-notes">{update.releaseNotes}</pre>
        )}

        <div className="row update-toggle">
          <div className="row-main">
            <div className="row-label">自动检查更新</div>
            <div className="row-desc">启动后静默检查，每 4 小时复查；下载与安装始终由你确认</div>
          </div>
          <div className="row-control">
            <Switch
              value={config.general.autoCheckUpdates}
              onChange={(v) =>
                patch({ general: { ...config.general, autoCheckUpdates: v } })
              }
            />
          </div>
        </div>

        <div className="update-foot">
          <span>更新源：GitHub Releases</span>
          <button className="link-btn" onClick={() => void window.hts.openExternal(RELEASES_URL)}>
            查看全部版本
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-title">按键分工</div>
        {SHORTCUT_ACTIONS.map((action) => (
          <div key={action} className="status-line" style={{ padding: '5px 0' }}>
            <span style={{ minWidth: 140, color: 'var(--text)' }}>
              {SHORTCUT_META[action].label}
            </span>
            <span className="inline-code">
              {config.shortcuts[action].split('+').map(formatKey).join(' + ')}
            </span>
          </div>
        ))}
        <div className="row-desc" style={{ marginTop: 10, lineHeight: 1.8 }}>
          划词取词在 macOS 上优先走辅助功能 API（不改动剪贴板），Windows 走剪贴板探针；
          截图使用桌面捕获 + 框选；翻译服务可自由切换。
        </div>
      </div>
    </>
  )
}

/* ---------- boot guards ---------- */
function hasHtsBridge(): boolean {
  return typeof (window as unknown as { hts?: unknown }).hts === 'object'
}

function BootError({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="boot-error">
      <HLogo size={44} />
      <h1>{title}</h1>
      {children}
    </div>
  )
}

/** Vite 的 5173 页面在普通浏览器里没有 preload，直接打开必然拿不到 window.hts。 */
function BootGate({ children }: { children: React.ReactNode }): React.ReactElement {
  if (!hasHtsBridge()) {
    return (
      <BootError title="请在 Hts 应用窗口中使用">
        <p>
          当前页面是在普通浏览器里打开的，缺少 Electron 预加载的{' '}
          <span className="inline-code">window.hts</span> 接口，设置界面无法启动。
        </p>
        <p>
          请在项目目录执行 <span className="inline-code">npm run dev</span>，使用自动弹出的 Hts
          窗口；不要直接访问 <span className="inline-code">localhost:5173</span>。
        </p>
        <p className="boot-hint">
          「Download the React DevTools」只是开发模式的信息提示，不是报错。
        </p>
      </BootError>
    )
  }
  return <>{children}</>
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <BootError title="界面加载失败">
          <p>{this.state.error.message}</p>
          <p>关闭窗口后重新打开即可；开发者工具控制台里有完整堆栈。</p>
        </BootError>
      )
    }
    return this.props.children
  }
}

void initTheme()
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <BootGate>
      <SettingsApp />
    </BootGate>
  </ErrorBoundary>
)
