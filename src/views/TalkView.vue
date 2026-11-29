<script setup lang="ts">
/**
 * 评论 —— 独立页面 /talk
 *
 * ── 数据从哪来 ──
 *   全部走同源 `/api/*`（dev 是 `plugins/vite-plugin-api-proxy.ts` 转给本地 Worker，
 *   线上是 `kuroki.top/api/*` 的 Worker route）。账号态与请求细节见
 *   `@/composables/talk`，这里只管排版和交互。
 *
 * ── 三个模式共用一个表单 ──
 *   login / register / reset 的字段几乎一样（邮箱、密码、验证码），拆成三个
 *   组件只会三份重复的样式与校验。用一个 `mode` 切换，字段用 v-if 控制。
 *
 * ── 为什么评论正文用 MarkdownRenderer ──
 *   它是站内唯一「markdown → 安全 HTML」的通道（html:false + DOMPurify）。
 *   评论是用户输入，**绝不能**自己拼 HTML 或直接 v-html。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import MarkdownRenderer from '@/components/MarkdownRenderer.vue'
import { useTalk, TalkError, type TalkComment } from '@/composables/talk'

const {
  user,
  busy,
  isLoggedIn,
  ensureChecked,
  requestCode,
  login,
  register,
  logout,
  changePassword,
  resetPassword,
  fetchComments,
  createComment,
  deleteComment,
} = useTalk()

type Mode = 'login' | 'register' | 'reset'
const mode = ref<Mode>('login')

const form = ref({ email: '', password: '', name: '', code: '' })
const error = ref('')
const notice = ref('')
const devCode = ref('')
const cooldown = ref(0)
const sending = ref(false)
let cooldownTimer: ReturnType<typeof setInterval> | null = null

const comments = ref<TalkComment[]>([])
const total = ref(0)
const nextCursor = ref<string | null>(null)
const loading = ref(true)
const listError = ref('')
const draft = ref('')
const posting = ref(false)
const pendingDelete = ref('')

/**
 * 服务端错误 → 页面文案。
 * 503 = Worker 没绑定 COMMENTS KV；404 = Worker 还是旧版本（没有 /auth、/talk）；
 * 0 = 网络断了（DNS / 跨域被拦）。这三种都不是「评论加载失败」那么含糊，
 * 但也不该把 wrangler 的术语甩给访客 —— 统一说「还没就绪」。
 */
function friendlyError(e: unknown, fallback: string) {
  if (e instanceof TalkError && (e.status === 503 || e.status === 404 || e.status === 0)) {
    return '评论服务还没就绪，稍后再来。'
  }
  return e instanceof Error ? e.message : fallback
}

const title = computed(() => {
  if (mode.value === 'register') return '注册一个账号'
  if (mode.value === 'reset') return '重置密码'
  return '登录'
})
const submitLabel = computed(() => {
  if (busy.value) return '处理中…'
  if (mode.value === 'register') return '注册并登录'
  if (mode.value === 'reset') return '重置密码'
  return '登录'
})

function switchMode(next: Mode) {
  mode.value = next
  error.value = ''
  notice.value = ''
  devCode.value = ''
  form.value.code = ''
}

function validEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)
}

function stopCooldown() {
  if (cooldownTimer) {
    clearInterval(cooldownTimer)
    cooldownTimer = null
  }
}

function startCooldown(seconds = 60) {
  stopCooldown()
  cooldown.value = seconds
  cooldownTimer = setInterval(() => {
    cooldown.value -= 1
    if (cooldown.value <= 0) {
      cooldown.value = 0
      stopCooldown()
    }
  }, 1000)
}

async function sendCode() {
  error.value = ''
  if (!validEmail(form.value.email)) {
    error.value = '请先填一个有效的邮箱'
    return
  }
  sending.value = true
  try {
    const purpose = mode.value === 'register' ? 'register' : 'reset'
    const data = await requestCode(form.value.email.trim(), purpose)
    devCode.value = data.devCode ?? ''
    notice.value = '验证码已发出，10 分钟内有效'
    startCooldown(60)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '验证码发送失败'
  } finally {
    sending.value = false
  }
}

async function submitAuth() {
  error.value = ''
  notice.value = ''
  const email = form.value.email.trim()
  if (!validEmail(email)) {
    error.value = '请填一个有效的邮箱'
    return
  }
  if (form.value.password.length < 8) {
    error.value = '密码至少 8 位'
    return
  }
  try {
    if (mode.value === 'login') {
      await login(email, form.value.password)
      form.value.password = ''
      await loadFirst()
      return
    }
    if (!/^\d{6}$/.test(form.value.code)) {
      error.value = '验证码是 6 位数字'
      return
    }
    if (mode.value === 'register') {
      await register({
        email,
        password: form.value.password,
        code: form.value.code,
        name: form.value.name.trim() || undefined,
      })
      form.value.password = ''
      await loadFirst()
      return
    }
    await resetPassword(email, form.value.code, form.value.password)
    form.value.password = ''
    form.value.code = ''
    switchMode('login')
    notice.value = '密码已重置，用新密码登录吧'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作失败'
  }
}

/* ───────────── 改密码 ───────────── */
const pwdOpen = ref(false)
const pwd = ref({ current: '', next: '' })

async function submitPassword() {
  error.value = ''
  notice.value = ''
  if (pwd.value.next.length < 8) {
    error.value = '新密码至少 8 位'
    return
  }
  try {
    await changePassword(pwd.value.current, pwd.value.next)
    pwd.value = { current: '', next: '' }
    pwdOpen.value = false
    notice.value = '密码已更新'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '改密码失败'
  }
}

async function doLogout() {
  await logout()
  pwdOpen.value = false
  notice.value = '已退出登录'
}

/* ───────────── 评论列表 ───────────── */
async function loadFirst() {
  loading.value = true
  listError.value = ''
  try {
    const page = await fetchComments(null)
    comments.value = page.items
    total.value = page.total
    nextCursor.value = page.nextCursor
  } catch (e) {
    listError.value = friendlyError(e, '评论加载失败')
  } finally {
    loading.value = false
  }
}

async function loadMore() {
  if (!nextCursor.value || loading.value) return
  loading.value = true
  try {
    const page = await fetchComments(nextCursor.value)
    comments.value = [...comments.value, ...page.items]
    total.value = page.total
    nextCursor.value = page.nextCursor
  } catch (e) {
    listError.value = friendlyError(e, '加载更多失败')
  } finally {
    loading.value = false
  }
}

async function submitComment() {
  const body = draft.value.trim()
  if (!body || posting.value) return
  error.value = ''
  posting.value = true
  try {
    const created = await createComment(body)
    comments.value = [created, ...comments.value]
    total.value += 1
    draft.value = ''
  } catch (e) {
    error.value = e instanceof Error ? e.message : '评论没发出去'
  } finally {
    posting.value = false
  }
}

function canDelete(comment: TalkComment) {
  return Boolean(user.value && (user.value.admin || user.value.id === comment.uid))
}

async function removeComment(comment: TalkComment) {
  if (pendingDelete.value !== comment.id) {
    pendingDelete.value = comment.id
    return
  }
  pendingDelete.value = ''
  try {
    await deleteComment(comment.id)
    comments.value = comments.value.filter((item) => item.id !== comment.id)
    total.value = Math.max(0, total.value - 1)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '删除失败'
  }
}

/* ───────────── 时间 ───────────── */
function pad(n: number) {
  return String(n).padStart(2, '0')
}

function formatTime(iso: string) {
  const time = new Date(iso).getTime()
  if (Number.isNaN(time)) return ''
  const diff = Date.now() - time
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  const d = new Date(time)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

onMounted(async () => {
  await ensureChecked()
  await loadFirst()
})

onBeforeUnmount(stopCooldown)
</script>

<template>
  <div class="u-container talk">
    <header class="page-head">
      <span v-if="total" class="u-h4 u-muted">共 {{ total }} 条</span>
      <h1 class="u-h1-cn" v-reveal>评论</h1>
      <p class="page-lead u-main u-muted">
        想到什么就写下来。登录后才能发言，说出去的话对所有人可见。
      </p>
    </header>

    <!-- 提示条：错误红、成功中性（不用绿色 —— 全站只有两色） -->
    <p v-if="error" class="talk-note is-error" role="alert">{{ error }}</p>
    <p v-else-if="notice" class="talk-note" role="status">{{ notice }}</p>

    <!-- ───────── 未登录：账号卡 ───────── -->
    <section v-if="!isLoggedIn" class="auth-card" aria-labelledby="auth-title">
      <div class="auth-head">
        <h2 id="auth-title" class="u-h3">{{ title }}</h2>
        <div class="auth-tabs">
          <button
            type="button"
            class="btn u-small"
            :class="{ 'is-on': mode === 'login' }"
            @click="switchMode('login')"
          >
            登录
          </button>
          <button
            type="button"
            class="btn u-small"
            :class="{ 'is-on': mode === 'register' }"
            @click="switchMode('register')"
          >
            注册
          </button>
        </div>
      </div>

      <form class="auth-form" @submit.prevent="submitAuth">
        <label class="field">
          <span class="field-label u-small">邮箱</span>
          <input
            v-model="form.email"
            type="email"
            required
            autocomplete="email"
            placeholder="you@example.com"
            maxlength="254"
          />
        </label>

        <label v-if="mode === 'register'" class="field">
          <span class="field-label u-small">昵称<span class="u-muted">（可选，默认用邮箱前缀）</span></span>
          <input v-model="form.name" type="text" maxlength="24" autocomplete="nickname" placeholder="怎么称呼你" />
        </label>

        <label class="field">
          <span class="field-label u-small">{{ mode === 'reset' ? '新密码' : '密码' }}</span>
          <input
            v-model="form.password"
            type="password"
            required
            minlength="8"
            :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
            placeholder="至少 8 位"
          />
        </label>

        <div v-if="mode !== 'login'" class="field">
          <label class="field-label u-small" for="talk-code">邮箱验证码</label>
          <div class="code-row">
            <input
              id="talk-code"
              v-model="form.code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="6"
              placeholder="6 位数字"
            />
            <button
              type="button"
              class="btn u-small code-btn"
              :disabled="cooldown > 0 || sending"
              @click="sendCode"
            >
              {{ cooldown > 0 ? `${cooldown}s 后重发` : sending ? '发送中…' : '获取验证码' }}
            </button>
          </div>
        </div>

        <p v-if="devCode" class="dev-code">
          开发环境验证码：<code>{{ devCode }}</code>
          <span class="u-muted">（本机没接邮件服务，验证码直接回显）</span>
        </p>

        <div class="auth-actions">
          <button class="btn btn-strong u-h4" type="submit" :disabled="busy">{{ submitLabel }}</button>
          <button
            v-if="mode === 'login'"
            type="button"
            class="btn u-small"
            @click="switchMode('reset')"
          >
            忘记密码
          </button>
          <button
            v-else-if="mode === 'reset'"
            type="button"
            class="btn u-small"
            @click="switchMode('login')"
          >
            返回登录
          </button>
        </div>
      </form>
    </section>

    <!-- ───────── 已登录：身份条 ───────── -->
    <section v-else class="who" aria-label="当前账号">
      <div class="who-main">
        <span class="who-name u-h4">{{ user?.name }}</span>
        <span class="who-mail u-small u-muted">{{ user?.email }}</span>
      </div>
      <div class="who-actions">
        <button class="btn u-small" type="button" @click="pwdOpen = !pwdOpen">
          {{ pwdOpen ? '收起' : '改密码' }}
        </button>
        <button class="btn u-small" type="button" @click="doLogout">退出</button>
      </div>

      <form v-if="pwdOpen" class="pwd-form" @submit.prevent="submitPassword">
        <label class="field">
          <span class="field-label u-small">当前密码</span>
          <input v-model="pwd.current" type="password" required autocomplete="current-password" />
        </label>
        <label class="field">
          <span class="field-label u-small">新密码</span>
          <input v-model="pwd.next" type="password" required minlength="8" autocomplete="new-password" />
        </label>
        <button class="btn u-small" type="submit" :disabled="busy">保存</button>
      </form>
    </section>

    <!-- ───────── 评论框 ───────── -->
    <form class="composer" @submit.prevent="submitComment">
      <label class="sr-only" for="talk-draft">写评论</label>
      <textarea
        id="talk-draft"
        v-model="draft"
        rows="3"
        maxlength="2000"
        :placeholder="isLoggedIn ? '写点什么…支持 Markdown' : '登录后就能在这里发言'"
        :disabled="!isLoggedIn || posting"
      ></textarea>
      <div class="composer-foot">
        <span class="u-small u-muted">{{ draft.length }} / 2000</span>
        <button
          class="btn btn-strong u-small"
          type="submit"
          :disabled="!isLoggedIn || !draft.trim() || posting"
        >
          {{ posting ? '发送中…' : '发表' }}
        </button>
      </div>
    </form>

    <!-- ───────── 列表 ───────── -->
    <p v-if="listError" class="talk-note is-error" role="alert">{{ listError }}</p>

    <ul v-if="comments.length" class="talk-list">
      <li v-for="comment in comments" :key="comment.id" class="talk-item">
        <div class="item-head">
          <span class="item-name">{{ comment.name }}</span>
          <time class="item-time u-small u-muted" :datetime="comment.createdAt">
            {{ formatTime(comment.createdAt) }}
          </time>
          <button
            v-if="canDelete(comment)"
            class="btn u-small item-del"
            type="button"
            @click="removeComment(comment)"
          >
            {{ pendingDelete === comment.id ? '确认删除？' : '删除' }}
          </button>
        </div>
        <div class="item-body">
          <MarkdownRenderer :source="comment.body" />
        </div>
      </li>
    </ul>

    <p v-else-if="loading" class="talk-loading u-small u-muted">正在加载评论…</p>
    <p v-else class="empty">
      <span class="empty-frame">
        <span class="empty-corner empty-corner-tr" aria-hidden="true"></span>
        <span class="empty-corner empty-corner-bl" aria-hidden="true"></span>
        还没有人说话。第一条留给你。
      </span>
    </p>

    <div v-if="nextCursor" class="talk-more">
      <button class="btn u-small" type="button" :disabled="loading" @click="loadMore">
        {{ loading ? '加载中…' : '加载更多' }}
      </button>
    </div>

    <div class="u-section-space"></div>
  </div>
</template>

<style scoped>
.talk {
  --talk-card: color-mix(in srgb, var(--text) 5%, transparent);
  --talk-edge: color-mix(in srgb, var(--text) 14%, transparent);
}

.page-head {
  padding-top: var(--page-top);
  padding-bottom: var(--space-6);
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.page-lead {
  max-width: 26em;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

/* 提示条 */
.talk-note {
  margin: 0 0 1.25rem;
  padding: 0.7rem 1rem;
  border: 1px solid var(--talk-edge);
  border-radius: 10px;
  font-size: 0.95rem;
  background: var(--talk-card);
}

.talk-note.is-error {
  border-color: color-mix(in srgb, var(--text) 34%, transparent);
}

/* 账号卡 */
.auth-card {
  position: relative;
  border: 1px solid var(--talk-edge);
  border-radius: 16px;
  background: var(--talk-card);
  padding: clamp(1.1rem, 3vw, 1.75rem);
  max-width: 34rem;
}

.auth-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 1.1rem;
}

.auth-tabs {
  display: flex;
  gap: 0.9rem;
}

.auth-tabs .btn.is-on {
  opacity: 1;
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 4px;
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 0.95rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.field-label {
  color: var(--muted);
}

.field input,
.composer textarea,
.pwd-form input {
  width: 100%;
  padding: 0.6rem 0.75rem;
  border: 1px solid var(--talk-edge);
  border-radius: 9px;
  background: color-mix(in srgb, var(--brand) 22%, transparent);
  color: var(--text);
  font: inherit;
  line-height: 1.5;
}

.field input::placeholder,
.composer textarea::placeholder {
  color: color-mix(in srgb, var(--text) 45%, transparent);
}

.field input:focus-visible,
.composer textarea:focus-visible,
.pwd-form input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--text) 70%, transparent);
  outline-offset: 2px;
}

.code-row {
  display: flex;
  gap: 0.6rem;
}

.code-row input {
  flex: 1;
  min-width: 0;
  letter-spacing: 0.18em;
}

.code-btn {
  flex: none;
  white-space: nowrap;
}

.dev-code {
  margin: 0;
  font-size: 0.9rem;
  color: var(--muted);
}

.dev-code code {
  color: var(--text);
  letter-spacing: 0.12em;
}

.auth-actions {
  display: flex;
  align-items: center;
  gap: 1.1rem;
  flex-wrap: wrap;
  margin-top: 0.2rem;
}

.btn-strong {
  opacity: 1;
  border: 1px solid color-mix(in srgb, var(--text) 55%, transparent);
  border-radius: 999px;
  padding: 0.45rem 1.15rem;
}

/* 已登录身份条 */
.who {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem 1.25rem;
  padding: 0.85rem 1.1rem;
  border: 1px solid var(--talk-edge);
  border-radius: 14px;
  background: var(--talk-card);
}

.who-main {
  display: flex;
  align-items: baseline;
  gap: 0.7rem;
  min-width: 0;
}

.who-name {
  white-space: nowrap;
}

.who-mail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.who-actions {
  display: flex;
  gap: 0.9rem;
}

.pwd-form {
  flex-basis: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.8rem;
  padding-top: 0.9rem;
  border-top: 1px solid var(--talk-edge);
}

.pwd-form .field {
  flex: 1 1 12rem;
}

/* 评论框 */
.composer {
  margin-top: 1.25rem;
  border: 1px solid var(--talk-edge);
  border-radius: 14px;
  background: var(--talk-card);
  padding: 0.85rem;
}

.composer textarea {
  border: 0;
  background: transparent;
  resize: vertical;
  min-height: 4.5rem;
}

.composer textarea:disabled {
  cursor: not-allowed;
  opacity: 0.7;
}

.composer-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  margin-top: 0.5rem;
}

/* 列表 */
.talk-list {
  list-style: none;
  margin: 1.6rem 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.talk-item {
  padding: 1.15rem 0;
  border-top: 1px solid var(--talk-edge);
}

.item-head {
  display: flex;
  align-items: baseline;
  gap: 0.7rem;
  margin-bottom: 0.45rem;
}

.item-name {
  font-size: 1.02rem;
}

.item-time {
  flex: 1;
}

.item-del {
  opacity: 0.6;
}

.item-del:hover {
  opacity: 1;
}

.item-body {
  font-size: 0.98rem;
  line-height: 1.75;
  overflow-wrap: anywhere;
}

/* 评论里的 markdown 段落别把行距撑爆 */
.item-body :deep(.md-body > :first-child) {
  margin-top: 0;
}

.item-body :deep(.md-body > :last-child) {
  margin-bottom: 0;
}

.talk-loading {
  margin-top: 1.6rem;
}

.talk-more {
  display: flex;
  justify-content: center;
  margin-top: 1.4rem;
}

@media (max-width: 520px) {
  .auth-card {
    border-radius: 12px;
  }

  .who {
    align-items: flex-start;
  }

  .code-row {
    flex-direction: column;
  }

  .code-btn {
    align-self: flex-start;
  }
}
</style>
