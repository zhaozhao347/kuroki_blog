#!/usr/bin/env node
/**
 * 生成分享卡片（OpenGraph 图）：`public/og/<slug>.png`，1200×630。
 *
 *   npm run og:generate
 *
 * 为什么要它：文章多图，但正文首图常是竖图或截图，分享到微信 / Twitter 会被裁成
 * 1.91:1，往往只剩中间一块。统一生成「标题 + 分类 + 站点名」的卡片，分享观感稳定。
 *
 * 产物是静态文件（进 public/og/），不参与打包预算；vite-plugin-seo.ts 预渲染时
 * 按 slug 探测，存在就用它当 og:image。
 *
 * 改了文章标题 / 分类后要重跑一次（npm run check 不会自动生成）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { load as yamlLoad } from 'js-yaml'
import sharp from 'sharp'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const POSTS_DIR = path.join(ROOT, 'content/posts')
const OUT_DIR = path.join(ROOT, 'public/og')

const W = 1200
const H = 630
const PAD = 84
const BRAND = '#0631bb'
const TEXT = '#fff8e7'
const ELLIPSIS = '\u2026'

/** 一个字符在给定字号下大约占多宽（汉字 = 1em，拉丁 ≈ 0.55em） */
function charWidth(ch, size) {
  if (/\s/.test(ch)) return size * 0.3
  if (/[\u3000-\u9fff\uff00-\uffef]/.test(ch)) return size
  if (/[A-Z]/.test(ch)) return size * 0.66
  return size * 0.55
}

/** 按像素宽度贪心折行（中文没有词边界，按字折就够） */
function wrap(text, size, maxWidth, maxLines = 3) {
  const lines = []
  let cur = ''
  let width = 0
  for (const ch of text) {
    const w = charWidth(ch, size)
    if (width + w > maxWidth && cur) {
      lines.push(cur)
      cur = ''
      width = 0
    }
    cur += ch
    width += w
  }
  if (cur) lines.push(cur)
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  kept[maxLines - 1] = kept[maxLines - 1].slice(0, -2) + ELLIPSIS
  return kept
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function readMeta(file) {
  const raw = fs.readFileSync(file, 'utf8')
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)
  if (!m) return null
  try {
    return yamlLoad(m[1]) ?? null
  } catch {
    return null
  }
}

function cardSvg(title, category, date) {
  const size = title.length > 26 ? 56 : title.length > 16 ? 64 : 72
  const lines = wrap(title, size, W - PAD * 2)
  const lineHeight = Math.round(size * 1.34)
  /* 标题块整体略偏上，底部留给站点名 */
  const firstBaseline = 300 - ((lines.length - 1) * lineHeight) / 2

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#195bcc"/>
      <stop offset="0.55" stop-color="${BRAND}"/>
      <stop offset="1" stop-color="#072a9e"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.82" cy="0.16" r="0.55">
      <stop offset="0" stop-color="#4fd2ff" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#4fd2ff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>

  <text x="${PAD}" y="176" font-family="'JetBrains Mono','Consolas',monospace" font-size="26"
        letter-spacing="4" fill="${TEXT}" fill-opacity="0.72">${esc(category.toUpperCase())} · ${esc(date)}</text>

  ${lines
    .map(
      (line, i) =>
        `<text x="${PAD}" y="${Math.round(firstBaseline + i * lineHeight)}" font-family="'Microsoft YaHei','Noto Sans SC',sans-serif" font-size="${size}" font-weight="600" fill="${TEXT}">${esc(line)}</text>`,
    )
    .join('\n  ')}

  <line x1="${PAD}" y1="470" x2="${W - PAD}" y2="470" stroke="${TEXT}" stroke-opacity="0.28" stroke-width="1"/>

  <text x="${PAD}" y="524" font-family="'Microsoft YaHei','Noto Sans SC',sans-serif" font-size="34" fill="${TEXT}">火兰小站</text>
  <text x="${PAD}" y="564" font-family="'JetBrains Mono','Consolas',monospace" font-size="22" fill="${TEXT}" fill-opacity="0.6">kuroki.top</text>

  <path d="M${W - PAD - 34} 70 h34 v34" fill="none" stroke="${TEXT}" stroke-opacity="0.55" stroke-width="4"/>
  <path d="M${W - PAD} ${H - 70} v34 h-34" fill="none" stroke="${TEXT}" stroke-opacity="0.55" stroke-width="4"/>
</svg>`
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const files = fs.readdirSync(POSTS_DIR).filter((f) => f.endsWith('.md') && !f.startsWith('_'))
  let made = 0
  for (const file of files) {
    const meta = readMeta(path.join(POSTS_DIR, file))
    if (!meta?.title) {
      console.warn(`[og] 跳过 ${file}：frontmatter 缺 title`)
      continue
    }
    const slug = file.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '')
    const svg = cardSvg(String(meta.title), String(meta.category ?? '笔记'), String(meta.date ?? ''))
    await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(path.join(OUT_DIR, `${slug}.png`))
    made += 1
  }
  console.log(`[og] 生成 ${made} 张分享卡片 → public/og/`)
}

main().catch((err) => {
  console.error('[og] 失败：', err)
  process.exit(1)
})
