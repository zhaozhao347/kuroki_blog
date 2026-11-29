/**
 * `src/talk.js` 的类型声明（纯 JS + 同名 d.ts，理由见 netease.d.ts）。
 *
 * ★ 2026-11-29 起评论不再用 KV：数据在 GitHub Issue 里，会话是签名 token。
 *   这里只声明 dev 中间件注入的「文件版存储」，生产环境不会传这个字段。
 */
export interface MockStore {
  read(): Promise<Array<Record<string, unknown>>>
  add(comment: Record<string, unknown>): Promise<void>
  remove(id: string): Promise<void>
}

export interface TalkEnv {
  /** GitHub OAuth App 的 client id / secret */
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  /** 评论 Issue 所在仓库（owner/name）与编号 */
  GITHUB_REPO?: string
  GITHUB_ISSUE?: string
  /** 可选：提高读取限额（公开仓库只读即可） */
  GITHUB_READ_TOKEN?: string
  /** 签 session / OAuth state 的密钥（≥32 字节随机） */
  SESSION_SECRET?: string
  /** 登录后回跳的站点地址 */
  SITE_URL?: string
  /** 逗号分隔的额外管理员 GitHub 登录名（仓库 owner 自动算管理员） */
  ADMIN_LOGINS?: string
  /** 仅本地 dev：'1' 时假登录 + 文件存储 */
  TALK_MOCK?: string
  MOCK_STORE?: MockStore
}

export function handleAuthRequest(request: Request, env?: TalkEnv): Promise<Response>
export function handleTalkRequest(request: Request, env?: TalkEnv): Promise<Response>
