/**
 * kuroki.tools —— 独立的小工具站点（跟博客分开部署）。
 *
 * 路由约定：
 *   GET /api/text/spacing?text=…        中英之间补空格
 *   GET /api/text/count?text=…          字数统计
 *   GET /api/text/slug?text=…&sep=-     slug
 *   GET /api/time?ts=…&tz=Asia/Shanghai 时间戳换算
 *   GET /api/encode?op=base64e|base64d|urle|urld|sha256&text=…
 *   GET /api                        接口说明（JSON）
 *   其余                             → static assets（public/）
 *
 * 设计原则（公益接口的三条红线）：
 *   1. 只做纯函数 —— 不代理别人的内容、不调需要密钥的上游；
 *   2. 只读 —— 没有匿名写入，就不会被拿来发垃圾；
 *   3. 可缓存 —— GET 结果带 Cache-Control，边缘挡住重复请求。
 */

import { spacing, count, slug } from './lib/text.mjs'
import { base64Encode, base64Decode, urlEncode, urlDecode, sha256 } from './lib/encode.mjs'
import { convert } from './lib/time.mjs'

const RATE_LIMIT = 120 // 每分钟每 IP
const RATE_WINDOW = 60 // 秒

const ENDPOINTS = [
  { path: '/api/text/spacing', params: { text: '要处理的文本' }, desc: '中英文之间补空格，顺手压缩多余空格' },
  { path: '/api/text/count', params: { text: '要统计的文本' }, desc: '字符 / 汉字 / 英文单词 / 行数' },
  { path: '/api/text/slug', params: { text: '标题', sep: '分隔符，默认 -' }, desc: '生成 URL slug（保留中文）' },
  { path: '/api/time', params: { ts: '10/13 位时间戳或日期字符串', tz: '时区，默认 Asia/Shanghai' }, desc: '时间戳与人类时间互转' },
  { path: '/api/encode', params: { op: 'base64e | base64d | urle | urld | sha256', text: '输入' }, desc: '编码与哈希' },
]

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)

    if (request.method === 'OPTIONS') return preflight(env)

    if (url.pathname === '/api') {
      return json({ name: 'kuroki.tools', endpoints: ENDPOINTS, limit: `${RATE_LIMIT}/min/IP` })
    }

    if (url.pathname.startsWith('/api/')) {
      const limited = await rateLimit(request, env)
      if (limited) return limited
      try {
        return await handleApi(url, request)
      } catch (err) {
        if (err instanceof HttpError) return fail(err.status, err.code, err.message)
        return fail(500, 'internal', '服务出错了，稍后再试。')
      }
    }

    // 静态资源（public/）
    return env.ASSETS.fetch(request)
  },
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function handleApi(url, request) {
  const p = url.pathname
  const q = url.searchParams

  if (p === '/api/text/spacing') {
    const text = q.get('text')
    if (text == null) throw new HttpError(400, 'missing-text', '缺少 text 参数。')
    return json({ input: text, output: spacing(text) }, 200, { 'cache-control': 'public, max-age=86400' })
  }

  if (p === '/api/text/count') {
    const text = q.get('text')
    if (text == null) throw new HttpError(400, 'missing-text', '缺少 text 参数。')
    return json({ input: text, ...count(text) }, 200, { 'cache-control': 'public, max-age=86400' })
  }

  if (p === '/api/text/slug') {
    const text = q.get('text')
    if (text == null) throw new HttpError(400, 'missing-text', '缺少 text 参数。')
    const sep = q.get('sep') || '-'
    return json({ input: text, slug: slug(text, sep) }, 200, { 'cache-control': 'public, max-age=86400' })
  }

  if (p === '/api/time') {
    const ts = q.get('ts') ?? q.get('text')
    const tz = q.get('tz') || 'Asia/Shanghai'
    if (!ts) throw new HttpError(400, 'missing-ts', '缺少 ts 参数。')
    const res = convert(ts, tz)
    if (res.error) throw new HttpError(400, res.error, res.hint ?? '无法解析这个时间。')
    return json(res)
  }

  if (p === '/api/encode') {
    const op = q.get('op') || 'base64e'
    const text = q.get('text') ?? ''
    switch (op) {
      case 'base64e': return json({ op, output: base64Encode(text) })
      case 'base64d':
        try { return json({ op, output: base64Decode(text) }) } catch { throw new HttpError(400, 'bad-base64', '不是合法的 Base64。') }
      case 'urle': return json({ op, output: urlEncode(text) })
      case 'urld':
        try { return json({ op, output: urlDecode(text) }) } catch { throw new HttpError(400, 'bad-url-encoding', '不是合法的 URL 编码。') }
      case 'sha256': return json({ op, output: await sha256(text) })
      default: throw new HttpError(400, 'bad-op', 'op 只支持 base64e / base64d / urle / urld / sha256。')
    }
  }

  throw new HttpError(404, 'no-such-endpoint', '没有这个接口。')
}

/** 固定窗口限流：KV 没绑定就跳过（本地开发不需要）。 */
async function rateLimit(request, env) {
  if (!env.TOOLS_KV) return null
  const ip = request.headers.get('cf-connecting-ip') || 'unknown'
  const bucket = Math.floor(Date.now() / 1000 / RATE_WINDOW)
  const key = `rl:${ip}:${bucket}`
  const raw = Number(await env.TOOLS_KV.get(key)) || 0
  if (raw >= RATE_LIMIT) {
    return fail(429, 'rate-limited', `每分钟最多 ${RATE_LIMIT} 次，请稍后再试。`, {
      'retry-after': String(RATE_WINDOW),
    })
  }
  // TTL 比窗口多一点，避免边界抖动
  await env.TOOLS_KV.put(key, String(raw + 1), { expirationTtl: RATE_WINDOW * 2 })
  return null
}

function cors(env) {
  return {
    'access-control-allow-origin': env.CORS_ORIGIN || '*',
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'cache-control': 'no-store',
  }
}

function preflight(env) {
  return new Response(null, { status: 204, headers: cors(env) })
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  })
}

function fail(status, code, message, extra = {}) {
  return new Response(JSON.stringify({ error: code, message }, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  })
}
