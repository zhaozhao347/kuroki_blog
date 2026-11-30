/**
 * 时间工具：unix 时间戳（秒/毫秒）与人类可读时间互转。
 */

const TZ_OK = /^[A-Za-z]+\/[A-Za-z_]+$/

function parseStamp(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (/^\d{13}$/.test(s)) return Number(s)
  if (/^\d{10}$/.test(s)) return Number(s) * 1000
  if (/^\d+$/.test(s)) return s.length <= 10 ? Number(s) * 1000 : Number(s)
  const ms = Date.parse(s)
  return Number.isNaN(ms) ? null : ms
}

function fmt(ms, tz) {
  const d = new Date(ms)
  const base = {
    iso: d.toISOString(),
    unixSec: Math.floor(ms / 1000),
    unixMs: ms,
    utc: d.toUTCString(),
  }
  if (!TIMEZONE_SAFE(tz)) return { ...base, local: null, error: 'bad-timezone' }
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false, weekday: 'short',
  }).formatToParts(d)
  const pick = (t) => parts.find((p) => p.type === t)?.value ?? ''
  return {
    ...base,
    local: `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}:${pick('second')}`,
    weekday: pick('weekday'),
    timezone: tz,
  }
}

function TIMEZONE_SAFE(tz) {
  return typeof tz === 'string' && TZ_OK.test(tz)
}

export function convert(raw, tz = 'Asia/Shanghai') {
  const ms = parseStamp(raw)
  if (ms == null) return { error: 'cannot-parse', hint: '支持 10/13 位时间戳，或 2026-11-30 12:00:00 / RFC3339' }
  const res = fmt(ms, tz)
  const now = Date.now()
  const diff = Math.round((ms - now) / 1000)
  res.fromNow = describe(diff)
  return res
}

function describe(sec) {
  const abs = Math.abs(sec)
  const future = sec > 0
  const units = [
    [31536000, '年'], [2592000, '个月'], [604800, '周'],
    [86400, '天'], [3600, '小时'], [60, '分钟'], [1, '秒'],
  ]
  for (const [size, name] of units) {
    if (abs >= size) {
      const n = Math.floor(abs / size)
      return future ? `${n}${name}后` : `${n}${name}前`
    }
  }
  return '刚刚'
}
