import assert from 'node:assert/strict'
import {
  RELEASES_LATEST_URL,
  applyUpdateEvent,
  describeUpdateError,
  initialUpdateState,
  updateStatusLabel
} from '../src/shared/update.ts'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    failed += 1
    console.error(`  ✗ ${name}\n    ${error.message}`)
  }
}

function newState(supported = true) {
  return initialUpdateState('0.1.0', 'darwin', supported)
}

console.log('[1] 初始状态')
check('支持更新时 stage=idle', () => {
  const s = newState(true)
  assert.equal(s.stage, 'idle')
  assert.equal(s.currentVersion, '0.1.0')
  assert.equal(s.supported, true)
  assert.equal(s.canInstall, true)
})
check('不支持时 stage=unsupported 且给可读解释', () => {
  const s = newState(false)
  assert.equal(s.stage, 'unsupported')
  assert.match(s.message, /开发模式|未打包/)
})
check('manualUrl 指向 releases/latest', () => {
  assert.equal(newState().manualUrl, RELEASES_LATEST_URL)
  assert.match(RELEASES_LATEST_URL, /github\.com\/qianying-Yu\/Hts\/releases\/latest$/)
})

console.log('[2] 正常生命周期 checking → available → downloading → ready')
{
  let s = newState()
  s = applyUpdateEvent(s, { type: 'checking' })
  check('checking 清空错误并置文案', () => {
    assert.equal(s.stage, 'checking')
    assert.equal(s.error, undefined)
    assert.match(s.message, /正在检查/)
  })

  s = applyUpdateEvent(s, {
    type: 'available',
    version: '0.2.0',
    releaseDate: '2026-12-01T00:00:00Z',
    releaseNotes: '- 新增自动更新'
  })
  check('available 记录版本 / 日期 / 更新日志', () => {
    assert.equal(s.stage, 'available')
    assert.equal(s.availableVersion, '0.2.0')
    assert.equal(s.releaseDate, '2026-12-01T00:00:00Z')
    assert.match(s.releaseNotes, /自动更新/)
    assert.equal(s.canInstall, true)
  })

  s = applyUpdateEvent(s, { type: 'progress', percent: 42.4, transferred: 4_200_000, total: 10_000_000 })
  check('progress 取整并进入 downloading', () => {
    assert.equal(s.stage, 'downloading')
    assert.equal(s.percent, 42)
    assert.equal(s.transferred, 4_200_000)
    assert.equal(s.total, 10_000_000)
  })

  s = applyUpdateEvent(s, { type: 'downloaded', version: '0.2.0' })
  check('downloaded 进入 ready 且可安装', () => {
    assert.equal(s.stage, 'ready')
    assert.equal(s.percent, 100)
    assert.equal(s.canInstall, true)
    assert.match(s.message, /重启/)
  })
}

console.log('[3] 进度边界')
check('percent 超过 100 被夹到 100', () => {
  const s = applyUpdateEvent(newState(), { type: 'progress', percent: 180, transferred: 10, total: 10 })
  assert.equal(s.percent, 100)
})
check('percent 为负被夹到 0', () => {
  const s = applyUpdateEvent(newState(), { type: 'progress', percent: -20, transferred: 0, total: 10 })
  assert.equal(s.percent, 0)
})

console.log('[4] 无更新 / 重置')
{
  const available = applyUpdateEvent(newState(), { type: 'available', version: '9.9.9' })
  const idle = applyUpdateEvent(available, { type: 'not-available' })
  check('not-available 清掉 availableVersion 并写 checkedAt', () => {
    assert.equal(idle.stage, 'idle')
    assert.equal(idle.availableVersion, undefined)
    assert.equal(typeof idle.checkedAt, 'number')
    assert.match(idle.message, /已是最新版本 v0\.1\.0/)
  })
  const reset = applyUpdateEvent(available, { type: 'reset' })
  check('reset 回到初始状态但保留版本与平台', () => {
    assert.equal(reset.stage, 'idle')
    assert.equal(reset.currentVersion, '0.1.0')
    assert.equal(reset.platform, 'darwin')
  })
}

console.log('[5] 错误分类：未签名 macOS 必须降级到手动下载')
{
  const unsigned = applyUpdateEvent(newState(), {
    type: 'error',
    message: 'Could not get code signature for running application'
  })
  check('签名错误 → canInstall=false', () => {
    assert.equal(unsigned.stage, 'error')
    assert.equal(unsigned.canInstall, false)
    assert.match(unsigned.error, /未签名/)
    assert.match(unsigned.error, /打开发布页|手动下载/)
  })
  const zipSig = applyUpdateEvent(newState(), {
    type: 'error',
    message: 'New version 0.2.0 is not signed, zip verify failed'
  })
  check('zip 校验失败 → 也降级到手动下载', () => {
    assert.equal(zipSig.canInstall, false)
    assert.match(zipSig.error, /发布页|手动下载/)
  })

  const missingYml = applyUpdateEvent(newState(), {
    type: 'error',
    message: 'Cannot find latest-mac.yml in the latest release artifacts'
  })
  check('缺少更新清单 → 提示草稿/清单缺失', () => {
    assert.equal(missingYml.canInstall, false)
    assert.match(missingYml.error, /更新清单|草稿/)
  })

  const offline = applyUpdateEvent(newState(), {
    type: 'error',
    message: 'net::ERR_INTERNET_DISCONNECTED request to github.com failed'
  })
  check('网络错误 → 保留自动重试能力（canInstall 不变）', () => {
    assert.equal(offline.canInstall, true)
    assert.match(offline.error, /连不上|网络/)
    assert.doesNotMatch(offline.error, /未签名/)
  })
}

console.log('[6] describeUpdateError 直测')
{
  check('未知错误兜底为可读中文', () => {
    const r = describeUpdateError('boom', 'win32')
    assert.match(r.message, /检查更新失败/)
    assert.equal(r.manualOnly, false)
  })
  check('签名错误在 win 上仍识别（文案按平台无碍）', () => {
    const r = describeUpdateError('code signature invalid', 'win32')
    assert.equal(r.manualOnly, true)
  })
  check('空错误不产生 undefined 文本', () => {
    const r = describeUpdateError('', 'darwin')
    assert.ok(r.message.length > 0)
  })
}

console.log('[7] 状态文案')
{
  const cases = [
    [{ stage: 'checking' }, /正在检查/],
    [{ stage: 'downloading', percent: 37 }, /37%/],
    [{ stage: 'ready', availableVersion: '0.2.0' }, /0\.2\.0.*重启|待重启/],
    [{ stage: 'error' }, /失败/],
    [{ stage: 'idle', message: '已是最新版本 v0.1.0' }, /已是最新版本/]
  ]
  for (const [partial, pattern] of cases) {
    check(`label ${partial.stage}`, () => {
      const s = { ...newState(), ...partial }
      assert.match(updateStatusLabel(s), pattern)
    })
  }
}

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed > 0) process.exit(1)
