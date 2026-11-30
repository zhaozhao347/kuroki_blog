/**
 * 纯文本工具：中英混排、字数、slug。
 * 全部是纯函数（给定输入 -> 给定输出），不碰网络、不碰存储，方便缓存与复用。
 */

const CJK = '\\u2e80-\\u9fff\\uf900-\\ufaff\\u3400-\\u4dbf'
const CJK_RE = new RegExp(`[${CJK}]`)
const ASCII_ALNUM_RE = /[A-Za-z0-9]/

/**
 * 中英之间补空格（pangu 的核心规则，简化版）：
 * 1. CJK 与 ASCII 字母/数字相邻 → 插一个空格
 * 2. 合并连续空格（但保留换行）
 * 3. 不在标点前后硬插空格（标点本来就带视觉间距）
 */
export function spacing(input) {
  let out = String(input ?? '')
  // CJK 后面跟 ASCII
  out = out.replace(new RegExp(`([${CJK}])([A-Za-z0-9])`, 'g'), '$1 $2')
  // ASCII 后面跟 CJK
  out = out.replace(new RegExp(`([A-Za-z0-9])([${CJK}])`, 'g'), '$1 $2')
  // 连续空格压成一个（不碰换行）
  out = out.replace(/[ \t]{2,}/g, ' ')
  // 行首行尾空格
  out = out.replace(/[ \t]+$/gm, '').replace(/^[ \t]+/gm, '')
  return out
}

/**
 * 字数统计：
 * - chars：含空格的字符数
 * - charsNoSpace：不含空白
 * - words：英文按空白切词 + 每个 CJK 字符算 1 个词（中文写作习惯里的「字数」）
 * - lines：非空行数
 */
export function count(input) {
  const text = String(input ?? '')
  const chars = [...text].length
  const charsNoSpace = [...text.replace(/\s/g, '')].length
  const cjkChars = (text.match(new RegExp(`[${CJK}]`, 'g')) ?? []).length
  const latinWords = (text.replace(new RegExp(`[${CJK}]`, 'g'), ' ').match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? []).length
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '').length
  return {
    chars,
    charsNoSpace,
    cjk: cjkChars,
    words: latinWords,
    wordsMixed: cjkChars + latinWords,
    lines,
  }
}

/**
 * slug：
 * - 保留中文（现代 URL 支持 Unicode，比转拼音更可读）
 * - 英文转小写、空格与下划线统一成 -
 * - 去掉标点与符号（保留 -）
 */
export function slug(input, sep = '-') {
  const text = String(input ?? '').trim().toLowerCase()
    .replace(/['"“”‘’]/g, '')
    .replace(/[\s_]+/g, sep)
    .replace(/[^\p{Letter}\p{Number}]+/gu, sep)
    .replace(new RegExp(`\\${sep}{2,}`, 'g'), sep)
    .replace(new RegExp(`^\\${sep}|\\${sep}$`, 'g'), '')
  return text
}

export const hasCJK = (s) => CJK_RE.test(String(s ?? ''))
export const hasAscii = (s) => ASCII_ALNUM_RE.test(String(s ?? ''))
