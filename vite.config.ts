import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

/* ★ 必须带 `.js` 后缀：tsconfig.node.json 用的是 node16 模块解析，
   相对导入要求显式扩展名（TS2835）。这里写 .js 但实际解析到 .ts —— 
   这是 Node 的 ESM 约定，Vite 自己也是这么加载 config 的。 */
import postsPlugin from './vite-plugin-posts.js'
/* 项目插件：和文章共用 `content-kit.ts` 引擎，只是换了一份 spec
   （目录 content/projects/、必填字段 title/date/summary、多 role/link）。
   两边各生成一对虚拟模块：virtual:posts{,-map} / virtual:projects{,-map}。 */
import projectsPlugin from './vite-plugin-projects.js'
/* 页面插件：同一套 content-kit 引擎，扫的是 content/pages/。
   页面（关于、将来的友链…）没有分类、摘要可省，文件名也不带日期前缀。 */
import pagesPlugin from './vite-plugin-pages.js'
/* 边缘函数：站点不打包音频、浏览量要外部计数、Steam 要 key，三件事都由
   `workers/api/` 那个 Worker 提供（/music、/views、/steam）。
   这个插件只在 **dev** 下把**同一份**实现挂成中间件，
   于是本地不部署 Cloudflare 也能听歌、也能看到计数器在涨。理由见文件头注释。 */
import apiDevProxy from './plugins/vite-plugin-api-proxy.js'
/* SEO：构建后生成 sitemap / robots / rss，并把每条路由预渲染成实体 HTML
   （GitHub Pages 只有 index.html，深链接否则全是 404）。只在 build 生效。 */
import seoPlugin from './vite-plugin-seo.js'

/* 纯内网构建（`VITE_OFFLINE=1`，见 `deploy/local/`）时，index.html 里那两条
   `preconnect api.kuroki.top` / `dns-prefetch api.injahow.cn` 没有任何意义 ——
   内网机器连不上，浏览器还要白等一次 DNS 超时。构建时直接摘掉。 */
function offlineHints() {
  return {
    name: 'offline-hints',
    transformIndexHtml(html: string) {
      if (process.env.VITE_OFFLINE !== '1') return html
      return html
        .replace(/[ \t]*<link rel="preconnect" href="https:\/\/api\.kuroki\.top"[^>]*>\r?\n?/g, '')
        .replace(/[ \t]*<link rel="dns-prefetch" href="\/\/api\.injahow\.cn"[^>]*>\r?\n?/g, '')
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  /* ★ `emoji-picker` 是 emoji-picker-element 注册的 Web Component，
     不是 Vue 组件；不告诉编译器的话它会当成「未注册组件」并报 warn。 */
  plugins: [
    vue({ template: { compilerOptions: { isCustomElement: (tag) => tag === 'emoji-picker' } } }),
    postsPlugin(),
    projectsPlugin(),
    pagesPlugin(),
    apiDevProxy(),
    offlineHints(),
    seoPlugin(),
  ],

  /* ★ `base` 决定资源路径前缀。
   *
   *   本地开发要 '/'；部署到 GitHub Pages 的**项目页**
   *   （https://<user>.github.io/<repo>/）需要 '/<repo>/'，
   *   否则 css/js 会 404、页面白屏。
   *
   *   由 CI 通过环境变量 BASE_PATH 传入 —— 本地不设时走默认 '/'，
   *   所以开发体验完全不受影响。
   *   ★ 注意 Vite 要求 base 以 '/' 开头和结尾（'./' 是另一种相对写法）。 */
  base: process.env.BASE_PATH || '/',

  build: {
    /* ★ 不让小图内联成 data URI（默认 4 KB 以下会内联）。
     *
     *   两个理由：
     *   1. `vite-plugin-seo.ts` 预渲染时要把正文图片换成**打包后的真实文件 URL**，
     *      扫的是 `dist/assets/` 的文件名。内联成 data URI 就没有文件可匹配，
     *      静态 HTML 里的 `<img src="xxx.png">` 会指向一个不存在的路径（实测两张图中招）。
     *   2. data URI 会以 base64 塞进 JS chunk（体积 +33%），还无法单独缓存。
     *
     *   代价：多几个小请求 —— 对一个内容站不值得为省这点请求牺牲可索引性。 */
    assetsInlineLimit: 0,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    /* ★ 曾经有一条 `/api` → http://127.0.0.1:8000 的代理，用于联调 FastAPI。
       目前是纯静态站、没有后端，所以已移除。
       接后端时加回来即可：
         proxy: { '/api': { target: 'http://127.0.0.1:8000', changeOrigin: true } } */
  },
})
