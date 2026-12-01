/**
 * 翻译层回归测试：错误响应解析 + 429 分类 / 重试 / 备用模型降级。
 * 用本地 mock server，不发送任何真实 API Key，需要 Node 22+。
 *   npm run test:translate
 */
import http from 'node:http'
import assert from 'node:assert/strict'
import { clearTranslateCache, translateText } from '../src/main/translate.ts'
import { encodeLicenseKey } from '../src/shared/license.ts'

const TEST_TOKEN = 'a'.repeat(64)

// 让所有退避缩短到 ~20ms，测试跑完不用等十几秒（translate.ts 在 sleep 时读取）
process.env.HTS_TEST_FAST = '1'

const OK = JSON.stringify({ choices: [{ message: { content: '你好，世界' } }] })

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        let model = ''
        try {
          model = JSON.parse(Buffer.concat(chunks).toString() || '{}').model ?? ''
        } catch {
          /* ignore */
        }
        res.setHeader('Connection', 'close')
        handler(req, res, ++server.__count, model)
      })
    })
    server.__count = 0
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function makeConfig(baseURL, fallbackModel = '', autoFallback = false, opts = {}) {
  const origin = new URL(baseURL).origin
  const licenseKey =
    opts.selfhostKey !== undefined
      ? opts.selfhostKey
      : encodeLicenseKey(opts.selfhostOrigin ?? origin, TEST_TOKEN)
  return {
    translate: {
      provider: opts.provider ?? 'openai',
      targetLang: 'zh-CN',
      sourceLang: 'auto',
      joinOcrLines: false,
      deviceId: 'test-device-1',
      // 显式关闭兜底：下面这些场景断言的是「主通道失败的诊断文案」，
      // 若开着兜底会真的去请求 Google，测试就变成联网测试了。
      autoFallback,
      openai: {
        baseURL,
        apiKey: opts.openaiKey ?? 'test-key-not-real',
        model: 'gpt-4o-mini',
        fallbackModel,
        systemPrompt: 'Translate'
      },
      selfhost: { licenseKey }
    }
  }
}

// Record every outbound URL so we can prove the no-VPN path never calls Google.
const realFetch = globalThis.fetch
const fetchedUrls = []
globalThis.fetch = (input, init) => {
  fetchedUrls.push(typeof input === 'string' ? input : (input?.url ?? String(input)))
  return realFetch(input, init)
}

let scenes = 0
async function run(name, handler, fallbackModel = '', autoFallback = false, opts = {}) {
  scenes += 1
  const server = await serve(handler)
  const base = `http://127.0.0.1:${server.address().port}/v1`
  fetchedUrls.length = 0
  const config = makeConfig(base, fallbackModel, autoFallback, opts)
  let outcome
  let count = 0
  try {
    outcome = { ok: true, result: await translateText('Hello', config) }
  } catch (error) {
    outcome = { ok: false, message: error.message }
  }
  count = server.__count ?? 0
  const urls = [...fetchedUrls]
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  return { name, ...outcome, count, urls, license: config.translate.selfhost.licenseKey }
}

const json = (res, status, payload, extra = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...extra })
  res.end(JSON.stringify(payload))
}

const ok = (res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(OK)
}

let passed = 0
const check = (label, condition) => {
  assert.ok(condition, `断言失败: ${label}`)
  passed += 1
}

// 1. OpenAI 标准 429 配额耗尽：必须展开嵌套 error，且不能重试
const quota = await run('429-quota', (_req, res) =>
  json(res, 429, {
    error: {
      message: 'You exceeded your current quota, please check your plan and billing details.',
      type: 'insufficient_quota',
      code: 'insufficient_quota'
    }
  })
)
check('429 配额耗尽 → 返回错误', !quota.ok)
check('429 配额耗尽 → 显示服务端原文', quota.message.includes('You exceeded your current quota'))
check('429 配额耗尽 → 无 [object Object]', !quota.message.includes('[object Object]'))
check('429 配额耗尽 → 给出配额诊断', quota.message.includes('额度'))
console.log('[1] 429 quota:', quota.message.replace(/\n/g, ' | '))

// 2. 429 限流 + Retry-After：应自动重试并最终成功
const rate = await run('429-rate-limit', (_req, res, n) => {
  if (n < 2) {
    json(
      res,
      429,
      { error: { message: 'Rate limit reached for gpt-4o-mini on tokens per min (TPM)', type: 'rate_limit_exceeded' } },
      { 'Retry-After': '1' }
    )
  } else ok(res)
})
check('429 限流 → 自动重试后成功', rate.ok)
check('429 限流 → 返回译文', rate.result.text === '你好，世界')
console.log('[2] 429 rate-limit:', '重试后成功 →', rate.result.text)

// 3. 401 无效 Key
const unauthorized = await run('401', (_req, res) =>
  json(res, 401, {
    error: { message: 'Incorrect API key provided: sk-***.', type: 'invalid_request_error', code: 'invalid_api_key' }
  })
)
check('401 → 显示原始错误', unauthorized.message.includes('Incorrect API key provided'))
check('401 → 给出中文诊断', unauthorized.message.includes('API Key 无效'))
console.log('[3] 401:', unauthorized.message.replace(/\n/g, ' | '))

// 4. 404 HTML（非 JSON 响应体）
const notFound = await run('404-html', (_req, res) => {
  res.writeHead(404, { 'Content-Type': 'text/html' })
  res.end('<html><body>Cannot POST /v1/chat/completions</body></html>')
})
check(
  '404 → 剥离 HTML 标签',
  notFound.message.includes('Cannot POST /v1/chat/completions') && !notFound.message.includes('<html>')
)
check('404 → 给出 Base URL 提示', notFound.message.includes('Base URL'))
console.log('[4] 404:', notFound.message.replace(/\n/g, ' | '))

// 5. 纯字符串 error / 顶层 message 结构
const plain = await run('400-plain', (_req, res) => json(res, 400, { error: 'invalid model name' }))
check('字符串 error → 正常显示', plain.message.includes('invalid model name'))
const topLevel = await run('400-top-level', (_req, res) =>
  json(res, 400, { message: 'model not found', code: 'model_not_found' })
)
check('顶层 message 结构 → 正常显示', topLevel.message.includes('model not found'))
console.log('[5] 其它结构:', plain.message.split('\n')[0], '|', topLevel.message.split('\n')[0])

// 6. 正常 200，不触发任何重试
const success = await run('200', (_req, res) => ok(res))
check('200 → 成功', success.ok)
check('200 → 返回译文', success.result.text === '你好，世界')
check('200 → provider 标注模型', success.result.provider.includes('gpt-4o-mini'))
console.log('[6] 200:', success.result.text, `(provider: ${success.result.provider})`)

// 7. 智谱 1305「模型访问量过大」：判定为过载，拉长退避重试
const overloadBody = { error: { code: '1305', message: '该模型当前访问量过大，请您稍后再试' } }
const overloadOk = await run('zhipu-1305-retry', (_req, res, n) => (n < 2 ? json(res, 429, overloadBody) : ok(res)))
check('1305 → 拉长退避后成功', overloadOk.ok)
check('1305 → 返回译文', overloadOk.result.text === '你好，世界')
const overloadFail = await run('zhipu-1305-fail', (_req, res) => json(res, 429, overloadBody))
check('1305 持续失败 → 显示服务端原文', overloadFail.message.includes('该模型当前访问量过大'))
check('1305 持续失败 → 判定为服务端过载', overloadFail.message.includes('服务端过载'))
check('1305 持续失败 → 明确与余额无关', overloadFail.message.includes('与余额和 Key 无关'))
console.log('[7] 智谱 1305:', overloadFail.message.split('\n').slice(-1)[0])

// 8. 智谱 1113 欠费：HTTP 429 但不能当限流重试，必须快速失败
const debt = await run('zhipu-1113', (_req, res) =>
  json(res, 429, { error: { code: '1113', message: '账户余额不足，请充值' } })
)
check('1113 → 显示服务端原文', debt.message.includes('请充值'))
check('1113 → 给出额度诊断而非限流', debt.message.includes('额度'))
console.log('[8] 智谱 1113:', debt.message.replace(/\n/g, ' | '))

// 9. 备用模型自动降级：主模型持续 1305 时切到 fallback 模型
const fallback = await run(
  'zhipu-fallback',
  (_req, res, _n, model) => (model === 'glm-4-flash' ? ok(res) : json(res, 429, overloadBody)),
  'glm-4-flash'
)
check('限流降级 → 成功返回译文', fallback.ok)
check('限流降级 → provider 标注自动切换', fallback.result.provider.includes('限流自动切换'))
check('限流降级 → provider 标注备用模型', fallback.result.provider.includes('glm-4-flash'))
console.log('[9] 备用模型降级:', fallback.result.text, `(provider: ${fallback.result.provider})`)

// 10. 自动兜底：主通道持续 1305 时改走 Google 免密钥通道（联网场景，默认跳过）
if (process.env.HTS_TEST_NETWORK === '1') {
  const rescue = await run('fallback-google', (_req, res) => json(res, 429, overloadBody), '', true)
  check('兜底 → 返回译文', rescue.ok)
  check('兜底 → provider 标注兜底', rescue.ok && rescue.result.provider.includes('兜底'))
  console.log('[10] 自动兜底:', rescue.ok ? `${rescue.result.text} (provider: ${rescue.result.provider})` : rescue.message)
} else {
  console.log('[10] 自动兜底: 跳过（需联网；HTS_TEST_NETWORK=1 npm run test:translate 可开启）')
}

// 11. 自建服务：只凭一枚密钥完成往返 + 请求头 / 路径 / 设备绑定校验
let captured = {}
const selfOk = await run(
  'selfhost-200',
  (req, res, _n, model) => {
    captured = {
      path: req.url,
      auth: req.headers.authorization,
      client: req.headers['x-hts-client'],
      device: req.headers['x-hts-device'],
      model
    }
    ok(res)
  },
  '',
  false,
  { provider: 'selfhost' }
)
check('自建服务 200 → 返回译文', selfOk.ok && selfOk.result.text === '你好，世界')
check('自建服务 200 → provider 标注自建服务', selfOk.ok && selfOk.result.provider.includes('自建服务'))
check('自建服务 → 请求 /v1/chat/completions', captured.path === '/v1/chat/completions')
check('自建服务 → 密钥整体作为 Bearer', captured.auth === `Bearer ${selfOk.license}`)
check('自建服务 → 带客户端标识', captured.client === 'hts-desktop')
check('自建服务 → 带设备标识（一次激活绑定）', captured.device === 'test-device-1')
check('自建服务 → 模型由服务端决定，发 auto', captured.model === 'auto')
console.log('[11] 自建服务 200:', selfOk.ok ? selfOk.result.provider : selfOk.message)

// 12. 自建服务 401 / 404：给出对终端用户有帮助的诊断
const self401 = await run('selfhost-401', (_req, res) =>
  json(res, 401, { error: { message: '密钥未被服务器认可', code: 'invalid_key' } }),
  '', false, { provider: 'selfhost' })
check('自建服务 401 → 提示联系服务管理员', !self401.ok && self401.message.includes('服务管理员'))
const self404 = await run('selfhost-404', (_req, res) =>
  json(res, 404, { error: { message: 'not found' } }),
  '', false, { provider: 'selfhost' })
check('自建服务 404 → 提示核对服务地址', !self404.ok && self404.message.includes('服务地址'))
console.log('[12] 自建服务错误诊断: 401 / 404 均给出部署提示')

// 13. 密钥若指向公网明文 HTTP，必须被拒绝（密钥不能明文过公网）
const plainHttp = await run('selfhost-plain-http', () => {}, '', false,
  { provider: 'selfhost', selfhostOrigin: 'http://tr.example.com' })
check('公网 HTTP → 明确拒绝', !plainHttp.ok && plainHttp.message.includes('HTTPS'))
check('公网 HTTP → 未发出任何请求', plainHttp.count === 0 && plainHttp.urls.length === 0)
console.log('[13] 公网明文 HTTP: 拒绝连接，未发请求')

// 14. 无 VPN 场景：自建服务失败时绝不回退 Google，改用已配置的 OpenAI 兼容通道
// Distinguish the two channels by the token they send. A 429 "quota" failure is
// not retryable, so request counts stay predictable (1 primary + 1 fallback).
const relayDown = await run('selfhost-fallback', (req, res) => {
  const primary = req.headers.authorization?.startsWith('Bearer hts1.')
  if (primary) json(res, 429, { error: { message: 'relay quota', code: 'insufficient_quota' } })
  else ok(res)
}, '', true, { provider: 'selfhost' })
check('自建服务失败 → 兜底到 OpenAI 兼容通道', relayDown.ok && relayDown.result.text === '你好，世界')
check('自建服务失败 → provider 标注兜底', relayDown.ok && relayDown.result.provider.includes('兜底'))
check('无 VPN 场景 → 完全没有请求 Google', !relayDown.urls.some((u) => u.includes('translate.googleapis.com')))
check('兜底只产生 2 次请求（主 + 备）', relayDown.count === 2)
console.log('[14] 自建服务兜底:', relayDown.ok ? relayDown.result.provider : relayDown.message)

// 15. 自建服务 + 未配置备用通道：直接报错，不产生 Google 请求
const noBackup = await run('selfhost-no-backup', (_req, res) =>
  json(res, 429, { error: { message: 'relay quota', code: 'insufficient_quota' } }),
  '', true, { provider: 'selfhost', openaiKey: '' })
check('无备用通道 → 直接报自建服务错误', !noBackup.ok && noBackup.message.includes('自建翻译服务'))
check('无备用通道 → 不请求 Google', !noBackup.urls.some((u) => u.includes('translate.googleapis.com')))
check('无备用通道 → 只请求自建服务一次', noBackup.count === 1)
console.log('[15] 无备用通道: 直接报错，未触碰 Google')

// 16. 空密钥 / 坏密钥 / 坏服务地址：先给可读提示，不发请求
const noKey = await run('selfhost-no-key', () => {}, '', false,
  { provider: 'selfhost', selfhostKey: '' })
check('未填写密钥 → 可读报错', !noKey.ok && noKey.message.includes('未填写接入密钥'))
check('未填写密钥 → 不发请求', noKey.count === 0)
const badKey = await run('selfhost-bad-key', () => {}, '', false,
  { provider: 'selfhost', selfhostKey: 'not-a-license-key' })
check('密钥格式错误 → 可读报错', !badKey.ok && badKey.message.includes('接入密钥无效'))
check('密钥格式错误 → 不发请求', badKey.count === 0)
const badOrigin = await run('selfhost-bad-origin', () => {}, '', false,
  { provider: 'selfhost', selfhostOrigin: 'ftp://tr.example.com' })
check('密钥里协议非法 → 可读报错', !badOrigin.ok && badOrigin.message.includes('接入密钥无效'))
check('密钥里协议非法 → 不发请求', badOrigin.count === 0)
console.log('[16] 空密钥 / 坏密钥 / 坏地址: 均给出可读提示且未发请求')

// 17. 会话缓存 + 并发去重：重复的划词不应该重复付网络代价
//     这是「划词很慢」的主要体验优化之一，必须有测试锁住，否则后续改动
//     很容易让重复文本重新走一遍 0.7-1.8s 的往返。
scenes += 1
{
  const server = await serve((_req, res) => ok(res))
  const base = `http://127.0.0.1:${server.address().port}/v1`
  const config = makeConfig(base, '', false, {})
  clearTranslateCache()

  const firstStart = performance.now()
  const first = await translateText('Repeat me', config)
  const firstMs = Math.round(performance.now() - firstStart)

  const secondStart = performance.now()
  const second = await translateText('Repeat me', config)
  const secondMs = Math.round(performance.now() - secondStart)

  check('重复文本 → 两次结果一致', second.text === first.text)
  check('重复文本 → 只发一次请求（第二次走缓存）', server.__count === 1)
  check('缓存命中明显更快', secondMs <= firstMs)

  // 同一文本同时触发（例如连按两次快捷键）只应有一次真实请求
  clearTranslateCache()
  const beforeParallel = server.__count
  const [left, right] = await Promise.all([
    translateText('Parallel', config),
    translateText('Parallel', config)
  ])
  check('并发去重 → 两个调用都拿到结果', left.text === right.text && left.text === '你好，世界')
  check('并发去重 → 只发一次请求', server.__count - beforeParallel === 1)

  // 清缓存后必须重新请求（配置变更时 index.ts 会调用它）
  clearTranslateCache()
  const beforeCleared = server.__count
  await translateText('Parallel', config)
  check('清缓存后 → 重新发请求', server.__count - beforeCleared === 1)

  // 错误结果不能被缓存：失败的文本下次必须重试
  clearTranslateCache()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))

  const failing = await serve((_req, res) => json(res, 429, { error: { message: 'quota', code: 'insufficient_quota' } }))
  const failBase = `http://127.0.0.1:${failing.address().port}/v1`
  const failConfig = makeConfig(failBase, '', false, {})
  clearTranslateCache()
  let firstFailed = false
  try {
    await translateText('Fail me', failConfig)
  } catch {
    firstFailed = true
  }
  let secondFailed = false
  try {
    await translateText('Fail me', failConfig)
  } catch {
    secondFailed = true
  }
  check('失败结果不缓存 → 两次都报错', firstFailed && secondFailed)
  check('失败结果不缓存 → 两次都真的请求了', failing.__count === 2)
  failing.closeAllConnections()
  await new Promise((resolve) => failing.close(resolve))

  console.log(`[17] 会话缓存: 首次 ${firstMs}ms → 命中 ${secondMs}ms，并发只发 1 次请求`)
}

console.log(`\n全部通过：${passed} 项断言，${scenes} 个场景`)
