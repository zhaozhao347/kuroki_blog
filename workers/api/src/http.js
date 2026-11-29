/**
 * 三个端点共用的一点点 HTTP 糖：路由清单、CORS、JSON 响应、预检。
 *
 * ★ 为什么要有这个文件 —— 一个 Worker 挂三个路由时，最大的风险是
 *   「规则抄三遍、其中一遍抄漏了」：表现就是音乐能播、浏览量却跨域被拦。
 *   所以 CORS 只在这里定义一次。
 *
 * ★ 用 `Access-Control-Allow-Origin: *` 而不是白名单：
 *   这些端点都不带 cookie、不带凭据（前端 `credentials: 'omit'`）。2026-11-29 加账号
 *   体系后仍然成立：登录态是 `Authorization: Bearer <token>`，而 token 只能由本站
 *   JS 从 localStorage 取出 —— 别的站点既拿不到它，也读不到带 `*` 响应里的任何
 *   私有数据。真要收紧，改成按 Origin 回显白名单时，**别忘了预检也要跟着改**。
 */

/** 路由清单：`GET /` 与 404 都回它，部署完一眼就知道端点活着、有哪些路 */
export const ROUTES = [
  'GET  /music/stream?id=<网易云歌曲id>',
  'GET  /music/info',
  'POST /views',
  'GET  /views',
  'GET  /steam',
  'GET  /steam/info',
  'POST /auth/code | /auth/register | /auth/login | /auth/logout | /auth/password | /auth/reset',
  'GET  /auth/me',
  'GET  /talk/comments',
  'POST /talk/comments',
  'DELETE /talk/comments/<id>',
]

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,HEAD,POST,DELETE,OPTIONS',
  /* Range 规范上算 CORS 安全头，但预检顺手答了成本为零，且能省掉一类玄学问题。
     ★ Authorization 必须列进来：评论 / 账号走 Bearer token，不列的话浏览器
       预检直接失败（表现为「本地 curl 正常、浏览器全是 0 字节响应」）。 */
  'Access-Control-Allow-Headers': 'Range,If-Range,Content-Type,Authorization',
  /* ★ Content-Range 必须 expose：音频拖进度条要读它（见 netease.js 的注释） */
  'Access-Control-Expose-Headers': 'Content-Length,Content-Range,Accept-Ranges',
}

/** 预检：三个路由共用同一份答案 */
export function preflight() {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

/**
 * JSON 响应（自动带上 CORS）。
 *
 * @param {unknown} data 会被 JSON.stringify 的内容
 * @param {{ status?: number, headers?: HeadersInit }} [init] status 默认 200
 */
export function json(data, init = {}) {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json; charset=utf-8')
  for (const [name, value] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value)
  }
  return new Response(JSON.stringify(data), { status: init.status ?? 200, headers })
}
