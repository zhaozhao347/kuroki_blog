#!/usr/bin/env node
/**
 * 把线上页面推给 IndexNow（Bing / Yandex / Seznam 共用的一份协议）。
 *
 *   npm run seo:indexnow          # 真推
 *   npm run seo:indexnow -- --dry # 只打印要推的 URL
 *
 * 为什么：搜索引擎「等它自己发现」要几天到几周；IndexNow 是主动通知，几分钟内重爬。
 * Google 不参与 IndexNow —— 它那边用 `sitemap.xml` + Search Console（见 AGENTS §5.19）。
 *
 * ★ 只推线上已有实体文件的 URL：先 HEAD 一下，404 的就跳过（避免把 404 报给搜索引擎）。
 * ★ key 就放在 `public/<key>.txt`（GitHub Pages 上是静态文件，`/13c0….txt` 能直接读到）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = path.join(ROOT, 'dist')
const SITE = (process.env.SITE_URL || 'https://kuroki.top').replace(/\/+$/, '')
const ENDPOINT = 'https://api.indexnow.org/indexnow'
const DRY = process.argv.includes('--dry')

/** 找 public/ 下那个 32 位十六进制的 key 文件（IndexNow 的格式约定） */
function findKey() {
  const pub = path.join(ROOT, 'public')
  const hit = fs
    .readdirSync(pub)
    .find((f) => /^[0-9a-f]{32}\.txt$/i.test(f))
  return hit ? { file: hit, key: hit.replace(/\.txt$/, '') } : null
}

function sitemapUrls() {
  const file = path.join(DIST, 'sitemap.xml')
  if (!fs.existsSync(file)) {
    console.error('[indexnow] 找不到 dist/sitemap.xml，先 `npm run build`')
    process.exit(1)
  }
  return [...fs.readFileSync(file, 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
}

async function alive(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow' })
    return res.ok
  } catch {
    return false
  }
}

async function main() {
  const found = findKey()
  if (!found) {
    console.error('[indexnow] 没找到 public/<32位hex>.txt 的 key 文件')
    process.exit(1)
  }
  const urls = sitemapUrls()
  console.log(`[indexnow] key ${found.key} · sitemap ${urls.length} 条`)

  if (DRY) {
    for (const u of urls) console.log('  ', u)
    return
  }

  const live = []
  for (const u of urls) {
    if (await alive(u)) live.push(u)
    else console.warn(`[indexnow] 跳过（线上不是 200）：${u}`)
  }
  if (!live.length) {
    console.warn('[indexnow] 没有可推的 URL')
    return
  }

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      host: new URL(SITE).host,
      key: found.key,
      keyLocation: `${SITE}/${found.file}`,
      urlList: live,
    }),
  })
  console.log(`[indexnow] 提交 ${live.length} 条 → HTTP ${res.status}`)
  if (!res.ok) {
    console.error('[indexnow] 失败：', (await res.text()).slice(0, 300))
    process.exit(1)
  }
}

main().catch((err) => {
  console.error('[indexnow] 出错：', err)
  process.exit(1)
})
