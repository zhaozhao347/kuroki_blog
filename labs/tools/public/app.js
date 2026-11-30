const $ = (sel) => document.querySelector(sel)

const err = $('#err')

function showError(msg) {
  err.textContent = msg
  err.hidden = !msg
}

async function call(path, params) {
  const url = new URL(path, location.origin)
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v)
  const res = await fetch(url)
  const data = await res.json()
  if (!res.ok) throw new Error(data.message || `请求失败（${res.status}）`)
  return data
}

const runs = {
  async spacing() {
    const text = $('#in-spacing').value
    if (!text.trim()) return showError('先粘点文字。')
    const d = await call('/api/text/spacing', { text })
    $('#out-spacing').textContent = d.output
    showError('')
  },
  async count() {
    const text = $('#in-count').value
    if (!text.trim()) return showError('先粘点文字。')
    const d = await call('/api/text/count', { text })
    const rows = [
      ['字符数（含空格）', d.chars],
      ['字符数（不含空白）', d.charsNoSpace],
      ['汉字', d.cjk],
      ['英文单词', d.words],
      ['中英混合「字数」', d.wordsMixed],
      ['非空行', d.lines],
    ]
    $('#out-count').innerHTML = rows
      .map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v.toLocaleString('zh-CN')}</b></div>`)
      .join('')
    showError('')
  },
  async slug() {
    const text = $('#in-slug').value
    if (!text.trim()) return showError('先写个标题。')
    const d = await call('/api/text/slug', { text })
    $('#out-slug').textContent = d.slug
    showError('')
  },
  async time() {
    const ts = $('#in-time').value
    if (!ts.trim()) return showError('给个时间戳或日期。')
    const d = await call('/api/time', { ts })
    const rows = [
      ['本地时间', d.local],
      ['星期', d.weekday],
      ['相对现在', d.fromNow],
      ['ISO 8601', d.iso],
      ['Unix（秒）', d.unixSec],
      ['Unix（毫秒）', d.unixMs],
    ]
    $('#out-time').innerHTML = rows
      .map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`)
      .join('')
    showError('')
  },
  async encode() {
    const op = $('#in-encode-op').value
    const text = $('#in-encode').value
    if (!text.trim() && op !== 'base64d') return showError('先输入点东西。')
    const d = await call('/api/encode', { op, text })
    $('#out-encode').textContent = d.output
    showError('')
  },
}

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-on', t === tab))
    for (const p of document.querySelectorAll('.panel')) p.hidden = p.dataset.panel !== tab.dataset.tool
  })
}

for (const btn of document.querySelectorAll('[data-run]')) {
  btn.addEventListener('click', async () => {
    btn.disabled = true
    try { await runs[btn.dataset.run]() } catch (e) { showError(e.message) } finally { btn.disabled = false }
  })
}

for (const btn of document.querySelectorAll('[data-copy]')) {
  btn.addEventListener('click', async () => {
    const text = document.getElementById(btn.dataset.copy).textContent
    if (!text) return showError('还没有结果。')
    await navigator.clipboard.writeText(text)
    btn.textContent = '已复制'
    setTimeout(() => (btn.textContent = '复制结果'), 1200)
  })
}

document.querySelector('[data-now]')?.addEventListener('click', () => {
  $('#in-time').value = String(Date.now())
})
