# kuroki.tools

一个**独立的小工具站点**：静态页面 + 一个 Cloudflare Worker 提供纯函数 API。
跟博客（GitHub Pages）完全分开部署，博客的 Projects 里只放一张入口卡。

```
labs/tools/
├─ src/index.mjs        Worker 入口：路由 / 限流 / JSON 错误
├─ src/lib/text.mjs     中英混排、字数、slug
├─ src/lib/encode.mjs   Base64 / URL / SHA-256
├─ src/lib/time.mjs     时间戳换算
├─ public/              静态页面（Workers Static Assets 直接托管）
└─ wrangler.toml        name = kuroki-tools；[assets] directory = ./public
```

## 本地跑

```bash
cd labs/tools
npx wrangler dev --port 8788
# http://127.0.0.1:8788/
```

不需要登录、不需要 KV（限流只有在绑定 `TOOLS_KV` 时才生效）。

## 接口

| 路径 | 参数 | 说明 |
| --- | --- | --- |
| `GET /api` | — | 端点清单（JSON） |
| `GET /api/text/spacing` | `text` | 中英文之间补空格，压缩多余空格 |
| `GET /api/text/count` | `text` | 字符 / 汉字 / 英文单词 / 行数 |
| `GET /api/text/slug` | `text`, `sep` | slug（保留中文，不转拼音） |
| `GET /api/time` | `ts`, `tz` | 10/13 位时间戳或日期字符串 ↔ 人类时间 |
| `GET /api/encode` | `op`, `text` | `base64e` / `base64d` / `urle` / `urld` / `sha256` |

约定：

- 成功一律 `200` + JSON；失败 `{ error, message }` + 4xx/5xx（中文提示）。
- 纯函数接口带 `cache-control: public, max-age=86400`（输入在 query 里，缓存天然按内容分片）。
- 限流：绑定 `TOOLS_KV` 后每 IP **120 次/分钟**（固定窗口）。
- CORS 全放开（`CORS_ORIGIN` 默认 `*`）。

## 上线（第一次）

```bash
cd labs/tools
npx wrangler login                      # 或直接用 dashboard 的 API Token
npx wrangler kv namespace create TOOLS_KV   # 把返回的 id 填进 wrangler.toml
npx wrangler deploy
```

然后在 Cloudflare 里给它挂自定义域（例如 `tools.kuroki.top`）：
Worker → Settings → Domains & Routes → Add custom domain。

## 设计上刻意不做的事

- **不代理别人的内容**（不做 CORS 代理 / 下载中转 / 音乐直链）—— 会被拿去爬站、盗链。
- **不调需要密钥的上游**（天气 / AI / 地图）—— 别人刷爆就是你的账单。
- **不接受匿名写入**（短链 / 图床）—— 垃圾与钓鱼只能靠你事后清。

想加新工具时，先问一句「它是不是纯函数、能不能长缓存」：是，就往 `src/lib/` 加一个函数 +
在 `src/index.mjs` 加一条路由 + 在 `public/` 加一个 tab；不是，先想清楚滥用成本。
