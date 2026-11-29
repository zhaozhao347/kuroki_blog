/**
 * 「评论」的前端契约层 —— GitHub 登录态 + 评论读写。
 *
 * ── 为什么单独一层 ──
 *   页面（`views/TalkView.vue`）只该管「画什么」，不该知道 token 放哪、401 怎么清、
 *   分页游标叫什么。这些细节集中在这里，改接口时只动一个文件。
 *
 * ── 登录态放哪 ──
 *   `localStorage['talk.token']` + `Authorization: Bearer`。
 *   ★ token 是服务端签名的会话（里面装着 GitHub access token），服务端不存会话表。
 *   ★ 不用 Cookie：cookie 会自动随请求发出去，得再配 SameSite / CSRF token；
 *     Bearer 只在本站 JS 主动加，天然没有 CSRF 面。
 *   ★ 代价是 XSS 能偷 token —— 所以站内所有 markdown 都过 DOMPurify（见
 *     MarkdownRenderer），评论正文也按同一套渲染。
 *
 * ── 登录流程（2026-11-29 起换成 GitHub OAuth）──
 *   1. `loginWithGitHub()` 整页跳到 `<BASE>/auth/login`
 *   2. Worker 302 到 github.com，回调后再 302 回 `<站点>/talk/#token=<session>`
 *   3. `completeLogin()` 从 location.hash 取 token、立刻用 `replaceState` 抹掉，
 *      再拿它换 `/auth/me`
 *   ★ token 放 fragment 而不是 query：fragment 不会进 Referer、也不会上报给服务端日志。
 *
 * ── 端点 ──
 *   dev 走同源 `/api`（`plugins/vite-plugin-api-proxy.ts` 转发，TALK_MOCK=1 假登录）；
 *   线上走 `api.kuroki.top`（GitHub Pages 上的 `/api/*` 不会到 Worker）。
 *   **前端不需要任何 VITE_ 变量。**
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
  login: string
  name: string
  avatar: string
  id: number
  admin: boolean
}

export interface TalkComment {
  id: number
  body: string
  login: string
  name: string
  avatar: string
  createdAt: string
  url: string
  admin: boolean
  /** 服务端按当前会话算好的「这条是不是我发的」 */
  mine: boolean
}

export interface TalkPage {
  items: TalkComment[]
  total: number
  nextCursor: string | null
  capped?: boolean
}

export interface AuthStatus {
  configured: boolean
  mock: boolean
  repo: string
  issue: string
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
const status = ref<AuthStatus | null>(null)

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

/** 用当前 token 换一次用户信息（会更新 `user`） */
async function loadMe(): Promise<TalkUser> {
  const data = await request<{ user: TalkUser }>('/auth/me')
  user.value = data.user
  return data.user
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
    await loadMe()
  } catch {
    if (token.value === saved) clearSession()
  }
}

/** 登录服务是否配置好（没配的站点不该给一个点了就 503 的按钮） */
async function fetchStatus(): Promise<AuthStatus> {
  const data = await request<AuthStatus>('/auth/status')
  status.value = data
  return data
}

/**
 * 整页跳去 Worker 的登录入口 —— 后面是 GitHub 的授权页，
 * 所以不能 fetch，只能让浏览器自己走过去。
 */
function loginWithGitHub() {
  window.location.assign(`${BASE}/auth/login`)
}

/**
 * 从 `#token=…` 收下回调会话。
 * ★ 收到就立刻 `replaceState` 抹掉 hash：留在地址栏会被截图 / 复制分享带出去。
 * @returns 是否真的收到并设了会话
 */
function captureSessionFromHash(): boolean {
  const hash = window.location.hash
  if (!hash.startsWith('#token=')) return false
  const value = decodeURIComponent(hash.slice('#token='.length))
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
  if (!value) return false
  setSession(value, null)
  checked.value = true
  return true
}

/**
 * 页面挂载时调一次：有回跳 token 就收下并换用户信息。
 * @returns 是否完成了一次「刚登录」
 */
async function completeLogin(): Promise<boolean> {
  if (!captureSessionFromHash()) return false
  try {
    await loadMe()
    return true
  } catch {
    clearSession()
    return false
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

/* ─────────────────────────── 评论 ─────────────────────────── */

async function fetchComments(cursor: string | null): Promise<TalkPage> {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) })
  if (cursor) query.set('cursor', cursor)
  return request<TalkPage>(`/talk/comments?${query.toString()}`)
}

/**
 * 只要一个总数（「关于」页统计卡用）。
 *
 * ★ 带 `limit=1`：Worker 那边 `limit` 只影响 `items` 的长度，`total` 仍是**完整计数**，
 *   所以拿一条就够了 —— 不要为了计数把 30 条连同头像 URL 一起拉下来。
 * ★ 出错就往外抛，由调用方决定显示 `—`（统计卡不应该因为评论挂了整块不显示）。
 */
export async function fetchCommentCount(): Promise<number> {
  const page = await request<TalkPage>('/talk/comments?limit=1')
  return page.total
}

async function createComment(body: string): Promise<TalkComment> {
  const data = await request<{ comment: TalkComment }>('/talk/comments', {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
  return data.comment
}

async function deleteComment(id: number): Promise<void> {
  await request<{ ok: boolean }>(`/talk/comments/${encodeURIComponent(String(id))}`, {
    method: 'DELETE',
  })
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
    status,
    isLoggedIn,
    ensureChecked,
    completeLogin,
    fetchStatus,
    loginWithGitHub,
    logout,
    fetchComments,
    createComment,
    deleteComment,
  }
}
