import assert from 'node:assert/strict'
import {
  captureErrorText,
  captureFailureMessage
} from '../src/shared/capture-error.ts'

let passed = 0
function check(label, fn) {
  try {
    fn()
    passed++
    console.log(`  ok  ${label}`)
  } catch (error) {
    console.error(`  FAIL  ${label}\n        ${error.message}`)
    process.exitCode = 1
  }
}

console.log('[1] 错误归一化：任何输入都不得出现字面量 undefined')
const cases = [
  ['标准 Error', new Error('boom'), 'boom'],
  ['空 message 的 Error', new Error(''), undefined],
  ['只有 name 的 Error', Object.assign(new Error(''), { name: 'NotAllowedError' }), 'NotAllowedError'],
  ['字符串', 'plain failure', 'plain failure'],
  ['空字符串', '   ', undefined],
  ['undefined', undefined, undefined],
  ['null', null, undefined],
  ['带 code 的对象', { code: 'ERR_FAILED' }, 'ERR_FAILED'],
  ['带 message 的对象', { message: 'CGDisplayStream failed' }, 'CGDisplayStream failed'],
  ['数字 code', { code: -3801 }, '-3801'],
  ['DOMException 风格', { name: 'NotAllowedError' }, 'NotAllowedError'],
  ['空对象', {}, undefined],
  ['数字 0', 0, '0']
]
const cyclic = {}
cyclic.self = cyclic
cases.push(['循环引用对象', cyclic, undefined])

for (const [label, input, exact] of cases) {
  check(label, () => {
    const text = captureErrorText(input)
    assert.equal(typeof text, 'string')
    assert.ok(text.trim().length > 0, '结果不能为空')
    assert.ok(!text.includes('undefined'), `结果不得含 undefined：${text}`)
    if (exact !== undefined) assert.equal(text, exact, `期望 ${exact}`)
  })
}

console.log('[2] 循环引用与空对象给出可读兜底')
check('循环引用 → 不可序列化', () => {
  assert.equal(captureErrorText(cyclic), '未知错误（对象不可序列化）')
})
check('空对象 → 空错误对象', () => {
  assert.equal(captureErrorText({}), '未知错误（空错误对象）')
})

console.log('[3] 权限分支文案可行动，且保留底层错误')
const statuses = ['granted', 'denied', 'restricted', 'not-determined', 'unknown', 'not-required']
for (const status of statuses) {
  check(`${status} 分支`, () => {
    const text = captureFailureMessage(status, 'ERR_X')
    assert.ok(text.includes('ERR_X'), '必须保留底层错误')
    assert.ok(!text.includes('undefined'), '不得出现 undefined')
    assert.ok(text.length > 20, '文案不能过短')
  })
}
check('denied 提示彻底退出而非关窗口', () => {
  const text = captureFailureMessage('denied', 'x')
  assert.ok(text.includes('彻底退出'))
  assert.ok(text.includes('Cmd+Q'))
})
check('granted 却失败 → 指向签名问题', () => {
  const text = captureFailureMessage('granted', 'x')
  assert.ok(text.includes('代码签名'))
  assert.ok(text.includes('开关关掉再打开'))
})
check('unknown 分支不会伪装成未勾选', () => {
  assert.ok(captureFailureMessage('unknown', 'x').includes('无法读取'))
})

console.log(`\n全部通过：${passed} 项断言`)
