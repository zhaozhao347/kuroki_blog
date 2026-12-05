/**
 * 运行时 SEO —— 每次路由切换写一遍 `<head>`（title / description / canonical / OG / JSON-LD）。
 *
 * ── 为什么还要这一层（不是已经预渲染了吗）──
 *
 *   预渲染解决的是「爬虫拿到 200 + 静态正文」；站内跳转仍然走 SPA
 *   （`router.push` 不会重新请求 HTML），所以 head 必须由 JS 更新，
 *   否则从文章 A 点到文章 B，标签页标题与社交分享卡片还是 A 的。
 *
 * ── 与 `vite-plugin-seo.ts` 必须保持一致 ──
 *
 *   两处的 title 规则、description 来源、canonical 的**尾斜杠**写法是同一套口径。
 *   改了这里记得同步那边（`vite-plugin-seo.ts` 的 `collectPages`），
 *   否则「爬虫看到的」与「用户看到的」会分叉。
 *
 * ★ 不要在视图组件里各写一份 —— 全部集中在这里，由 `router/index.ts` 的
 *   `afterEach` 调用。视图只管排版。
 */
import type { RouteLocationNormalized } from 'vue-router'

import { findPage } from '@/pages'
import { allPosts, coverOf, findPost, postTotal } from '@/posts'
import { findProject } from '@/projects'

/** 站点根地址（不带尾斜杠）。改了这里要同步 `vite-plugin-seo.ts` 的 SITE_URL */
const SITE_URL = 'https://kuroki.top'
const SITE_NAME = '火兰小站'
const SITE_DESC = '记录技术、想法与生活的个人博客'
const AUTHOR = 'Kuroki'
const DEFAULT_IMAGE = `${SITE_URL}/apple-touch-icon.png`

/** Vite 的 base（`/` 或 `/<repo>/`），始终以 `/` 结尾 */
const BASE = import.meta.env.BASE_URL

function siteUrl(route: string): string {
  return SITE_URL + BASE.replace(/\/$/, '') + route
}

type PageType = 'website' | 'article' | 'profile'

interface SeoInput {
  title: string
  description: string
  /** 站点相对路由，带尾斜杠（文章/项目/列表页都是 `/xxx/`） */
  route: string
  type?: PageType
  image?: string
  /** 文章发布时间（YYYY-MM-DD），写 og:article:published_time */
  published?: string
  /** 文章分类 → `article:section` */
  section?: string
  /** 文章标签 → 多条 `article:tag` */
  tags?: string[]
  jsonLd?: Record<string, unknown> | Record<string, unknown>[]
  noindex?: boolean
}

function setMeta(attr: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`)
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute(attr, key)
    document.head.appendChild(el)
  }
  el.setAttribute('content', content)
}

function setLink(rel: string, href: string) {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`)
  if (!el) {
    el = document.createElement('link')
    el.setAttribute('rel', rel)
    document.head.appendChild(el)
  }
  el.setAttribute('href', href)
}

function setJsonLd(data: SeoInput['jsonLd']) {
  const id = 'seo-jsonld'
  // 复用预渲染注入的那一个（带 data-seo-jsonld），否则每次进文章页都会多一份
  // 结构相同的 <script type="application/ld+json">，head 越刷越长。
  const old =
    document.getElementById(id) ??
    document.head.querySelector<HTMLScriptElement>('script[data-seo-jsonld]') ??
    document.head.querySelector<HTMLScriptElement>('script[type="application/ld+json"]')
  if (!data) {
    old?.remove()
    return
  }
  const script = old ?? document.createElement('script')
  script.id = id
  script.setAttribute('data-seo-jsonld', '')
  script.setAttribute('type', 'application/ld+json')
  script.textContent = JSON.stringify(data)
  if (!old) document.head.appendChild(script)
}

export function applySeo(input: SeoInput): void {
  const url = siteUrl(input.route)
  const image = input.image ? (input.image.startsWith('http') ? input.image : siteUrl(input.image)) : DEFAULT_IMAGE

  document.title = input.title
  setMeta('name', 'description', input.description)
  setMeta('name', 'author', AUTHOR)
  setMeta('name', 'robots', input.noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large')

  setLink('canonical', url)

  setMeta('property', 'og:type', input.type ?? 'website')
  setMeta('property', 'og:site_name', SITE_NAME)
  setMeta('property', 'og:title', input.title)
  setMeta('property', 'og:description', input.description)
  setMeta('property', 'og:url', url)
  setMeta('property', 'og:image', image)
  setMeta('property', 'og:image:alt', input.title)
  setMeta('property', 'og:locale', 'zh_CN')

  setMeta('name', 'twitter:card', 'summary_large_image')
  setMeta('name', 'twitter:title', input.title)
  setMeta('name', 'twitter:description', input.description)
  setMeta('name', 'twitter:image', image)

  if (input.published) setMeta('property', 'article:published_time', input.published)
  else document.head.querySelector('meta[property="article:published_time"]')?.remove()

  /* 文章分类与标签：先清掉上一次路由留下的，再按需写 */
  document.head.querySelector('meta[property="article:section"]')?.remove()
  document.head.querySelectorAll('meta[property="article:tag"]').forEach((el) => el.remove())
  if (input.section) setMeta('property', 'article:section', input.section)
  for (const tag of input.tags ?? []) {
    const el = document.createElement('meta')
    el.setAttribute('property', 'article:tag')
    el.setAttribute('content', tag)
    document.head.appendChild(el)
  }

  setJsonLd(input.jsonLd)
}

const PERSON = {
  '@type': 'Person',
  /* 与 vite-plugin-seo.ts 的 personNode() 用同一个节点 id：
   * BlogPosting 的 author 引用它，publisher 只写 `@id` —— 不重复定义实体 */
  '@id': `${SITE_URL}/#person`,
  name: AUTHOR,
  url: SITE_URL + '/',
  sameAs: ['https://github.com/zhaozhao347'],
}

/** 引用 PERSON（同一张 JSON-LD 图里） */
const PERSON_REF = { '@id': `${SITE_URL}/#person` }

function breadcrumb(items: { name: string; route: string }[]) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: it.name,
      item: siteUrl(it.route),
    })),
  }
}

/** 路由 → head。由 `router.afterEach` 调用（`main.ts` 的首屏也走这里） */
export function applyRouteSeo(to: RouteLocationNormalized): void {
  const name = typeof to.name === 'string' ? to.name : ''

  switch (name) {
    case 'home': {
      applySeo({
        title: SITE_NAME,
        description: SITE_DESC,
        route: '/',
        type: 'website',
        jsonLd: [
          {
            '@type': 'WebSite',
            name: SITE_NAME,
            url: SITE_URL + '/',
            description: SITE_DESC,
            inLanguage: 'zh-CN',
          },
          PERSON,
        ],
      })
      return
    }

    case 'article-list': {
      applySeo({
        title: `文章 · ${SITE_NAME}`,
        description: `全部 ${postTotal} 篇文章，按时间倒序。${SITE_DESC}`,
        route: '/articles/',
        jsonLd: [
          {
            '@type': 'CollectionPage',
            name: '文章',
            url: siteUrl('/articles/'),
            inLanguage: 'zh-CN',
          },
          {
            '@type': 'ItemList',
            itemListElement: allPosts.map((p, i) => ({
              '@type': 'ListItem',
              position: i + 1,
              url: siteUrl(`/articles/${p.slug}/`),
              name: p.title,
            })),
          },
        ],
      })
      return
    }

    case 'article-detail': {
      const post = findPost(String(to.params.id ?? ''))
      if (!post) return applyNotFound(to)
      const cover = coverOf(post)
      applySeo({
        title: `${post.title} · ${SITE_NAME}`,
        description: post.summary,
        route: `/articles/${post.slug}/`,
        type: 'article',
        image: cover || `/og/${post.slug}.png`,
        published: post.date,
        section: post.category,
        tags: post.tags,
        jsonLd: [
          {
            '@type': 'BlogPosting',
            headline: post.title,
            description: post.summary,
            datePublished: post.date,
            dateModified: post.date,
            inLanguage: 'zh-CN',
            author: PERSON,
            publisher: PERSON_REF,
            mainEntityOfPage: siteUrl(`/articles/${post.slug}/`),
            url: siteUrl(`/articles/${post.slug}/`),
            articleSection: post.category,
            keywords: post.tags?.join(', ') || post.category,
            wordCount: post.words,
            ...(cover
              ? { image: [siteUrl(cover)] }
              : { image: [siteUrl(`/og/${post.slug}.png`)] }),
            isPartOf: { '@type': 'Blog', name: SITE_NAME, url: SITE_URL + '/' },
          },
          breadcrumb([
            { name: '首页', route: '/' },
            { name: '文章', route: '/articles/' },
            { name: post.title, route: `/articles/${post.slug}/` },
          ]),
        ],
      })
      return
    }

    case 'archive': {
      applySeo({
        title: `归档 · ${SITE_NAME}`,
        description: `按年份归档的全部文章（${postTotal} 篇）。`,
        route: '/archive/',
        jsonLd: [
          { '@type': 'CollectionPage', name: '归档', url: siteUrl('/archive/'), inLanguage: 'zh-CN' },
        ],
      })
      return
    }

    /* 标签落地页：与 vite-plugin-seo.ts 的标签段同口径（标题就是 `#标签`） */
    case 'tag': {
      const raw = to.params.tag
      const tag = decodeURIComponent(Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? ''))
      const count = tag ? allPosts.filter((p) => p.tags.includes(tag)).length : 0
      const route = `/tags/${encodeURIComponent(tag)}/`
      applySeo({
        title: `#${tag} · ${SITE_NAME}`,
        description: `「${tag}」标签下的 ${count} 篇文章，按时间倒序。`,
        route,
        jsonLd: [
          { '@type': 'CollectionPage', name: `#${tag}`, url: siteUrl(route), inLanguage: 'zh-CN' },
        ],
      })
      return
    }

    /* 评论：内容由访问者产生，这里只给固定标题/导语（与 vite-plugin-seo.ts 同口径） */
    case 'talk': {
      applySeo({
        title: `评论 · ${SITE_NAME}`,
        description: '在「火兰小站」留言：用 GitHub 登录后说说你对文章、项目或这站本身的看法。',
        route: '/talk/',
        jsonLd: [
          { '@type': 'CollectionPage', name: '评论', url: siteUrl('/talk/'), inLanguage: 'zh-CN' },
        ],
      })
      return
    }

    case 'about': {
      const page = findPage('about')
      if (!page) return applyNotFound(to)
      applySeo({
        title: `${page.title} · ${SITE_NAME}`,
        description: page.summary || page.tagline || SITE_DESC,
        route: '/about/',
        type: 'profile',
        image: page.avatar || undefined,
        jsonLd: [
          {
            '@type': 'AboutPage',
            name: page.title,
            url: siteUrl('/about/'),
            inLanguage: 'zh-CN',
            mainEntity: PERSON,
          },
        ],
      })
      return
    }

    case 'projects': {
      applySeo({
        title: `项目 · ${SITE_NAME}`,
        description: '按年份倒序的作品与项目清单。',
        route: '/projects/',
        jsonLd: [
          { '@type': 'CollectionPage', name: '项目', url: siteUrl('/projects/'), inLanguage: 'zh-CN' },
        ],
      })
      return
    }

    case 'project-detail': {
      const project = findProject(String(to.params.id ?? ''))
      if (!project) return applyNotFound(to)
      applySeo({
        title: `${project.title} · ${SITE_NAME}`,
        description: project.summary,
        route: `/projects/${project.slug}/`,
        type: 'article',
        image: project.image || undefined,
        published: project.date,
        jsonLd: [
          {
            '@type': 'CreativeWork',
            name: project.title,
            description: project.summary,
            dateCreated: project.date,
            inLanguage: 'zh-CN',
            author: PERSON,
            url: siteUrl(`/projects/${project.slug}/`),
          },
          breadcrumb([
            { name: '首页', route: '/' },
            { name: '项目', route: '/projects/' },
            { name: project.title, route: `/projects/${project.slug}/` },
          ]),
        ],
      })
      return
    }

    default:
      applyNotFound(to)
  }
}

/** 404 / 未知路由：明确 noindex，别让搜索引擎把这页当正文收进去 */
function applyNotFound(to: RouteLocationNormalized): void {
  applySeo({
    title: `页面不存在 · ${SITE_NAME}`,
    description: '这个地址没有对应的内容。',
    route: to.path || '/',
    noindex: true,
  })
}
