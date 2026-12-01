/**
 * End-to-end tests for the Hts Translate Relay.
 * Starts a mock paid upstream + the real relay as a child process, then
 * verifies authentication, key isolation, model allowlist, rate limiting,
 * body caps, upstream auth shielding and SSE pass-through.
 *
 *   node server/test.mjs
 */
import http from 'node:http'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OK = { choices: [{ message: { content: '你好，世界' } }] }

const TOKEN = 'svc_token_abc123'
const UPSTREAM_KEY = 'sk_upstream_secret_DO_NOT_LEAK'
const DEFAULT_MODEL = 'gpt-4o-mini'

let upstreamRequests = []
let upstreamMode = 'normal'

const upstream = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    upstreamRequests.push({ headers: req.headers, body, url: req.url })

    const all = JSON.stringify(body)
    if (all.includes('TRIGGER_UPSTREAM_401')) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `bad key ${UPSTREAM_KEY}` } }))
      return
    }
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end('data: {"choices":[{"delta":{"content":"你"}}]}\n\ndata: [DONE]\n\n')
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(OK))
  })
})

function listen(server, port) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
}

function startRelay(port, extra = {}) {
  const child = spawn(process.execPath, [path.join(HERE, 'index.mjs')], {
    cwd: HERE,
    env: {
      ...process.env,
      PORT: String(port),
      HTS_ACCESS_TOKEN: `office:${TOKEN}`,
      UPSTREAM_BASE_URL: `http://127.0.0.1:${upstream.address().port}/v1`,
      UPSTREAM_API_KEY: UPSTREAM_KEY,
      UPSTREAM_MODEL: DEFAULT_MODEL,
      HTS_ALLOW_MODELS: 'gpt-4o-mini,gpt-4.1-mini',
      MAX_BODY_BYTES: '4096',
      RATE_LIMIT_PER_MIN: '200',
      UPSTREAM_TIMEOUT_MS: '5000',
      ...extra
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stderr.on('data', (d) => process.stderr.write(`[relay] ${d}`))
  return child
}

async function waitReady(port, child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`relay exited early: ${child.exitCode}`)
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`)
      if (r.ok) return
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('relay did not become ready')
}

function chat(port, body, token = TOKEN) {
  return fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  })
}

const messages = [{ role: 'user', content: 'Hello' }]
let passed = 0
const check = (label, condition) => {
  assert.ok(condition, `断言失败: ${label}`)
  passed += 1
  console.log('PASS ' + label)
}

const RELAY_PORT = 18787
const LIMITED_PORT = 18788

await listen(upstream, 18789)
const relay = startRelay(RELAY_PORT)
const limited = startRelay(LIMITED_PORT, { RATE_LIMIT_PER_MIN: '2' })
await Promise.all([waitReady(RELAY_PORT, relay), waitReady(LIMITED_PORT, limited)])

try {
  // 1. Health check is public and leaks nothing.
  const healthText = await (await fetch(`http://127.0.0.1:${RELAY_PORT}/health`)).text()
  const health = JSON.parse(healthText)
  check('health → ok / upstreamConfigured / defaultModel', health.ok === true && health.upstreamConfigured === true && health.defaultModel === DEFAULT_MODEL)
  check('health → 不泄露上游 Key', !healthText.includes(UPSTREAM_KEY))

  // 2. Authentication.
  check('无令牌 → 401', (await chat(RELAY_PORT, { messages }, '')).status === 401)
  check('错误令牌 → 401', (await chat(RELAY_PORT, { messages }, 'wrong-token')).status === 401)

  // 3. Happy path + key isolation + model resolution.
  upstreamRequests = []
  const good = await chat(RELAY_PORT, { model: 'auto', messages })
  const goodJson = await good.json()
  check('正常翻译 → 200 且返回译文', good.status === 200 && goodJson.choices[0].message.content === '你好，世界')
  const sent = upstreamRequests[0]
  check('上游收到的是付费 Key，而非客户端令牌', sent.headers.authorization === `Bearer ${UPSTREAM_KEY}`)
  check('客户端令牌未转发给上游', !JSON.stringify(sent.headers).includes(TOKEN))
  check('model=auto 被替换为服务端默认模型', sent.body.model === DEFAULT_MODEL)
  check('请求只发往 /v1/chat/completions', sent.url === '/v1/chat/completions')

  // 4. Explicit allowed model.
  upstreamRequests = []
  const allowed = await chat(RELAY_PORT, { model: 'gpt-4.1-mini', messages })
  check('白名单内模型 → 200', allowed.status === 200)
  check('白名单内模型 → 透传给上游', upstreamRequests[0].body.model === 'gpt-4.1-mini')

  // 5. Model allowlist blocks expensive/unlisted models.
  const blocked = await chat(RELAY_PORT, { model: 'gpt-4o', messages })
  check('白名单外模型 → 400', blocked.status === 400)
  check('白名单外模型 → 错误信息含可用列表', (await blocked.text()).includes('auto'))

  // 6. Path restriction (not an open proxy).
  check('其它路径 → 404', (await fetch(`http://127.0.0.1:${RELAY_PORT}/v1/embeddings`)).status === 404)

  // 7. Body size cap.
  const huge = await chat(RELAY_PORT, { messages: [{ role: 'user', content: 'x'.repeat(9000) }] })
  check('超大请求体 → 413', huge.status === 413 || huge.status === 400)

  // 8. Upstream auth failure is shielded, never echoed back.
  const shielded = await chat(RELAY_PORT, { messages: [{ role: 'user', content: 'TRIGGER_UPSTREAM_401 Hello' }] })
  const shieldedText = await shielded.text()
  check('上游 401 → 转成 502', shielded.status === 502)
  check('上游 401 → 不泄露上游 Key 与原始错误', !shieldedText.includes(UPSTREAM_KEY) && shieldedText.includes('UPSTREAM_API_KEY'))

  // 9. /v1/models requires a token.
  check('/v1/models 无令牌 → 401', (await fetch(`http://127.0.0.1:${RELAY_PORT}/v1/models`)).status === 401)
  const models = await (await fetch(`http://127.0.0.1:${RELAY_PORT}/v1/models`, {
    headers: { Authorization: `Bearer ${TOKEN}` }
  })).json()
  check('/v1/models → 返回 auto 与白名单模型', models.data.some((m) => m.id === 'auto') && models.data.some((m) => m.id === 'gpt-4.1-mini'))

  // 10. SSE pass-through.
  upstreamRequests = []
  const streamed = await chat(RELAY_PORT, { model: 'auto', messages, stream: true })
  const streamText = await streamed.text()
  check('stream:true → 200 且 content-type 为 SSE', streamed.status === 200 && streamed.headers.get('content-type').includes('text/event-stream'))
  check('stream:true → 数据原样透传', streamText.includes('[DONE]') && streamText.includes('你好') === false)

  // 11. Rate limiting on a separate low-limit instance.
  const statuses = []
  for (let i = 0; i < 4; i++) statuses.push((await chat(LIMITED_PORT, { messages })).status)
  check('超出每分钟限额 → 429', statuses[0] === 200 && statuses[1] === 200 && statuses[2] === 429 && statuses[3] === 429)

  console.log(`\n全部通过：${passed} 项断言`)
} finally {
  relay.kill('SIGTERM')
  limited.kill('SIGTERM')
  await new Promise((resolve) => upstream.close(resolve))
}
