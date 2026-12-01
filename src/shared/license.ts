/**
 * Hts license key — one self-contained secret that carries the relay address.
 *
 * Format:  hts1.<base64url(payload)>.<64 hex chars>
 *          payload = { "u": "https://tr.example.com", "v": 1 }
 *
 * The desktop app only needs ONE input: paste this string and it knows where
 * to connect. The relay looks the full string up in its key store, so a key
 * that was never issued by the server (or was tampered with) is always 401.
 * The payload is intentionally unsigned — authenticity comes from the store,
 * not from cryptography inside the string.
 *
 * Only Web APIs are used here: this module is shared by the Electron main
 * process, the renderer (no Node integration) and the Node-based test runner.
 */

export const LICENSE_PREFIX = 'hts1'
export const LICENSE_VERSION = 1

export interface ParsedLicense {
  /** Full key, sent verbatim as the Bearer token and as X-Hts-Key. */
  secret: string
  /** e.g. https://tr.example.com */
  origin: string
  /** e.g. https://tr.example.com/v1 */
  baseURL: string
}

function b64urlEncode(input: string): string {
  return btoa(input).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64urlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/')
  return atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
}

/**
 * Mint a key. Used by the relay CLI and by regression tests; the desktop app
 * only ever parses keys, it never creates one.
 */
export function encodeLicenseKey(origin: string, tokenHex: string): string {
  if (!/^[a-f0-9]{64}$/i.test(tokenHex)) {
    throw new Error('tokenHex must be 64 hex characters')
  }
  const payload = JSON.stringify({ u: origin, v: LICENSE_VERSION })
  return `${LICENSE_PREFIX}.${b64urlEncode(payload)}.${tokenHex}`
}

/** Parse + validate. Throws a Chinese, user-facing message on any bad input. */
export function parseLicenseKey(secret: string): ParsedLicense {
  const key = secret.trim()
  const parts = key.split('.')
  if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) {
    throw new Error('密钥格式不正确：应是一串以 hts1. 开头、用两个点分隔的完整密钥')
  }
  const [, payloadPart, tokenPart] = parts
  if (!/^[A-Za-z0-9_-]+$/.test(payloadPart) || !/^[a-f0-9]{64}$/i.test(tokenPart)) {
    throw new Error('密钥格式不正确：请完整复制服务端生成的密钥，不要漏掉首尾字符')
  }

  let payload: unknown
  try {
    payload = JSON.parse(b64urlDecode(payloadPart))
  } catch {
    throw new Error('密钥内容损坏：服务地址无法解码，请重新复制')
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('密钥内容损坏：服务地址格式不对')
  }
  const obj = payload as Record<string, unknown>
  if (obj.v !== LICENSE_VERSION) {
    throw new Error('密钥版本不受支持，请升级 Hts 或在服务端重新生成密钥')
  }
  if (typeof obj.u !== 'string' || !obj.u) {
    throw new Error('密钥里缺少服务地址')
  }

  let url: URL
  try {
    url = new URL(obj.u)
  } catch {
    throw new Error('密钥里的服务地址不是合法 URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('密钥里的服务地址只支持 http / https')
  }
  // No path, query, fragment or credentials: the key must point at an origin,
  // never at an arbitrary endpoint someone could swap in.
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('密钥里的服务地址包含多余的路径或参数，请向管理员重新索取')
  }
  return { secret: key, origin: url.origin, baseURL: `${url.origin}/v1` }
}
