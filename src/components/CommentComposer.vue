<script setup lang="ts">
/**
 * CommentComposer —— 评论输入框（可复用）
 *
 * 只负责「输入 + 表情 + 字数 + 提交」，**不做任何 HTML 处理**：
 * 正文永远是纯文本 / Markdown，渲染时统一走 `MarkdownRenderer`
 * （`html: false` + DOMPurify），所以这里不需要也不应该自己转义或过滤。
 *
 * 字数上限由父组件传（服务端也有一份同样的上限），超长文本靠 textarea
 * 自身的 maxlength + 自动增高来兜住，不会把页面撑坏。
 */
import { nextTick, ref, watch } from 'vue'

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
    placeholder: '写点什么…支持 Markdown',
    submitLabel: '发表',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'submit'): void
}>()

/** 常用表情 —— 不引第三方库，几十个够用，也不会把首屏体积顶上去 */
const EMOJIS = [
  '😀', '😄', '😁', '😆', '😅', '😂', '🙂', '😉',
  '😊', '😍', '😘', '😜', '🤔', '🤨', '😐', '😴',
  '😪', '😮', '😲', '😢', '😭', '😤', '😡', '🥺',
  '😱', '🤯', '🥳', '😎', '🤓', '🫠', '🤝', '👍',
  '👎', '👏', '🙏', '💪', '👀', '🔥', '✨', '🎉',
  '❤️', '💔', '💯', '🚀', '☕', '🌙', '🌊', '🐱',
]

const draftEl = ref<HTMLTextAreaElement | null>(null)
const emojiOpen = ref(false)

/** 输入框跟着内容长高（超过 12rem 之后内部滚动） */
function resize() {
  const el = draftEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 192)}px`
}

watch(
  () => props.modelValue,
  () => nextTick(resize),
)

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
}

function insertEmoji(emoji: string) {
  const el = draftEl.value
  if (!el || props.disabled) return
  const start = el.selectionStart ?? props.modelValue.length
  const end = el.selectionEnd ?? start
  const next = props.modelValue.slice(0, start) + emoji + props.modelValue.slice(end)
  emit('update:modelValue', next.slice(0, props.maxlength))
  emojiOpen.value = false
  nextTick(() => {
    el.focus()
    const pos = Math.min(start + emoji.length, props.modelValue.length)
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
      rows="3"
      :maxlength="maxlength"
      :placeholder="placeholder"
      :disabled="disabled || posting"
      @input="onInput"
    ></textarea>

    <div class="composer-foot">
      <div class="composer-tools">
        <button
          class="btn u-small emoji-toggle"
          type="button"
          :disabled="disabled"
          :aria-expanded="emojiOpen"
          aria-controls="emoji-panel"
          @click="emojiOpen = !emojiOpen"
        >
          表情
        </button>
        <span class="composer-hint u-small u-muted">支持 Markdown</span>
      </div>
      <div class="composer-end">
        <span class="u-small u-muted" :class="{ 'is-near': modelValue.length > maxlength * 0.9 }">
          {{ modelValue.length }} / {{ maxlength }}
        </span>
        <button class="btn btn-strong u-small" type="submit" :disabled="disabled || posting || !modelValue.trim()">
          {{ posting ? '发送中…' : submitLabel }}
        </button>
      </div>
    </div>

    <div v-if="emojiOpen" id="emoji-panel" class="emoji-panel" role="group" aria-label="选择表情">
      <button
        v-for="emoji in EMOJIS"
        :key="emoji"
        class="emoji"
        type="button"
        @click="insertEmoji(emoji)"
      >
        {{ emoji }}
      </button>
    </div>
  </form>
</template>

<style scoped>
.composer {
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
  min-height: 4.5rem;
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

.emoji-panel {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(2.2rem, 1fr));
  gap: 0.25rem;
  margin-top: 0.7rem;
  padding-top: 0.7rem;
  border-top: 1px solid color-mix(in srgb, var(--text) 12%, transparent);
}

.emoji {
  font-size: 1.25rem;
  line-height: 1;
  padding: 0.3rem;
  border: 0;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  /* 站点正文字体不带 emoji，显式给出彩色 emoji 字体栈，避免落到黑白符号字体 */
  font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif;
}

.emoji:hover,
.emoji:focus-visible {
  background: color-mix(in srgb, var(--text) 12%, transparent);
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
