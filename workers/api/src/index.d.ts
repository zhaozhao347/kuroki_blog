/**
 * `src/index.js` 的类型声明（纯 JS + 同名 d.ts）。
 *
 * 给谁用：`plugins/vite-plugin-api-proxy.ts` 在 dev 里直接调用这个 Worker 的 `fetch`，
 * 让「本地 /api/*」与线上走**同一份路由表 + 同一份 CORS**（只换存储实现）。
 */
export interface WorkerContext {
  waitUntil?: (promise: Promise<unknown>) => void
  passThroughOnException?: () => void
}

declare const worker: {
  fetch(
    request: Request,
    env?: Record<string, unknown>,
    ctx?: WorkerContext,
  ): Promise<Response>
}

export default worker
