/**
 * 「评论」—— 用 **GitHub Issues** 当评论区（`/auth/*` 与 `/talk/*`）。
 *
 * ══ 为什么从 KV 换成 Issues（2026-11-29 第二次改方向）══════════════════════════
 *   第一版是「邮箱 + 密码 + 验证码 + KV」，本地跑通了，但上线卡在两件本机做不到的事：
 *   建 KV 命名空间（要 Cloudflare 凭据）和真实发信（要邮件服务商）。用户拍板换思路：
 *   **不自己存数据、不自己养账号**，直接拿 GitHub Issues 当评论区。
 *   好处是：账号就是 GitHub 账号（不用发信、不用存密码）、数据有完整审计与备份、
 *   审核可以直接在 GitHub 网页上做、零数据库成本。
 *   代价：访客必须有 GitHub 账号（这是这个方案的固有门槛，不是 bug）。
 *
 * ══ 数据形态 ════════════════════════════════════════════════════════════════════
 *   仓库里**一个**标题为「评论」的 Issue，所有评论 = 这个 Issue 的 comments。
 *   评论的作者就是**访客本人**（OAuth 拿到的 token 直接写 GitHub），
 *   不是 bot 代发 —— 所以删除权限也天然由 GitHub 判定（作者本人 / 仓库管理员）。
 *
 * ══ 鉴权（无状态，不落任何存储）════════════════════════════════════════════════
 *   GET  /auth/login              302 → github.com/login/oauth/authorize（带签名 state）
 *   GET  /auth/callback?code&state 302 → <SITE_URL>/talk/#token=<session>
 *   GET  /auth/me   (Bearer)      → { user }
 *   GET  /auth/status             → { configured, mock }（前端据此决定显示登录还是提示）
 *   POST /auth/logout             → { ok: true }（token 无状态，删本地即可）
 *
 *   ★★ session = `base64url(payload).base64url(HMAC-SHA256(payload))`，payload 里带
 *      `g`（GitHub access token）与过期时间。**没有服务端会话表**：换 KV 方案后
 *      我们不再有存储，签名 token 是唯一不依赖存储的会话形态。
 *      代价：token 泄露 = GitHub 权限泄露，所以前端只把它放 localStorage，
 *      且评论正文一律经 MarkdownRenderer + DOMPurify（XSS 面收敛到这一点）。
 *   ★ state 也是签名 token（10 分钟过期），防 OAuth CSRF，不需要存 nonce。
 *
 * ══ 评论接口 ═══════════════════════════════════════════════════════════════════
 *   GET    /talk/comments?cursor=0&limit=30  → { items, total, nextCursor, capped }
 *   POST   /talk/comments  (Bearer) { body } → { comment }
 *   DELETE /talk/comments/<id> (Bearer)      → { ok: true }
 *
 *   ★ 列表按**新→旧**返回。GitHub 的 issue comments 只按时间升序给，所以这里
 *     先把最近 `MAX_PAGES × 100` 条取回、反转、再按 cursor 切片（个人站量级足够）。
 *   ★ 公开仓库的读不需要 token；但未认证的 GitHub API 每小时只有 60 次/IP，
 *     所以支持可选的 `GITHUB_READ_TOKEN`（只读 token 即可），并做 20 秒内存缓存。
 *
 * ══ 环境变量（wrangler.toml / secret）═════════════════════════════════════════
 *   GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET   OAuth App（访客授权用）
 *   GITHUB_REPO="owner/repo"                  Issue 所在仓库
 *   GITHUB_ISSUE="1"                          那个 Issue 的编号
 *   SESSION_SECRET                            签 session / state 的密钥（≥32 字节随机）
 *   SITE_URL="https://kuroki.top"             登录后回跳的站点
 *   GITHUB_READ_TOKEN（可选）                  提高读限额
 *   TALK_MOCK="1" + MOCK_STORE                 **仅本地 dev**：假登录 + 文件存储
 */
import { json } from './http.js'

const GITHUB_API = 'https://api.github.com'
const OAUTH_AUTHORIZE = 'https://github.com/login/oauth/authorize'
const OAUTH_TOKEN = 'https://github.com/login/oauth/access_token'
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30
const STATE_TTL_SECONDS = 600
const MAX_COMMENT_LENGTH = 2000
const DEFAULT_PAGE_SIZE = 30
const MAX_PAGE_SIZE = 100
const MAX_PAGES = 3
const MAX_COMMENTS = MAX_PAGES * 100
const CACHE_TTL_MS = 20_000
const NO_STORE = { 'cache-control': 'no-store' }
const USER_AGENT = 'kuroki-blog-talk'
/** 头像请求的边长：页面显示 40px，给 2x 存图；GitHub 会按这个值缩好再回 */
const AVATAR_SIZE = 96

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
 * @param {string} message
 */
function fail(status, code, message, details) {
  const payload = details ? { error: code, message, details } : { error: code, message }
  return new Fail(json(payload, { status, headers: NO_STORE }))
}

/* ══════════════════════════════════════════════════════════════════════════════
 * base64url / HMAC / 签名 token
 * ══════════════════════════════════════════════════════════════════════════════ */

/** @param {Uint8Array | ArrayBuffer} bytes */
function b64url(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let raw = ''
  for (const byte of view) raw += String.fromCharCode(byte)
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** @param {string} text */
function b64urlText(text) {
  return b64url(new TextEncoder().encode(text))
}

/** @param {string} text */
function unB64url(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const raw = atob(padded)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  return bytes
}

/**
 * @param {string} secret
 * @param {string} data
 * @returns {Promise<Uint8Array>}
 */
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)))
}

/** 定长字符串比较（签名校验用，不泄露前缀匹配长度） */
function sameString(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * 签发一个签名 token（session 与 OAuth state 共用）。
 * @param {Record<string, unknown>} payload
 * @param {string} secret
 */
async function signed(payload, secret) {
  const body = b64urlText(JSON.stringify(payload))
  const sig = b64url(await hmac(secret, body))
  return `${body}.${sig}`
}

/**
 * 校验签名 token，失败返回 null。
 * @param {string | null | undefined} token
 * @param {string} secret
 * @returns {Promise<Record<string, any> | null>}
 */
async function unsign(token, secret) {
  if (!token || !secret) return null
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const expect = b64url(await hmac(secret, body))
  if (!sameString(sig, expect)) return null
  try {
    return JSON.parse(new TextDecoder().decode(unB64url(body)))
  } catch {
    return null
  }
}

/** @param {string} secret @param {Record<string, any>} me */
async function issueSession(secret, me) {
  const now = Math.floor(Date.now() / 1000)
  return signed(
    {
      l: me.login,
      n: me.name || '',
      a: me.avatar || '',
      id: me.id,
      g: me.gh || '',
      e: now + SESSION_TTL_SECONDS,
    },
    secret,
  )
}

/**
 * 从 `Authorization: Bearer` 取会话；过期或签名不对一律 null。
 * @param {Request} request
 * @param {Record<string, any>} env
 */
async function readSession(request, env) {
  const header = request.headers.get('authorization') || ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  const payload = await unsign(token, env.SESSION_SECRET)
  if (!payload) return null
  if (typeof payload.e !== 'number' || payload.e < Math.floor(Date.now() / 1000)) return null
  return payload
}

/* ══════════════════════════════════════════════════════════════════════════════
 * GitHub API
 * ══════════════════════════════════════════════════════════════════════════════ */

/**
 * @param {string} path 以 / 开头
 * @param {{ token?: string, method?: string, body?: unknown }} [init]
 */
function github(path, init = {}) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': USER_AGENT,
    'x-github-api-version': '2022-11-28',
  }
  if (init.token) headers.authorization = `Bearer ${init.token}`
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  return fetch(GITHUB_API + path, {
    method: init.method || 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

/** @param {Record<string, any>} env */
function issuePath(env) {
  const repo = String(env.GITHUB_REPO || '').trim()
  const issue = String(env.GITHUB_ISSUE || '').trim()
  if (!repo || !issue) throw fail(503, 'not-configured', '评论服务还没配置好。')
  return `/repos/${repo}/issues/${issue}/comments`
}

/** @param {Record<string, any>} env */
function ownerLogin(env) {
  return String(env.GITHUB_REPO || '').split('/')[0]?.toLowerCase() || ''
}

/** @param {Record<string, any>} env */
function isAdmin(env, login) {
  const list = String(env.ADMIN_LOGINS || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  const target = String(login || '').toLowerCase()
  return Boolean(target) && (target === ownerLogin(env) || list.includes(target))
}

/**
 * GitHub 的头像原图可能很大（几百 KB），列表里却只显示 40px。
 * 用 GitHub 自己的 `s=` 参数让 CDN 直接给缩略图 —— 不改这里的话，
 * 一页 30 条评论就是 30 张原图，滚动会卡。
 * @param {string} url
 * @param {number} size
 */
function sizedAvatar(url, size) {
  if (!url) return ''
  return `${url}${url.includes('?') ? '&' : '?'}s=${size}`
}

/**
 * GitHub 的 comment → 本站的公开形态。
 * 只暴露渲染需要的字段；`email` 之类就算有也绝不带出去。
 * @param {Record<string, any>} comment
 * @param {Record<string, any>} env
 */
function publicComment(comment, env) {
  const login = comment.user?.login || 'ghost'
  return {
    id: String(comment.id),
    body: String(comment.body || ''),
    login,
    name: comment.user?.name || '',
    avatar: sizedAvatar(comment.user?.avatar_url || '', AVATAR_SIZE),
    createdAt: comment.created_at || '',
    url: comment.html_url || '',
    admin: isAdmin(env, login),
  }
}

/* ── 列表缓存：GitHub 一次最多 100 条，翻几页很贵；20 秒内复用 ───────────────── */

/** @type {Map<string, { at: number, items: Array<Record<string, any>> }>} */
const listCache = new Map()

function cacheKey(env) {
  return `${env.GITHUB_REPO || ''}#${env.GITHUB_ISSUE || ''}`
}

/**
 * 取全部（最多 MAX_COMMENTS 条）评论，按新→旧。
 * @param {Record<string, any>} env
 */
async function loadComments(env) {
  if (env.TALK_MOCK === '1' && env.MOCK_STORE) {
    const items = await env.MOCK_STORE.read()
    return Array.isArray(items) ? items : []
  }

  const key = cacheKey(env)
  const hit = listCache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.items

  const path = issuePath(env)
  const token = String(env.GITHUB_READ_TOKEN || '').trim()
  /** @type {Array<Record<string, any>>} */
  const items = []

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const res = await github(`${path}?per_page=100&page=${page}`, { token })
    if (res.status === 404) throw fail(503, 'issue-not-found', '评论用的 Issue 还不存在。')
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw fail(503, 'github-error', 'GitHub 暂时没有响应，稍后再试。', {
        upstream: res.status,
        body: detail.slice(0, 400),
      })
    }
    const batch = await res.json()
    if (!Array.isArray(batch) || batch.length === 0) break
    for (const comment of batch) items.push(publicComment(comment, env))
    if (batch.length < 100) break
  }

  items.reverse()
  if (items.length > MAX_COMMENTS) items.length = MAX_COMMENTS
  listCache.set(key, { at: Date.now(), items })
  return items
}

/* ══════════════════════════════════════════════════════════════════════════════
 * 路由：/auth/*
 * ══════════════════════════════════════════════════════════════════════════════ */

/** 统一的 404：路径没匹配上任何一段 */
function notFound() {
  return fail(404, 'not-found', '没有这个接口。')
}

/**
 * @param {Record<string, any>} env
 * @returns {boolean}
 */
function oauthConfigured(env) {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.SESSION_SECRET && env.GITHUB_REPO && env.GITHUB_ISSUE)
}

/** @param {Request} request */
function originOf(request) {
  return new URL(request.url).origin
}

/** @param {Record<string, any>} env */
function siteUrl(env) {
  return String(env.SITE_URL || 'https://kuroki.top').replace(/\/+$/, '')
}

/** @param {string} location */
function redirect(location) {
  return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } })
}

/**
 * @param {Request} request
 * @param {Record<string, any>} env
 */
async function handleAuth(request, env) {
  const url = new URL(request.url)
  const path = url.pathname.replace(/^\/api/, '')
  const method = (request.method || 'GET').toUpperCase()

  /* ── GET /auth/status ────────────────────────────────────────────────── */
  if (path === '/auth/status' && method === 'GET') {
    return json(
      {
        configured: oauthConfigured(env),
        mock: env.TALK_MOCK === '1',
        repo: String(env.GITHUB_REPO || ''),
        issue: String(env.GITHUB_ISSUE || ''),
      },
      { headers: NO_STORE },
    )
  }

  /* ── GET /auth/login ─────────────────────────────────────────────────── */
  if (path === '/auth/login' && method === 'GET') {
    /* 本地 dev：不跳 GitHub，直接发一个假会话，前端走和线上完全相同的回跳路径。
       ★ 这一段必须排在 `oauthConfigured` 检查**之前** —— mock 模式本来就没有凭据。 */
    if (env.TALK_MOCK === '1') {
      const token = await issueSession(env.SESSION_SECRET, {
        login: 'dev-human',
        name: '本地测试',
        avatar: '',
        id: 1,
        gh: '',
      })
      return redirect(`${siteUrl(env)}/talk/#token=${token}`)
    }

    if (!oauthConfigured(env)) {
      throw fail(503, 'not-configured', '评论服务还没配置好（缺 GitHub OAuth 凭据）。')
    }

    const state = await signed({ n: b64url(crypto.getRandomValues(new Uint8Array(16))), t: Math.floor(Date.now() / 1000) }, env.SESSION_SECRET)
    const authorize = new URL(OAUTH_AUTHORIZE)
    authorize.searchParams.set('client_id', String(env.GITHUB_CLIENT_ID))
    authorize.searchParams.set('redirect_uri', `${originOf(request)}/auth/callback`)
    /* public_repo：公开仓库里写 issue comment 需要它；不碰私有仓库 */
    authorize.searchParams.set('scope', 'public_repo')
    authorize.searchParams.set('state', state)
    authorize.searchParams.set('allow_signup', 'true')
    return redirect(authorize.toString())
  }

  /* ── GET /auth/callback ──────────────────────────────────────────────── */
  if (path === '/auth/callback' && method === 'GET') {
    const code = url.searchParams.get('code') || ''
    const state = url.searchParams.get('state') || ''

    const checked = await unsign(state, env.SESSION_SECRET)
    if (!checked || checked.t + STATE_TTL_SECONDS < Math.floor(Date.now() / 1000)) {
      throw fail(400, 'bad-state', '登录状态已过期，请重新登录。')
    }
    if (!code) throw fail(400, 'no-code', 'GitHub 没有返回授权码。')

    const tokenRes = await fetch(OAUTH_TOKEN, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
      body: new URLSearchParams({
        client_id: String(env.GITHUB_CLIENT_ID),
        client_secret: String(env.GITHUB_CLIENT_SECRET),
        code,
        redirect_uri: `${originOf(request)}/auth/callback`,
      }).toString(),
    })
    const tokenJson = await tokenRes.json().catch(() => ({}))
    const ghToken = tokenJson?.access_token
    if (!tokenRes.ok || !ghToken) {
      throw fail(502, 'oauth-failed', tokenJson?.error_description || '和 GitHub 换 token 失败。')
    }

    const userRes = await github('/user', { token: ghToken })
    if (!userRes.ok) throw fail(502, 'github-user-failed', '拿不到 GitHub 用户信息。')
    const ghUser = await userRes.json()

    const session = await issueSession(env.SESSION_SECRET, {
      login: ghUser.login,
      name: ghUser.name || '',
      avatar: sizedAvatar(ghUser.avatar_url || '', AVATAR_SIZE),
      id: ghUser.id,
      gh: ghToken,
    })
    /* token 放 fragment：不会进 Referer、不会进服务端日志（URL 本身会进，fragment 不会） */
    return redirect(`${siteUrl(env)}/talk/#token=${session}`)
  }

  /* ── GET /auth/me ────────────────────────────────────────────────────── */
  if (path === '/auth/me' && method === 'GET') {
    const session = await readSession(request, env)
    if (!session) throw fail(401, 'unauthorized', '登录已失效，请重新登录。')
    return json(
      {
        user: {
          login: session.l,
          name: session.n || '',
          avatar: session.a || '',
          id: session.id,
          admin: isAdmin(env, session.l),
        },
      },
      { headers: NO_STORE },
    )
  }

  /* ── POST /auth/logout ───────────────────────────────────────────────── */
  if (path === '/auth/logout' && method === 'POST') {
    /* 无状态：服务端没有可删的会话，客户端丢掉 token 即可 */
    return json({ ok: true }, { headers: NO_STORE })
  }

  throw notFound()
}

/**
 * @param {Request} request
 * @param {Record<string, any>} env
 */
export async function handleAuthRequest(request, env) {
  try {
    return await handleAuth(request, env)
  } catch (error) {
    if (error instanceof Fail) return error.response
    throw error
  }
}

/* ══════════════════════════════════════════════════════════════════════════════
 * 路由：/talk/*
 * ══════════════════════════════════════════════════════════════════════════════ */

/**
 * @param {Request} request
 * @param {Record<string, any>} env
 */
async function handleTalk(request, env) {
  const url = new URL(request.url)
  const path = url.pathname.replace(/^\/api/, '')
  const method = (request.method || 'GET').toUpperCase()

  /* ── GET /talk/comments ──────────────────────────────────────────────── */
  if (path === '/talk/comments' && method === 'GET') {
    const cursor = Math.max(0, Number(url.searchParams.get('cursor') || 0) || 0)
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Number(url.searchParams.get('limit') || DEFAULT_PAGE_SIZE) || DEFAULT_PAGE_SIZE))

    const all = await loadComments(env)
    const items = all.slice(cursor, cursor + limit)
    const next = cursor + items.length
    const session = await readSession(request, env)

    return json(
      {
        items: items.map((item) => ({
          ...item,
          mine: Boolean(session && item.login === session.l),
        })),
        total: all.length,
        nextCursor: next < all.length ? next : null,
        capped: all.length >= MAX_COMMENTS,
      },
      { headers: NO_STORE },
    )
  }

  /* ── POST /talk/comments ─────────────────────────────────────────────── */
  if (path === '/talk/comments' && method === 'POST') {
    const session = await readSession(request, env)
    if (!session) throw fail(401, 'unauthorized', '请先登录再发言。')

    const payload = await request.json().catch(() => null)
    const body = String(payload?.body || '').trim()
    if (!body) throw fail(400, 'empty', '写点什么再发吧。')
    if (body.length > MAX_COMMENT_LENGTH) {
      throw fail(400, 'too-long', `最多 ${MAX_COMMENT_LENGTH} 个字。`)
    }

    if (env.TALK_MOCK === '1' && env.MOCK_STORE) {
      const comment = {
        id: Date.now(),
        body,
        login: session.l,
        name: session.n || '',
        avatar: session.a || '',
        createdAt: new Date().toISOString(),
        url: '',
        admin: isAdmin(env, session.l),
        mine: true,
      }
      await env.MOCK_STORE.add(comment)
      return json({ comment }, { status: 201, headers: NO_STORE })
    }

    if (!session.g) throw fail(401, 'unauthorized', '登录已失效，请重新登录。')
    const res = await github(issuePath(env), { method: 'POST', token: session.g, body: { body } })
    if (res.status === 401) throw fail(401, 'unauthorized', 'GitHub 登录已失效，请重新登录。')
    if (!res.ok) throw fail(502, 'github-error', '发评论失败，GitHub 拒绝了这次请求。')
    const created = await res.json()
    listCache.delete(cacheKey(env))
    const comment = publicComment(created, env)
    return json({ comment: { ...comment, mine: true } }, { status: 201, headers: NO_STORE })
  }

  /* ── DELETE /talk/comments/<id> ──────────────────────────────────────── */
  if (path.startsWith('/talk/comments/') && method === 'DELETE') {
    const session = await readSession(request, env)
    if (!session) throw fail(401, 'unauthorized', '请先登录。')
    const id = decodeURIComponent(path.slice('/talk/comments/'.length))
    if (!/^\d+$/.test(id)) throw fail(400, 'bad-id', '评论编号不对。')

    if (env.TALK_MOCK === '1' && env.MOCK_STORE) {
      const items = await env.MOCK_STORE.read()
      const target = items.find((item) => String(item.id) === id)
      if (!target) throw fail(404, 'not-found', '评论不存在或已被删除。')
      if (String(target.login) !== session.l && !isAdmin(env, session.l)) {
        throw fail(403, 'forbidden', '只有作者或管理员能删这条评论。')
      }
      await env.MOCK_STORE.remove(id)
      return json({ ok: true }, { headers: NO_STORE })
    }

    if (!session.g) throw fail(401, 'unauthorized', '登录已失效，请重新登录。')
    const res = await github(`${issuePath(env)}/${id}`, { method: 'DELETE', token: session.g })
    if (res.status === 404) throw fail(404, 'not-found', '评论不存在或已被删除。')
    if (res.status === 403) throw fail(403, 'forbidden', '只有作者或仓库管理员能删这条评论。')
    if (!res.ok) throw fail(502, 'github-error', '删除失败，GitHub 拒绝了这次请求。')
    listCache.delete(cacheKey(env))
    return json({ ok: true }, { headers: NO_STORE })
  }

  throw notFound()
}

/**
 * @param {Request} request
 * @param {Record<string, any>} env
 */
export async function handleTalkRequest(request, env) {
  try {
    return await handleTalk(request, env)
  } catch (error) {
    if (error instanceof Fail) return error.response
    return json({ error: 'server-error', message: '评论服务出错了，稍后再试。' }, { status: 500, headers: NO_STORE })
  }
}
