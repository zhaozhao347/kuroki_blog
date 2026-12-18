/**
 * SEO 构建插件 —— 生成 sitemap / robots / rss，并把每个路由**预渲染**成实体 HTML。
 *
 * ── 为什么需要它 ──
 *
 *   本站是纯静态 SPA：GitHub Pages 上只有 `index.html` 一个实体文件，
 *   直接访问 `/articles/xxx` 会命中 `404.html`（标题「页面不存在」），
 *   搜索引擎看到的是 404 而不是文章。百度 / 搜狗 / 360 又不执行 JS，
 *   正文等于完全不可见。
 *
 *   于是在**构建之后**（`closeBundle`，此时 `dist/` 已经写好）：
 *     1. 把每条路由写成 `dist/<route>/index.html` → 返回 200 + 静态正文；
 *     2. 写 `dist/sitemap.xml`、`dist/robots.txt`、`dist/rss.xml`；
 *     3. 每页注入唯一 title / description / canonical / OG / Twitter / JSON-LD。
 *
 * ── 三个必须记住的约束 ──
 *
 *   ★ 不做 SSR / hydration。Lenis、canvas 音频、AudioContext、`window` 到处都是，
 *     真 SSR 要改一整套。这里只输出「一坨静态 HTML」：
 *     浏览器执行 JS 后 Vue mount 会**清空** `#app`（静态块没了），
 *     用户实际看到的仍是原来的 SPA（AppLoader 遮罩正好盖住这一瞬）。
 *   ★ 正文必须走 `content-kit.ts` 的同一个 `parseContent`（`readCollection`）——
 *     不要在脚本里重写一套 frontmatter 解析，规则迟早分叉。
 *   ★ 图片的真实 URL 只有打包完才知道（带 hash）。这里扫 `dist/assets/` 的文件名，
 *     按「原文件名 + '-' + hash + 扩展名」前缀匹配；匹配不到就原样保留并打警告
 *     （多见于小于 `assetsInlineLimit` 被内联成 data URI 的图）。
 *
 * ── 改这里之前先读 ──
 *
 *   `docs` / AGENTS.md §5.19、`src/seo.ts`（运行时 head 与这里必须**同一套**
 *   title / description / canonical，否则预渲染页与 SPA 切换时口径会漂）。
 */
import fs from 'node:fs'
import path from 'node:path'

import MarkdownIt from 'markdown-it'
import type { Plugin, ResolvedConfig } from 'vite'

import { readCollection, type ParsedContent } from './content-kit.js'
import { PAGES } from './vite-plugin-pages.js'
import { POSTS } from './vite-plugin-posts.js'
import { PROJECTS } from './vite-plugin-projects.js'

/* ==========================================================================
   站点常量
   ========================================================================== */

/** 站点根地址（不带尾斜杠）。CI 里没有自定义域名时也用它 —— 站是 kuroki.top */
const SITE_URL = (process.env.SITE_URL || 'https://kuroki.top').replace(/\/+$/, '')
const SITE_NAME = '火兰小站'
const SITE_DESC = '记录技术、想法与生活的个人博客'
const SITE_LANG = 'zh-CN'
const AUTHOR = 'Kuroki'
/** OG 兜底图（与 `index.html` 的 apple-touch-icon 同一个文件） */
const DEFAULT_IMAGE = `${SITE_URL}/apple-touch-icon.png`

/** 静态块的样式：只在预渲染页里注入，SPA 里用不到 */
const STATIC_CSS = `
[data-seo-static]{max-width:44rem;margin:0 auto;padding:6rem 1.25rem 4rem;color:#fff8e7;font:16px/1.75 system-ui,-apple-system,"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif}
[data-seo-static] h1{font-size:2rem;line-height:1.25;margin:0 0 1.25rem;font-weight:600}
[data-seo-static] h2{font-size:1.25rem;line-height:1.4;margin:2.25rem 0 .75rem;font-weight:600}
[data-seo-static] h3{font-size:1.05rem;margin:1.75rem 0 .5rem}
[data-seo-static] p{margin:.75rem 0}
[data-seo-static] ul,ol{padding-left:1.4rem;margin:.75rem 0}
[data-seo-static] li{margin:.3rem 0}
[data-seo-static] a{color:inherit}
[data-seo-static] .seo-meta{opacity:.72;font-size:.85rem;letter-spacing:.02em}
[data-seo-static] .seo-summary{opacity:.86}
[data-seo-static] img{max-width:100%;height:auto;border-radius:6px}
[data-seo-static] pre{overflow:auto;padding:1rem;background:rgba(255,255,255,.07);border-radius:6px}
[data-seo-static] code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em}
[data-seo-static] blockquote{margin:1rem 0;padding-left:1rem;border-left:2px solid rgba(255,248,231,.35);opacity:.9}
[data-seo-static] table{border-collapse:collapse;width:100%;font-size:.92rem}
[data-seo-static] th,[data-seo-static] td{border:1px solid rgba(255,248,231,.22);padding:.4rem .6rem;text-align:left}
`.trim()

/* ==========================================================================
   小工具
   ========================================================================== */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 站点相对路径（`/articles/` 这种），已带 base 前缀 */
function sitePath(base: string, route: string): string {
  return (base.endsWith('/') ? base : base + '/') + route.replace(/^\//, '')
}

function absUrl(base: string, route: string): string {
  return SITE_URL + sitePath(base, route)
}

/** 项目卡链接：有 link 时直接指向独立 HTML / 外部页，否则走项目详情页。 */
function projectTarget(link: string | undefined, slug: string): string {
  return link || `/projects/${slug}/`
}
function projectHref(base: string, link: string | undefined, slug: string): string {
  const target = projectTarget(link, slug)
  return /^https?:\/\//i.test(target) ? target : sitePath(base, target)
}
function projectAbsHref(base: string, link: string | undefined, slug: string): string {
  const target = projectTarget(link, slug)
  return /^https?:\/\//i.test(target) ? target : absUrl(base, target)
}

function today(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/* ==========================================================================
   图片：glob key → 打包后 URL
   ========================================================================== */

/**
 * 扫 `dist/assets/` 建一张「原文件名前缀 → 输出文件名」的表。
 *
 * Vite 的命名规则是 `[name]-[hash][extname]`（见 `build.rollupOptions.output.assetFileNames`），
 * 所以 `assets/foo.png` 打包后是 `assets/foo-BfiCVJ68.png`。
 * 同名不同目录的图会撞前缀 → 取**剩余部分最短**的那个（hash 比「子路径」短），
 * 仍然并列就按字典序取第一个并打警告。
 */
function buildAssetIndex(outDir: string): { files: string[] } {
  const dir = path.join(outDir, 'assets')
  if (!fs.existsSync(dir)) return { files: [] }
  return { files: fs.readdirSync(dir) }
}

function resolveAssetUrl(files: string[], ref: string, base: string): string | null {
  /* 外链 / data URI / 站点绝对路径：原样保留，不用管 */
  if (/^(?:https?:)?\/\//i.test(ref) || ref.startsWith('data:') || ref.startsWith('/')) return null
  const baseName = ref.split('/').pop() ?? ref
  const ext = path.posix.extname(baseName)
  const stem = baseName.slice(0, baseName.length - ext.length)
  if (!stem) return null

  const candidates = files
    .filter((f) => f.startsWith(stem + '-') && f.endsWith(ext))
    .map((f) => ({ f, rest: f.slice(stem.length + 1, f.length - ext.length) }))
    .filter((c) => /^[A-Za-z0-9_-]{4,}$/.test(c.rest))
    .sort((a, b) => a.rest.length - b.rest.length || a.f.localeCompare(b.f))

  if (!candidates.length) {
    console.warn(`[seo] 图片找不到打包产物，保留原引用："${ref}"（可能被内联成 data URI 了）`)
    return null
  }
  if (candidates.length > 1 && candidates[0].rest.length === candidates[1].rest.length) {
    console.warn(
      `[seo] 图片前缀有歧义："${ref}" → 用了 ${candidates[0].f}（同名图请改名，否则可能张冠李戴）`,
    )
  }
  return absUrl(base, 'assets/' + candidates[0].f)
}

/* ==========================================================================
   Markdown → 静态 HTML
   ========================================================================== */

function createMarkdown(files: string[], base: string) {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: true, breaks: true })

  /* 图片：换成打包后的绝对 URL（爬虫与「禁用 JS 的浏览器」都能直接请求） */
  const defaultImage =
    md.renderer.rules.image ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    const src = String(token.attrGet('src') ?? '')
    const mapped = resolveAssetUrl(files, src, base)
    if (mapped) token.attrSet('src', mapped)
    return defaultImage(tokens, idx, options, env, self)
  }

  /* 外链：与 `MarkdownRenderer.vue` 一致（新标签 + noopener） */
  const defaultLink =
    md.renderer.rules.link_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = String(tokens[idx].attrGet('href') ?? '')
    if (/^https?:\/\//i.test(href)) {
      tokens[idx].attrSet('target', '_blank')
      tokens[idx].attrSet('rel', 'noopener noreferrer')
    }
    return defaultLink(tokens, idx, options, env, self)
  }

  return md
}

/* ==========================================================================
   页面清单
   ========================================================================== */

interface SeoPage {
  /** 站点相对路由，例如 `/articles/llm-deployment/`（列表页也带尾斜杠） */
  route: string
  title: string
  description: string
  type: 'website' | 'article' | 'profile'
  /** 静态块 HTML（进 `#app` 内部） */
  html: string
  jsonLd: Record<string, unknown>[]
  /** sitemap 的 lastmod */
  lastmod: string
  image?: string
  /** 文章分类（写 `article:section` 与 JSON-LD 的 `articleSection`） */
  section?: string
  /** 文章标签（写 `article:tag`，一篇多条） */
  tags?: string[]
}

function personNode(): Record<string, unknown> {
  return {
    '@type': 'Person',
    /* 节点 id：让 BlogPosting 的 author / publisher 能引用同一实体，
     * 而不是在同一张图里塞进三个重复的 Person 对象 */
    '@id': `${SITE_URL}/#person`,
    name: AUTHOR,
    url: SITE_URL + '/',
    /* 实体消歧：告诉搜索引擎「这个 Kuroki」= 这几个账号 */
    sameAs: ['https://github.com/zhaozhao347'],
  }
}

/** 引用 `personNode()` 定义的实体（同一张 JSON-LD 图里） */
const PERSON_REF = { '@id': `${SITE_URL}/#person` }

/** 分享卡片：`public/og/<slug>.png`，由 `npm run og:generate` 生成 */
function ogCardUrl(root: string, slug: string, base: string): string | undefined {
  return fs.existsSync(path.join(root, 'public/og', `${slug}.png`))
    ? absUrl(base, `/og/${slug}.png`)
    : undefined
}

function breadcrumb(items: { name: string; route: string }[], base: string) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: it.name,
      item: absUrl(base, it.route),
    })),
  }
}

function collectPages(
  root: string,
  base: string,
  files: string[],
): { pages: SeoPage[]; posts: ParsedContent<any>[] } {
  const md = createMarkdown(files, base)

  const posts = readCollection(root, POSTS)
  const projects = readCollection(root, PROJECTS)
  const pages = readCollection(root, PAGES)

  const newest = posts[0]?.meta.date ?? today()
  const list: SeoPage[] = []

  /* ---- 首页 ---- */
  list.push({
    route: '/',
    title: SITE_NAME,
    description: SITE_DESC,
    type: 'website',
    lastmod: newest,
    jsonLd: [
      {
        '@type': 'WebSite',
        name: SITE_NAME,
        url: SITE_URL + '/',
        description: SITE_DESC,
        inLanguage: SITE_LANG,
      },
      personNode(),
    ],
    html: [
      `<h1>${escapeHtml(SITE_NAME)}</h1>`,
      `<p class="seo-summary">${escapeHtml(SITE_DESC)}</p>`,
      `<p class="seo-meta">最近更新 · ${escapeHtml(newest)}</p>`,
      `<h2>最近的文章</h2>`,
      `<ul>`,
      ...posts
        .slice(0, 5)
        .map(
          (p) =>
            `<li><a href="${sitePath(base, `/articles/${p.meta.slug}/`)}">${escapeHtml(p.meta.title)}</a> <span class="seo-meta">${escapeHtml(p.meta.date)}</span><br /><span class="seo-summary">${escapeHtml(p.meta.summary)}</span></li>`,
        ),
      `</ul>`,
      `<p><a href="${sitePath(base, '/articles/')}">全部文章</a> · <a href="${sitePath(base, '/archive/')}">归档</a> · <a href="${sitePath(base, '/projects/')}">项目</a> · <a href="${sitePath(base, '/about/')}">关于</a></p>`,
    ].join('\n'),
  })

  /* ---- 文章列表 ---- */
  list.push({
    route: '/articles/',
    title: `文章 · ${SITE_NAME}`,
    description: `全部 ${posts.length} 篇文章，按时间倒序。${SITE_DESC}`,
    type: 'website',
    lastmod: newest,
    jsonLd: [
      {
        '@type': 'CollectionPage',
        name: '文章',
        url: absUrl(base, '/articles/'),
        inLanguage: SITE_LANG,
      },
      {
        '@type': 'ItemList',
        itemListElement: posts.map((p, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          url: absUrl(base, `/articles/${p.meta.slug}/`),
          name: p.meta.title,
        })),
      },
    ],
    html: [
      `<h1>文章</h1>`,
      `<p class="seo-meta">共 ${posts.length} 篇 · 按时间倒序</p>`,
      `<ul>`,
      ...posts.map(
        (p) =>
          `<li><a href="${sitePath(base, `/articles/${p.meta.slug}/`)}">${escapeHtml(p.meta.title)}</a> <span class="seo-meta">${escapeHtml(p.meta.date)} · ${escapeHtml(p.meta.category)}</span><br /><span class="seo-summary">${escapeHtml(p.meta.summary)}</span></li>`,
      ),
      `</ul>`,
    ].join('\n'),
  })

  /* ---- 归档 ---- */
  const byYear = new Map<string, ParsedContent<any>[]>()
  for (const p of posts) {
    const y = p.meta.date.slice(0, 4)
    const arr = byYear.get(y) ?? []
    arr.push(p)
    byYear.set(y, arr)
  }
  list.push({
    route: '/archive/',
    title: `归档 · ${SITE_NAME}`,
    description: `按年份归档的全部文章（${posts.length} 篇）。`,
    type: 'website',
    lastmod: newest,
    jsonLd: [
      { '@type': 'CollectionPage', name: '归档', url: absUrl(base, '/archive/'), inLanguage: SITE_LANG },
    ],
    html: [
      `<h1>归档</h1>`,
      ...[...byYear.entries()].map(
        ([year, items]) =>
          `<h2>${escapeHtml(year)}</h2><ul>` +
          items
            .map(
              (p) =>
                `<li><span class="seo-meta">${escapeHtml(p.meta.date.slice(5))}</span> <a href="${sitePath(base, `/articles/${p.meta.slug}/`)}">${escapeHtml(p.meta.title)}</a></li>`,
            )
            .join('') +
          `</ul>`,
      ),
    ].join('\n'),
  })

  /* ---- 标签落地页 ----
   * 归档页的标签是**按钮**（多选筛选），对搜索引擎不可见；这里给每个标签一个实体 URL，
   * 文章页的标签 chip 与归档页的「其它标签」都链过来，sitemap 里也全部列出。
   * ★ 路由参数是 encodeURIComponent 过的，`sitePath` 只负责拼 base。 */
  const tags = new Map<string, ParsedContent<any>[]>()
  for (const p of posts) {
    for (const t of p.meta.tags ?? []) {
      const arr = tags.get(t) ?? []
      arr.push(p)
      tags.set(t, arr)
    }
  }
  for (const [tag, items] of tags) {
    const route = `/tags/${encodeURIComponent(tag)}/`
    list.push({
      route,
      title: `#${tag} · ${SITE_NAME}`,
      description: `「${tag}」标签下的 ${items.length} 篇文章，按时间倒序。`,
      type: 'website',
      lastmod: items[0]?.meta.date ?? newest,
      jsonLd: [
        { '@type': 'CollectionPage', name: `#${tag}`, url: absUrl(base, route), inLanguage: SITE_LANG },
        {
          '@type': 'ItemList',
          itemListElement: items.map((p, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            url: absUrl(base, `/articles/${p.meta.slug}/`),
            name: p.meta.title,
          })),
        },
        breadcrumb(
          [
            { name: '首页', route: '/' },
            { name: '归档', route: '/archive/' },
            { name: `#${tag}`, route },
          ],
          base,
        ),
      ],
      html: [
        `<h1>#${escapeHtml(tag)}</h1>`,
        `<p class="seo-meta">${items.length} 篇</p>`,
        `<ul>`,
        ...items.map(
          (p) =>
            `<li><a href="${sitePath(base, `/articles/${p.meta.slug}/`)}">${escapeHtml(p.meta.title)}</a> <span class="seo-meta">${escapeHtml(p.meta.date)}</span></li>`,
        ),
        `</ul>`,
        `<p><a href="${sitePath(base, '/archive/')}">全部归档</a></p>`,
      ].join('\n'),
    })
  }

  /* ---- 评论（Talk） ----
   * 这是站内唯一「内容由访问者产生」的页面：预渲染只能给标题、导语和登录提示。
   * ★ 把它放进 sitemap 是有意的 —— 它是可被索引的固定 URL；真实评论不进静态块
   *   （页面挂载后由 SPA 从 /api/talk/comments 拉取），所以爬虫看到的是空态文案。 */
  list.push({
    route: '/talk/',
    title: `评论 · ${SITE_NAME}`,
    description: '在「火兰小站」留言：用 GitHub 登录后说说你对文章、项目或这站本身的看法。',
    type: 'website',
    lastmod: newest,
    jsonLd: [
      { '@type': 'CollectionPage', name: '评论', url: absUrl(base, '/talk/'), inLanguage: SITE_LANG },
    ],
    html: [
      `<h1>评论</h1>`,
      `<p class="seo-summary">请给小站来点宝贵意见吧！</p>`,
    ].join('\n'),
  })

  /* ---- 关于 ---- */
  const about = pages.find((p) => p.meta.slug === 'about')
  if (about) {
    const avatar = about.meta.cover ? resolveAssetUrlImage(about.meta.cover, files, base) : undefined
    const tagCount = new Set(posts.flatMap((p) => p.meta.tags ?? [])).size
    const words = posts.reduce((sum, p) => sum + (p.meta.words || 0), 0)
    list.push({
      route: '/about/',
      title: `${about.meta.title} · ${SITE_NAME}`,
      description: about.meta.summary || about.meta.tagline || SITE_DESC,
      type: 'profile',
      lastmod: about.meta.date,
      image: avatar,
      jsonLd: [
        {
          '@type': 'AboutPage',
          name: about.meta.title,
          url: absUrl(base, '/about/'),
          inLanguage: SITE_LANG,
          mainEntity: personNode(),
        },
      ],
      html: [
        `<h1>${escapeHtml(about.meta.title)}</h1>`,
        about.meta.eyebrow ? `<p class="seo-meta">${escapeHtml(about.meta.eyebrow)}</p>` : '',
        about.meta.name || about.meta.tagline
          ? `<p><strong>${escapeHtml(about.meta.name)}</strong>${about.meta.tagline ? ` —— ${escapeHtml(about.meta.tagline)}` : ''}</p>`
          : '',
        avatar ? `<p><img src="${avatar}" alt="${escapeHtml(about.meta.name || about.meta.title)}" width="120" height="120" /></p>` : '',
        about.meta.summary ? `<p class="seo-summary">${escapeHtml(about.meta.summary)}</p>` : '',
        `<p class="seo-meta">文章 ${posts.length} 篇 · 标签 ${tagCount} 个 · 正文约 ${words} 字</p>`,
        about.meta.links.length
          ? `<ul>` +
            about.meta.links
              .map((l) => `<li><a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a></li>`)
              .join('') +
            `</ul>`
          : '',
        md.render(about.body),
      ]
        .filter(Boolean)
        .join('\n'),
    })
  }

  /* ---- 项目列表 ---- */
  list.push({
    route: '/projects/',
    title: `项目 · ${SITE_NAME}`,
    description: projects.length
      ? `共 ${projects.length} 个项目，按年份倒序。`
      : '这里还没有项目。',
    type: 'website',
    lastmod: projects[0]?.meta.date ?? newest,
    jsonLd: [
      { '@type': 'CollectionPage', name: '项目', url: absUrl(base, '/projects/'), inLanguage: SITE_LANG },
      {
        '@type': 'ItemList',
        itemListElement: projects.map((p, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          url: projectAbsHref(base, p.meta.link, p.meta.slug),
          name: p.meta.title,
        })),
      },
    ],
    html: [
      `<h1>项目</h1>`,
      projects.length
        ? `<ul>` +
          projects
            .map(
              (p) =>
                `<li><a href="${projectHref(base, p.meta.link, p.meta.slug)}">${escapeHtml(p.meta.title)}</a> <span class="seo-meta">${escapeHtml(p.meta.date.slice(0, 4))}</span><br /><span class="seo-summary">${escapeHtml(p.meta.summary)}</span></li>`,
            )
            .join('') +
          `</ul>`
        : `<p class="seo-summary">这里还没有项目。</p>`,
    ].join('\n'),
  })

  /* ---- 文章详情 ---- */
  for (const p of posts) {
    const m = p.meta
    /* frontmatter 没写 cover 时，用**正文第一张图**当 og:image ——
     * 这批文章都是图多的实拍/截图，之前没封面就一律退回站点图标，
     * 分享出去是一块小 logo；（运行时那一层不做这个升级：正文是异步拉的，
     * head 已经写过一轮；爬虫/分享卡片读的是这份预渲染 HTML，足够。） */
    /* 分享卡片优先：统一 1200×630，标题可读、不被裁成竖条；
     * 没生成卡片时才退回封面 / 正文首图 */
    const image =
      ogCardUrl(root, m.slug, base) ??
      (m.cover
        ? resolveAssetUrlImage(m.cover, files, base)
        : (firstImageRef(p.body) && resolveAssetUrlImage(firstImageRef(p.body)!, files, base)) ||
          DEFAULT_IMAGE)
    list.push({
      route: `/articles/${m.slug}/`,
      title: `${m.title} · ${SITE_NAME}`,
      description: m.summary,
      type: 'article',
      lastmod: m.date,
      image,
      section: m.category,
      tags: m.tags,
      jsonLd: [
        {
          '@type': 'BlogPosting',
          headline: m.title,
          description: m.summary,
          datePublished: m.date,
          dateModified: m.date,
          inLanguage: SITE_LANG,
          author: personNode(),
          publisher: PERSON_REF,
          mainEntityOfPage: absUrl(base, `/articles/${m.slug}/`),
          url: absUrl(base, `/articles/${m.slug}/`),
          articleSection: m.category,
          keywords: m.tags?.join(', ') || m.category,
          wordCount: m.words,
          image: [image],
          isPartOf: { '@type': 'Blog', name: SITE_NAME, url: SITE_URL + '/' },
        },
        breadcrumb(
          [
            { name: '首页', route: '/' },
            { name: '文章', route: '/articles/' },
            { name: m.title, route: `/articles/${m.slug}/` },
          ],
          base,
        ),
      ],
      html: [
        `<h1>${escapeHtml(m.title)}</h1>`,
        `<p class="seo-meta">${escapeHtml(m.date)} · ${escapeHtml(m.category)} · ${m.words} 字</p>`,
        (m.tags ?? []).length
          ? `<p class="seo-meta">标签：${(m.tags ?? [])
              .map(
                (t) =>
                  `<a href="${sitePath(base, `/tags/${encodeURIComponent(t)}/`)}">#${escapeHtml(t)}</a>`,
              )
              .join(' · ')}</p>`
          : '',
        `<p class="seo-summary">${escapeHtml(m.summary)}</p>`,
        md.render(p.body),
        `<p class="seo-meta"><a href="${sitePath(base, '/articles/')}">← 回到文章列表</a></p>`,
      ].join('\n'),
    })
  }

  /* ---- 项目详情 ---- */
  for (const p of projects) {
    const m = p.meta
    const year = m.date.slice(0, 4)
    list.push({
      route: `/projects/${m.slug}/`,
      title: `${m.title} · ${SITE_NAME}`,
      description: m.summary,
      type: 'article',
      lastmod: m.date,
      image: m.cover ? resolveAssetUrlImage(m.cover, files, base) : undefined,
      jsonLd: [
        {
          '@type': 'CreativeWork',
          name: m.title,
          description: m.summary,
          dateCreated: m.date,
          inLanguage: SITE_LANG,
          author: personNode(),
          url: absUrl(base, `/projects/${m.slug}/`),
        },
        breadcrumb(
          [
            { name: '首页', route: '/' },
            { name: '项目', route: '/projects/' },
            { name: m.title, route: `/projects/${m.slug}/` },
          ],
          base,
        ),
      ],
      html: [
        `<h1>${escapeHtml(m.title)}</h1>`,
        `<p class="seo-meta">${escapeHtml(year)}</p>`,
        `<p class="seo-summary">${escapeHtml(m.summary)}</p>`,
        md.render(p.body),
        `<p class="seo-meta"><a href="${sitePath(base, '/projects/')}">← 回到项目列表</a></p>`,
      ].join('\n'),
    })
  }

  return { pages: list, posts }
}

/** 封面 key（glob key）→ 绝对 URL */
function resolveAssetUrlImage(key: string, files: string[], base: string): string | undefined {
  const name = key.split('/').pop() ?? ''
  return resolveAssetUrl(files, name, base) ?? undefined
}

/** markdown 正文里第一张图的文件名（`![alt](assets/xxx.avif)` → `xxx.avif`） */
function firstImageRef(body: string): string | null {
  const m = /!\[[^\]]*\]\(([^)\s]+)/.exec(body)
  return m ? (m[1].split('/').pop() ?? null) : null
}

/* ==========================================================================
   HTML 注入
   ========================================================================== */

function injectPage(template: string, page: SeoPage, base: string, renderDate: string): string {
  const url = absUrl(base, page.route)
  const image = page.image ?? DEFAULT_IMAGE
  const graph = page.jsonLd
  const jsonLd = JSON.stringify(graph.length === 1 ? graph[0] : { '@context': 'https://schema.org', '@graph': graph })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')

  const tags = [
    `<meta name="description" content="${escapeHtml(page.description)}" />`,
    /* 允许 Google 用大图缩略图展示（默认只有小图） */
    `<meta name="robots" content="index, follow, max-image-preview:large" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:type" content="${page.type}" />`,
    `<meta property="og:site_name" content="${escapeHtml(SITE_NAME)}" />`,
    `<meta property="og:title" content="${escapeHtml(page.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(page.description)}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:alt" content="${escapeHtml(page.title)}" />`,
    `<meta property="og:locale" content="zh_CN" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(page.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(page.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    page.type === 'article'
      ? `<meta property="article:published_time" content="${escapeHtml(page.lastmod)}" />`
      : '',
    page.type === 'article' && page.section
      ? `<meta property="article:section" content="${escapeHtml(page.section)}" />`
      : '',
    ...(page.type === 'article' && page.tags
      ? page.tags.map((t) => `<meta property="article:tag" content="${escapeHtml(t)}" />`)
      : []),
    `<meta name="author" content="${escapeHtml(AUTHOR)}" />`,
    `<script type="application/ld+json" data-seo-jsonld>${jsonLd}</script>`,
    `<style data-seo-static>${STATIC_CSS}</style>`,
    `<!-- 预渲染于 ${renderDate}；浏览器执行 JS 后 Vue 会清空 #app，用户看到的仍是 SPA -->`,
  ]
    .filter(Boolean)
    .join('\n    ')

  let html = template
  /* 去掉模板里的默认 title / description，换成这一页的 */
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(page.title)}</title>`)
  html = html.replace(/\s*<meta name="description"[^>]*>/, '')
  html = html.replace('</head>', `    ${tags}\n  </head>`)

  const block = `<div data-seo-static><div class="seo-static" data-seo-body>\n${page.html}\n</div></div>`
  html = html.replace('<div id="app"></div>', `<div id="app">${block}</div>`)
  return html
}

/* ==========================================================================
   sitemap / robots / rss
   ========================================================================== */

function renderSitemap(pages: SeoPage[], base: string): string {
  const rows = pages.map((p) => {
    const loc = escapeHtml(absUrl(base, p.route))
    /* 图片 sitemap：让「图片搜索」能直接索引封面（没封面就不写这一块） */
    const img = p.image
      ? `\n    <image:image><image:loc>${escapeHtml(p.image)}</image:loc></image:image>`
      : ''
    return `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${p.lastmod}</lastmod>${img}\n  </url>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${rows.join('\n')}\n</urlset>\n`
}

function renderRobots(): string {
  return [
    'User-agent: *',
    'Allow: /',
    /* `/?redirect=` 是 404 回跳用的临时地址，收录它只会产生重复内容 */
    'Disallow: /?redirect=',
    '',
    `Sitemap: ${SITE_URL}/sitemap.xml`,
    '',
  ].join('\n')
}

function renderRss(posts: ParsedContent<any>[], base: string, files: string[]): string {
  /* 全文 RSS：阅读器里能直接读完，不必点回站里。
   * 用与预渲染同一个 markdown 实例 —— 图片 rule 已经会把相对路径换成打包后的 URL。 */
  const md = createMarkdown(files, base)
  const items = posts
    .slice(0, 30)
    .map((p) => {
      const m = p.meta
      const link = absUrl(base, `/articles/${m.slug}/`)
      const date = new Date(`${m.date}T00:00:00+08:00`).toUTCString()
      const html = md.render(p.body)
      return [
        '    <item>',
        `      <title>${escapeHtml(m.title)}</title>`,
        `      <link>${escapeHtml(link)}</link>`,
        `      <guid isPermaLink="true">${escapeHtml(link)}</guid>`,
        `      <pubDate>${date}</pubDate>`,
        `      <category>${escapeHtml(m.category)}</category>`,
        `      <description>${escapeHtml(m.summary)}</description>`,
        /* CDATA 里不能出现 `]]>`；markdown 正常渲染不会产生，保险起见切断 */
        `      <content:encoded><![CDATA[${html.replace(/\]\]>/g, ']]&gt;')}]]></content:encoded>`,
        '    </item>',
      ].join('\n')
    })
    .join('\n')

  const latest = posts[0]?.meta.date
  const lastBuild = latest ? new Date(`${latest}T00:00:00+08:00`).toUTCString() : new Date().toUTCString()

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
    '  <channel>',
    `    <title>${escapeHtml(SITE_NAME)}</title>`,
    `    <link>${SITE_URL}/</link>`,
    `    <description>${escapeHtml(SITE_DESC)}</description>`,
    `    <language>${SITE_LANG}</language>`,
    `    <lastBuildDate>${lastBuild}</lastBuildDate>`,
    `    <atom:link href="${SITE_URL}/rss.xml" rel="self" type="application/rss+xml" />`,
    items,
    '  </channel>',
    '</rss>',
    '',
  ]
    .filter((line) => line !== '')
    .join('\n')
}

/* ==========================================================================
   插件
   ========================================================================== */

export default function seoPlugin(): Plugin {
  let config: ResolvedConfig
  return {
    name: 'blog-seo',
    apply: 'build',
    configResolved(resolved) {
      config = resolved
    },
    /* `closeBundle` 在 `dist/` 全部写完之后跑：index.html 与 assets 都已在磁盘上 */
    closeBundle() {
      const root = config.root
      const outDir = path.resolve(root, config.build.outDir)
      const base = config.base
      const indexPath = path.join(outDir, 'index.html')
      if (!fs.existsSync(indexPath)) {
        console.warn('[seo] 找不到 dist/index.html，跳过预渲染')
        return
      }

      const template = fs.readFileSync(indexPath, 'utf8')
      const { files } = buildAssetIndex(outDir)
      const { pages, posts } = collectPages(root, base, files)
      const stamp = today()

      let written = 0
      for (const page of pages) {
        // ★ route 里是**百分号编码**过的（`/tags/%E5%86%85%E7%BD%91/`），写盘前必须解码：
        // 否则会建出名叫 `%E5%86%85...` 的目录，线上请求再编码一次 → 404（2026-12-05 踩过）。
        const rel = page.route === '/' ? '' : decodeURIComponent(page.route).replace(/^\//, '')
        const dir = path.join(outDir, rel)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'index.html'), injectPage(template, page, base, stamp), 'utf8')
        written++
      }

      fs.writeFileSync(path.join(outDir, 'sitemap.xml'), renderSitemap(pages, base), 'utf8')
      fs.writeFileSync(path.join(outDir, 'robots.txt'), renderRobots(), 'utf8')
      fs.writeFileSync(path.join(outDir, 'rss.xml'), renderRss(posts, base, files), 'utf8')

      console.log(
        `\n[seo] 预渲染 ${written} 个页面 · sitemap ${pages.length} 条 URL · rss ${posts.length} 篇`,
      )
    },
  }
}
