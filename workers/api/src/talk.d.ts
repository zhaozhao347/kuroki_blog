/**
 * `src/talk.js` 的类型声明（纯 JS + 同名 d.ts，理由见 netease.d.ts）。
 *
 * ★ KV 只声明真正用到的四个方法。dev 中间件塞进来的是「文件版 KV」，
 *   满足这四条即可 —— 不假装自己是完整的 KVNamespace（那会逼着实现一堆用不到的 API）。
 */
export interface TalkKV {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
  delete(key: string): Promise<void>
  list(options: {
    prefix: string
    limit?: number
  }): Promise<{ keys: { name: string }[]; list_complete?: boolean; cursor?: string }>
}

export interface TalkEnv {
  /** 评论 / 账号的 KV namespace（wrangler.toml 里绑定名 COMMENTS） */
  COMMENTS?: TalkKV
  /** '1' = 把验证码回显在响应里（只该在本地 dev 打开） */
  TALK_DEV_ECHO?: string
  /** 逗号分隔的管理员邮箱：可以删任何人的评论 */
  ADMIN_EMAILS?: string
}

export function handleAuthRequest(request: Request, env?: TalkEnv): Promise<Response>
export function handleTalkRequest(request: Request, env?: TalkEnv): Promise<Response>
