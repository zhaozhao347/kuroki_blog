/**
 * 「总评论」的前端契约层 —— 账号状态 + 评论读写。
 *
 * ── 为什么单独一层 ──
 *   页面（`views/TalkView.vue`）只该管「画什么」，不该知道 token 放哪、401 怎么清、
 *   分页游标叫什么。这些细节集中在这里，改接口时只动一个文件。
 *
 * ── 登录态放哪 ──
 *   `localStorage['talk.token']` + `Authorization: Bearer`。
 *   ★ 不用 Cookie：cookie 会自动随请求发出去，得再配 SameSite / CSRF token；
 *     Bearer 只在本站 JS 主动加，天然没有 CSRF 面。
 *   ★ 代价是 XSS 能偷 token —— 所以站内所有 markdown 都过 DOMPurify（见
 *     MarkdownRenderer），评论正文也按同一套渲染。
 *
 * ── 端点 ──
 *   同源 `/api/*`：dev 由 `plugins/vite-plugin-api-proxy.ts` 转发，线上由
 *   `kuroki.top/api/*` 那条 Worker route 接管。**前端不需要任何 VITE_ 变量。**
 */
import { computed, ref } from 'vue'

/**
 * ★ 线上**不能**用同源 `/api`：主站是 GitHub Pages，实测 `https://kuroki.top/api/views`
 *   直接 404（`kuroki.top/api/*` 那条 Worker route 在 Pages 后面并不生效）。
 *   Worker 真正在服务的入口是 `api.kuroki.top`（自定义域，路径不带 `/api` 前缀）。
 *   dev 仍走同源 `/api`（vite-plugin-api-proxy 中间件转发），所以两边路径一致。
 */
const BASE = import.meta.env.DEV ? '/api' : 'https://api.kuroki.top'
const TOKEN_KEY = 'talk.token'
const PAGE_SIZE = 30

export interface TalkUser {
  id: string
  email: string
  name: string
  createdAt: string
  admin: boolean
}

export interface TalkComment {
  id: string
  uid: string
  body: string
  name: string
  createdAt: string
}

export interface TalkPage {
  items: TalkComment[]
  total: number
  nextCursor: string | null
}

/** 带 status / code 的错误：页面据此决定「提示一行字」还是「清掉登录态」 */
export class TalkError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'TalkError'
    this.status = status
    this.code = code
  }
}

function readToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    /* 隐私模式下 localStorage 可能直接抛异常 —— 当成未登录，不影响浏览 */
    return ''
  }
}

const token = ref('')
const user = ref<TalkUser | null>(null)
/** 首次挂载时「有没有 token / token 还有没有效」只判一次，避免每个组件都打一次 /me */
const checked = ref(false)
const busy = ref(false)

function setSession(nextToken: string, nextUser: TalkUser | null) {
  token.value = nextToken
  user.value = nextUser
  try {
    if (nextToken) localStorage.setItem(TOKEN_KEY, nextToken)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    /* 忽略：这次会话只在内存里有效 */
  }
}

function clearSession() {
  setSession('', null)
}

/**
 * 所有请求的唯一出口：统一加头、统一解析错误、401 时顺手登出。
 */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body) headers.set('content-type', 'application/json')
  if (token.value) headers.set('authorization', `Bearer ${token.value}`)

  let response: Response
  try {
    response = await fetch(`${BASE}${path}`, { ...init, headers })
  } catch {
    throw new TalkError(0, 'network', '网络好像断了，稍后再试')
  }

  let data: unknown = null
  try {
    data = await response.json()
  } catch {
    data = null
  }

  if (!response.ok) {
    const payload = (data ?? {}) as { error?: string; message?: string }
    if (response.status === 401) clearSession()
    throw new TalkError(
      response.status,
      payload.error ?? 'unknown',
      payload.message ?? `请求失败（${response.status}）`,
    )
  }

  return data as T
}

/**
 * 首次调用时用 localStorage 里的 token 换一次用户信息。
 * 失败（过期 / 被删）就当未登录，不弹错 —— 进页面时不该先给人一个红字。
 */
async function ensureChecked(): Promise<void> {
  if (checked.value) return
  checked.value = true
  const saved = readToken()
  if (!saved) return
  token.value = saved
  try {
    const data = await request<{ user: TalkUser }>('/auth/me')
    user.value = data.user
  } catch {
    if (token.value === saved) clearSession()
  }
}

async function requestCode(
  email: string,
  purpose: 'register' | 'reset',
): Promise<{ devCode?: string; message?: string }> {
  const data = await request<{ devCode?: string; message?: string }>('/auth/code', {
    method: 'POST',
    body: JSON.stringify({ email, purpose }),
  })
  return data
}

async function login(email: string, password: string): Promise<void> {
  busy.value = true
  try {
    const data = await request<{ token: string; user: TalkUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    })
    setSession(data.token, data.user)
  } finally {
    busy.value = false
  }
}

async function register(payload: {
  email: string
  password: string
  code: string
  name?: string
}): Promise<void> {
  busy.value = true
  try {
    const data = await request<{ token: string; user: TalkUser }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    setSession(data.token, data.user)
  } finally {
    busy.value = false
  }
}

async function logout(): Promise<void> {
  try {
    await request<{ ok: boolean }>('/auth/logout', { method: 'POST' })
  } catch {
    /* 网络坏了也要让本地退出 —— 否则用户被困在「退不出去」的状态里 */
  } finally {
    clearSession()
  }
}

async function changePassword(current: string, next: string): Promise<void> {
  await request<{ ok: boolean }>('/auth/password', {
    method: 'POST',
    body: JSON.stringify({ current, next }),
  })
}

async function resetPassword(email: string, code: string, password: string): Promise<void> {
  await request<{ ok: boolean; message?: string }>('/auth/reset', {
    method: 'POST',
    body: JSON.stringify({ email, code, password }),
  })
}

/* ─────────────────────────── 评论 ─────────────────────────── */

async function fetchComments(cursor: string | null): Promise<TalkPage> {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) })
  if (cursor) query.set('cursor', cursor)
  return request<TalkPage>(`/talk/comments?${query.toString()}`)
}

async function createComment(body: string): Promise<TalkComment> {
  const data = await request<{ comment: TalkComment }>('/talk/comments', {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
  return data.comment
}

async function deleteComment(id: string): Promise<void> {
  await request<{ ok: boolean }>(`/talk/comments/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

const isLoggedIn = computed(() => Boolean(user.value))

/**
 * 页面拿到的那一份（模块级单例，切页面再回来登录态还在）。
 */
export function useTalk() {
  return {
    token,
    user,
    busy,
    checked,
    isLoggedIn,
    ensureChecked,
    requestCode,
    login,
    register,
    logout,
    changePassword,
    resetPassword,
    fetchComments,
    createComment,
    deleteComment,
  }
}
