<script setup lang="ts">
/**
 * 标签落地页 —— `/tags/<tag>/`
 *
 * 为什么单独做一页（2026-12-05）：
 *   归档页的标签是**按钮**（多选筛选），搜索引擎看不到「这个标签下有哪些文章」，
 *   标签词本身也就没有可排名的入口页。给每个标签一个实体 URL 之后：
 *   ① sitemap 里能列出来；② 文章页的标签 chip 直接链过来；③ 标题就是 `#标签`。
 *
 * ★ 路由参数里的标签是 `encodeURIComponent` 过的，这里要 decode 一次。
 */
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import NextButton from '@/components/NextButton.vue'
import { allTags, postsByTag } from '@/posts'

const route = useRoute()

/** `route.params.tag` 在 URL 里是编码过的（`#` 这种字符必须编） */
const tag = computed(() => {
  const raw = route.params.tag
  const value = Array.isArray(raw) ? raw[0] : raw
  return value ? decodeURIComponent(value) : ''
})

const posts = computed(() => postsByTag(tag.value))

/** 其它标签：给爬虫与读者一条横向走遍全站的路径 */
const otherTags = computed(() => allTags.filter((t) => t.name !== tag.value))
</script>

<template>
  <div class="u-container">
    <header class="page-head">
      <span class="u-h4 u-muted">{{ posts.length }} 篇</span>
      <h1 class="u-h1-cn tag-title" v-reveal>
        <span class="tag-hash" aria-hidden="true">#</span>{{ tag }}
      </h1>
      <p class="page-lead u-main u-muted">
        所有带这个标签的文章，按时间倒序。
      </p>
    </header>

    <ul v-if="posts.length" class="grid">
      <li v-for="(item, i) in posts" :key="item.slug" v-reveal="i * 60" class="card">
        <RouterLink :to="`/articles/${item.slug}/`" class="card-link">
          <span class="card-body">
            <span class="card-title">{{ item.title }}</span>
            <span class="card-summary u-small u-muted">{{ item.summary }}</span>
            <span class="card-meta">
              <span class="u-h4">{{ item.category }}</span>
              <time class="u-h4 u-muted" :datetime="item.date">{{ item.date }}</time>
            </span>
          </span>
        </RouterLink>
      </li>
    </ul>

    <p v-else class="empty">
      <span class="empty-frame">
        <span class="empty-corner empty-corner-tr" aria-hidden="true"></span>
        <span class="empty-corner empty-corner-bl" aria-hidden="true"></span>
        这个标签下还没有文章。
      </span>
    </p>

    <nav v-if="otherTags.length" class="tag-cloud" aria-label="其它标签">
      <span class="filters-label u-h4 u-muted">其它标签</span>
      <RouterLink
        v-for="t in otherTags"
        :key="t.name"
        :to="`/tags/${encodeURIComponent(t.name)}/`"
        class="filter filter-tag u-h4"
      >
        <span class="tag-hash">#</span>{{ t.name }}
        <span class="filter-count">{{ t.count }}</span>
      </RouterLink>
      <RouterLink to="/archive/" class="filter filter-clear u-h4">全部归档 →</RouterLink>
    </nav>

    <div class="u-section-space"></div>
    <div class="page-next">
      <NextButton />
    </div>
  </div>
</template>

<style scoped>
.page-head {
  padding-top: var(--page-top);
  padding-bottom: var(--space-6);
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.tag-title {
  text-transform: none;
}

/* 卡片网格：与 ArticleListView 同一套（那边是 scoped，暂时各留一份；
   哪天抽到全局再删这里）。列数仍由全局 `--cols` 控制。 */
.grid {
  display: grid;
  grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
  column-gap: var(--gutter);
  row-gap: 2.5rem;
  padding-top: var(--space-6);
}

.card {
  /* 标签页通常只有一两篇，卡片给半宽（24 列里的 12 列）比 1/4 更好读 */
  grid-column: span 12;
}

.card-body {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding-top: 0.75rem;
}

.card-title {
  font-family: var(--font-mono);
  font-size: var(--fs-h3);
  line-height: 1.2;
  text-decoration: underline;
  text-decoration-color: transparent;
  text-decoration-thickness: 1px;
  text-underline-offset: 0.22em;
  transition:
    color 0.35s var(--ease),
    text-decoration-color 0.35s var(--ease);
}

.card-summary {
  max-width: 34ch;
  transition: color 0.35s var(--ease);
}

.card-meta {
  display: flex;
  gap: 0.75rem;
  padding-top: 0.25rem;
}

@media (hover: hover) {
  .card {
    transition: border-top-color 0.35s var(--ease);
  }

  .card:has(.card-link:hover) {
    border-top-color: var(--text);
  }

  .card-link:hover .card-title {
    text-decoration-color: currentColor;
  }

  .card-link:hover .card-summary {
    color: var(--text);
  }
}

@media (max-width: 1000px) {
  .card {
    grid-column: span 12;
  }
}

@media (max-width: 800px) {
  .grid {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }

  .card {
    grid-column: span 6;
  }

  .card-title {
    font-size: var(--fs-main);
  }
}

.tag-cloud {
  margin-top: var(--space-7);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.tag-cloud .filters-label {
  margin-right: 0.25rem;
}
</style>
