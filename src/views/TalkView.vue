<script setup lang="ts">
/**
 * 评论 —— 独立页面 /talk
 *
 * ── 数据从哪来 ──
 *   全部走 `/api/*`（dev 是同源中间件转给本地 Worker，线上是 `api.kuroki.top`）。
 *   账号态与请求细节见 `@/composables/talk`，这里只管排版和交互。
 *
 * ── 为什么只有「用 GitHub 登录」一个入口 ──
 *   评论存在 GitHub Issues 里，发评论要**以访客本人的身份**调 GitHub API，
 *   所以登录只能走 GitHub OAuth。本站不存密码、不发邮件、不建用户表，
 *   拿到的也只是公开资料（登录名 / 昵称 / 头像）。
 *
 * ── 为什么评论正文用 MarkdownRenderer ──
 *   它是站内唯一「markdown → 安全 HTML」的通道（html:false + DOMPurify）。
 *   评论是用户输入，**绝不能**自己拼 HTML 或直接 v-html。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CommentComposer from '@/components/CommentComposer.vue'
import MarkdownRenderer from '@/components/MarkdownRenderer.vue'
import NextButton from '@/components/NextButton.vue'
import { useTalk, TalkError, type TalkComment } from '@/composables/talk'

const {
  user,
  isLoggedIn,
  status,
  ensureChecked,
  completeLogin,
  fetchStatus,
  loginWithGitHub,
  fetchComments,
  createComment,
  deleteComment,
} = useTalk()

const comments = ref<TalkComment[]>([])
const total = ref(0)
const nextCursor = ref<string | null>(null)
const loading = ref(true)
const loadingMore = ref(false)
const listError = ref('')
const error = ref('')
const notice = ref('')
const draft = ref('')
const posting = ref(false)
const pendingDelete = ref(0)
const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

/**
 * 服务端错误 → 页面文案。
 * 503 = Worker 没配 GitHub OAuth 凭据；404 = Worker 还是旧版本（没有 /auth、/talk）；
 * 0 = 网络断了（DNS / 跨域被拦）。这三种都不是「评论加载失败」那么含糊，
 * 但也不该把术语甩给访客 —— 统一说「还没就绪」。
 */
function friendlyError(e: unknown, fallback: string) {
  if (e instanceof TalkError && (e.status === 503 || e.status === 404 || e.status === 0)) {
    return '评论服务还没就绪，稍后再来。'
  }
  return e instanceof Error ? e.message : fallback
}

const notConfigured = computed(() => Boolean(status.value && !status.value.configured && !status.value.mock))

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
  if (!nextCursor.value || loadingMore.value || loading.value) return
  loadingMore.value = true
  listError.value = ''
  try {
    const page = await fetchComments(nextCursor.value)
    comments.value = [...comments.value, ...page.items]
    total.value = page.total
    nextCursor.value = page.nextCursor
  } catch (e) {
    listError.value = friendlyError(e, '加载更多失败')
  } finally {
    loadingMore.value = false
  }
}

/* 滚动到列表底部就自动翻页：评论可能很多，别让人一直点「加载更多」 */
function stopObserving() {
  observer?.disconnect()
  observer = null
}

function startObserving() {
  stopObserving()
  if (!sentinel.value) return
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore()
    },
    { rootMargin: '600px 0px' },
  )
  observer.observe(sentinel.value)
}

watch(
  () => sentinel.value,
  (el) => {
    if (el) {
      void nextTick(startObserving)
    } else {
      stopObserving()
    }
  },
)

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
  return Boolean(user.value && (user.value.admin || comment.mine))
}

async function removeComment(comment: TalkComment) {
  if (pendingDelete.value !== comment.id) {
    pendingDelete.value = comment.id
    return
  }
  pendingDelete.value = 0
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

/** 没有头像时取 login 首字母（GitHub 头像挂了 / mock 账号都会走到这里） */
function initial(login: string | undefined): string {
  return (login || '?').slice(0, 1)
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
  const justLoggedIn = await completeLogin()
  if (justLoggedIn) {
    notice.value = '已用 GitHub 登录'
    /* 登录提示只是「刚才发生了什么」的确认，不该一直占着一行 */
    window.setTimeout(() => {
      if (notice.value === '已用 GitHub 登录') notice.value = ''
    }, 6000)
  }
  await ensureChecked()
  try {
    await fetchStatus()
  } catch {
    /* 状态接口挂了不影响看评论：登录按钮照样在，点了会看到具体错误 */
  }
  /* 没配置就**别去请求列表**：那一下必然 503，只会在页面上多一条
     「还没就绪」的红字，和登录卡里那句提示重复。 */
  if (notConfigured.value) {
    loading.value = false
    return
  }
  await loadFirst()
})

onBeforeUnmount(stopObserving)
</script>

<template>
  <div class="u-container talk">
    <header class="page-head">
      <span v-if="total" class="u-h4 u-muted" aria-live="polite">共 {{ total }} 条</span>
      <h1 class="u-h1-cn" v-reveal>评论</h1>
    </header>

    <!-- 提示条：错误红、成功中性（不用绿色 —— 全站只有两色） -->
    <p v-if="error" class="talk-note is-error" role="alert">{{ error }}</p>
    <p v-else-if="notice" class="talk-note" role="status">{{ notice }}</p>

    <!-- ───────── 未登录：GitHub 登录卡 ───────── -->
    <section v-if="!isLoggedIn" class="auth-card" aria-labelledby="auth-title">
      <div class="auth-head">
        <h2 id="auth-title" class="u-h3">用 GitHub 登录</h2>
      </div>

      <p class="auth-lead">
        评论存在 GitHub Issues 里，所以要借用你的 GitHub 账号发言。授权后本站只拿到公开资料
        （登录名、昵称、头像），不接触密码，也不会动你的仓库。
      </p>

      <p v-if="notConfigured" class="talk-note is-error" role="alert">
        评论服务还没配置好（缺 GitHub OAuth 凭据）。
      </p>

      <div class="auth-actions">
        <button
          class="btn btn-strong u-h4"
          type="button"
          :disabled="notConfigured"
          @click="loginWithGitHub"
        >
          用 GitHub 登录
        </button>
      </div>

      <p v-if="status?.mock" class="auth-note u-small u-muted">
        本地开发模式：点击会直接以 <code>dev-human</code> 登录，不会跳转 GitHub。
      </p>
      <p v-else-if="status?.repo" class="auth-note u-small u-muted">
        评论存放在
        <a :href="`https://github.com/${status.repo}/issues/${status.issue}`" target="_blank" rel="noopener noreferrer">
          {{ status.repo }} #{{ status.issue }}
        </a>
        ，也可以在 GitHub 上直接看。
      </p>
    </section>

    <!-- ───────── 已登录：只留头像 + 名字（退出/主页链接挪到导航右上角的账号面板） ───────── -->
    <section v-else class="who" aria-label="当前账号">
      <img v-if="user?.avatar" class="who-avatar" :src="user.avatar" :alt="user.login" width="36" height="36" />
      <span v-else class="who-avatar who-initial" aria-hidden="true">{{ initial(user?.login) }}</span>
      <span class="who-name u-h4">{{ user?.name || user?.login }}</span>
      <span class="who-login u-small u-muted">@{{ user?.login }}</span>
    </section>

    <!-- ───────── 评论框 ───────── -->
    <CommentComposer
      v-model="draft"
      class="talk-composer"
      :maxlength="2000"
      :posting="posting"
      :disabled="!isLoggedIn"
      :placeholder="isLoggedIn ? '请给小站来点宝贵意见吧！' : '登录后就能在这里发言'"
      :submit-label="isLoggedIn ? '发表' : '发表'"
      @submit="submitComment"
    />

    <!-- ───────── 列表 ───────── -->
    <p v-if="listError" class="talk-note is-error" role="alert">{{ listError }}</p>

    <ul v-if="comments.length" class="talk-list">
      <li v-for="comment in comments" :key="comment.id" class="talk-item">
        <div class="item-head">
          <img
            v-if="comment.avatar"
            class="item-avatar"
            :src="comment.avatar"
            :alt="comment.login"
            width="40"
            height="40"
            loading="lazy"
            decoding="async"
          />
          <span v-else class="item-avatar item-initial" aria-hidden="true">{{ initial(comment.login) }}</span>
          <a
            class="item-name"
            :href="comment.url"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ comment.name || comment.login }}
          </a>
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
        {{ notConfigured ? '评论服务配置好之后，这里会出现大家的留言。' : '还没有人说话。第一条留给你。' }}
      </span>
    </p>

    <!-- 滚动到这里自动翻页；没有下一页时整块消失 -->
    <div v-if="nextCursor" ref="sentinel" class="talk-more" aria-hidden="true">
      <span class="u-small u-muted">{{ loadingMore ? '加载更多…' : '继续向下滚动' }}</span>
    </div>
    <p v-else-if="comments.length > 2" class="talk-end u-small u-muted">到底了。</p>

    <div class="u-section-space"></div>

    <!-- 下一屏：与首页 hero 同款排版（见 components/NextButton.vue） -->
    <div class="page-next">
      <NextButton />
    </div>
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

/* 登录卡 */
.auth-card {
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
  margin-bottom: 0.85rem;
}

.auth-lead {
  margin: 0 0 1.15rem;
  font-size: 0.97rem;
  line-height: 1.75;
  color: var(--muted);
}

.auth-actions {
  display: flex;
  align-items: center;
  gap: 1.1rem;
  flex-wrap: wrap;
}

.auth-note {
  margin: 1rem 0 0;
  line-height: 1.6;
}

.auth-note code {
  color: var(--text);
}

.btn-strong {
  opacity: 1;
  border: 1px solid color-mix(in srgb, var(--text) 55%, transparent);
  border-radius: 999px;
  padding: 0.45rem 1.15rem;
}

.btn-strong:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 身份条 */
.who {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 0.75rem 1.25rem;
  /* ★ 宽度跟内容走（2026-11-29 用户澄清）：这条只装头像 + 名字，
     不该拉成横贯整行的一根长条。 */
  width: fit-content;
  max-width: 100%;
  padding: 0.8rem 1.1rem;
  border: 1px solid var(--talk-edge);
  border-radius: 14px;
  background: var(--talk-card);
}

.who-main {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  min-width: 0;
}

.who-avatar {
  border-radius: 50%;
  flex: none;
}

/* 没有头像时（mock 账号 / 头像挂了）用 login 首字母兜住，别让整行塌掉 */
.who-initial,
.item-initial {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--text) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--text) 24%, transparent);
  color: var(--text);
  font-family: var(--font-mono);
  text-transform: uppercase;
}

.who-initial {
  width: 36px;
  height: 36px;
  font-size: 0.95rem;
}

.who-name {
  white-space: nowrap;
  text-decoration: none;
}

.who-name:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.who-login {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.who-actions {
  display: flex;
  gap: 0.9rem;
}

/* 评论框 */
.talk-composer {
  margin-top: 1.25rem;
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
  align-items: center;
  gap: 0.6rem;
  margin-bottom: 0.45rem;
}

.item-avatar {
  border-radius: 50%;
  align-self: center;
  flex: none;
  border: 1px solid color-mix(in srgb, var(--text) 20%, transparent);
}

.item-initial {
  width: 40px;
  height: 40px;
  font-size: 1rem;
}

.item-name {
  font-size: 1.02rem;
  text-decoration: none;
}

.item-name:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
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
  padding: 0.5rem 0;
}

.talk-end {
  margin: 1.6rem 0 0;
  text-align: center;
}

@media (max-width: 520px) {
  .auth-card {
    border-radius: 12px;
  }

  .who {
    align-items: flex-start;
  }
}
</style>
