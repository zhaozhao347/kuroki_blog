#!/usr/bin/env node
/**
 * 图片瘦身：content / src 下被引用的位图 → 限宽 + AVIF。
 *
 *   npm run images:optimize          # 真跑
 *   npm run images:optimize -- --dry # 只报数字，不写文件
 *
 * 规则：
 *   - 长边超过 MAX_EDGE（1800）才缩，小图不放大
 *   - 编码成 AVIF（q=58）。只有比原图小 15% 以上才替换，否则保留原图
 *   - 正文 / frontmatter 里的引用（`assets/xxx.png`）同步改扩展名
 *   - 替换成功后删除原文件（git 里可回滚）
 */
import { readdir, readFile, writeFile, stat, unlink } from 'node:fs/promises'
import { join, extname, dirname, basename, relative } from 'node:path'
import sharp from 'sharp'

const DRY = process.argv.includes('--dry')
const MAX_EDGE = 1800
const QUALITY = 58
const MIN_SAVING = 0.15

const ROOT = process.cwd()
const IMAGE_DIRS = ['content', 'src/assets']
const TEXT_DIRS = ['content']

async function walk(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) await walk(p, out)
    else out.push(p)
  }
  return out
}

const isImage = (f) => /\.(png|jpe?g)$/i.test(f)
const isText = (f) => /\.(md|markdown|ya?ml)$/i.test(f)

const images = []
for (const d of IMAGE_DIRS) images.push(...(await walk(join(ROOT, d))).filter(isImage))
const texts = []
for (const d of TEXT_DIRS) texts.push(...(await walk(join(ROOT, d))).filter(isText))

const kb = (n) => (n / 1024).toFixed(0)
let before = 0
let after = 0
const renamed = new Map()

for (const file of images) {
  const size = (await stat(file)).size
  before += size
  const img = sharp(file, { failOn: 'none' })
  const meta = await img.metadata()
  const longEdge = Math.max(meta.width ?? 0, meta.height ?? 0)
  const needsResize = longEdge > MAX_EDGE
  const buf = await img
    .rotate()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    .avif({ quality: QUALITY, effort: 4 })
    .toBuffer()

  const saving = 1 - buf.length / size
  if (saving < MIN_SAVING) {
    after += size
    console.log(`  skip  ${relative(ROOT, file)}  ${kb(size)}KB → avif ${kb(buf.length)}KB (省 ${(saving * 100).toFixed(0)}%)`)
    continue
  }

  const target = join(dirname(file), `${basename(file, extname(file))}.avif`)
  after += buf.length
  console.log(
    `  conv  ${relative(ROOT, file)}  ${meta.width}x${meta.height} ${kb(size)}KB → ${needsResize ? `${MAX_EDGE}px ` : ''}${kb(buf.length)}KB (省 ${(saving * 100).toFixed(0)}%)`,
  )
  if (DRY) continue
  await writeFile(target, buf)
  renamed.set(basename(file), basename(target))
}

if (!DRY && renamed.size) {
  for (const file of texts) {
    let src = await readFile(file, 'utf8')
    let changed = false
    for (const [oldName, newName] of renamed) {
      // 只在「文件名后面不是 [\w.-]」时替换：否则 llm-deploy-ping-client.png 会误伤 -2.png
      const re = new RegExp(oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w.-])', 'g')
      if (re.test(src)) {
        src = src.replace(re, newName)
        changed = true
      }
    }
    if (changed) await writeFile(file, src)
  }
  for (const oldName of renamed.keys()) {
    for (const dir of IMAGE_DIRS) {
      const p = join(ROOT, dir)
      const found = (await walk(p)).find((f) => basename(f) === oldName)
      if (found) await unlink(found)
    }
  }
}

console.log(
  `\n${DRY ? '[dry] ' : ''}${renamed.size} 张替换 · ${kb(before)}KB → ${kb(after)}KB（省 ${(((before - after) / before) * 100).toFixed(0)}%）`,
)
