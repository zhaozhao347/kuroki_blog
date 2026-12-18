/**
 * Vite 插件：项目（projects）—— 把 `content/projects/*.md` 变成项目板块
 *
 * ── 这个文件只写「项目和文章**不一样**的地方** ──
 *   扫描 / frontmatter 解析 / 图片解析 / 校验 / 虚拟模块 / HMR 全在
 *   `content-kit.ts`（唯一实现）。这里声明：
 *     · 目录：`content/projects/`
 *     · 虚拟模块：`virtual:projects`（索引）+ `virtual:projects-map`（正文懒加载）
 *     · 必填字段：title / date / summary
 *     · 可选字段：cover / link
 *     · 没有 category / tags / role —— 项目卡片显示
 *       「年份（由 date 派生）/ 大标题 / 小标题 / 图片」；`link` 可选，
 *       用于把整张项目卡直接指向独立 HTML 演示或外部页面。
 *
 * ── 和文章的关系 ──
 *   2026-10-07 之前，项目是一份手写的 `src/projects.ts` 数组；
 *   用户 m09288 要求「像 md 文章系统一样的机制：一个 md 甩进去，点进去跟文章一样」。
 *   于是把文章那套引擎抽成 `content-kit.ts`，两边各写一份 spec ——
 *   **校验规则只有一份**，不会出现「文章拒 `tags: CSS`、项目却接受」这种走样。
 *
 * ── frontmatter 约定 ──
 *   ---
 *   title: 项目名           # 必填
 *   date: 2026-09-28       # 必填，YYYY-MM-DD（记录/完成日期，列表按它倒序）
 *   summary: 摘要           # 必填（卡片上的一段话）
 *   cover: 封面.avif       # 可选，封面图（放 content/projects/assets/，或写 src/assets/works/ 里的文件名）
 *   link: /demo/           # 可选，独立 HTML 或 http(s) 外链
 *   ---
 *
 *   slug = 文件名去掉 `YYYY-MM-DD-` 前缀（`2026-09-28-blog.md` → `blog`）。
 *   ★ `_` / `.` 开头的文件（`_TEMPLATE.md`）不是项目：不进索引、也不报错；
 *     但 `npm run check:content` 会把它们当**模板**校验。
 *
 * ── link 约定 ──
 *   可选 `link` 会让项目列表卡片直接跳到独立 HTML（站内 `/...`）或 http(s)
 *   页面；没有 `link` 的项目仍进入站内详情页。只接受 `/` 开头的站内路径或
 *   `http(s)://`，避免 `javascript:` 等值进入 `<a href>`。
 */
import {
  checkCollection,
  createCollectionPlugin,
  registerAssetDirs,
  WORKS_DIR,
  type BaseMeta,
  type CollectionReport,
  type CollectionSpec,
} from './content-kit.ts'

/**
 * 项目元数据（与 `src/projects.ts` 的 Project 对应）。
 * ★ 项目没有 category / tags / role；`link` 是可选的独立演示入口。
 */
export type ProjectMeta = BaseMeta & {
  /** 可选：独立 HTML 演示或外部页面；有值时项目卡直接打开该地址 */
  link?: string
}

const MD_DIR = 'content/projects'
/** 项目自有图片目录（可选；不放图也能跑） */
const ASSET_DIR = 'content/projects/assets'

/* ★ 把本集合的图片目录登记给引擎（通用作品图目录由引擎提供）。 */
registerAssetDirs([ASSET_DIR, WORKS_DIR])

export const PROJECTS: CollectionSpec<ProjectMeta> = {
  name: 'projects',
  label: '项目',
  dir: MD_DIR,
  assetDir: ASSET_DIR,
  indexModule: 'virtual:projects',
  mapModule: 'virtual:projects-map',
  listName: 'projects',
  loaderName: 'loadProject',
  required: ['title', 'date', 'summary'],
  /* ★★ 项目没有标签：frontmatter 里写 `tags:` 会被构建期**明确拒绝**
     （见 content-kit.ts 的 parseTags）—— 静默忽略的话，作者写了标签、
     页面上不显示、也没有报错，只能靠猜。 */
  tags: false,

  buildMeta(data, ctx) {
    const rawLink = typeof data.link === 'string' ? data.link.trim() : ''
    if (rawLink && !/^(?:\/|https?:\/\/)/i.test(rawLink)) {
      throw new Error(
        `项目 ${ctx.name} 的 link 必须是以 / 开头的站内路径或 http(s) 链接："${rawLink}"`,
      )
    }
    return {
      slug: ctx.slug,
      title: String(data.title),
      date: ctx.date,
      summary: String(data.summary),
      cover: ctx.coverKey,
      ...(rawLink ? { link: rawLink } : {}),
    }
  },
}

/**
 * 体检 `content/projects/`（收集全部问题，不抛异常）。
 * ★ 规则同样只有一份：`scripts/check-content.mjs` 直接 import 本函数。
 */
export function checkProjects(root: string): CollectionReport<ProjectMeta> {
  return checkCollection(root, PROJECTS)
}

export default function projectsPlugin() {
  return createCollectionPlugin(PROJECTS)
}
