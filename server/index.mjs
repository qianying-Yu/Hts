/**
 * Hts Translate Relay — a small, zero-dependency reverse proxy.
 *
 * Why it exists: machines without a VPN cannot reach overseas translation APIs.
 * This service runs on a server that CAN reach them (e.g. Seoul), holds the
 * paid upstream key, and exposes ONE authenticated OpenAI-compatible endpoint
 * at your own domain. Hts clients store only a service token, never the paid key.
 *
 *   Hts client ──HTTPS──> your-domain ──> this relay ──> paid upstream API
 *   (no VPN needed)        (Caddy/TLS)     (upstream key stays here)
 *
 * Deliberately NOT a general-purpose proxy: only /v1/chat/completions is
 * forwarded, with a model allowlist, body-size cap, per-token rate limit and
 * constant-time token comparison. Nothing logs request bodies or keys.
 */
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VERSION = '1.0.0'

/** Minimal .env loader so the container needs no dotenv dependency. */
function loadEnv() {
  const file = path.join(HERE, '.env')
  if (!fs.existsSync(file)) return
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq < 0) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    // Real environment variables (docker compose) always win over .env.
    if (process.env[key] === undefined) process.env[key] = value
  }
}
loadEnv()

function parseList(value) {
  return (value ?? '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * HTS_ACCESS_TOKEN accepts either plain tokens or "label:token" pairs, e.g.
 *   "office:sk_a1b2c3,home:sk_d4e5f6"
 * Labels are only used in logs / rate-limit buckets.
 */
function parseTokens(raw) {
  const out = new Map()
  for (const entry of parseList(raw)) {
    const colon = entry.indexOf(':')
    const label = colon > 0 ? entry.slice(0, colon) : `token${out.size + 1}`
    const token = colon > 0 ? entry.slice(colon + 1) : entry
    if (token) out.set(token, label)
  }
  return out
}

const number = (value, fallback) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

const config = {
  port: number(process.env.PORT, 8787),
  tokens: parseTokens(process.env.HTS_ACCESS_TOKEN ?? ''),
  upstreamBase: (process.env.UPSTREAM_BASE_URL ?? '').trim().replace(/\/+$/, ''),
  upstreamKey: (process.env.UPSTREAM_API_KEY ?? '').trim(),
  upstreamModel: (process.env.UPSTREAM_MODEL ?? '').trim(),
  allowModels: parseList(process.env.HTS_ALLOW_MODELS),
  maxBody: number(process.env.MAX_BODY_BYTES, 64 * 1024),
  ratePerMin: number(process.env.RATE_LIMIT_PER_MIN, 120),
  timeout: number(process.env.UPSTREAM_TIMEOUT_MS, 25_000)
}

if (!config.tokens.size) {
  console.error('[relay] FATAL: HTS_ACCESS_TOKEN is empty. Refusing to start an open proxy.')
  process.exit(1)
}
if (!config.upstreamBase || !config.upstreamKey) {
  console.error('[relay] FATAL: UPSTREAM_BASE_URL / UPSTREAM_API_KEY are required.')
  process.exit(1)
}
if (!config.upstreamModel) {
  console.error('[relay] FATAL: UPSTREAM_MODEL is required (used when the client sends "auto").')
  process.exit(1)
}

const upstreamUrl = config.upstreamBase.endsWith('/chat/completions')
  ? config.upstreamBase
  : `${config.upstreamBase}/chat/completions`

/** Client model -> upstream model. "auto"/empty always resolves to the default. */
function resolveModel(requested) {
  const name = typeof requested === 'string' ? requested.trim() : ''
  if (!name || name === 'auto') return config.upstreamModel
  // Only allow explicitly listed models, so a leaked token cannot be used to
  // bill an expensive model on your upstream account.
  if (!config.allowModels.includes(name)) return null
  return name
}

function safeEqual(a, b) {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

function authenticate(header) {
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match) return null
  for (const [token, label] of config.tokens) {
    if (safeEqual(match[1], token)) return label
  }
  return null
}

/** Fixed-window counter per token label. In-memory is fine for a single relay. */
const buckets = new Map()
function rateLimited(label) {
  const now = Date.now()
  const bucket = buckets.get(label)
  if (!bucket || now >= bucket.resetAt) {
    buckets.set(label, { count: 1, resetAt: now + 60_000 })
    return false
  }
  bucket.count += 1
  return bucket.count > config.ratePerMin
}
// Periodically drop stale buckets so the map cannot grow without bound.
setInterval(() => {
  const now = Date.now()
  for (const [key, bucket] of buckets) if (now >= bucket.resetAt) buckets.delete(key)
}, 60_000).unref()

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > config.maxBody) {
        // Keep consuming (but discarding) the rest so the socket stays alive
        // long enough to send a proper 413 instead of a broken connection.
        tooLarge = true
        return
      }
      if (!tooLarge) chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) reject(new Error('TOO_LARGE'))
      else resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', reject)
  })
}

async function handleChat(
  req,
  res,
  label,
  started
) {
  let raw
  try {
    raw = await readBody(req)
  } catch (error) {
    if (error instanceof Error && error.message === 'TOO_LARGE') {
      sendJson(res, 413, { error: { message: '请求体过大', type: 'payload_too_large' } })
    } else {
      sendJson(res, 400, { error: { message: '读取请求体失败', type: 'invalid_request' } })
    }
    return
  }

  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    sendJson(res, 400, { error: { message: '请求体不是合法 JSON', type: 'invalid_request' } })
    return
  }
  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    sendJson(res, 400, { error: { message: '缺少 messages', type: 'invalid_request' } })
    return
  }

  const model = resolveModel(payload.model)
  if (!model) {
    sendJson(res, 400, {
      error: {
        message: `模型 "${String(payload.model ?? '')}" 不在允许列表。可用：auto / ${config.allowModels.join(' / ')}`,
        type: 'invalid_request'
      }
    })
    return
  }
  payload.model = model

  let upstream
  try {
    upstream = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.upstreamKey}`,
        'X-Hts-Relay': VERSION
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.timeout)
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(`[relay] upstream unreachable (${label}): ${reason}`)
    sendJson(res, 502, {
      error: { message: '上游翻译服务不可达或超时，请检查服务器出站网络与上游状态', type: 'upstream_error' }
    })
    return
  }

  // A 401/403 from upstream means the SERVER's paid key is wrong/expired.
  // Never surface upstream auth details (or the key) to clients.
  if (upstream.status === 401 || upstream.status === 403) {
    console.error(`[relay] upstream rejected the paid key (HTTP ${upstream.status})`)
    sendJson(res, 502, {
      error: { message: '服务端上游密钥无效或已过期，请管理员检查 UPSTREAM_API_KEY', type: 'upstream_auth' }
    })
    upstream.body?.cancel().catch(() => {})
    console.log(`[relay] ${label} POST /v1/chat/completions 502 ${Date.now() - started}ms`)
    return
  }

  const contentType = upstream.headers.get('content-type') || 'application/json; charset=utf-8'
  res.writeHead(upstream.status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' })
  if (upstream.body) {
    // Streams through for both normal JSON and SSE (stream:true) responses.
    Readable.fromWeb(upstream.body).pipe(res)
  } else {
    res.end()
  }
  console.log(`[relay] ${label} POST /v1/chat/completions ${upstream.status} ${Date.now() - started}ms`)
}

const server = http.createServer((req, res) => {
  const started = Date.now()
  const pathname = (req.url ?? '/').split('?')[0]

  // Health check is public but reveals no secrets — useful for TLS/deploy checks.
  if (req.method === 'GET' && (pathname === '/health' || pathname === '/')) {
    sendJson(res, 200, {
      ok: true,
      service: 'hts-translate-relay',
      version: VERSION,
      upstreamConfigured: Boolean(config.upstreamBase && config.upstreamKey),
      defaultModel: config.upstreamModel
    })
    return
  }

  if (req.method === 'GET' && pathname === '/v1/models') {
    const label = authenticate(req.headers.authorization)
    if (!label) {
      sendJson(res, 401, { error: { message: '访问令牌无效', type: 'invalid_token' } })
      return
    }
    sendJson(res, 200, {
      object: 'list',
      data: ['auto', ...config.allowModels].map((id) => ({ id, object: 'model', owned_by: 'hts-relay' }))
    })
    return
  }

  if (req.method !== 'POST' || pathname !== '/v1/chat/completions') {
    sendJson(res, 404, { error: { message: '接口不存在；本服务只提供 /v1/chat/completions', type: 'not_found' } })
    return
  }

  const label = authenticate(req.headers.authorization)
  if (!label) {
    sendJson(res, 401, { error: { message: '访问令牌无效', type: 'invalid_token' } })
    return
  }
  if (rateLimited(label)) {
    sendJson(res, 429, { error: { message: '请求过于频繁，请稍后再试', type: 'rate_limit' } })
    return
  }

  void handleChat(req, res, label, started).catch((error) => {
    console.error('[relay] unexpected error:', error)
    if (!res.headersSent) {
      sendJson(res, 500, { error: { message: '中继服务内部错误', type: 'server_error' } })
    } else {
      res.end()
    }
  })
})

server.listen(config.port, '0.0.0.0', () => {
  console.log(`[relay] listening on 0.0.0.0:${config.port}`)
  console.log(`[relay] upstream: ${upstreamUrl}`)
  console.log(`[relay] default model: ${config.upstreamModel}`)
  console.log(`[relay] ${config.tokens.size} access token(s), ${config.ratePerMin} req/min each`)
  console.log('[relay] request bodies and keys are never logged')
})

function shutdown() {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 5000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
