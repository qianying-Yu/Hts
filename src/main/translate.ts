import type { HtsConfig, ProviderId, TranslateConfig, TranslateResult } from '@shared/types'
// Explicit .ts extension: this file is also executed directly by Node's
// --experimental-strip-types in scripts/test-translate.mjs.
import { parseLicenseKey } from '../shared/license.ts'
import { createHash } from 'node:crypto'

const TIMEOUT = 20_000
// Production wires Electron's Chromium stack so system and PAC proxies work.
let httpFetch: typeof fetch = (...args) => fetch(...args)

export function setHttpFetch(fetcher: typeof fetch): void {
  httpFetch = fetcher
}
/** Short backoff for transient errors (network, 5xx, generic rate limit). */
const FAST_RETRY_DELAYS = [700, 1600, 2400]
/** Long backoff for server-side overload (e.g. Zhipu 1305): providers advise widening the interval. */
const OVERLOAD_RETRY_DELAYS = [1500, 3500, 6000]
/**
 * Attempts beyond the first one. Kept deliberately low now that a failed channel
 * falls through to Google: 1305 overloads last for minutes, so three long waits
 * only delay the translation the user is waiting for.
 */
const OPENAI_RETRIES = 1
/** Google's keyless endpoint takes the text in the query string; stay well under URL limits. */
const GOOGLE_CHUNK = 1200
/** Chunks translated in parallel. Low on purpose: the keyless endpoint throttles. */
const GOOGLE_CHUNK_CONCURRENCY = 3

const log = (message: string): void => console.log(`[hts] ${message}`)

const PROVIDER_LABEL: Record<ProviderId, string> = {
  google: 'Google 翻译',
  openai: 'OpenAI 兼容接口',
  selfhost: '自建翻译服务'
}

/**
 * Fixed prompt for the private relay. Lives on the client so the relay is a
 * dumb, stateless proxy — it never needs to know Hts-specific translation
 * rules and can be pointed at any OpenAI-compatible upstream.
 */
const SELFHOST_PROMPT =
  'You are a professional translation engine. Translate the user text into the requested language. ' +
  'Detect the source language automatically. Output ONLY the translation, no explanations, ' +
  'no quotes, no notes. Preserve line breaks and formatting.'

/** Progress hook so the result window can show "overloaded, retrying in 1.5s". */
export interface TranslateHooks {
  onPhase?: (phase: string) => void
}

/**
 * Session cache for finished translations.
 *
 * Selection translation is highly repetitive in real use: the same word, the
 * same sentence, the same error message gets selected again and again. A hit
 * costs 0ms instead of a full round trip (0.7-1.8s on the keyless Google
 * endpoint from mainland China, 1-3s through an LLM relay).
 *
 * Only successful results are stored; errors must be retried. The key includes
 * the channel identity, so switching provider / model / key never serves a
 * stale answer, and `clearTranslateCache()` is called on any config change.
 */
const CACHE_LIMIT = 200
const cache = new Map<string, TranslateResult>()
/** Identical text hit twice before the first answer lands: share one request. */
const inflight = new Map<string, Promise<TranslateResult>>()

function cacheKey(input: string, cfg: TranslateConfig): string {
  const channel =
    cfg.provider === 'openai'
      ? `openai:${cfg.openai.baseURL}:${cfg.openai.model}:${cfg.openai.fallbackModel}`
      : cfg.provider === 'selfhost'
        ? // Hash the key: it should not sit in a cache key in plaintext.
          `selfhost:${createHash('sha1').update(cfg.selfhost.licenseKey).digest('hex').slice(0, 12)}`
        : 'google'
  return `${channel}|${cfg.sourceLang}>${cfg.targetLang}|${cfg.joinOcrLines ? 'join' : 'raw'}|${input}`
}

/** Called when the translation settings change so no stale answer survives. */
export function clearTranslateCache(): void {
  cache.clear()
  inflight.clear()
}

function remember(key: string, result: TranslateResult): void {
  cache.set(key, result)
  if (cache.size <= CACHE_LIMIT) return
  const oldest = cache.keys().next().value
  if (oldest !== undefined) cache.delete(oldest)
}

/** Lets the regression test shrink every backoff to ~20ms. Read at sleep time, not import time. */
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    setTimeout(resolve, Math.round(ms * (process.env.HTS_TEST_FAST ? 0.02 : 1)))
  )

/**
 * Why a request failed. Provider business codes matter more than HTTP status:
 * Zhipu returns 429 for "out of balance" (1113), "concurrency limit" (1302),
 * "model overloaded" (1305) and "usage cap" (1308/1310) — each needs a different remedy.
 */
type FailureKind = 'quota' | 'usage-cap' | 'overload' | 'rate' | 'network' | 'other'

function classifyFailure(detail: string): FailureKind {
  const lower = detail.toLowerCase()
  if (/(?:^|\D)(?:1113|402)(?:\D|$)/.test(lower)) return 'quota'
  if (/quota|insufficient|billing|balance|credit|额度|余额|欠费/.test(lower)) return 'quota'
  if (/(?:^|\D)(?:1308|1310|1316|1317|1318|1319|1320|1321)(?:\D|$)/.test(lower)) return 'usage-cap'
  if (/(?:^|\D)(?:1302|1305)(?:\D|$)/.test(lower)) return 'overload'
  if (/访问量过大|过载|overload|繁忙|temporarily unavailable/.test(lower)) return 'overload'
  if (/rate.?limit|请求过于频繁|限流|too many requests/.test(lower)) return 'rate'
  return 'other'
}

/** Request failure with machine-readable cause, so callers can react (e.g. model fallback). */
class RequestError extends Error {
  readonly status: number
  readonly kind: FailureKind
  constructor(message: string, status: number, kind: FailureKind) {
    super(message)
    this.status = status
    this.kind = kind
  }
}

/** Turn any error payload (string / object / array / nested `error`) into readable text. */
function stringifyError(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(stringifyError).filter(Boolean).join('; ')
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const text = [obj.message, obj.msg, obj.detail, obj.description, obj.error_description]
      .map(stringifyError)
      .filter(Boolean)
      .join(' · ')
    const meta = [
      ...new Set(
        [obj.code, obj.type, obj.status]
          .filter((v) => typeof v === 'string' || typeof v === 'number')
          .map(String)
          .filter(Boolean)
      )
    ].join('/')
    if (text) return meta ? `${text}（${meta}）` : text
    if (obj.error !== undefined) {
      const nested = stringifyError(obj.error)
      if (nested) return nested
    }
    try {
      return JSON.stringify(obj)
    } catch {
      return ''
    }
  }
  return ''
}

/** Extract the real message from JSON error bodies, HTML, or plain text. */
function extractDetail(body: string): string {
  const raw = body.trim()
  if (!raw) return ''
  try {
    const parsed: unknown = JSON.parse(raw)
    const obj =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    const parts = obj
      ? [obj.error, obj.message, obj.msg, obj.detail, obj.errors]
          .map(stringifyError)
          .filter(Boolean)
      : [stringifyError(parsed)]
    const detail = [...new Set(parts)].join(' · ')
    if (detail) return detail.slice(0, 400)
    return stringifyError(obj ?? parsed).slice(0, 400)
  } catch {
    return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 240)
  }
}

function statusHint(status: number, kind: FailureKind): string {
  switch (status) {
    case 400:
      return '请求参数被拒绝：检查模型名在该服务是否可用，以及 system prompt 是否合规。'
    case 401:
      return 'API Key 无效或已过期：请重新核对密钥。'
    case 403:
      return '密钥无权限访问该模型，或当前地区 / 网络被服务端拒绝。'
    case 404:
      return '接口路径不存在：Base URL 一般填到 /v1 即可（不要带 /chat/completions），并确认模型名。'
    case 408:
    case 504:
      return '请求超时：检查网络或代理设置。'
    case 429:
      switch (kind) {
        case 'quota':
          return '账户额度 / 余额不足（如智谱 1113 / OpenAI insufficient_quota）：重试无效，请到服务商控制台充值、更换 Key 或换用其他模型。'
        case 'usage-cap':
          return '已达周期用量上限（周 / 月限额）：等待限额自动重置，或到控制台调整套餐。'
        case 'overload':
          return '服务端过载（如智谱 1305「模型访问量过大」）：免费模型高峰期的正常现象，与余额和 Key 无关。若已开启自动兜底，说明 Google 通道此刻也不可达（多为网络 / 代理问题）。可换备用模型、避开工作日 14:00–18:00 高峰，或换供应商。'
        default:
          return '请求过于频繁被限流：已自动重试仍未通过，请稍等片刻再试，或降低调用频率 / 升级套餐。'
      }
    default:
      if (status >= 500) return '服务端暂时异常，稍后重试。'
      return status >= 400 ? '请求被服务端拒绝。' : ''
  }
}

function parseRetryAfter(header: string | null): number {
  if (!header) return 0
  const seconds = Number(header.trim())
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 5000) : 0
}

function formatFailure(status: number, body: string, retryAfter: number, kind: FailureKind): string {
  const detail = extractDetail(body) || '(响应体为空)'
  const hint = statusHint(status, kind)
  const wait = retryAfter ? `，服务端建议等待 ${Math.ceil(retryAfter / 1000)}s` : ''
  return `HTTP ${status}${wait}：${detail}${hint ? `\n${hint}` : ''}`
}

function delayFor(attempt: number, kind: FailureKind): number {
  const table = kind === 'overload' ? OVERLOAD_RETRY_DELAYS : FAST_RETRY_DELAYS
  return table[Math.min(attempt, table.length - 1)]
}

/** Short human label for a failure cause, shown in the result window while retrying. */
function kindLabel(kind: FailureKind): string {
  switch (kind) {
    case 'overload':
      return '服务端过载'
    case 'rate':
      return '被限流'
    case 'quota':
      return '余额不足'
    case 'usage-cap':
      return '额度用尽'
    case 'network':
      return '网络异常'
    default:
      return '请求失败'
  }
}

async function request(
  url: string,
  init: RequestInit = {},
  retries = 1,
  hooks?: TranslateHooks
): Promise<string> {
  let lastError: RequestError | undefined
  for (let attempt = 0; attempt <= retries; attempt++) {
    let response: Response
    try {
      response = await httpFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      lastError = new RequestError(
        `网络请求失败：${reason}\n检查网络 / 代理设置，或稍后重试。`,
        0,
        'network'
      )
      if (attempt === retries) break
      const wait = delayFor(attempt, 'network')
      log(`${lastError.message.split('\n')[0]} — ${wait}ms 后自动重试`)
      hooks?.onPhase?.(`网络异常，${(wait / 1000).toFixed(1)}s 后重试`)
      await sleep(wait)
      continue
    }

    const body = await response.text()
    if (response.ok) return body

    const detail = extractDetail(body)
    const retryAfter = parseRetryAfter(response.headers.get('retry-after'))
    const kind = classifyFailure(detail)
    // Quota exhaustion and usage caps never recover on retry — fail fast instead of stalling.
    const retryable =
      kind === 'overload' ||
      kind === 'rate' ||
      response.status === 408 ||
      response.status === 504 ||
      response.status >= 500

    lastError = new RequestError(formatFailure(response.status, body, retryAfter, kind), response.status, kind)
    if (!retryable || attempt === retries) break
    const wait = Math.max(delayFor(attempt, kind), retryAfter)
    log(`${lastError.message.split('\n')[0]} — ${wait}ms 后自动重试`)
    hooks?.onPhase?.(`${kindLabel(kind)}，${(wait / 1000).toFixed(1)}s 后重试`)
    await sleep(wait)
  }
  throw lastError ?? new Error('请求失败')
}

function jsonParse<T>(body: string): T {
  return JSON.parse(body) as T
}

/**
 * The keyless Google endpoint carries the text in the query string, so long OCR
 * results would blow past the URL limit. Cut near the boundary, preferring a
 * line break and then a space, and keep the delimiter so joining is lossless.
 */
function splitForUrl(text: string, limit: number): string[] {
  if (text.length <= limit) return [text]
  const chunks: string[] = []
  let rest = text
  while (rest.length > limit) {
    const window = rest.slice(0, limit)
    const newline = window.lastIndexOf('\n')
    const space = window.lastIndexOf(' ')
    const cut = newline > limit * 0.4 ? newline + 1 : space > limit * 0.4 ? space + 1 : limit
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest) chunks.push(rest)
  return chunks
}

async function googleOne(text: string, cfg: TranslateConfig): Promise<TranslateResult> {
  const url =
    `https://translate.googleapis.com/translate_a/single?client=gtx` +
    `&sl=${encodeURIComponent(cfg.sourceLang)}&tl=${encodeURIComponent(cfg.targetLang)}` +
    `&dt=t&q=${encodeURIComponent(text)}`
  const data = jsonParse<unknown[][]>(await request(url))
  const parts = (data?.[0] ?? [])
    .map((row) => (Array.isArray(row) ? String(row[0] ?? '') : ''))
    .filter(Boolean)
  const translated = parts.join('')
  if (!translated) throw new Error('未返回译文')
  const from = Array.isArray(data?.[2]) ? String(data[2]) : data?.[2]
  return { text: translated, provider: 'Google 翻译', from: from ? String(from) : undefined, to: cfg.targetLang }
}

async function google(
  text: string,
  cfg: TranslateConfig,
  hooks?: TranslateHooks
): Promise<TranslateResult> {
  const chunks = splitForUrl(text, GOOGLE_CHUNK)
  if (chunks.length === 1) return googleOne(text, cfg)

  log(`google: ${text.length} chars split into ${chunks.length} chunks`)
  // The chunks are independent; running them 3 at a time turns a 5-chunk OCR
  // page from 5 sequential round trips into 2. Kept low on purpose: the keyless
  // endpoint throttles aggressive parallelism.
  const results: TranslateResult[] = []
  for (let i = 0; i < chunks.length; i += GOOGLE_CHUNK_CONCURRENCY) {
    const batch = chunks.slice(i, i + GOOGLE_CHUNK_CONCURRENCY)
    hooks?.onPhase?.(`长文本分段翻译中…（${i + 1}-${i + batch.length}/${chunks.length}）`)
    results.push(...(await Promise.all(batch.map((chunk) => googleOne(chunk, cfg)))))
  }
  const translated = results.map((one) => one.text).join('')
  const from = results.find((one) => one.from)?.from
  return { text: translated, provider: 'Google 翻译', from, to: cfg.targetLang }
}

async function openai(
  text: string,
  cfg: TranslateConfig,
  hooks?: TranslateHooks
): Promise<TranslateResult> {
  const { baseURL, apiKey, model, fallbackModel, systemPrompt } = cfg.openai
  if (!apiKey.trim()) throw new Error('缺少 API Key，请在设置中填写')
  const base = baseURL.trim().replace(/\/+$/, '')
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
  const primary = model.trim() || 'gpt-4o-mini'

  const callModel = (modelName: string): Promise<TranslateResult> =>
    request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`
        },
        body: JSON.stringify({
          model: modelName,
          temperature: 0.2,
          messages: [
            { role: 'system', content: `${systemPrompt}\nTarget language: ${cfg.targetLang}` },
            { role: 'user', content: text }
          ]
        })
      },
      OPENAI_RETRIES,
      hooks
    ).then((body) => {
      const data = jsonParse<{ choices?: Array<{ message?: { content?: string } }> }>(body)
      const translated = data.choices?.[0]?.message?.content?.trim()
      if (!translated) throw new Error('未返回译文')
      return { text: translated, provider: `OpenAI 兼容 · ${modelName}`, to: cfg.targetLang }
    })

  try {
    return await callModel(primary)
  } catch (error) {
    const fb = fallbackModel.trim()
    const canFallback =
      error instanceof RequestError &&
      (error.kind === 'overload' || error.kind === 'rate') &&
      fb !== '' &&
      fb !== primary
    if (!canFallback) throw error
    log(`主模型 ${primary} 被限流，自动切换备用模型 ${fb}`)
    hooks?.onPhase?.(`${primary} 不可用，改用备用模型 ${fb}`)
    const result = await callModel(fb)
    return { ...result, provider: `OpenAI 兼容 · ${fb}（限流自动切换）` }
  }
}

/**
 * Plaintext HTTP would expose the access token and every translated sentence
 * to the local network / ISP. Only loopback and private LAN addresses are
 * allowed without TLS (useful when testing the relay on the same machine).
 */
function assertSafeEndpoint(base: string): void {
  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new Error('密钥里的服务地址不是合法 URL，请向管理员重新索取密钥')
  }
  if (url.protocol === 'https:') return
  if (url.protocol !== 'http:') throw new Error('密钥里的服务地址只支持 http / https 协议')
  const host = url.hostname
  const isLocal =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  if (!isLocal) {
    throw new Error('密钥里的公网服务地址必须使用 HTTPS，否则密钥和译文会明文传输。请为域名配置证书后再生成密钥。')
  }
}

/**
 * Private relay channel. The client pastes ONE license key; the key itself
 * carries the relay origin, and the relay decides which paid upstream/model to
 * use. The upstream API key never leaves the server.
 */
async function selfhost(
  text: string,
  cfg: TranslateConfig,
  hooks?: TranslateHooks
): Promise<TranslateResult> {
  const raw = cfg.selfhost.licenseKey.trim()
  if (!raw) {
    throw new Error('未填写接入密钥，请在「翻译服务 → 自建翻译服务」粘贴服务端生成的密钥')
  }

  let license: ReturnType<typeof parseLicenseKey>
  try {
    license = parseLicenseKey(raw)
  } catch (error) {
    throw new Error(`接入密钥无效：${errorMessage(error)}`)
  }
  assertSafeEndpoint(license.baseURL)

  const url = `${license.baseURL}/chat/completions`
  const system = `${SELFHOST_PROMPT}\nTarget language: ${cfg.targetLang}`

  const body = await request(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${license.secret}`,
        'X-Hts-Client': 'hts-desktop',
        // Binds the key to this installation on its first successful request.
        'X-Hts-Device': cfg.deviceId || 'unknown-device'
      },
      body: JSON.stringify({
        // The relay owns the upstream model; the client never picks one.
        model: 'auto',
        temperature: 0.2,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: text }
        ]
      })
    },
    OPENAI_RETRIES,
    hooks
  ).catch((error) => {
    // Network failures on a private relay are almost always deployment issues,
    // so give an actionable hint instead of a bare fetch error.
    if (error instanceof RequestError && error.kind === 'network') {
      throw new RequestError(
        `${error.message}\n检查：① 密钥里的域名是否解析到服务器 ② 443 端口是否放行 ③ 证书是否有效 ④ 中继服务是否在运行`,
        0,
        'network'
      )
    }
    throw error
  })

  const data = jsonParse<{
    choices?: Array<{ message?: { content?: string } }>
    error?: unknown
  }>(body)
  const translated = data.choices?.[0]?.message?.content?.trim()
  if (!translated) throw new Error('服务未返回译文，请查看中继服务日志')
  return {
    text: translated,
    provider: '自建服务',
    to: cfg.targetLang
  }
}

function runProvider(
  provider: ProviderId,
  input: string,
  cfg: TranslateConfig,
  hooks?: TranslateHooks
): Promise<TranslateResult> {
  switch (provider) {
    case 'google':
      return google(input, cfg, hooks)
    case 'openai':
      return openai(input, cfg, hooks)
    case 'selfhost':
      return selfhost(input, cfg, hooks)
    default:
      throw new Error(`未知的翻译服务：${provider}`)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Convert self-host service errors into user-facing guidance. */
function selfhostHint(error: unknown): string {
  if (!(error instanceof RequestError)) return ''
  switch (error.status) {
    case 401:
      return '\n密钥未被服务识别：请确认粘贴完整且没有多余空格；如仍失败，请联系服务管理员。'
    case 403:
      return '\n密钥当前不可用或不适用于这台设备：请联系服务管理员核对密钥状态与设备权限。'
    case 404:
      return '\n服务地址或接口路径无效：请核对密钥是否来自正确的服务，并联系管理员检查服务配置。'
    case 429:
      return '\n服务暂时限流或额度不足：稍后重试，或联系服务管理员。'
    default:
      return ''
  }
}

function wrap(provider: ProviderId, error: unknown): Error {
  const hint = provider === 'selfhost' ? selfhostHint(error) : ''
  return new Error(`${PROVIDER_LABEL[provider]}：${errorMessage(error)}${hint}`)
}

/**
 * Where a failed primary channel should be retried.
 *
 * A private relay exists precisely for machines that cannot reach overseas
 * services, so falling back to Google there only burns a 20s timeout and never
 * succeeds. Prefer the user's own OpenAI-compatible channel instead — it is
 * often a domestic endpoint (e.g. Zhipu) that works without a VPN.
 */
function fallbackChannel(primary: ProviderId, cfg: TranslateConfig): ProviderId | null {
  if (cfg.autoFallback === false || primary === 'google') return null
  if (primary === 'selfhost') return cfg.openai.apiKey.trim() ? 'openai' : null
  return 'google'
}

/**
 * A wrong key or a wrong Base URL is a configuration mistake — retrying on another
 * channel would hide it. Everything else (overload, rate limit, quota, network,
 * 5xx) is worth a second attempt through a different service.
 */
function fallbackWorthy(error: unknown): boolean {
  if (error instanceof RequestError) {
    return ![400, 401, 403, 404].includes(error.status)
  }
  return !/没有可翻译|缺少|未配置|未填写|接入密钥无效|密钥里的/.test(errorMessage(error))
}

function reasonOf(error: unknown): string {
  if (error instanceof RequestError && error.kind === 'other') {
    return error.status >= 500 ? '服务端异常' : '请求失败'
  }
  return error instanceof RequestError ? kindLabel(error.kind) : '请求失败'
}

async function performTranslation(
  input: string,
  cfg: TranslateConfig,
  hooks?: TranslateHooks
): Promise<TranslateResult> {
  const primary = cfg.provider
  log(`translate: ${primary} ← ${input.length} chars`)

  try {
    const result = await runProvider(primary, input, cfg, hooks)
    log(`translate: ok ${result.provider} → ${result.text.length} chars`)
    return result
  } catch (error) {
    const reason = reasonOf(error)
    const target = fallbackChannel(primary, cfg)
    const tryFallback = target !== null && fallbackWorthy(error)
    if (!tryFallback) {
      log(`translate: failed ${primary} — ${errorMessage(error).split('\n')[0]}`)
      throw wrap(primary, error)
    }

    // Free tiers fail exactly when the user needs them. A working second
    // channel beats a perfect one that never arrives.
    log(`translate: ${primary} failed (${reason}) — falling back to ${target}`)
    hooks?.onPhase?.(`${PROVIDER_LABEL[primary]}${reason}，改用 ${PROVIDER_LABEL[target]} 兜底…`)
    try {
      const result = await runProvider(target, input, cfg, hooks)
      log(`translate: fallback ok → ${result.text.length} chars`)
      return { ...result, provider: `${PROVIDER_LABEL[target]} · 兜底（${PROVIDER_LABEL[primary]}${reason}）` }
    } catch (second) {
      log(`translate: fallback failed — ${errorMessage(second).split('\n')[0]}`)
      // Report the primary cause: it tells the user what to actually fix.
      throw wrap(primary, error)
    }
  }
}

/**
 * Public entry point: normalises the text, then serves it from cache, joins an
 * identical in-flight request, or issues a new one. Caching lives here (not in
 * the provider functions) so it also covers the fallback channel's answer.
 */
export async function translateText(
  text: string,
  config: HtsConfig,
  hooks?: TranslateHooks
): Promise<TranslateResult> {
  const cfg = config.translate
  const input = cfg.joinOcrLines ? text.replace(/\s*\n+\s*/g, ' ').trim() : text
  if (!input) throw new Error('没有可翻译的文本')

  const key = cacheKey(input, cfg)
  const hit = cache.get(key)
  if (hit) {
    // Refresh LRU position so a repeatedly used word is never evicted.
    cache.delete(key)
    cache.set(key, hit)
    log(`translate: cache hit → ${hit.text.length} chars (saved a round trip)`)
    return hit
  }

  const pending = inflight.get(key)
  if (pending) {
    log('translate: joining an identical request already in flight')
    return pending
  }

  const run = performTranslation(input, cfg, hooks)
  inflight.set(key, run)
  try {
    const result = await run
    if (result?.text) remember(key, result)
    return result
  } finally {
    inflight.delete(key)
  }
}
