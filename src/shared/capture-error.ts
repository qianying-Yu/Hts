/**
 * Pure helpers for screenshot failures. Kept free of Electron imports so the
 * error normalisation can be unit-tested without launching a window.
 *
 * Background: desktopCapturer on macOS sometimes rejects with a value that
 * is not an Error (or an Error with an empty message). Interpolating
 * `(error as Error).message` then literally yields "undefined", which hides
 * the real cause — see docs/Hts产品开发中的疑难问题和解决方案.md.
 */

export type ScreenPermission =
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'not-determined'
  | 'unknown'
  | 'not-required'

/** Always returns a non-empty, human-readable string. Never "undefined". */
export function captureErrorText(error: unknown): string {
  if (error instanceof Error) {
    const text = error.message?.trim()
    if (text) return text
    if (error.name && error.name !== 'Error') return error.name
    return '未知错误（Error 无 message）'
  }
  if (typeof error === 'string') {
    return error.trim() || '未知错误（空字符串）'
  }
  if (error === null || error === undefined) {
    return '未知错误（底层未返回错误对象）'
  }
  if (typeof error === 'object') {
    // Chromium rejection objects often carry only a code/name, not a message.
    const obj = error as Record<string, unknown>
    for (const key of ['message', 'detail', 'reason', 'code', 'name']) {
      const value = obj[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
      if (typeof value === 'number') return String(value)
    }
    try {
      const json = JSON.stringify(error)
      if (json && json !== '{}') return json.slice(0, 400)
    } catch {
      return '未知错误（对象不可序列化）'
    }
    return '未知错误（空错误对象）'
  }
  return String(error)
}

const PERMISSION_LABEL: Record<ScreenPermission, string> = {
  granted: '已授权',
  denied: '已拒绝',
  restricted: '受系统策略限制',
  'not-determined': '尚未决定',
  unknown: '无法读取',
  'not-required': '非 macOS'
}

/**
 * Build the user-facing message from the TCC status + the underlying error.
 * The status is deliberately included: "granted but still failing" points at
 * a stale TCC record or an unsigned bundle, not at a missing checkbox.
 */
export function captureFailureMessage(permission: ScreenPermission, detail: string): string {
  const suffix = `（屏幕录制权限：${PERMISSION_LABEL[permission]}；底层错误：${detail}）`

  switch (permission) {
    case 'denied':
    case 'restricted':
    case 'not-determined':
      return (
        '屏幕录制权限未生效。请在「系统设置 → 隐私与安全性 → 屏幕录制」里勾选 Hts，' +
        '然后彻底退出 Hts 再重新打开——关掉窗口不算退出，要用托盘菜单的「退出」或 Cmd+Q。' +
        suffix
      )
    case 'unknown':
      return (
        '无法读取屏幕录制权限状态，截图失败。请确认 Hts 已在「系统设置 → 隐私与安全性 → 屏幕录制」中勾选，' +
        '并彻底退出应用后重开。' + suffix
      )
    case 'granted':
      return (
        '权限显示已授权，但屏幕捕获仍失败：通常是安装包缺少有效代码签名，' +
        '系统设置里的授权没能绑定到当前这个 Hts。请彻底退出应用、在系统设置里把 Hts 的开关关掉再打开，' +
        '重开应用后重试；若反复出现，需要换用带签名的安装包。' + suffix
      )
    default:
      return `屏幕捕获失败${suffix}`
  }
}
