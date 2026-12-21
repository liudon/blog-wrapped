# Blog Wrapped

> 2026，你写下了什么？  
> 输入公开可访问的独立博客网址或 RSS / Atom / JSON Feed 链接，生成一份可互动播放、可保存分享的 2026 博客年度报告。

- 在线体验：**[blog-wrapped.liudon.xyz](https://blog-wrapped.liudon.xyz)**
- 姐妹项目：**[Blog Worth](https://blog-worth.liudon.xyz)**
- 介绍与反馈：**[给博客做一份年度报告：Blog Wrapped 2026](https://liudon.com/posts/blog-wrapped-2026/)**
- 作者博客：**[流动 · liudon.com](https://liudon.com)**

---

## 特性

- **零第三方依赖 · 零数据库 · 零构建步骤**：前端纯原生 HTML / CSS / ES Modules，后端仅两个 Cloudflare Pages Functions，Fork 后两分钟即可免费上线。
- **高兼容博客采集引擎**：自动探测 RSS 2.0 / Atom 1.0 / JSON Feed 1.1、WordPress 分页 Feed、站内搜索索引（Hugo / Hexo / Astro）与 Sitemap 补全；支持分批安全抓取正文统计字数与标签。
- **Cloudflare Workers 免费额度友好**：
  - 通过 [`public/_routes.json`](public/_routes.json) 仅将 `/api/*` 交给 Functions，静态资源 100% 不消耗每日额度；
  - 单次函数调用严格控制在 45 次子请求以内（低于免费版 50 次上限），超额文章通过无状态 HMAC-SHA256 签名批次自动续采，仅完整结果写入 24 小时边缘缓存。
- **沉浸式故事播放与海报导出**：约 1 分钟的动态年度回顾（首篇回顾彩蛋、月度节奏、活跃星期、发布时段、年度关键词、名著篇幅对照、52 周足迹与年度称号），支持竖版 4 种版式 + 横版 2 种版式 + 5 套配色一键保存 PNG 与复制分享链接。

---

## 目录结构

```text
blog-wrapped/
├── public/                        # Cloudflare Pages 发布目录（零构建直出）
│   ├── index.html                 # 首页与故事播放器入口
│   ├── style.css / story.css      # 首页与故事页样式
│   ├── app.js / story.js          # 入口路由、SSE 进度与故事播放引擎
│   ├── stats.js / rank.js         # 年度统计、称号判定与 Top 排名计算
│   ├── poster.js                  # Canvas 竖版 / 横版分享海报渲染与导出
│   ├── batch-runner.js            # 前后端共用分批补全与完整性跟踪
│   ├── cohorts/2026.js            # 2026 年度排名分位数配置
│   ├── fonts/unbounded.woff2      # 内置展示字体
│   ├── logo.svg / paper-trails.mp3
│   ├── _headers                   # 缓存与安全响应头
│   └── _routes.json               # 仅将 /api/* 路由至 Functions
├── functions/
│   ├── _lib/
│   │   ├── blog-analyzer-core.js  # 零 Node 依赖的博客采集与正文解析内核
│   │   ├── batch-token.js         # Web Crypto HMAC-SHA256 批次签名与验签
│   │   ├── report-cache.js        # 24 小时持久化缓存抽象（KV / 本地磁盘）
│   │   └── site-config.js         # 运行时环境变量解析（首页示例博客等）
│   └── api/
│       ├── report.js              # GET  /api/report（JSON / SSE）
│       ├── articles.js            # POST /api/articles（签名分批补全）
│       ├── config.js              # GET  /api/config（公开配置、混排示例与预合并快照）
│       └── showcase.js            # POST /api/showcase（主动勾选展示到首页 / 撤下）
├── scripts/
│   ├── dev-server.mjs             # 本地 / 自建 VPS Node.js 服务（内置 24h 磁盘缓存）
│   ├── cf-deploy.mjs              # 可选 Cloudflare Workers KV 部署脚本
│   ├── analyze-blog.mjs           # 单站 CLI 调试脚本
│   └── crawl-cohort.mjs           # 年度排名分位数离线校准脚本
└── tests/
    ├── analyze-blog.test.mjs      # 核心解析与 SSRF 防护单元测试
    └── wrapped.test.mjs           # 年报统计、排名、分批预算与边界测试
```

---

## 本地运行与测试

需要 **Node.js >= 22**（无需 `npm install`）：

```bash
# 启动本地预览（默认 http://127.0.0.1:4321/）
npm run dev

# 指定端口启动
PORT=4322 npm run dev

# 运行全部自动化测试
npm test

# 命令行直接分析单个博客
node scripts/analyze-blog.mjs https://liudon.com

# 使用本地博客列表（.txt / .json）离线校准年度排名分位数
node scripts/crawl-cohort.mjs --input=blogs.txt --year=2026 --out=cohort-2026.json
```

本地开发服务器会在未设置 `BATCH_SIGNING_SECRET` 时自动生成临时随机签名密钥。

---

## 部署到 Cloudflare（Workers / Pages 均原生支持）

### 方式 A：Cloudflare Workers（推荐，Cloudflare 后台默认入口）

仓库根目录已内置 [`wrangler.jsonc`](wrangler.jsonc) 与 [`worker.js`](worker.js)，通过 `run_worker_first: ["/api/*"]` 保证静态资源直出、0 额度消耗：

1. 在 Cloudflare Dashboard 选择 **Workers & Pages → 创建应用 → 连接 Git 仓库**，选择你 Fork 的 `blog-wrapped`。
2. 保持默认设置：
   - **构建命令**：留空
   - **部署命令**：`npx wrangler deploy`
3. 展开下方 **高级设置 / 变量和机密**（或部署后在 **Settings → Variables and Secrets** 中添加）：
   - `BATCH_SIGNING_SECRET`（**必填**，建议选 Secret 加密）：长度 ≥ 16 位的随机字符串（推荐 `openssl rand -hex 32` 生成）。用于对 `/api/report` 签发、`/api/articles` 校验的后续批次令牌进行 HMAC-SHA256 签名；未配置时分批补全接口将返回 HTTP `503`。
   - `SITE_DOMAIN`（**可选**）：默认展示域名，例如 `blog-wrapped.example.com`。配置后，本地预览或 `*.workers.dev` / `*.pages.dev` 预览链接的海报底部会展示该域名；不填时，线上自定义域名也会自动读取当前访问域名展示。
   - `EXAMPLE_BLOGS`（**可选**）：首页下方固定置顶的示例分享卡片列表，支持逗号或换行分隔，直接填域名即可（最多 12 个），例如 `liudon.com, yufm.com`。不填时首页在无最近上墙站点前自动隐藏该区块；后续增删只需在 Cloudflare 后台修改变量，无需更新仓库代码（`wrangler.jsonc` 已启用 `keep_vars: true`，重复部署不会清空后台变量）。
   - `BLOCKED_BLOGS`（**可选**）：首页展示墙黑名单（逗号或换行分隔域名），用于随时一键下架异常站点，无需改动代码。
   - `WORTH_URL`（**可选**）：覆盖顶部导航「博客估价 ↗」的跳转地址（默认 `https://blog-worth.liudon.xyz`）。
4. **（可选）开启全球 24 小时 KV 持久缓存**（推荐在配置了 `EXAMPLE_BLOGS` 时开启，全球任意机房首次访问首页示例卡片均可秒开，超 24 小时自动后台刷新）：
   - 在 Cloudflare 后台 **Storage & Databases → Workers KV** 创建一个免费命名空间（如 `blog-wrapped-cache`）并复制其 **Namespace ID**；
   - 在 Worker 的 **Build settings → Build variables** 中添加 `WRAPPED_CACHE_KV_ID=<你的 Namespace ID>`，并将部署命令改为 `node scripts/cf-deploy.mjs`（无需把私密 ID 提交到仓库；不配置时自动回退到 24 小时边缘缓存）。
5. 点击 **部署**，完成后在 **Settings → Domains & Routes** 绑定自定义域名即可。

### 方式 B：Cloudflare Pages

1. 在 Cloudflare Dashboard 选择 **Workers & Pages → 创建 → Pages → 连接到 Git**，选择 `blog-wrapped`。
2. 构建配置：**Framework preset** 选 `None`、**Build command** 留空、**Build output directory** 填 `public`。
3. 在 **Settings → Environment variables（Production & Preview）** 添加上述 `BATCH_SIGNING_SECRET`（必填）、`SITE_DOMAIN`（可选）与 `EXAMPLE_BLOGS`（可选）；如需全球 24 小时持久缓存，可在 **Settings → Bindings** 直接绑定名为 `WRAPPED_CACHE` 的 KV 命名空间。绑定自定义域名即可。

### 方式 C：自建 VPS / 本地 Node.js

本地或 VPS 上运行 `scripts/dev-server.mjs` 时，程序会自动将分析结果写入本地磁盘 `.cache/reports/`（可通过 `CACHE_DIR` 自定义目录），每 24 小时自动后台重采刷新：

```bash
PORT=4321 SITE_DOMAIN=blog-wrapped.example.com EXAMPLE_BLOGS="流动|liudon.com,慢墨|yufm.com" npm run dev
```

---

## 致谢与许可

- 视觉灵感致敬 [Git Wrapped](https://git-wrapped.com)。
- 基于 [MIT License](LICENSE) 开源，欢迎通过 Issue / PR 交流。
