/**
 * 编码/哈希：Base64、URL 编解码、SHA-256。
 * 只用 Web Crypto（Workers 原生提供），不引依赖。
 */

const enc = new TextEncoder()
const dec = new TextDecoder()

function toBase64(bytes) {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

function fromBase64(text) {
  const bin = atob(text.replace(/\s/g, ''))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/** UTF-8 安全的 Base64（btoa 直接吃中文会抛 InvalidCharacterError） */
export function base64Encode(text) {
  return toBase64(enc.encode(String(text ?? '')))
}

export function base64Decode(text) {
  const bytes = fromBase64(String(text ?? ''))
  return dec.decode(bytes)
}

export function urlEncode(text) {
  return encodeURIComponent(String(text ?? ''))
}

export function urlDecode(text) {
  return decodeURIComponent(String(text ?? ''))
}

export async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(String(text ?? '')))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function md5(text) {
  // Workers 没有内置 md5；这里只在需要时用 Web Crypto 的 MD5? 不存在。
  // 保留函数位，明确抛错，避免前端静默拿到 undefined。
  throw new Error('md5-not-supported')
}
