<script setup lang="ts">
/**
 * CommentComposer —— 评论输入框（可复用）
 *
 * 只负责「输入 + 表情 + 字数 + 提交」，**不做任何 HTML 处理**：
 * 正文永远是纯文本 / Markdown，渲染时统一走 `MarkdownRenderer`
 * （`html: false` + DOMPurify），所以这里不需要也不应该自己转义或过滤。
 *
 * 依赖两个库，而不是手写轮子：
 *  - `autosize`：textarea 跟着内容长高（手写版本在删除文字/换行时容易算错 scrollHeight）
 *  - `emoji-picker-element`：完整的表情面板（分类、搜索、最近使用、肤色），
 *    是标准 Web Component，样式用 CSS 变量接进来（见文件末尾）
 *
 * ★ 组件是懒加载的（`/talk` 路由 chunk），所以这两个库不会进首屏预算。
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import autosize from 'autosize'
import 'emoji-picker-element'

/* ★ 表情数据必须**自己托管**：emoji-picker-element 默认从 jsDelivr 拉
 *   `emoji-picker-element-data`，国内网络经常拉不动（实测面板永远停在
 *   「Loading…」，控制台就是一句 Failed to fetch）。这里把官方中文数据集
 *   （emoji-picker-element-data/zh/emojibase/data.json，1932 个）放进
 *   `public/emoji-data.json`（366 KB raw / 66 KB gzip），打开面板时才请求。
 * ★ 路径带 BASE_URL，Pages 在子路径部署时也能取到。 */
const emojiDataUrl = `${import.meta.env.BASE_URL}emoji-data.json`

/** 面板界面文案（emoji-picker-element 的 i18n 结构） */
const EMOJI_I18N = {
  categoriesLabel: '分类',
  emojiUnsupportedMessage: '这个浏览器不支持彩色 emoji。',
  favoritesLabel: '常用',
  loadingMessage: '加载中…',
  networkErrorMessage: '表情加载失败。',
  regionLabel: '表情选择',
  searchDescription: '搜索出结果后，用上下键选择、回车确认。',
  searchLabel: '搜索',
  searchResultsLabel: '搜索结果',
  skinToneDescription: '展开后用上下键选择、回车确认。',
  skinToneLabel: '选择肤色（当前 {skinTone}）',
  skinTonesLabel: '肤色',
  skinTones: ['默认', '浅色', '中浅', '中等', '中深', '深色'],
  categories: {
    custom: '自定义',
    'smileys-emotion': '表情与情绪',
    'people-body': '人物与身体',
    'animals-nature': '动物与自然',
    'food-drink': '食物与饮料',
    'travel-places': '旅行与地点',
    activities: '活动',
    objects: '物品',
    symbols: '符号',
    flags: '旗帜',
  },
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    maxlength?: number
    disabled?: boolean
    posting?: boolean
    placeholder?: string
    submitLabel?: string
  }>(),
  {
    maxlength: 2000,
    disabled: false,
    posting: false,
    placeholder: '请给小站来点宝贵意见吧！',
    submitLabel: '发表',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'submit'): void
}>()

const draftEl = ref<HTMLTextAreaElement | null>(null)
const toolsEl = ref<HTMLElement | null>(null)
const emojiOpen = ref(false)

onMounted(() => {
  if (draftEl.value) autosize(draftEl.value)
  /* 点面板外面收起（捕获阶段：按钮自己的 click 在 root 内，不会被误收） */
  document.addEventListener('pointerdown', onDocPointerDown, true)
})
onBeforeUnmount(() => {
  if (draftEl.value) autosize.destroy(draftEl.value)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
})

function onDocPointerDown(event: PointerEvent) {
  if (!emojiOpen.value) return
  const root = toolsEl.value
  if (root && !root.contains(event.target as Node)) emojiOpen.value = false
}

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
}

/** emoji-picker-element 的事件详情里带 unicode（也兼容只给 emoji 对象的实现） */
function onEmojiClick(event: Event) {
  const detail = (event as CustomEvent<{ unicode?: string; emoji?: { unicode: string } }>).detail
  insertEmoji(detail?.unicode ?? detail?.emoji?.unicode ?? '')
  emojiOpen.value = false
}

function insertEmoji(emoji: string) {
  const el = draftEl.value
  if (!el || !emoji || props.disabled) return
  const start = el.selectionStart ?? props.modelValue.length
  const end = el.selectionEnd ?? start
  const next = (props.modelValue.slice(0, start) + emoji + props.modelValue.slice(end)).slice(
    0,
    props.maxlength,
  )
  emit('update:modelValue', next)
  nextTick(() => {
    el.focus()
    autosize.update(el)
    const pos = Math.min(start + emoji.length, next.length)
    el.setSelectionRange(pos, pos)
  })
}

function submit() {
  if (props.disabled || props.posting) return
  emit('submit')
}

defineExpose({ focus: () => draftEl.value?.focus() })
</script>

<template>
  <form class="composer" @submit.prevent="submit">
    <label class="sr-only" for="comment-draft">写评论</label>
    <textarea
      id="comment-draft"
      ref="draftEl"
      :value="modelValue"
      rows="2"
      :maxlength="maxlength"
      :placeholder="placeholder"
      :disabled="disabled || posting"
      @input="onInput"
    ></textarea>

    <div class="composer-foot">
      <div ref="toolsEl" class="composer-tools">
        <button
          class="btn u-small emoji-toggle"
          type="button"
          :disabled="disabled"
          :aria-expanded="emojiOpen"
          @click="emojiOpen = !emojiOpen"
        >
          表情
        </button>
        <span class="composer-hint u-small u-muted">支持 Markdown</span>

        <!-- 表情面板：向上弹出，点面板外由 /talk 页面统一处理（见下方 pointerdown） -->
        <div v-if="emojiOpen" class="emoji-pop">
          <emoji-picker
            class="emoji-picker"
            :data-source="emojiDataUrl"
            :i18n="EMOJI_I18N"
            :skin-tone-emoji="'👍'"
            @emoji-click="onEmojiClick"
          ></emoji-picker>
          <button class="emoji-close btn u-small" type="button" @click="emojiOpen = false">
            收起
          </button>
        </div>
      </div>

      <div class="composer-end">
        <span class="u-small u-muted" :class="{ 'is-near': modelValue.length > maxlength * 0.9 }">
          {{ modelValue.length }} / {{ maxlength }}
        </span>
        <button
          class="btn btn-strong u-small"
          type="submit"
          :disabled="disabled || posting || !modelValue.trim()"
        >
          {{ posting ? '发送中…' : submitLabel }}
        </button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.composer {
  /* 输入区铺满内容宽（2026-11-29 用户澄清：「不要那么宽」说的是上面那条
     头像/名字身份条，不是输入框 —— 这里恢复满宽）。 */
  border: 1px solid color-mix(in srgb, var(--text) 14%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--text) 5%, transparent);
  padding: 0.85rem;
}

.composer textarea {
  width: 100%;
  padding: 0.35rem 0.15rem;
  border: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  line-height: 1.6;
  resize: none;
  min-height: 3.2rem;
  max-height: 12rem;
  overflow-y: auto;
}

.composer textarea::placeholder {
  color: color-mix(in srgb, var(--text) 45%, transparent);
}

.composer textarea:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--text) 70%, transparent);
  outline-offset: 2px;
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
  flex-wrap: wrap;
}

.composer-tools,
.composer-end {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.9rem;
}

.composer-hint {
  opacity: 0.75;
}

.is-near {
  opacity: 1;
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

/* 表情面板：从「表情」按钮向上弹，避免把下面的评论列表顶走 */
.emoji-pop {
  position: absolute;
  left: 0;
  bottom: calc(100% + 0.6rem);
  z-index: 40;
  width: min(20rem, 82vw);
  border: 1px solid color-mix(in srgb, var(--text) 16%, transparent);
  border-radius: 12px;
  background: var(--bg);
  box-shadow: 0 18px 44px -20px rgba(2, 12, 48, 0.8);
  overflow: hidden;
}

.emoji-picker {
  width: 100%;
  height: 19rem;

  /* emoji-picker-element 的皮肤变量（官方文档的 dark 主题手动覆盖） */
  --background: var(--bg);
  --border-color: color-mix(in srgb, var(--text) 14%, transparent);
  --button-hover-background: color-mix(in srgb, var(--text) 12%, transparent);
  --button-active-background: color-mix(in srgb, var(--text) 18%, transparent);
  --input-border-color: color-mix(in srgb, var(--text) 18%, transparent);
  --input-font-color: var(--text);
  --input-placeholder-color: color-mix(in srgb, var(--text) 50%, transparent);
  --outline-color: color-mix(in srgb, var(--text) 60%, transparent);
  --category-font-color: color-mix(in srgb, var(--text) 80%, transparent);
  --indicator-color: var(--text);
  --skintone-border-radius: 6px;
}

.emoji-close {
  display: block;
  width: 100%;
  padding: 0.35rem;
  border-top: 1px solid color-mix(in srgb, var(--text) 12%, transparent);
  border-radius: 0;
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
</style>
