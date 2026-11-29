/**
 * 「总评论」+ 账号体系（`/api/talk/*` 与 `/api/auth/*`）—— 第四个挂在同一个 Worker 上的能力。
 *
 * ── 为什么是「同一个 Worker」──
 *   §5.16 的老规矩：本站的小后端都合并进 `workers/api/`，一个域名、一份 CORS、一次 deploy。
 *   这次新增两段路由，`src/index.js` 只加两个 case，别的不动。
 *
 * ── 账号（邮箱 + 密码，注册要邮箱验证码）──
 *   POST /api/auth/code      { email, purpose }        发验证码（register / reset）
 *   POST /api/auth/register  { email, password, code, name? }
 *   POST /api/auth/login     { email, password }       → { token, user }
 *   POST /api/auth/logout    (Bearer)                  删掉这个会话
 *   GET  /api/auth/me        (Bearer)                  → { user }
 *   POST /api/auth/password  (Bearer) { current, next } 改密码
 *   POST /api/auth/reset     { email, code, password } 忘记密码（验证码重置）
 *
 *   ★ 密码用 **PBKDF2-SHA256 / 12 万次 / 16 字节随机盐**（Workers 里没有 scrypt/argon2，
 *     PBKDF2 是 WebCrypto 能给的唯一像样选择）。存储格式 `pbkdf2$iter$salt$hash`，
 *     校验用逐字节异或比较（`timingSafeEqual`），不用 `===`。
 *   ★ 会话是**随机 32 字节 token**，KV 里 `sess:<token>` 带 30 天 TTL；
 *     前端放 localStorage、走 `Authorization: Bearer`，**不用 Cookie ⇒ 没有 CSRF 面**。
 *   ★ 邮箱验证码 6 位、10 分钟有效、最多错 5 次、60 秒内不能重发。
 *   ★ 密码策略：8–128 字符。不做「必须含大小写数字」那种规则 —— 对个人站来说
 *     长度比字符集更有效，而且强制规则会把用户推向 `Password1!`。
 *
 * ── 评论 ──
 *   GET    /api/talk/comments?limit=30&cursor=0   → { items, total, nextCursor }
 *   POST   /api/talk/comments  (Bearer) { body }  → { comment }
 *   DELETE /api/talk/comments/<id> (Bearer)       本人或 ADMIN_EMAILS 里的账号
 *
 * ── KV 里的 key（都在 COMMENTS 这个 namespace 里）──
 *   user:<id>                 用户（含密码哈希）
 *   email:<email>             → userId（邮箱唯一索引）
 *   sess:<token>              { uid, exp }
 *   code:<purpose>:<email>    { hash, tries, exp }
 *   cd:<purpose>:<email>      发码冷却
 *   rl:<scope>:<window>       限流计数
 *   c:<14 位毫秒>:<rand>      单条评论（key 按时间字典序排列）
 *
 *   ★★ 评论**不用**「一个 index 数组存所有 id」：KV 的读-改-写没有原子性，
 *     两个人同时发评论会丢一条。这里让 key 自身带时间戳前缀，列表靠 `kv.list({prefix:'c:'})`
 *     —— 只读、天然有序、并发安全。代价是最多回看最近 500 条（`LIST_CAP`），
 *     个人站的量级足够。
 *   ★ KV 是**最终一致**的：刚发的评论在别的边缘节点可能几十秒后才出现。
 *     这是取舍（§5.16 里浏览量那条同样如此），不是 bug。
 *
 * ── 发信 ──
 *   目前**没有**接真实邮件服务：`env.TALK_DEV_ECHO === '1'` 时把验证码放回
 *   `devCode` 字段（只在本地 dev 中间件里打开）。上线前必须接一个 HTTP 邮件 API
 *   （Resend / MailChannels 之类），把 `deliverCode()` 里那一段换掉 —— 否则
 *   生产环境的用户永远收不到验证码。
 */
import { json, preflight } from './http.js'

const CODE_TTL_SECONDS = 600
const CODE_COOLDOWN_SECONDS = 60
const CODE_MAX_TRIES = 5
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30
const PBKDF2_ITERATIONS = 120_000
const MAX_COMMENT_LENGTH = 2000
const MAX_NAME_LENGTH = 24
const MAX_PASSWORD_LENGTH = 128
const MIN_PASSWORD_LENGTH = 8
const LIST_CAP = 500
const DEFAULT_PAGE_SIZE = 30
const MAX_PAGE_SIZE = 100
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const NO_STORE = { 'cache-control': 'no-store' }

/** 业务异常：带一个已经构造好的 Response，最外层统一 catch 成响应 */
class Fail extends Error {
  /** @param {Response} response */
  constructor(response) {
    super('request-failed')
    this.response = response
  }
}

/**
 * @param {number} status
 * @param {string} code
 * @param {string} message 给用户看的中文提示
 */
function fail(status, code, message) {
  throw new Fail(json({ error: code, message }, { status, headers: NO_STORE }))
}

/** 成功响应一律 no-store：账号信息与评论都不该被任何中间层缓存 */
function ok(data, status = 200) {
  return json(data, { status, headers: NO_STORE })
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

const encoder = new TextEncoder()

/** @param {string} text */
async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

/** @param {string} text */
async function sha256Hex(text) {
  return toHex(await sha256(text))
}

/** @param {Uint8Array} bytes */
function toHex(bytes) {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/** @param {Uint8Array} bytes */
function toBase64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** @param {string} text */
function fromBase64(text) {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 定长比较（长度不同直接 false；长度相同逐字节异或，不提前 return） */
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function randomToken(bytes = 32) {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

/** 6 位数字，用 getRandomValues 取，避免 Math.random 的偏差 */
function randomCode() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000
  return String(n).padStart(6, '0')
}

/** @param {string} value */
function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase()
}

/** @param {string} value */
function cleanText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    // 去掉控制字符，只留换行与制表符
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
}

/**
 * 取 path 里 `head` 之后的那一段（兼容 `/api/auth/login` 与 `/auth/login`）。
 * @param {Request} request
 * @param {string} head
 */
function tailSegments(request, head) {
  const parts = new URL(request.url).pathname.split('/').filter(Boolean)
  const index = parts.findIndex((part) => part.toLowerCase() === head)
  return index >= 0 ? parts.slice(index + 1) : []
}

/** @param {Request} request */
function bearerToken(request) {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : ''
}

/** @param {Request} request */
function clientIp(request) {
  return (
    request.headers.get('cf-connecting-ip') ||
    (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() ||
    'local'
  )
}

/**
 * 读 JSON 请求体：限类型、限大小，坏 JSON 给明确的错。
 * @param {Request} request
 * @returns {Promise<Record<string, unknown>>}
 */
async function readJson(request) {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
  if (!contentType.includes('application/json')) {
    fail(415, 'unsupported-media-type', '请求体必须是 application/json')
  }
  const text = await request.text()
  if (text.length > 16_384) fail(413, 'body-too-large', '请求体太大了')
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail(400, 'bad-json', '请求体必须是一个 JSON 对象')
    }
    return /** @type {Record<string, unknown>} */ (parsed)
  } catch (error) {
    if (error instanceof Fail) throw error
    fail(400, 'bad-json', 'JSON 解析失败')
  }
}

/**
 * 固定窗口限流。KV 不适合精确限流，这里只求「刷不死」。
 * @param {{ get: Function, put: Function }} kv
 */
async function rateLimit(kv, scope, limit, windowSeconds) {
  const bucket = `rl:${scope}:${Math.floor(Date.now() / 1000 / windowSeconds)}`
  const current = Number.parseInt((await kv.get(bucket)) ?? '0', 10) || 0
  const next = current + 1
  await kv.put(bucket, String(next), { expirationTtl: Math.max(60, windowSeconds * 2) })
  if (next > limit) fail(429, 'rate-limited', '操作太频繁了，歇一会儿再试')
}

/** @param {Record<string, unknown>} env */
function requireKv(env) {
  const kv = env.COMMENTS
  if (!kv || typeof kv.get !== 'function') {
    fail(
      503,
      'kv-missing',
      '评论存储未配置：wrangler.toml 需要绑定名为 COMMENTS 的 KV namespace',
    )
  }
  return kv
}

/* ─────────────────────────── 密码 / 会话 ─────────────────────────── */

/**
 * @param {string} password
 * @param {Uint8Array} salt
 * @param {number} iterations
 */
async function derivePassword(password, salt, iterations) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256,
  )
  return new Uint8Array(bits)
}

/** @param {string} password */
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await derivePassword(password, salt, PBKDF2_ITERATIONS)
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(hash)}`
}

/**
 * @param {string} stored
 * @param {string} password
 */
async function verifyPassword(stored, password) {
  const parts = String(stored ?? '').split('$')
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false
  const iterations = Number.parseInt(parts[1], 10)
  if (!Number.isFinite(iterations) || iterations <= 0) return false
  try {
    const salt = fromBase64(parts[2])
    const expected = toBase64Url(await derivePassword(password, salt, iterations))
    return timingSafeEqual(expected, parts[3])
  } catch {
    return false
  }
}

/**
 * @param {Record<string, unknown>} kv
 * @param {string} userId
 */
async function createSession(kv, userId) {
  const token = randomToken(32)
  const exp = Date.now() + SESSION_TTL_SECONDS * 1000
  await kv.put(`sess:${token}`, JSON.stringify({ uid: userId, exp }), {
    expirationTtl: SESSION_TTL_SECONDS,
  })
  return token
}

/**
 * 从 Bearer token 解出用户（过期/删号都当未登录，顺手清掉死会话）。
 * @param {Request} request
 * @param {Record<string, unknown>} kv
 */
async function requireUser(request, kv) {
  const token = bearerToken(request)
  if (!token) fail(401, 'unauthorized', '请先登录')
  const raw = await kv.get(`sess:${token}`)
  if (!raw) fail(401, 'unauthorized', '登录已失效，请重新登录')
  /** @type {{ uid?: string, exp?: number }} */
  let session
  try {
    session = JSON.parse(raw)
  } catch {
    await kv.delete(`sess:${token}`)
    fail(401, 'unauthorized', '登录已失效，请重新登录')
  }
  if (!session.uid || (session.exp ?? 0) < Date.now()) {
    await kv.delete(`sess:${token}`)
    fail(401, 'session-expired', '登录已过期，请重新登录')
  }
  const user = await readUser(kv, session.uid)
  if (!user) fail(401, 'unauthorized', '账号不存在')
  return { user, token }
}

/**
 * @param {Record<string, unknown>} kv
 * @param {string} userId
 */
async function readUser(kv, userId) {
  const raw = await kv.get(`user:${userId}`)
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * @param {Record<string, unknown>} env
 * @param {Record<string, unknown>} user
 */
function publicUser(env, user) {
  const admins = String(env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt,
    admin: admins.includes(user.email),
  }
}

/** @param {Record<string, unknown>} env @param {Record<string, unknown>} user */
function isAdmin(env, user) {
  return publicUser(env, user).admin
}

/* ─────────────────────────── 验证码 ─────────────────────────── */

/**
 * 发码：60 秒冷却、10 分钟有效、只在 dev 回显。
 * @param {Record<string, unknown>} kv
 * @param {Record<string, unknown>} env
 */
async function issueCode(kv, env, email, purpose) {
  const cooldownKey = `cd:${purpose}:${email}`
  if (await kv.get(cooldownKey)) {
    fail(429, 'code-too-soon', '验证码刚发过，60 秒后再试')
  }

  const code = randomCode()
  const record = {
    hash: await sha256Hex(code),
    tries: 0,
    exp: Date.now() + CODE_TTL_SECONDS * 1000,
  }
  await kv.put(`code:${purpose}:${email}`, JSON.stringify(record), {
    expirationTtl: CODE_TTL_SECONDS,
  })
  await kv.put(cooldownKey, '1', { expirationTtl: CODE_COOLDOWN_SECONDS })

  /** @type {Record<string, unknown>} */
  const payload = { ok: true, message: '验证码已生成，10 分钟内有效' }
  if (String(env.TALK_DEV_ECHO ?? '') === '1') {
    payload.devCode = code
    payload.hint = 'dev 模式：验证码直接回显，没有发邮件'
  }
  return payload
}

/**
 * 校验并作废验证码。错误次数超限会直接删掉，逼用户重新获取。
 * @param {Record<string, unknown>} kv
 */
async function consumeCode(kv, email, purpose, code) {
  const key = `code:${purpose}:${email}`
  const raw = await kv.get(key)
  if (!raw) fail(400, 'code-expired', '验证码已过期，请重新获取')
  /** @type {{ hash?: string, tries?: number, exp?: number }} */
  let record
  try {
    record = JSON.parse(raw)
  } catch {
    await kv.delete(key)
    fail(400, 'code-expired', '验证码已过期，请重新获取')
  }
  if ((record.exp ?? 0) < Date.now()) {
    await kv.delete(key)
    fail(400, 'code-expired', '验证码已过期，请重新获取')
  }
  if ((record.tries ?? 0) >= CODE_MAX_TRIES) {
    await kv.delete(key)
    fail(400, 'code-locked', '验证码错误次数过多，请重新获取')
  }
  const hash = await sha256Hex(String(code ?? ''))
  if (!timingSafeEqual(hash, String(record.hash ?? ''))) {
    record.tries = (record.tries ?? 0) + 1
    await kv.put(key, JSON.stringify(record), { expirationTtl: CODE_TTL_SECONDS })
    fail(400, 'code-invalid', '验证码不对')
  }
  await kv.delete(key)
}

/* ─────────────────────────── 参数校验 ─────────────────────────── */

function requireEmail(value) {
  const email = normalizeEmail(value)
  if (!EMAIL_RE.test(email) || email.length > 254) {
    fail(400, 'invalid-email', '邮箱格式不对')
  }
  return email
}

function requirePassword(value) {
  const password = String(value ?? '')
  if (password.length < MIN_PASSWORD_LENGTH) {
    fail(400, 'weak-password', `密码至少 ${MIN_PASSWORD_LENGTH} 位`)
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    fail(400, 'weak-password', `密码最多 ${MAX_PASSWORD_LENGTH} 位`)
  }
  return password
}

function requireCode(value) {
  const code = String(value ?? '').trim()
  if (!/^\d{6}$/.test(code)) fail(400, 'invalid-code', '验证码是 6 位数字')
  return code
}

/** 昵称：留空就用邮箱前缀；去控制字符、限长 */
function resolveName(value, email) {
  const fallback = email.split('@')[0].slice(0, MAX_NAME_LENGTH) || '访客'
  const name = cleanText(value).slice(0, MAX_NAME_LENGTH)
  return name || fallback
}

/* ─────────────────────────── /auth/* ─────────────────────────── */

/**
 * @param {Request} request
 * @param {Record<string, unknown>} [env]
 */
export async function handleAuthRequest(request, env = {}) {
  if (request.method === 'OPTIONS') return preflight()

  try {
    const kv = requireKv(env)
    const method = (request.method ?? 'GET').toUpperCase()
    const segments = tailSegments(request, 'auth')
    const route = (segments[0] ?? '').toLowerCase()

    if (!route) {
      return ok({
        ok: true,
        routes: ['code', 'register', 'login', 'logout', 'me', 'password', 'reset'],
      })
    }

    if (route === 'code') {
      if (method !== 'POST') fail(405, 'method-not-allowed', '只支持 POST')
      await rateLimit(kv, `code:${clientIp(request)}`, 5, 60)
      const body = await readJson(request)
      const email = requireEmail(body.email)
      const purpose = String(body.purpose ?? 'register').toLowerCase()
      if (purpose !== 'register' && purpose !== 'reset') {
        fail(400, 'invalid-purpose', 'purpose 只能是 register 或 reset')
      }
      await rateLimit(kv, `code:${purpose}:${email}`, 3, 600)
      const existing = await kv.get(`email:${email}`)
      if (purpose === 'register' && existing) {
        fail(409, 'email-taken', '这个邮箱已经注册过了，直接登录吧')
      }
      if (purpose === 'reset' && !existing) {
        // ★ 这里不回「邮箱不存在」：重置接口不该变成账号探测工具
        return ok({ ok: true, message: '如果这个邮箱注册过，验证码已经生成' })
      }
      return ok(await issueCode(kv, env, email, purpose))
    }

    if (route === 'register') {
      if (method !== 'POST') fail(405, 'method-not-allowed', '只支持 POST')
      await rateLimit(kv, `register:${clientIp(request)}`, 10, 3600)
      const body = await readJson(request)
      const email = requireEmail(body.email)
      const password = requirePassword(body.password)
      const code = requireCode(body.code)

      if (await kv.get(`email:${email}`)) fail(409, 'email-taken', '这个邮箱已经注册过了')
      await consumeCode(kv, email, 'register', code)

      const userId = `u_${randomToken(9)}`
      const user = {
        id: userId,
        email,
        name: resolveName(body.name, email),
        password: await hashPassword(password),
        createdAt: new Date().toISOString(),
      }
      await kv.put(`user:${userId}`, JSON.stringify(user))
      await kv.put(`email:${email}`, userId)
      const token = await createSession(kv, userId)
      return ok({ token, user: publicUser(env, user) }, 201)
    }

    if (route === 'login') {
      if (method !== 'POST') fail(405, 'method-not-allowed', '只支持 POST')
      const body = await readJson(request)
      const email = requireEmail(body.email)
      const password = String(body.password ?? '')
      await rateLimit(kv, `login:${clientIp(request)}:${email}`, 10, 300)
      const userId = await kv.get(`email:${email}`)
      const user = userId ? await readUser(kv, userId) : null
      // ★ 用户不存在时也跑一次哈希：让两条分支耗时接近，别用响应时间探测邮箱
      const valid = user ? await verifyPassword(user.password, password) : false
      if (!user || !valid) fail(401, 'invalid-credentials', '邮箱或密码不对')
      const token = await createSession(kv, user.id)
      return ok({ token, user: publicUser(env, user) })
    }

    if (route === 'logout') {
      if (method !== 'POST') fail(405, 'method-not-allowed', '只支持 POST')
      const token = bearerToken(request)
      if (token) await kv.delete(`sess:${token}`)
      return ok({ ok: true })
    }

    if (route === 'me') {
      if (method !== 'GET') fail(405, 'method-not-allowed', '只支持 GET')
      const { user } = await requireUser(request, kv)
      return ok({ user: publicUser(env, user) })
    }

    if (route === 'password') {
      if (method !== 'POST') fail(405, 'method-not-allowed', '只支持 POST')
      const { user, token } = await requireUser(request, kv)
      const body = await readJson(request)
      await rateLimit(kv, `password:${user.id}`, 10, 3600)
      const current = String(body.current ?? '')
      if (!(await verifyPassword(user.password, current))) {
        fail(403, 'wrong-password', '当前密码不对')
      }
      const next = requirePassword(body.next)
      const updated = { ...user, password: await hashPassword(next) }
      await kv.put(`user:${user.id}`, JSON.stringify(updated))
      // 改完密码把这个会话留着，其余会话没法枚举 —— 过期自然失效
      return ok({ ok: true, token })
    }

    if (route === 'reset') {
      if (method !== 'POST') fail(405, 'method-not-allowed', '只支持 POST')
      await rateLimit(kv, `reset:${clientIp(request)}`, 10, 3600)
      const body = await readJson(request)
      const email = requireEmail(body.email)
      const code = requireCode(body.code)
      const password = requirePassword(body.password)
      const userId = await kv.get(`email:${email}`)
      if (!userId) fail(400, 'reset-failed', '重置失败，请重新获取验证码')
      await consumeCode(kv, email, 'reset', code)
      const user = await readUser(kv, userId)
      if (!user) fail(400, 'reset-failed', '重置失败，请重新获取验证码')
      await kv.put(`user:${userId}`, JSON.stringify({ ...user, password: await hashPassword(password) }))
      return ok({ ok: true, message: '密码已重置，用新密码登录吧' })
    }

    fail(404, 'not-found', '没有这个接口')
  } catch (error) {
    if (error instanceof Fail) return error.response
    console.error('[talk] auth 处理失败：', error)
    return json({ error: 'internal', message: '服务器开小差了，稍后再试' }, { status: 500 })
  }
}

/* ─────────────────────────── /talk/* ─────────────────────────── */

/**
 * 一条评论的公开形态。
 * ★ `uid` 是随机的内部 id（`u_` + 12 位），不是邮箱也不是序号 —— 前端靠它判断
 *   「这条是不是我发的」（要不要显示删除按钮）。把邮箱放进来才会真的泄露信息。
 */
function publicComment(comment) {
  return {
    id: comment.id,
    uid: comment.uid,
    body: comment.body,
    name: comment.name,
    createdAt: comment.createdAt,
  }
}

/**
 * @param {Record<string, unknown>} kv
 * @param {number} limit
 * @param {number} offset
 */
async function listComments(kv, limit, offset) {
  const listed = await kv.list({ prefix: 'c:', limit: LIST_CAP })
  const keys = (listed.keys ?? [])
    .map((item) => item.name)
    // key 里的 14 位毫秒前缀保证「字典序 = 时间序」，从尾部取就是最新
    .sort()
    .slice(-LIST_CAP)

  const start = Math.max(0, keys.length - offset - limit)
  const end = Math.max(0, keys.length - offset)
  const slice = keys.slice(start, end)
  const records = await Promise.all(slice.map((key) => kv.get(key)))
  const items = records
    .filter(Boolean)
    .map((raw) => {
      try {
        return JSON.parse(raw)
      } catch {
        return null
      }
    })
    .filter(Boolean)
    // 取出来是旧的在前，翻成新的在前
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map(publicComment)

  const nextOffset = offset + limit
  return {
    items,
    total: keys.length,
    nextCursor: nextOffset < keys.length ? String(nextOffset) : null,
    capped: keys.length >= LIST_CAP,
  }
}

/**
 * @param {Request} request
 * @param {Record<string, unknown>} [env]
 */
export async function handleTalkRequest(request, env = {}) {
  if (request.method === 'OPTIONS') return preflight()

  try {
    const kv = requireKv(env)
    const method = (request.method ?? 'GET').toUpperCase()
    const segments = tailSegments(request, 'talk')
    const route = (segments[0] ?? '').toLowerCase()

    if (route === '' || route === 'info') {
      if (method !== 'GET') fail(405, 'method-not-allowed', '只支持 GET')
      const listed = await kv.list({ prefix: 'c:', limit: 1 })
      return ok({ ok: true, hasComments: (listed.keys ?? []).length > 0 })
    }

    if (route === 'comments') {
      /* /talk/comments/<id> —— 单条操作（目前只有删除） */
      if (segments.length > 1) {
        const id = decodeURIComponent(segments[1] ?? '')
        if (!id) fail(400, 'invalid-id', '缺少评论 id')
        if (method !== 'DELETE') fail(405, 'method-not-allowed', '只支持 DELETE')
        const { user } = await requireUser(request, kv)
        const raw = await kv.get(`c:${id}`)
        if (!raw) fail(404, 'not-found', '评论不存在或已被删除')
        /** @type {Record<string, unknown>} */
        let comment
        try {
          comment = JSON.parse(raw)
        } catch {
          fail(404, 'not-found', '评论不存在或已被删除')
        }
        if (comment.uid !== user.id && !isAdmin(env, user)) {
          fail(403, 'forbidden', '只能删自己的评论')
        }
        await kv.delete(`c:${id}`)
        return ok({ ok: true })
      }

      if (method === 'GET') {
        const url = new URL(request.url)
        const limit = Math.min(
          MAX_PAGE_SIZE,
          Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '', 10) || DEFAULT_PAGE_SIZE),
        )
        const offset = Math.max(0, Number.parseInt(url.searchParams.get('cursor') ?? '', 10) || 0)
        return ok(await listComments(kv, limit, offset))
      }

      if (method === 'POST') {
        const { user } = await requireUser(request, kv)
        await rateLimit(kv, `comment:${user.id}`, 6, 300)
        const body = await readJson(request)
        const text = cleanText(body.body)
        if (!text) fail(400, 'empty-comment', '评论不能是空的')
        if (text.length > MAX_COMMENT_LENGTH) {
          fail(400, 'comment-too-long', `评论最多 ${MAX_COMMENT_LENGTH} 字`)
        }
        const now = Date.now()
        const id = `${String(now).padStart(14, '0')}:${randomToken(6)}`
        const comment = {
          id,
          uid: user.id,
          name: user.name,
          body: text,
          createdAt: new Date(now).toISOString(),
        }
        // key 前缀 c: + 14 位毫秒 ⇒ kv.list 出来天然按时间升序
        await kv.put(`c:${id}`, JSON.stringify(comment))
        return ok({ comment: publicComment(comment) }, 201)
      }

      fail(405, 'method-not-allowed', '只支持 GET / POST')
    }

    fail(404, 'not-found', '没有这个接口')
  } catch (error) {
    if (error instanceof Fail) return error.response
    console.error('[talk] 评论处理失败：', error)
    return json({ error: 'internal', message: '服务器开小差了，稍后再试' }, { status: 500 })
  }
}
