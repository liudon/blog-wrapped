/**
 * Portable zero-dependency 2026 Annual Blog Report analyzer core.
 * Runs identically in Node.js >= 22 AND Cloudflare Pages Functions / Workers (no `node:*` imports).
 *
 * Capabilities:
 *  - SSRF-safe URL validation & private IP literal blocking (+ pluggable DNS guard for Node)
 *  - Homepage metadata & generator fingerprinting
 *  - RSS 2.0 / Atom 1.0 / JSON Feed 1.1 (+ WordPress ?paged=2..20)
 *  - Static search index merging (/search.json, /index.json, /content.json)
 *  - Sitemap 2026 article backfill when RSS is truncated
 *  - Bounded parallel full-text article hydration (up to 50 posts, 8-way concurrency)
 *  - Exact 24-hour circadian distribution + 365-day heatmap + keywords + persona stamp
 *  - Live progress callback (`onProgress`) for SSE streaming UI
 */

const TARGET_YEAR = 2026;
const USER_AGENT = 'BlogWrapped/2026';
const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

const COMMON_FEED_PATHS = [
  '/index.xml',
  '/feed',
  '/feed/',
  '/feed.xml',
  '/rss.xml',
  '/atom.xml',
  '/rss',
  '/index.json',
];

const COMMON_SEARCH_INDEX_PATHS = [
  '/search.json',
  '/search-index.json',
  '/index.json',
  '/content.json',
];

const STOPWORDS = new Set([
  '的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '一个', '上', '也', '很', '到', '说', '要', '去',
  '你', '会', '着', '没有', '看', '好', '自己', '这', '那', '与', '及', '对', '把', '从', '为', '之', '用', '让', '给',
  '如何', '使用', '关于', '记录', '一次', '以及', '怎么', '什么', '为什么', '指南', '总结', '实践', '教程', '笔记',
  '分享', '一些', '问题', '解决', '方法', '方案', '实现', '配置', '搭建', '升级', '优化', '测试', '对比', '体验',
  '开始', '完成', '之后', '之前', '时候', '今天', '今年', '我们', '他们', '可以', '还是', '因为', '所以', '如果',
  '基于', '通过', '进行', '支持', '或者', '但是', '不过', '已经', '现在', '终于', '最近', '一下', '简单', '我的',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'your', 'into', 'how', 'why', 'what', 'when', 'where',
  'are', 'was', 'were', 'been', 'have', 'has', 'had', 'not', 'but', 'you', 'our', 'out', 'all', 'can', 'will',
  'about', 'using', 'guide', 'post', 'posts', 'blog', 'page', 'note', 'notes', 'new', 'more', 'part', 'day',
  'one', 'two', 'first', 'last', 'best', 'make', 'build', 'setup', 'fix', 'update', '2024', '2025', '2026',
  'http', 'https', 'www', 'com', 'org', 'net', 'html', 'index', 'untitled',
]);

// --- Pure JS IP & SSRF Guards (No node:net dependency) ---

const IPV4_RE = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function isPrivateIp(rawIp) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  if (IPV4_RE.test(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }

  if (ip.includes(':')) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower === '0:0:0:0:0:0:0:1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (/^fe[89ab]/i.test(lower)) return true;
    if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice(7));
    return false;
  }

  return true;
}

export function normalizeBlogUrl(rawInput) {
  let trimmed = String(rawInput || '').trim();
  if (!trimmed) throw new Error('请输入博客网址');
  const hasExplicitHttp = /^https?:\/\//i.test(trimmed);
  const looksLikeHostPort = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(trimmed);
  if (!hasExplicitHttp && !looksLikeHostPort && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    throw new Error('仅支持 http:// 或 https:// 协议');
  }
  if (!hasExplicitHttp) trimmed = `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('网址格式不正确，请输入有效的博客域名（例如 https://liudon.com）');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('不支持包含认证信息的网址');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('不支持本地或内网地址');
  }
  if ((IPV4_RE.test(host) || host.includes(':')) && isPrivateIp(host)) {
    throw new Error('不支持内网 IP 地址');
  }
  parsed.hash = '';
  return parsed.href;
}

export function canonicalBlogCacheKey(normalizedUrl) {
  const parsed = new URL(normalizedUrl);
  // Normalize bare root "/" with no query; preserve case and trailing slashes on all other paths.
  const pathPart = parsed.pathname === '/' && !parsed.search ? '' : parsed.pathname;
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathPart}${parsed.search}`;
}

export class BudgetExhaustedError extends Error {
  constructor(message = '单次请求预算已达上限') {
    super(message);
    this.name = 'BudgetExhaustedError';
    this.code = 'BUDGET_EXHAUSTED';
  }
}

export function createSubrequestBudget(limit = 45) {
  let used = 0;
  return {
    limit,
    get used() {
      return used;
    },
    get remaining() {
      return Math.max(0, limit - used);
    },
    consume(count = 1) {
      if (used + count > limit) return false;
      used += count;
      return true;
    },
  };
}

const CHALLENGE_PAGE_RE =
  /(?:just a moment|attention required|checking your browser|cf-browser-verification|\/cdn-cgi\/challenge-platform|verify you are human|please enable javascript|enable javascript and cookies|access denied|安全验证|人机验证|雷池|safeline)/i;

const LOADING_SHELL_RE = /^(?:loading|please wait|加载中|正在加载|请稍候)[.…!\s]*$/i;

const SEMANTIC_BODY_RE =
  /<(?:article|main)\b[^>]*>|<div\b[^>]*(?:class|id)\s*=\s*(?:"[^"]*(?:post|entry|article|markdown|content|prose)[^"]*"|'[^']*(?:post|entry|article|markdown|content|prose)[^']*')/i;

function extractCleanedBodyFragment(html) {
  const raw = String(html || '');
  const semanticMatch =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(raw) ||
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(raw);
  const hasSemanticContainer = Boolean(semanticMatch) || SEMANTIC_BODY_RE.test(raw);
  const fallbackMatch = semanticMatch || /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(raw);
  const fragment = (fallbackMatch ? fallbackMatch[1] : raw)
    .replace(
      /<(?:nav|header|footer|aside|form|script|style|noscript)\b[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside|form|script|style|noscript)>/gi,
      ' ',
    )
    .replace(
      /<div[^>]+id=["'](?:comments|twikoo|waline|giscus|disqus)[^"']*["'][^>]*>[\s\S]*$/i,
      ' ',
    );
  return { fragment, hasSemanticContainer };
}

export function inspectArticleBody(html) {
  const raw = String(html || '');
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      wordCount: 0,
      hasSemanticContainer: false,
      hasMedia: false,
      isChallengePage: false,
      isLoadingShell: false,
      parseable: false,
    };
  }
  const { fragment, hasSemanticContainer } = extractCleanedBodyFragment(raw);
  const wordCount = countBlogWords(fragment);
  // Only inspect media inside the cleaned article body fragment (never navbar/logo/footer avatars)
  const hasMedia = hasSemanticContainer && /<(?:img|picture|video|audio)\b/i.test(fragment);
  const isChallengePage = wordCount < 80 && CHALLENGE_PAGE_RE.test(raw);
  const plainBody = stripHtml(fragment).trim();
  const isLoadingShell = wordCount < 15 && !hasMedia && LOADING_SHELL_RE.test(plainBody);
  const parseable = hasFetchedFullContent(wordCount, {
    hasSemanticContainer,
    hasMedia,
    isChallengePage,
    isLoadingShell,
  });
  return { wordCount, hasSemanticContainer, hasMedia, isChallengePage, isLoadingShell, parseable };
}

export function hasFetchedFullContent(wordCount, info = null) {
  const wc = Number(wordCount) || 0;
  if (info?.isChallengePage || info?.isLoadingShell) return false;
  if (info?.hasSemanticContainer) {
    if (wc >= 10) return true;
    // Allow genuine photo-log posts (semantic article container with in-body image/media, even 0 text words)
    return Boolean(info.hasMedia);
  }
  if (info && info.hasSemanticContainer === false) return wc >= 40;
  return wc >= 10;
}

function isResourceGoneHttp(error) {
  const status = Number(error?.status);
  return status === 404 || status === 410;
}

function isNonRetryableHttp(error) {
  const status = Number(error?.status);
  return status === 400 || status === 401 || status === 403 || status === 404 || status === 410 || status === 451 || status === 567;
}

async function readResponseBytesWithLimit(res, maxBytes, signal, { rejectOnOverflow = false } = {}) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    if (signal?.aborted) throw signal.reason || new Error('请求超时');
    const buf = new Uint8Array(await res.arrayBuffer());
    if (signal?.aborted) throw signal.reason || new Error('请求超时');
    if (buf.length > maxBytes) {
      if (rejectOnOverflow) return null;
      return buf.subarray(0, maxBytes);
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    reader.cancel(signal?.reason || new Error('请求超时')).catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      if (aborted || signal?.aborted) {
        throw signal?.reason || new Error('请求超时');
      }
      const { done, value } = await reader.read();
      if (aborted || signal?.aborted) {
        throw signal?.reason || new Error('请求超时');
      }
      if (done) break;
      if (!value || !value.byteLength) continue;
      if (total + value.byteLength > maxBytes) {
        if (rejectOnOverflow) {
          await reader.cancel().catch(() => {});
          return null;
        }
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchWithBudgetAndRedirects(
  url,
  {
    timeoutMs = 10_000,
    fetchImpl = fetch,
    assertHostname = async () => {},
    budget = null,
    maxRedirects = 3,
    headers = {},
  } = {},
) {
  let currentUrl = normalizeBlogUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);
  const cleanup = () => clearTimeout(timer);

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      await assertHostname(new URL(currentUrl).hostname);
      if (budget && !budget.consume(1)) {
        throw new BudgetExhaustedError();
      }
      const res = await fetchImpl(currentUrl, {
        signal: controller.signal,
        redirect: 'manual',
        headers,
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        res.body?.cancel?.().catch(() => {});
        if (!location) {
          const err = new Error(`HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        if (hop >= maxRedirects) {
          throw new Error('重定向次数过多');
        }
        currentUrl = normalizeBlogUrl(new URL(location, currentUrl).href);
        if (headers['User-Agent'] === GOOGLEBOT_UA && new URL(currentUrl).origin !== new URL(url).origin) {
          headers = { ...headers, 'User-Agent': USER_AGENT };
        }
        continue;
      }

      return { res, finalUrl: res.url || currentUrl, signal: controller.signal, cleanup };
    }
    throw new Error('重定向次数过多');
  } catch (err) {
    cleanup();
    throw err;
  }
}

export async function safeFetchText(
  url,
  {
    timeoutMs = 10_000,
    maxBytes = 5 * 1024 * 1024,
    fetchImpl = fetch,
    assertHostname = async () => {},
    budget = null,
    maxRedirects = 3,
    userAgent = USER_AGENT,
  } = {},
) {
  const { res, finalUrl, signal, cleanup } = await fetchWithBudgetAndRedirects(url, {
    timeoutMs,
    fetchImpl,
    assertHostname,
    budget,
    maxRedirects,
    headers: {
      'User-Agent': userAgent,
      Accept:
        'application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
    },
  });
  try {
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {});
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      res.body?.cancel?.().catch(() => {});
      throw new Error(`响应体过大 (${contentLength} bytes)`);
    }
    const bytes = await readResponseBytesWithLimit(res, maxBytes, signal, { rejectOnOverflow: false });
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      text,
      finalUrl,
      contentType: res.headers.get('content-type') || '',
    };
  } finally {
    cleanup();
  }
}

async function fetchFaviconDataUrl(
  faviconUrl,
  { fetchImpl = fetch, assertHostname = async () => {}, budget = null, referer = '', timeoutMs = 6000, maxBytes = 128 * 1024 } = {},
) {
  if (!faviconUrl) return '';
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon|avif)(?:;[^,]*)?,/i.test(faviconUrl)) {
    return faviconUrl.length <= 200 * 1024 ? faviconUrl : '';
  }
  try {
    const headers = { 'User-Agent': USER_AGENT, Accept: 'image/*,*/*;q=0.8' };
    if (referer) {
      try {
        const refUrl = new URL(referer);
        const targetUrl = new URL(faviconUrl);
        // Follow strict-origin-when-cross-origin: send origin Referer without downgrading https -> http
        if (refUrl.protocol === 'http:' || targetUrl.protocol === 'https:') {
          headers.Referer = `${refUrl.origin}/`;
        }
      } catch {}
    }
    const { res, finalUrl, signal, cleanup } = await fetchWithBudgetAndRedirects(faviconUrl, {
      timeoutMs,
      fetchImpl,
      assertHostname,
      budget,
      maxRedirects: 2,
      headers,
    });
    try {
      if (!res.ok) {
        res.body?.cancel?.().catch(() => {});
        return '';
      }
      const rawType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const mime = rawType.startsWith('image/')
        ? rawType
        : /\.svg(?:$|\?)/i.test(finalUrl) ? 'image/svg+xml'
        : /\.png(?:$|\?)/i.test(finalUrl) ? 'image/png'
        : /\.webp(?:$|\?)/i.test(finalUrl) ? 'image/webp'
        : /\.jpe?g(?:$|\?)/i.test(finalUrl) ? 'image/jpeg'
        : /\.ico(?:$|\?)/i.test(finalUrl) ? 'image/x-icon'
        : '';
      if (!mime) {
        res.body?.cancel?.().catch(() => {});
        return '';
      }
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > maxBytes) {
        res.body?.cancel?.().catch(() => {});
        return '';
      }
      const buf = await readResponseBytesWithLimit(res, maxBytes, signal, { rejectOnOverflow: true });
      if (!buf || !buf.length) return '';
      let binary = '';
      for (let i = 0; i < buf.length; i += 8192) {
        binary += String.fromCharCode(...buf.subarray(i, i + 8192));
      }
      return `data:${mime};base64,${btoa(binary)}`;
    } finally {
      cleanup();
    }
  } catch {
    return '';
  }
}

// --- HTML & XML Utilities ---

export function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&amp;/gi, '&');
}

export function stripHtml(html) {
  if (!html) return '';
  return decodeHtmlEntities(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function countBlogWords(text) {
  if (!text) return 0;
  const clean = stripHtml(text);
  const cjk = clean.match(/[\u3400-\u9fff\uf900-\ufaff]/g);
  const nonCjk = clean.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ');
  const latin = nonCjk.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  return (cjk ? cjk.length : 0) + (latin ? latin.length : 0);
}

export function extractArticleBodyWords(html) {
  if (!html) return 0;
  const bodyMatch =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html) ||
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html) ||
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const segment = (bodyMatch ? bodyMatch[1] : html)
    .replace(
      /<(?:nav|header|footer|aside|form|script|style|noscript)\b[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside|form|script|style|noscript)>/gi,
      ' ',
    )
    .replace(
      /<div[^>]+id=["'](?:comments|twikoo|waline|giscus|disqus)[^"']*["'][^>]*>[\s\S]*$/i,
      ' ',
    );
  return countBlogWords(segment);
}

export function extractArticleExcerpt(htmlOrText, maxLen = 74) {
  if (!htmlOrText) return '';
  const bodyMatch =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(htmlOrText) ||
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(htmlOrText);
  const cleanedHtml = (bodyMatch ? bodyMatch[1] : String(htmlOrText))
    .replace(
      /<(?:nav|header|footer|aside|form|script|style|noscript|pre|code|figure|table|h1|h2|h3|h4|h5|h6)\b[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside|form|script|style|noscript|pre|code|figure|table|h1|h2|h3|h4|h5|h6)>/gi,
      '\n',
    )
    .replace(/<div[^>]+id=["'](?:comments|twikoo|waline|giscus|disqus|toc)[^"']*["'][^>]*>[\s\S]*$/i, '\n');

  // Prefer the first substantial <p> paragraph if HTML paragraphs exist
  const pMatches = [...cleanedHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)];
  const candidates = pMatches.length
    ? pMatches.map((m) => stripHtml(m[1]))
    : stripHtml(cleanedHtml)
        .split(/\n+/)
        .map((s) => s.trim());

  for (const raw of candidates) {
    const text = raw
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[`#*_>]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length < 18) continue;
    if (/^(目录|toc|table of contents|updated|published|posted on|版权声明|本文|阅读全文)/i.test(text)) {
      continue;
    }
    // Extract first 1–2 crisp sentences within maxLen
    const sentenceMatch = /^(.{18,74}?[。！？!?])/.exec(text);
    if (sentenceMatch) return sentenceMatch[1].trim();
    if (text.length <= maxLen) return text;
    return `${text.slice(0, maxLen - 1).trim()}…`;
  }
  return '';
}

const GENERIC_TAG_LABEL_RE = /^(?:tags?|categories?|category|标签|分类|全部|更多|more|首页|home|归档|archive|archives)$/i;

export function extractArticleTags(html) {
  if (!html) return [];
  const tags = [];
  const push = (raw) => {
    const clean = stripHtml(String(raw || ''))
      .replace(/^[#＃]+\s*/, '')
      .replace(/\s*[（(]\d+[)）]\s*$/, '')
      .trim();
    if (!clean || clean.length > 24 || GENERIC_TAG_LABEL_RE.test(clean)) return;
    if (!tags.some((t) => t.toLowerCase() === clean.toLowerCase())) tags.push(clean);
  };

  // 1. <meta property="article:tag" content="..."> (supports both quoted and minified unquoted attrs)
  const metaRe = /<meta\s+[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(html)) !== null) {
    const attrs = parseAttributes(m[0]);
    const prop = (attrs.property || attrs.name || '').toLowerCase();
    if (prop === 'article:tag' && attrs.content) push(attrs.content);
  }

  // 2. Scoped inside <article> (or <main> excluding <nav>/<aside>) to avoid sitewide tag clouds
  const scopeMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  const scopeHtml = (scopeMatch ? scopeMatch[1] : '')
    .replace(/<(?:nav|aside|script|style|noscript)\b[^>]*>[\s\S]*?<\/(?:nav|aside|script|style|noscript)>/gi, '');

  if (scopeHtml) {
    const anchorRe = /<a\s+([^>]*)>([\s\S]*?)<\/a>/gi;
    while ((m = anchorRe.exec(scopeHtml)) !== null) {
      const attrs = parseAttributes('<a ' + m[1] + '>');
      const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
      const href = (attrs.href || '').trim();
      const isTagLink = rel.includes('tag') || /(?:^|\/)(?:tags?|labels?|topics?)\/[^/?#]+/i.test(href);
      if (isTagLink) push(m[2]);
    }
  }
  return tags;
}

const PUBLISH_META_KEYS = new Set([
  'article:published_time',
  'og:published_time',
  'bytedance:published_time',
  'publish_date',
  'pubdate',
  'dcterms.created',
  'dc.date.issued',
  'sailthru.date',
]);

const ARTICLE_SCHEMA_RE = /(?:article|blogposting|newsarticle|posting|scholarlyarticle|techarticle|report)/i;
const LISTING_SCHEMA_RE = /^(?:collectionpage|searchresultspage|profilepage|aboutpage|contactpage)$/i;

function extractJsonLdInfo(html) {
  let datePublished = '';
  let hasArticleSchema = false;
  let hasListingSchema = false;
  const scriptRe = /<script\b[^>]*type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json'|application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  const inspectNode = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) inspectNode(child);
      return;
    }
    const rawTypes = Array.isArray(node['@type']) ? node['@type'] : node['@type'] ? [node['@type']] : [];
    for (const t of rawTypes) {
      const s = String(t || '');
      if (ARTICLE_SCHEMA_RE.test(s)) hasArticleSchema = true;
      else if (LISTING_SCHEMA_RE.test(s)) hasListingSchema = true;
    }
    if (!datePublished && typeof node.datePublished === 'string' && node.datePublished.trim()) {
      datePublished = node.datePublished.trim();
    }
    if (Array.isArray(node['@graph'])) inspectNode(node['@graph']);
    if (node.mainEntity && typeof node.mainEntity === 'object') inspectNode(node.mainEntity);
  };
  while ((m = scriptRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim());
      inspectNode(parsed);
    } catch {
      // Fallback regex if JSON-LD contains minor unescaped characters
      if (!datePublished) {
        const dp = /"datePublished"\s*:\s*"([^"]{8,40})"/i.exec(m[1]);
        if (dp) datePublished = dp[1].trim();
      }
    }
  }
  return { datePublished, hasArticleSchema, isListingSchema: hasListingSchema && !hasArticleSchema };
}

function extractDateFromUrl(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname;
    const m = /(?:^|\/)(20\d{2})\/(0?[1-9]|1[0-2])(?:\/(0?[1-9]|[12]\d|3[01]))?(?:\/|$)/.exec(pathname);
    if (!m) return '';
    const y = m[1];
    const mo = String(m[2]).padStart(2, '0');
    const d = String(m[3] || '01').padStart(2, '0');
    return `${y}-${mo}-${d}`;
  } catch {
    return '';
  }
}

export function extractArticleMetadata(html, url) {
  let ogTitle = '';
  let ogType = '';
  let pubMeta = '';
  const metaRe = /<meta\s+[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(html)) !== null) {
    const attrs = parseAttributes(m[0]);
    const key = (attrs.property || attrs.name || '').toLowerCase();
    const content = (attrs.content || '').trim();
    if (!content) continue;
    if (key === 'og:title' && !ogTitle) ogTitle = content;
    if (key === 'og:type' && !ogType) ogType = content.toLowerCase();
    if (PUBLISH_META_KEYS.has(key) && !pubMeta) pubMeta = content;
  }

  const jsonLd = extractJsonLdInfo(html);
  if (!pubMeta && jsonLd.datePublished) {
    pubMeta = jsonLd.datePublished;
  }

  if (!pubMeta) {
    const itemPropMatch = /<[^>]+\bitemprop\s*=\s*(?:"datePublished"|'datePublished'|datePublished)[^>]*>/i.exec(html);
    if (itemPropMatch) {
      const attrs = parseAttributes(itemPropMatch[0]);
      if (attrs.datetime || attrs.content) pubMeta = (attrs.datetime || attrs.content).trim();
    }
  }

  if (!pubMeta) {
    const timeRe = /<time\s+[^>]*>/gi;
    while ((m = timeRe.exec(html)) !== null) {
      const tagStr = m[0];
      const attrs = parseAttributes(tagStr);
      if (!attrs.datetime) continue;
      // Never use explicitly marked updated/modified timestamps as publish date
      if (/(?:update|modif)/i.test(tagStr)) continue;
      pubMeta = attrs.datetime.trim();
      break;
    }
  }

  if (!pubMeta) {
    pubMeta = extractDateFromUrl(url);
  }

  // Detect multi-card or multi-date listing/archive pages while honoring explicit Article/BlogPosting schema
  // and ignoring sidebar/related cards. Even when a platform (e.g. Bear Blog) emits og:type="article" on every
  // page, a page listing 8+ distinct <time datetime="..."> dates in its main body is an archive/listing page.
  const htmlWithoutRelated = html
    .replace(/<(?:aside|nav|footer)\b[^>]*>[\s\S]*?<\/(?:aside|nav|footer)>/gi, ' ')
    .replace(
      /<(?:section|div)\b[^>]*(?:class|id)\s*=\s*(?:"[^"]*(?:related|recommend|similar|more-posts)[^"]*"|'[^']*(?:related|recommend|similar|more-posts)[^']*')[^>]*>[\s\S]*?<\/(?:section|div)>/gi,
      ' ',
    );
  const mainArticleTagCount = (htmlWithoutRelated.match(/<article\b/gi) || []).length;
  const distinctTimeDates = new Set();
  const bodyTimeRe = /<time\s+[^>]*>/gi;
  let tm;
  while ((tm = bodyTimeRe.exec(htmlWithoutRelated)) !== null) {
    const dt = (parseAttributes(tm[0]).datetime || '').trim();
    const dm = /^(\d{4}-\d{2}-\d{2})/.exec(dt);
    if (dm) distinctTimeDates.add(dm[1]);
    if (distinctTimeDates.size >= 8) break;
  }
  const hasManyArchiveDates = !jsonLd.hasArticleSchema && distinctTimeDates.size >= 8;
  const isListingPage =
    hasManyArchiveDates ||
    (!jsonLd.hasArticleSchema &&
      ogType !== 'article' &&
      (jsonLd.isListingSchema || mainArticleTagCount >= 3));

  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const rawTitle =
    ogTitle ||
    (h1 && stripHtml(h1[1])) ||
    (titleTag && decodeHtmlEntities(titleTag[1]).split(/\s[-|–—·]\s/)[0]) ||
    '';
  const title = stripHtml(rawTitle).trim();

  const rawDate = pubMeta;
  const ts = rawDate ? Date.parse(rawDate) : NaN;
  const categories = extractArticleTags(html);

  return {
    title,
    link: url,
    rawDate,
    timestamp: Number.isFinite(ts) ? ts : null,
    hasExactTime: hasExplicitClockTime(rawDate),
    isListingPage,
    categories,
    wordCount: extractArticleBodyWords(html),
    excerpt: extractArticleExcerpt(html),
  };
}

function parseAttributes(tagStr) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = re.exec(tagStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function firstTagContent(xml, tagNames) {
  for (const name of tagNames) {
    const escaped = name.replace(':', '\\:');
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
    const m = re.exec(xml);
    if (m) return decodeHtmlEntities(m[1]).trim();
  }
  return '';
}

function allTagContents(xml, tagName) {
  const out = [];
  const escaped = tagName.replace(':', '\\:');
  const re = new RegExp(
    `<${escaped}(\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>|<${escaped}(\\s[^>]*?)\\s*\\/>`,
    'gi',
  );
  let m;
  while ((m = re.exec(xml)) !== null) {
    out.push({
      attrs: parseAttributes(m[1] || m[3] || ''),
      content: decodeHtmlEntities(m[2] || '').trim(),
    });
  }
  return out;
}

function hasExplicitClockTime(dateStr) {
  return /\d{1,2}:\d{2}/.test(String(dateStr || ''));
}

function safeResolve(href, base) {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'yclid',
  'mc_cid',
  'mc_eid',
  'spm',
]);

function extractSpaHashRoute(rawHash) {
  if (!rawHash || !/^#(?:\/|!\/?)/.test(rawHash)) return '';
  try {
    return decodeURIComponent(rawHash).replace(/\/+$/, '').toLowerCase();
  } catch {
    return rawHash.replace(/\/+$/, '').toLowerCase();
  }
}

function isHashRoutedUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    return (u.pathname === '/' || u.pathname === '/index.html') && !u.search && /^#(?:\/|!\/?)/.test(u.hash || '');
  } catch {
    return false;
  }
}

function canonicalItemKey(link, title, publishedAt) {
  if (link) {
    try {
      const u = new URL(link);
      const p = decodeURIComponent(u.pathname).replace(/\/+$/, '').toLowerCase();
      const kept = [];
      for (const [k, v] of u.searchParams.entries()) {
        const lk = k.toLowerCase();
        if (lk.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lk)) continue;
        kept.push(`${lk}=${v}`);
      }
      kept.sort();
      const q = kept.length ? `?${kept.join('&')}` : '';
      const h = extractSpaHashRoute(u.hash);
      return `${u.hostname.toLowerCase()}${p}${q}${h}`;
    } catch {
      return link.replace(/\/+$/, '').toLowerCase();
    }
  }
  return `${String(title || '').toLowerCase()}#${String(publishedAt || '').slice(0, 10)}`;
}

export function detectGenerator(metaGenerator, html = '') {
  const combined = String(metaGenerator || '');
  if (/hugo/i.test(combined)) return 'Hugo';
  if (/wordpress/i.test(combined) || /\/wp-content\//i.test(html)) return 'WordPress';
  if (/typecho/i.test(combined) || /usr\/themes\//i.test(html)) return 'Typecho';
  if (/hexo/i.test(combined)) return 'Hexo';
  if (/astro/i.test(combined) || /astro-island/i.test(html)) return 'Astro';
  if (/halo/i.test(combined)) return 'Halo';
  if (/ghost/i.test(combined) || /ghost-portal/i.test(html)) return 'Ghost';
  if (/jekyll/i.test(combined)) return 'Jekyll';
  if (/vitepress/i.test(combined)) return 'VitePress';
  if (/nextjs|next\.js/i.test(combined) || /__NEXT_DATA__/i.test(html)) return 'Next.js';
  if (/gatsby/i.test(combined)) return 'Gatsby';
  if (/valaxy/i.test(combined)) return 'Valaxy';
  if (/gridea/i.test(combined)) return 'Gridea';
  if (combined.trim()) return combined.trim().split(/\s+/)[0];
  return '独立博客';
}

export function extractHomepageMetadata(html, baseUrl) {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim()
    : new URL(baseUrl).hostname;

  let description = '';
  let generator = '';
  let themeColor = '';
  let ogImage = '';
  const iconEntries = [];
  const feedLinks = [];

  const metaRe = /<meta\s+[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(html)) !== null) {
    const attrs = parseAttributes(m[0]);
    const name = (attrs.name || attrs.property || '').toLowerCase();
    const content = (attrs.content || '').trim();
    if (!content) continue;
    if ((name === 'description' || name === 'og:description') && !description) description = content;
    if (name === 'generator' && !generator) generator = content;
    if (name === 'theme-color' && !themeColor) themeColor = content;
    if (name === 'og:image' && !ogImage) {
      try {
        ogImage = new URL(content, baseUrl).href;
      } catch {}
    }
  }

  const linkRe = /<link\s+[^>]*>/gi;
  while ((m = linkRe.exec(html)) !== null) {
    const attrs = parseAttributes(m[0]);
    const rel = (attrs.rel || '').toLowerCase();
    const type = (attrs.type || '').toLowerCase();
    const href = (attrs.href || '').trim();
    if (!href) continue;

    let resolved;
    try {
      resolved = new URL(href, baseUrl).href;
    } catch {
      continue;
    }

    if (
      rel.split(/\s+/).includes('alternate') &&
      (type.includes('rss') || type.includes('atom') || type.includes('feed+json') || type.includes('xml'))
    ) {
      if (!feedLinks.some((f) => f.url === resolved)) {
        feedLinks.push({ url: resolved, type, title: attrs.title || '' });
      }
    }
    if (rel.includes('icon')) {
      const isMaskIcon = rel.includes('mask-icon');
      const isSvg = !isMaskIcon && (type.includes('svg') || /\.svg(?:$|\?)/i.test(resolved));
      const isRaster =
        type.includes('png') ||
        type.includes('webp') ||
        type.includes('jpeg') ||
        type.includes('jpg') ||
        /\.(?:png|webp|jpe?g)(?:$|\?)/i.test(resolved);
      const isApple = rel.includes('apple-touch-icon');

      const urlDimMatch = resolved.match(/(?:^|[-_/.])(\d{2,4})x(\d{2,4})(?:\.[a-z0-9]+)?(?:$|\?)/i);
      const attrDimMatch = String(attrs.sizes || '').match(/(\d{2,4})x(\d{2,4})/i);
      const dim = urlDimMatch
        ? Math.max(Number(urlDimMatch[1]), Number(urlDimMatch[2]))
        : attrDimMatch
          ? Math.max(Number(attrDimMatch[1]), Number(attrDimMatch[2]))
          : 0;

      let score;
      if (isMaskIcon) {
        score = 0.5;
      } else if (isApple && (dim === 0 || dim <= 220)) {
        // apple-touch-icon is specifically designed for full-bleed rounded-square tiles
        score = 6;
      } else if ((isRaster || isApple) && dim >= 96 && dim <= 220) {
        score = 5;
      } else if (isSvg) {
        score = 4.5;
      } else if (isApple) {
        score = 4;
      } else if (isRaster && dim > 220) {
        score = 3.8;
      } else if (isRaster && (dim === 0 || dim >= 64)) {
        score = 3;
      } else if (isRaster && dim > 0 && dim < 64) {
        score = 1.5;
      } else {
        score = 1;
      }
      iconEntries.push({ url: resolved, score });
    }
  }

  iconEntries.sort((a, b) => b.score - a.score);
  const faviconCandidates = [...new Set(iconEntries.map((entry) => entry.url))];
  const favicon = faviconCandidates[0] || '';

  const foundedMatch = `${description} ${html.slice(-8000)}`.match(
    /(?:自|始于|since|©|&copy;)\s*(20(?:0\d|1\d|2[0-5]))(?:\s*年|\s*[-–—~])/i,
  );
  const foundedYear = foundedMatch ? Number(foundedMatch[1]) : null;

  const htmlLangMatch = /<html\b[^>]*\blang\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(html);
  const lang = (htmlLangMatch?.[1] || htmlLangMatch?.[2] || htmlLangMatch?.[3] || '').trim().toLowerCase();

  return {
    title,
    description,
    lang,
    generator: detectGenerator(generator, html),
    themeColor,
    ogImage,
    foundedYear,
    favicon: favicon || new URL('/favicon.ico', baseUrl).href,
    faviconCandidates,
    feedLinks,
  };
}

// --- Feed & Search Index Parsers ---

export function parseFeed(rawText, feedUrl) {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed);
      if (Array.isArray(json.items)) {
        const items = json.items
          .map((item) => {
            const rawDate = item.date_published || item.date_modified || '';
            const timestamp = Date.parse(rawDate);
            const body = item.content_html || item.content_text || item.summary || '';
            const link = item.url || item.external_url || '';
            const wc = countBlogWords(body);
            return {
              title: String(item.title || '').trim(),
              link: link ? safeResolve(link, feedUrl) : '',
              publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
              timestamp: Number.isFinite(timestamp) ? timestamp : null,
              hasExactTime: hasExplicitClockTime(rawDate),
              categories: Array.isArray(item.tags) ? item.tags.map((t) => String(t).trim()).filter(Boolean) : [],
              wordCount: wc,
              hasFullContent: Boolean(item.content_html || item.content_text) && wc >= 280,
              source: 'jsonfeed',
            };
          })
          .filter((item) => item.title && item.timestamp != null);
        const rawIcon = json.icon || json.favicon || '';
        return {
          format: 'jsonfeed',
          title: json.title || '',
          icon: rawIcon ? safeResolve(String(rawIcon), feedUrl) : '',
          items,
        };
      }
    } catch {
      return null;
    }
  }

  if (/<item[\s>]/i.test(trimmed)) {
    const channelHeader = trimmed.replace(/<item[\s\S]*$/i, '');
    const channelTitle = firstTagContent(channelHeader, ['title']);
    const imageBlock = /<image(?:\s[^>]*)?>([\s\S]*?)<\/image>/i.exec(channelHeader);
    const channelIcon = imageBlock ? safeResolve(firstTagContent(imageBlock[1], ['url']), feedUrl) : '';
    const items = [];
    const itemRe = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRe.exec(trimmed)) !== null) {
      const block = m[1];
      const title = stripHtml(firstTagContent(block, ['title']));
      const link = firstTagContent(block, ['link', 'guid']);
      const rawDate = firstTagContent(block, ['pubDate', 'dc:date', 'published', 'updated', 'date']);
      const timestamp = Date.parse(rawDate);
      const contentEncoded = firstTagContent(block, ['content:encoded', 'content']);
      const description = firstTagContent(block, ['description', 'summary']);
      const body = contentEncoded.length >= description.length ? contentEncoded : description;
      const cats = allTagContents(block, 'category')
        .map((c) => (c.content || c.attrs.term || '').trim())
        .filter(Boolean);

      if (!title || !Number.isFinite(timestamp)) continue;
      const wc = countBlogWords(body);
      items.push({
        title,
        link: link ? safeResolve(link, feedUrl) : '',
        publishedAt: new Date(timestamp).toISOString(),
        timestamp,
        hasExactTime: hasExplicitClockTime(rawDate),
        categories: [...new Set(cats)],
        wordCount: wc,
        excerpt: extractArticleExcerpt(body),
        hasFullContent: Boolean(contentEncoded && wc >= 250) || wc >= 420,
        source: 'rss',
      });
    }
    return { format: 'rss', title: stripHtml(channelTitle), icon: channelIcon, items };
  }

  if (/<entry[\s>]/i.test(trimmed)) {
    const feedHeader = trimmed.replace(/<entry[\s\S]*$/i, '');
    const feedTitle = stripHtml(firstTagContent(feedHeader, ['title']));
    const rawFeedIcon = firstTagContent(feedHeader, ['icon', 'logo']);
    const feedIcon = rawFeedIcon ? safeResolve(rawFeedIcon, feedUrl) : '';
    const items = [];
    const entryRe = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi;
    let m;
    while ((m = entryRe.exec(trimmed)) !== null) {
      const block = m[1];
      const title = stripHtml(firstTagContent(block, ['title']));
      const links = allTagContents(block, 'link');
      const altLink =
        links.find((l) => !l.attrs.rel || l.attrs.rel === 'alternate')?.attrs.href ||
        links[0]?.attrs.href ||
        links[0]?.content ||
        '';
      const rawDate = firstTagContent(block, ['published', 'updated', 'dc:date']);
      const timestamp = Date.parse(rawDate);
      const content = firstTagContent(block, ['content']);
      const summary = firstTagContent(block, ['summary']);
      const body = content.length >= summary.length ? content : summary;
      const cats = allTagContents(block, 'category')
        .map((c) => (c.attrs.label || c.attrs.term || c.content || '').trim())
        .filter(Boolean);

      if (!title || !Number.isFinite(timestamp)) continue;
      const wc = countBlogWords(body);
      items.push({
        title,
        link: altLink ? safeResolve(altLink, feedUrl) : '',
        publishedAt: new Date(timestamp).toISOString(),
        timestamp,
        hasExactTime: hasExplicitClockTime(rawDate),
        categories: [...new Set(cats)],
        wordCount: wc,
        excerpt: extractArticleExcerpt(body),
        hasFullContent: Boolean(content && wc >= 250) || wc >= 420,
        source: 'atom',
      });
    }
    return { format: 'atom', title: feedTitle, icon: feedIcon, items };
  }

  return null;
}

export function parseSearchIndex(rawText, indexUrl, { preferredLang = '' } = {}) {
  const trimmed = (rawText || '').trim();
  if (!trimmed || (!trimmed.startsWith('[') && !trimmed.startsWith('{'))) return [];
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.posts)
      ? parsed.posts
      : Array.isArray(parsed?.pages)
        ? parsed.pages
        : null;

  if (!list || !list.length) return [];

  const prefPrimaryLang = String(preferredLang || '').trim().toLowerCase().split(/[-_]/)[0];
  const rawBodyLengths = [];
  const items = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const src = raw.data && typeof raw.data === 'object' ? { ...raw, ...raw.data } : raw;
    const section = String(src.section || '').toLowerCase();
    if (section && !['posts', 'post', 'blog', 'articles', 'article', 'diary'].includes(section)) {
      continue;
    }

    const itemLang = String(src.lang || src.language || '').trim().toLowerCase().split(/[-_]/)[0];
    if (prefPrimaryLang && itemLang && itemLang !== prefPrimaryLang) {
      continue;
    }

    const title = stripHtml(String(src.title || '')).trim();
    const rawLink = src.custom_url || src.url || src.permalink || src.uri || src.href || src.path || '';
    const link = rawLink ? safeResolve(String(rawLink), indexUrl) : '';
    if (prefPrimaryLang && link && !itemLang) {
      try {
        const firstSeg = new URL(link).pathname.toLowerCase().split('/').filter(Boolean)[0] || '';
        if (LANG_PREFIX_RE.test(firstSeg) && firstSeg.split('-')[0] !== prefPrimaryLang) continue;
      } catch {}
    }

    const rawDateStr = String(
      src.date || src.createdAt || src.created_at || src.published || src.date_published || src.lastmod || '',
    ).trim();
    const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(rawDateStr)
      ? `${rawDateStr}T12:00:00+08:00`
      : rawDateStr;
    const timestamp = Date.parse(isoCandidate);

    const body = String(src.content || src.body || src.summary || src.text || '');
    const bodyCharLen = body.trim().length;
    if (bodyCharLen > 0) rawBodyLengths.push(bodyCharLen);
    const wc = countBlogWords(body);

    let categories = [];
    const rawTags = src.tags ?? src.categories ?? [];
    if (Array.isArray(rawTags)) {
      categories = rawTags
        .map((t) => (typeof t === 'string' ? t : t?.name || t?.title || '').trim())
        .filter(Boolean);
    } else if (typeof rawTags === 'string' && rawTags.trim()) {
      categories = rawTags
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
    }

    if (!title) continue;
    items.push({
      title,
      link,
      publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
      timestamp: Number.isFinite(timestamp) ? timestamp : null,
      hasExactTime: hasExplicitClockTime(rawDateStr),
      categories: [...new Set(categories)],
      wordCount: wc,
      excerpt: extractArticleExcerpt(body),
      hasFullContent: wc >= 350,
      source: 'search-index',
    });
  }

  // Detect search indexes whose body field is uniformly truncated to a fixed excerpt length (e.g. 1200 chars),
  // so full-text hydration fetches accurate word counts instead of treating truncated excerpts as full text.
  if (rawBodyLengths.length >= 10) {
    const maxLen = Math.max(...rawBodyLengths);
    if (maxLen > 0 && maxLen <= 2500) {
      const nearCap = rawBodyLengths.filter((len) => len >= maxLen - 20).length;
      if (nearCap / rawBodyLengths.length >= 0.4) {
        for (const it of items) it.hasFullContent = false;
      }
    }
  }

  return items;
}

export function mergeFeedAndSearchItems(feedItems = [], searchItems = []) {
  const byKey = new Map();
  for (const item of feedItems) {
    const key = canonicalItemKey(item.link, item.title, item.publishedAt);
    if (!byKey.has(key)) byKey.set(key, { ...item });
  }

  let addedFromIndex = 0;
  for (const item of searchItems) {
    const key = canonicalItemKey(item.link, item.title, item.publishedAt);
    const existing = byKey.get(key);
    if (existing) {
      if ((item.wordCount || 0) > (existing.wordCount || 0)) {
        existing.wordCount = item.wordCount;
        existing.hasFullContent = existing.hasFullContent || item.hasFullContent;
        if (item.excerpt) existing.excerpt = item.excerpt;
      } else if (!existing.excerpt && item.excerpt) {
        existing.excerpt = item.excerpt;
      }
      if (item.categories?.length) {
        existing.categories = [...new Set([...(existing.categories || []), ...item.categories])];
      }
      continue;
    }
    if (item.timestamp != null) {
      byKey.set(key, { ...item });
      addedFromIndex += 1;
    }
  }

  return {
    items: [...byKey.values()].sort((a, b) => a.timestamp - b.timestamp),
    addedFromIndex,
    totalSearchItems: searchItems.length,
  };
}

export function parseSitemap(rawText) {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return { sitemaps: [], urls: [] };

  const sitemaps = [];
  const sitemapRe = /<sitemap(?:\s[^>]*)?>([\s\S]*?)<\/sitemap>/gi;
  let m;
  while ((m = sitemapRe.exec(trimmed)) !== null) {
    const loc = firstTagContent(m[1], ['loc']);
    if (loc) sitemaps.push(loc);
  }

  const urls = [];
  const urlRe = /<url(?:\s[^>]*)?>([\s\S]*?)<\/url>/gi;
  while ((m = urlRe.exec(trimmed)) !== null) {
    const loc = firstTagContent(m[1], ['loc']);
    const lastmod = firstTagContent(m[1], ['lastmod']);
    const ts = lastmod ? Date.parse(lastmod) : NaN;
    if (loc) {
      urls.push({
        loc,
        lastmod: Number.isFinite(ts) ? new Date(ts).toISOString() : null,
        timestamp: Number.isFinite(ts) ? ts : null,
      });
    }
  }

  return { sitemaps, urls };
}

const LANG_PREFIX_RE = /^(?:en|en-us|en-gb|ja|jp|ko|de|fr|es|ru|zh-tw|zh-hk)$/i;

const NON_POST_SITEMAP_RE =
  /(?:^|[/_-])(?:tags?|post_tags?|categories|category|cats?|authors?|pages?|attachments?|products?|taxonom(?:y|ies)|labels?|topics?|series|archives?)(?:[-_]sitemap|\d*\.xml)|sitemap[-_]?(?:tags?|categories|category|authors?|pages?|tax|misc)/i;

const TAXONOMY_OR_SYSTEM_SEG_RE =
  /(?:^|\/)(?:tags?|labels?|topics?|categories|category|cats?|series|collections?|columns?|authors?|users?|members?|pages?|search|wp-admin|wp-content|wp-includes|wp-json|comment-page-\d+|attachments?|feed|rss|atom|sitemap|cdn-cgi|api)(?:\/|$)/i;

const STATIC_PAGE_RE =
  /^\/(?:en\/)?(?:list|home|index|archives?|posts?|blog|articles?|about|about-me|aboutme|links?|friends?|search|time|timeline|privacy|terms|contact|guestbook|messages?|donate|sponsor|resume|cv|projects?|portfolio|now|uses|colophon|subscribe|changelog|summary|stats|404|movies?|films?|books?|reading|music|games?|photos?|gallery|album|daily|life|tools|products|services|memos?|talks?|moments?|bookmarks?|blogroll|gear|setup|sitemap)(?:\.html?)?\/?$/i;

const DATE_ARCHIVE_ONLY_RE = /^\/(?:archives?\/|date\/)?20\d{2}(?:\/(?:0?[1-9]|1[0-2]))?\/?$/i;

function inferRssUrlProfile(items, siteOrigin) {
  const counts = new Map();
  const langPrefixes = new Set();
  let total = 0;
  for (const it of items || []) {
    if (!it.link) continue;
    try {
      const u = new URL(it.link);
      if (u.origin !== siteOrigin) continue;
      const segs = u.pathname.toLowerCase().split('/').filter(Boolean);
      total += 1;
      if (segs.length >= 2) {
        if (LANG_PREFIX_RE.test(segs[0])) langPrefixes.add(segs[0]);
        const key = /^20\d{2}$/.test(segs[0]) ? '__YEAR__' : segs[0];
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    } catch {}
  }
  let prefix = '';
  if (total >= 3) {
    let bestKey = '';
    let bestCount = 0;
    for (const [k, c] of counts) {
      if (c > bestCount) {
        bestKey = k;
        bestCount = c;
      }
    }
    if (bestCount / total >= 0.8) prefix = bestKey;
  }
  return { prefix, hasItems: total >= 3, langPrefixes };
}

function isLikelyArticleUrl(urlStr, siteOrigin, rssProfileOrPrefix = '') {
  try {
    const u = new URL(urlStr);
    if (u.origin !== siteOrigin) return false;
    if (u.search && /[?&](?:tag|tags|cat|category|page|paged|s|search|author)=/i.test(u.search)) {
      return false;
    }
    const p = u.pathname.toLowerCase();
    if (p === '/' || p === '/index.html') return false;
    if (TAXONOMY_OR_SYSTEM_SEG_RE.test(p)) return false;
    if (STATIC_PAGE_RE.test(p)) return false;
    if (DATE_ARCHIVE_ONLY_RE.test(p)) return false;
    if (/\.(?:xml|json|txt|png|jpe?g|webp|gif|svg|css|js|pdf)$/i.test(p)) return false;
    const segments = p.split('/').filter(Boolean);
    if (!segments.length) return false;

    const profile =
      typeof rssProfileOrPrefix === 'string'
        ? { prefix: rssProfileOrPrefix, hasItems: false, langPrefixes: new Set() }
        : rssProfileOrPrefix || { prefix: '', hasItems: false, langPrefixes: new Set() };

    // Exclude alternate-language mirrors (e.g. /en/...) when RSS itself is not in that language
    if (profile.hasItems && segments.length >= 2 && LANG_PREFIX_RE.test(segments[0]) && !profile.langPrefixes.has(segments[0])) {
      return false;
    }
    if (profile.prefix === '__YEAR__') {
      return segments.length >= 2 && /^20\d{2}$/.test(segments[0]);
    }
    if (profile.prefix) {
      return segments.length >= 2 && segments[0] === profile.prefix;
    }
    if (segments.length === 1 && segments[0].length < 4) return false;
    return true;
  } catch {
    return false;
  }
}

// --- Keyword Extraction & Persona Engine ---

export function extractKeywords(items, limit = 10) {
  const scores = new Map();
  const add = (term, weight) => {
    const clean = term.trim();
    if (!clean || clean.length < 2 || clean.length > 24) return;
    const lower = clean.toLowerCase();
    if (STOPWORDS.has(lower) || /^\d+$/.test(lower)) return;
    const existing = scores.get(lower);
    if (existing) {
      existing.score += weight;
      existing.count += 1;
    } else {
      scores.set(lower, { label: clean, score: weight, count: 1 });
    }
  };

  for (const item of items) {
    for (const cat of item.categories || []) add(cat, 3);
    const engTokens = (item.title || '').match(/[A-Za-z][A-Za-z0-9.+#-]{1,18}/g) || [];
    for (const tok of engTokens) add(tok, 1.5);
    const zhChunks = (item.title || '').split(/[^一-龥]+/).filter((s) => s.length >= 2);
    for (const chunk of zhChunks) {
      if (chunk.length <= 4) {
        add(chunk, 1.2);
      } else {
        for (let i = 0; i <= chunk.length - 2; i += 1) {
          add(chunk.slice(i, i + 2), 0.45);
        }
      }
    }
  }

  return [...scores.values()]
    .filter((entry) => entry.score >= 1.4)
    .sort((a, b) => b.score - a.score || b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map((entry) => ({ label: entry.label, count: entry.count }));
}

function extractHonestTopics(items, limit = 8) {
  const byTag = new Map();
  for (const item of items) {
    const seen = new Set();
    for (const rawCat of item.categories || []) {
      const clean = String(rawCat || '').trim();
      if (!clean || clean.length < 2 || clean.length > 24) continue;
      const key = clean.toLowerCase();
      if (STOPWORDS.has(key) || seen.has(key)) continue;
      seen.add(key);
      const cur = byTag.get(key);
      if (cur) cur.posts += 1;
      else byTag.set(key, { label: clean, posts: 1 });
    }
  }

  let list = [...byTag.values()].sort((a, b) => b.posts - a.posts || a.label.localeCompare(b.label));
  if (list.length >= 4) return list.slice(0, limit);

  // Fallback when blog lacks tags/categories: supplement with distinct-article title terms not already in byTag
  const byTerm = new Map();
  for (const item of items) {
    const seen = new Set();
    const eng = (item.title || '').match(/[A-Za-z][A-Za-z0-9.+#-]{1,18}/g) || [];
    const zh = (item.title || '').split(/[^一-龥]+/).filter((s) => s.length >= 2 && s.length <= 5);
    for (const raw of [...eng, ...zh]) {
      const clean = raw.trim();
      const key = clean.toLowerCase();
      if (!clean || STOPWORDS.has(key) || /^\d+$/.test(key) || byTag.has(key) || seen.has(key)) continue;
      seen.add(key);
      const cur = byTerm.get(key);
      if (cur) cur.posts += 1;
      else byTerm.set(key, { label: clean, posts: 1 });
    }
  }

  const combined = [
    ...byTag.values(),
    ...[...byTerm.values()].filter((entry) => entry.posts >= 2 || items.length <= 4),
  ];
  return combined
    .sort((a, b) => b.posts - a.posts || a.label.localeCompare(b.label))
    .slice(0, limit);
}

function toZonedParts(timestamp, timeZone = 'Asia/Shanghai') {
  const d = new Date(timestamp);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute) || 0;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute,
    timeLabel: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    weekday: weekdayMap[parts.weekday] ?? 0,
  };
}

export function choosePersonaStamp({
  posts2026,
  activeMonths,
  avgWords,
  topHourBucket,
  weekendRatio,
  isFullText,
  totalAllTime,
}) {
  if (posts2026 === 0) {
    return {
      stamp: '静默蓄力者',
      subtitle:
        totalAllTime > 0
          ? `2026 虽未落笔，但档案中留存的 ${totalAllTime} 篇旧文仍在互联网上安静发光。`
          : '2026 年在台前少言，也许正把精力留在生活与下一场出发。',
    };
  }
  if (posts2026 >= 36 || activeMonths >= 10) {
    return {
      stamp: '年度高产永动机',
      subtitle: `全年 ${activeMonths} 个月持续更新 ${posts2026} 篇，把表达变成了一种像呼吸一样的日常。`,
    };
  }
  if (topHourBucket === 'lateNight') {
    return {
      stamp: '深夜像素行者',
      subtitle: '当世界安静下来，屏幕亮起，你把最诚实的思考留在了午夜之后。',
    };
  }
  if (topHourBucket === 'earlyMorning') {
    return {
      stamp: '晨光记录者',
      subtitle: '趁着一天尚未喧嚣，你在清晨敲下了 2026 年最有秩序的文字。',
    };
  }
  if (isFullText && avgWords >= 2200) {
    return {
      stamp: '长文精酿师',
      subtitle: `篇均 ${avgWords.toLocaleString()} 字，不追逐短平快，只把真正想透的东西写进档案。`,
    };
  }
  if (weekendRatio >= 0.45 && posts2026 >= 4) {
    return {
      stamp: '周末思想家',
      subtitle: '工作日奔波，周末把一周的沉淀认真收纳进自己的数字自留地。',
    };
  }
  if (activeMonths >= 6) {
    return {
      stamp: '稳健长跑者',
      subtitle: `全年跨越 ${activeMonths} 个月持续落笔，按自己的节拍留下了清晰可循的足迹。`,
    };
  }
  return {
    stamp: '独立岛屿守望者',
    subtitle: '在算法喧嚣的年代，依然认真维护着一片属于自己的纯文本角落。',
  };
}

function wordAnalogy(words) {
  if (words >= 80_000) return `相当于写了 ${(words / 50_000).toFixed(1)} 本中篇技术小册`;
  if (words >= 20_000) return `约等于 ${(words / 20_000).toFixed(1)} 本《小王子》的篇幅`;
  if (words >= 3_500) return `读者安静通读大约需要 ${Math.max(10, Math.round(words / 350))} 分钟`;
  if (words > 0) return `每一行都是 2026 年精心留存的切片`;
  return '以链接与标题记下 2026 年的坐标';
}

function computeWriterRank({ postsCount, totalWords, activeMonths, totalAllTime }) {
  const score =
    postsCount * 1.8 +
    Math.min(60, totalWords / 1800) +
    activeMonths * 3.5;

  if (postsCount === 0) {
    return {
      grade: totalAllTime >= 20 ? 'ARC' : 'ZEN',
      label: totalAllTime >= 20 ? '经典档案馆' : '蓄力静默期',
      hint: totalAllTime > 0 ? `留存 ${totalAllTime} 篇历年归档` : '等待下一篇落笔',
    };
  }
  if (score >= 95 || postsCount >= 35 || totalWords >= 80_000) {
    return { grade: 'S+', label: '传说级高产创作者', hint: '年度输出位列独立博客顶尖梯队' };
  }
  if (score >= 60 || postsCount >= 20 || totalWords >= 40_000) {
    return { grade: 'S', label: '核心硬核写作者', hint: '保持高密度且有深度的持续表达' };
  }
  if (score >= 34 || postsCount >= 10 || totalWords >= 15_000) {
    return { grade: 'A+', label: '稳定进阶创作者', hint: '在喧嚣互联网坚持自己的更新节奏' };
  }
  if (score >= 16 || postsCount >= 4) {
    return { grade: 'A', label: '独立思考记录者', hint: '每篇都在认真留下可检索的思考' };
  }
  return { grade: 'B+', label: '数字自留地守望者', hint: '少而精，仍在独立域名上点亮灯塔' };
}

function buildAchievements({
  postsCount,
  totalWords,
  avgWords,
  activeMonths,
  longestPost,
  topHourBucket,
  weekendRatio,
  yearsSpan,
  totalAllTime,
  busiestMonth,
}) {
  const list = [];

  if (totalWords >= 50_000) {
    list.push({
      id: 'wordsmith',
      badge: 'W50K',
      title: '码字永动机',
      desc: `全年输出 ${totalWords.toLocaleString()} 字`,
      tier: 'legendary',
    });
  } else if (totalWords >= 10_000) {
    list.push({
      id: 'tenk-club',
      badge: 'W10K',
      title: '万字俱乐部',
      desc: `全年累计 ${totalWords.toLocaleString()} 字`,
      tier: 'epic',
    });
  }

  if (longestPost && longestPost.wordCount >= 4000) {
    list.push({
      id: 'deep-diver',
      badge: 'LONG',
      title: '长文深潜者',
      desc: `单篇最长 ${longestPost.wordCount.toLocaleString()} 字`,
      tier: 'legendary',
    });
  } else if (avgWords >= 1500 && postsCount >= 3) {
    list.push({
      id: 'craftsman',
      badge: 'CRAFT',
      title: '精酿长文手',
      desc: `篇均 ${avgWords.toLocaleString()} 字扎实输出`,
      tier: 'epic',
    });
  }

  if (activeMonths >= 9) {
    list.push({
      id: 'streak-master',
      badge: '9M+',
      title: '全勤长跑王',
      desc: `全年 ${activeMonths}/12 个月不断更`,
      tier: 'legendary',
    });
  } else if (busiestMonth && busiestMonth.count >= 5) {
    list.push({
      id: 'sprint',
      badge: `M${busiestMonth.month}`,
      title: '单月爆发星',
      desc: `${busiestMonth.month} 月单月狂写 ${busiestMonth.count} 篇`,
      tier: 'epic',
    });
  }

  if (topHourBucket === 'lateNight' || topHourBucket === 'night') {
    list.push({
      id: 'night-owl',
      badge: '00H',
      title: '午夜代码诗人',
      desc: '夜深人静时灵感最为汹涌',
      tier: 'epic',
    });
  } else if (topHourBucket === 'earlyMorning') {
    list.push({
      id: 'early-bird',
      badge: '06H',
      title: '晨光守望者',
      desc: '清晨第一缕光里敲下文字',
      tier: 'rare',
    });
  }

  if (yearsSpan && yearsSpan >= 5) {
    list.push({
      id: 'veteran',
      badge: `${yearsSpan}YR`,
      title: '独立博客老兵',
      desc: `跨越 ${yearsSpan} 年持续维护公开档案`,
      tier: 'legendary',
    });
  }

  if (weekendRatio >= 0.45 && postsCount >= 4) {
    list.push({
      id: 'weekend',
      badge: 'WKND',
      title: '周末沉淀家',
      desc: `${Math.round(weekendRatio * 100)}% 文章写于周末`,
      tier: 'rare',
    });
  }

  if (totalAllTime >= 100) {
    list.push({
      id: 'archivist',
      badge: '100+',
      title: '百篇档案馆',
      desc: `全站累计沉淀 ${totalAllTime} 篇公开记录`,
      tier: 'epic',
    });
  }

  if (list.length < 3) {
    list.push({
      id: 'indie-pioneer',
      badge: 'INDIE',
      title: '独立岛屿建造者',
      desc: '在独立域名上坚持 RSS 与纯文本自由',
      tier: 'rare',
    });
  }

  return list.slice(0, 6);
}

export function buildAnnualReport({
  siteUrl,
  meta,
  feedResult,
  searchItems = [],
  sitemapUrls = [],
  hydratedCount = 0,
  backfilledCount = 0,
  addedFromIndexOverride = null,
  pendingBatches = null,
  truncated = false,
  phase1BlockedBackfill = 0,
  phase1BlockedHydrate = 0,
  spikeStats = null,
  subrequestsUsed = null,
  subrequestBudget = null,
  year = TARGET_YEAR,
  timeZone = 'Asia/Shanghai',
}) {
  const parsedOrigin = new URL(siteUrl).origin;
  const host = new URL(siteUrl).hostname;

  const merged = mergeFeedAndSearchItems(feedResult?.items || [], searchItems);
  const addedFromIndex = addedFromIndexOverride ?? merged.addedFromIndex;
  const allItems = merged.items.map((item) => ({
    ...item,
    _zoned: toZonedParts(item.timestamp, timeZone),
  }));

  const itemsInYear = allItems.filter((item) => item._zoned.year === year);

  const oldestFeed = (feedResult?.items || [])
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp)[0];
  const feedLikelyTruncated =
    addedFromIndex === 0 &&
    backfilledCount === 0 &&
    (feedResult?.items?.length || 0) >= 10 &&
    Boolean(oldestFeed) &&
    toZonedParts(oldestFeed.timestamp, timeZone).year === year &&
    toZonedParts(oldestFeed.timestamp, timeZone).month >= 2;

  const sitemapArticles = sitemapUrls.filter((u) => isLikelyArticleUrl(u.loc, parsedOrigin));
  const sitemapInYear = sitemapArticles.filter(
    (u) => u.timestamp != null && toZonedParts(u.timestamp, timeZone).year === year,
  );

  const monthlyCounts = Array(12).fill(0);
  const monthlyWords = Array(12).fill(0);
  const weekdayCounts = Array(7).fill(0);
  const hourlyCounts = Array(24).fill(0);
  const dailyCounts = {};
  const dailyWords = {};
  const lengthBreakdown = { long: 0, medium: 0, short: 0 };
  const hourBuckets = {
    lateNight: 0,
    earlyMorning: 0,
    morning: 0,
    afternoon: 0,
    evening: 0,
    night: 0,
  };

  let totalWords = 0;
  let fullTextCount = 0;
  let clockSampleCount = 0;
  let longestPost = null;
  let latestClockItem = null;
  let latestClockScore = -1;
  let earliestClockItem = null;
  let earliestClockScore = Infinity;

  for (const item of itemsInYear) {
    const z = item._zoned;
    const wc = item.wordCount || 0;
    monthlyCounts[z.month - 1] += 1;
    monthlyWords[z.month - 1] += wc;
    weekdayCounts[z.weekday] += 1;
    dailyCounts[z.dateKey] = (dailyCounts[z.dateKey] || 0) + 1;
    dailyWords[z.dateKey] = (dailyWords[z.dateKey] || 0) + wc;

    if (wc >= 3000) lengthBreakdown.long += 1;
    else if (wc >= 1000) lengthBreakdown.medium += 1;
    else lengthBreakdown.short += 1;

    const hasClock = item.hasExactTime ?? hasExplicitClockTime(item.publishedAt);
    if (hasClock) {
      clockSampleCount += 1;
      hourlyCounts[z.hour] += 1;
      if (z.hour <= 5) hourBuckets.lateNight += 1;
      else if (z.hour <= 9) hourBuckets.earlyMorning += 1;
      else if (z.hour <= 12) hourBuckets.morning += 1;
      else if (z.hour <= 17) hourBuckets.afternoon += 1;
      else if (z.hour <= 21) hourBuckets.evening += 1;
      else hourBuckets.night += 1;

      const lateScore = (z.hour < 5 ? z.hour + 24 : z.hour) * 60 + z.minute;
      if (lateScore > latestClockScore) {
        latestClockScore = lateScore;
        latestClockItem = item;
      }
      const earlyScore = (z.hour < 5 ? z.hour + 24 : z.hour) * 60 + z.minute;
      if (earlyScore < earliestClockScore) {
        earliestClockScore = earlyScore;
        earliestClockItem = item;
      }
    }

    totalWords += wc;
    if (item.hasFullContent) fullTextCount += 1;
    if (!longestPost || wc > (longestPost.wordCount || 0)) {
      longestPost = item;
    }
  }

  const activeMonths = monthlyCounts.filter((c) => c > 0).length;
  let busiestMonthIndex = 0;
  for (let i = 1; i < 12; i += 1) {
    if (monthlyCounts[i] > monthlyCounts[busiestMonthIndex]) busiestMonthIndex = i;
  }

  const weekdayLabelsZh = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const weekdayShortZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  let busiestWeekdayIndex = 0;
  for (let i = 1; i < 7; i += 1) {
    if (weekdayCounts[i] > weekdayCounts[busiestWeekdayIndex]) busiestWeekdayIndex = i;
  }
  const busiestWeekday = itemsInYear.length
    ? {
        index: busiestWeekdayIndex,
        label: weekdayLabelsZh[busiestWeekdayIndex],
        shortLabel: weekdayShortZh[busiestWeekdayIndex],
        count: weekdayCounts[busiestWeekdayIndex],
      }
    : null;

  let peakHour = null;
  let peakHourCount = 0;
  hourlyCounts.forEach((cnt, h) => {
    if (cnt > peakHourCount) {
      peakHourCount = cnt;
      peakHour = h;
    }
  });

  let longestGapDays = 0;
  let longestGapPair = null;
  let avgIntervalDays = null;
  if (itemsInYear.length >= 2) {
    const gaps = [];
    for (let i = 1; i < itemsInYear.length; i += 1) {
      const days = Math.round((itemsInYear[i].timestamp - itemsInYear[i - 1].timestamp) / 86_400_000);
      gaps.push(Math.max(0, days));
      if (days > longestGapDays) {
        longestGapDays = days;
        longestGapPair = [itemsInYear[i - 1], itemsInYear[i]];
      }
    }
    avgIntervalDays = Math.max(1, Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length));
  }

  const bucketLabels = {
    lateNight: '深夜 (00:00–05:59)',
    earlyMorning: '清晨 (06:00–09:59)',
    morning: '上午 (10:00–12:59)',
    afternoon: '下午 (13:00–17:59)',
    evening: '傍晚 (18:00–21:59)',
    night: '夜间 (22:00–23:59)',
  };
  const sortedBuckets = Object.entries(hourBuckets).sort((a, b) => b[1] - a[1]);
  const topHourBucket = sortedBuckets[0]?.[1] > 0 ? sortedBuckets[0][0] : null;
  const weekendCount = weekdayCounts[0] + weekdayCounts[6];
  const weekendRatio = itemsInYear.length ? weekendCount / itemsInYear.length : 0;

  const isFullText = itemsInYear.length > 0 && fullTextCount >= Math.ceil(itemsInYear.length * 0.4);
  const avgWords = itemsInYear.length ? Math.round(totalWords / itemsInYear.length) : 0;

  const keywordPool = itemsInYear.length >= 3 ? itemsInYear : allItems;
  const keywords = extractKeywords(keywordPool, 10);
  const topics = extractHonestTopics(keywordPool, 8);

  const candidateYears = [
    ...allItems.map((i) => i._zoned.year),
    ...sitemapArticles
      .filter((u) => u.timestamp != null)
      .map((u) => toZonedParts(u.timestamp, timeZone).year),
    ...(meta.foundedYear ? [meta.foundedYear] : []),
  ].filter((y) => y >= 2000 && y <= year);
  const earliestYear = candidateYears.length ? Math.min(...candidateYears) : null;
  const totalAllTime = Math.max(allItems.length, sitemapArticles.length, merged.totalSearchItems);

  const persona = choosePersonaStamp({
    posts2026: itemsInYear.length,
    activeMonths,
    avgWords,
    topHourBucket,
    weekendRatio,
    isFullText,
    totalAllTime,
  });

  const simplifyPost = (item) =>
    item
      ? {
          title: item.title,
          link: item.link,
          date: item._zoned.dateKey,
          time: item.hasExactTime ?? hasExplicitClockTime(item.publishedAt) ? item._zoned.timeLabel : null,
          wordCount: item.wordCount || 0,
          categories: (item.categories || []).slice(0, 2),
          excerpt: item.excerpt || '',
        }
      : null;

  const readingMinutes = totalWords > 0 ? Math.max(1, Math.round(totalWords / 350)) : 0;
  const readingDurationLabel =
    readingMinutes >= 60
      ? `${Math.floor(readingMinutes / 60)} 小时 ${readingMinutes % 60} 分钟`
      : readingMinutes > 0
        ? `${readingMinutes} 分钟`
        : '—';

  const longestGap =
    longestGapPair && longestGapDays >= 7
      ? {
          days: longestGapDays,
          fromDate: longestGapPair[0]._zoned.dateKey,
          toDate: longestGapPair[1]._zoned.dateKey,
          prevPost: simplifyPost(longestGapPair[0]),
          resumePost: simplifyPost(longestGapPair[1]),
        }
      : null;

  const latestClockPost = simplifyPost(latestClockItem);
  const earliestClockPost =
    earliestClockItem && earliestClockItem !== latestClockItem
      ? simplifyPost(earliestClockItem)
      : null;

  const yearsSpan = earliestYear ? Math.max(1, year - earliestYear + 1) : null;
  const busiestMonthObj = itemsInYear.length
    ? { month: busiestMonthIndex + 1, count: monthlyCounts[busiestMonthIndex] }
    : null;

  const rank = computeWriterRank({
    postsCount: itemsInYear.length,
    totalWords,
    activeMonths,
    totalAllTime,
  });

  const achievements = buildAchievements({
    postsCount: itemsInYear.length,
    totalWords,
    avgWords,
    activeMonths,
    longestPost,
    topHourBucket,
    weekendRatio,
    yearsSpan,
    totalAllTime,
    busiestMonth: busiestMonthObj,
  });

  const sources = [];
  if (feedResult?.format) sources.push(String(feedResult.format).toUpperCase());
  if (addedFromIndex > 0) sources.push('站内全文索引');
  if (backfilledCount > 0) sources.push(`Sitemap 补全 ${backfilledCount} 篇`);
  if (hydratedCount > 0) sources.push('正文实时统计');

  let coverageNote;
  if (feedLikelyTruncated) {
    coverageNote = `RSS 仅公开最近 ${feedResult.items.length} 篇，已基于公开文章${
      hydratedCount > 0 ? '正文' : '摘要'
    }统计`;
  } else {
    coverageNote = `基于 ${sources.join(' + ') || '公开 Feed'} ${
      isFullText ? '全文精准统计' : '摘要估算'
    }`;
  }

  const hasPendingBackfill = Boolean(pendingBatches?.backfill?.length);
  const rssUnbackfilled = Boolean(feedLikelyTruncated && !hasPendingBackfill);
  const baseIncomplete = Boolean(rssUnbackfilled || truncated || hasPendingBackfill || phase1BlockedBackfill > 0);
  const spikeSummary = spikeStats || {
    spikeDetected: false,
    spikeCandidates: 0,
    spikeChecked: 0,
    spikeMatched: 0,
    spikeExcluded: 0,
    spikeUnverified: 0,
  };
  const pendingWithFlags = pendingBatches
    ? {
        ...pendingBatches,
        baseIncomplete: rssUnbackfilled,
        phase1BlockedBackfill,
        phase1BlockedHydrate,
        spike: spikeSummary,
      }
    : null;
  const phase1Complete = !baseIncomplete && phase1BlockedHydrate === 0;
  const phase1Confidence = !phase1Complete
    ? 'low'
    : spikeSummary.spikeUnverified > 0
      ? 'medium'
      : 'high';
  const phase1Completeness = pendingWithFlags
    ? null
    : {
        complete: phase1Complete,
        confidence: phase1Confidence,
        truncated: Boolean(truncated),
        rssUnbackfilled,
        failedBackfill: phase1BlockedBackfill,
        failedHydrate: phase1BlockedHydrate,
        failedBatches: 0,
        ...spikeSummary,
      };

  const wrappedFeed = {
    title: meta.title || feedResult?.title || host,
    site: siteUrl,
    avatar: meta.faviconDataUrl || '',
    earliestYear,
    incomplete: baseIncomplete,
    undated: 0,
    ...(pendingWithFlags ? { pending: pendingWithFlags } : {}),
    ...(phase1Completeness ? { completeness: phase1Completeness } : {}),
    posts: allItems
      .slice()
      .sort((a, b) => a.timestamp - b.timestamp)
      .map((item) => {
        const z = item._zoned;
        const hasClock = item.hasExactTime ?? hasExplicitClockTime(item.publishedAt);
        const hour = hasClock && !(z.hour === 0 && z.minute === 0) ? z.hour : undefined;
        return {
          date: z.dateKey,
          ...(hour != null ? { hour } : {}),
          title: item.title || '无题',
          href: item.link || '',
          words: item.wordCount || 0,
          summary: !item.hasFullContent,
          tags: Array.isArray(item.categories) ? item.categories.slice(0, 20) : [],
        };
      }),
  };

  return {
    version: 1,
    year,
    generatedAt: new Date().toISOString(),
    wrappedFeed,
    site: {
      url: siteUrl,
      host,
      title: meta.title || feedResult?.title || host,
      description: meta.description || '',
      generator: meta.generator || '独立博客',
      themeColor: meta.themeColor || '',
      favicon: meta.favicon || '',
      earliestYear,
      yearsSpan,
      totalArchivePosts: totalAllTime || null,
    },
    coverage: {
      feedFormat: feedResult?.format || 'none',
      sources,
      feedItemsScanned: feedResult?.items?.length || 0,
      searchItemsAdded: addedFromIndex,
      backfilledCount,
      hydratedCount,
      feedLikelyTruncated,
      sitemapUrlsInYear: sitemapInYear.length,
      isFullText,
      clockSampleCount,
      ...(spikeSummary.spikeDetected ? { spike: spikeSummary } : {}),
      ...(subrequestsUsed != null ? { subrequestsUsed } : {}),
      ...(subrequestBudget != null ? { subrequestBudget } : {}),
      note: coverageNote,
    },
    stats: {
      postsCount: itemsInYear.length,
      totalWords,
      avgWords,
      readingMinutes,
      readingDurationLabel,
      lengthBreakdown,
      wordAnalogy: wordAnalogy(totalWords),
      activeMonths,
      busiestMonth: busiestMonthObj,
      avgIntervalDays,
      longestGapDays,
      longestGap,
      firstPost: simplifyPost(itemsInYear[0]),
      latestPost: simplifyPost(itemsInYear.at(-1)),
      longestPost: simplifyPost(longestPost),
    },
    rhythm: {
      monthlyCounts,
      monthlyWords,
      weekdayCounts,
      busiestWeekday,
      hourlyCounts,
      peakHour,
      peakHourCount,
      latestClockPost,
      earliestClockPost,
      dailyCounts,
      dailyWords,
      hourBuckets,
      topHourBucket,
      topHourLabel: topHourBucket ? bucketLabels[topHourBucket] : '未记录具体时刻',
      weekendRatio: Number(weekendRatio.toFixed(2)),
    },
    keywords,
    topics,
    catalog: (itemsInYear.length ? itemsInYear : allItems).slice(-50).reverse().map(simplifyPost),
    highlights: (itemsInYear.length ? itemsInYear : allItems).slice(-6).reverse().map(simplifyPost),
    persona,
    rank,
    achievements,
  };
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

// Shared fetch limits aligned with Cloudflare Workers Free Plan's 50-subrequest budget.
// Every outbound fetch (including redirects) consumes from a single 45-subrequest budget per
// invocation, leaving 5 subrequests of headroom below Cloudflare's hard 50 limit.
// Any remaining articles beyond Phase 1's remaining budget flow into signed `/api/articles` batches.
export const DEFAULT_ANALYZE_LIMITS = Object.freeze({
  subrequestBudget: 45,
  maxHydratePosts: 28,
  maxSitemapBackfill: 26,
  maxArticleFetches: 36,
  batchSize: 20,
  maxExtraBackfill: 380,
  maxExtraHydrate: 380,
  maxSpikeProbes: 60,
  allowSpikeEarlyStop: true,
});

// Higher offline completion cap for background ranking cohort calibration (verifies full spike lists up to 500).
export const COHORT_ANALYZE_LIMITS = Object.freeze({
  ...DEFAULT_ANALYZE_LIMITS,
  maxExtraBackfill: 500,
  maxExtraHydrate: 500,
  maxSpikeProbes: 500,
  allowSpikeEarlyStop: false,
});

// When live mode caps spike-day candidates, spread probes across front, back, and middle
// so newest-first, oldest-first, and alphabetical sitemaps all get sampled fairly.
function selectSpikeProbes(list, cap) {
  if (list.length <= cap) return list;
  if (cap <= 0) return [];
  const headCount = Math.min(list.length, Math.ceil(cap * 0.4));
  const tailCount = Math.min(list.length - headCount, Math.ceil(cap * 0.4));
  const midCount = Math.max(0, cap - headCount - tailCount);
  const pickedIdx = new Set();
  const out = [];
  const add = (idx) => {
    if (idx >= 0 && idx < list.length && !pickedIdx.has(idx)) {
      pickedIdx.add(idx);
      out.push(list[idx]);
    }
  };
  for (let i = 0; i < headCount; i += 1) add(i);
  for (let i = list.length - tailCount; i < list.length; i += 1) add(i);
  if (midCount > 0) {
    const midStart = headCount;
    const midEnd = list.length - tailCount;
    const span = midEnd - midStart;
    for (let k = 0; k < midCount && span > 0; k += 1) {
      add(midStart + Math.floor(((k + 0.5) * span) / midCount));
    }
  }
  return out;
}

function sameSiteHostname(hostA, hostB) {
  const a = String(hostA || '').toLowerCase().replace(/^www\./, '');
  const b = String(hostB || '').toLowerCase().replace(/^www\./, '');
  return Boolean(a) && a === b;
}

function isRedirectedToSiteRoot(requestUrl, finalUrl) {
  try {
    const reqPath = new URL(requestUrl).pathname.replace(/\/+$/, '') || '/';
    const finPath = new URL(finalUrl).pathname.replace(/\/+$/, '') || '/';
    return reqPath !== '/' && (finPath === '/' || /^\/index\.html?$/i.test(finPath));
  } catch {
    return false;
  }
}

// Unified single-article fetcher, redirect-to-root guard, body parser, and failure classifier
// shared across Phase 1 Sitemap backfill, Phase 1 RSS hydrate, and Phase 2 `/api/articles` batches.
// Local to one collection/batch. Two successful shell conversions enable reuse for sibling URLs.
// A normal article or failed alternate view disables reuse for mixed directories.
async function fetchArticlePage(url, request, renderHints) {
  const parsed = new URL(url);
  const directory = parsed.origin + parsed.pathname.replace(/[^/]+\/?$/, '');
  const direct = renderHints.get(directory) >= 2;
  let alternate = direct;
  try {
    let res = await safeFetchText(url, { ...request, userAgent: direct ? GOOGLEBOT_UA : USER_AGENT });
    if (isRedirectedToSiteRoot(url, res.finalUrl)) {
      renderHints.set(directory, -1);
      return null;
    }
    let bodyInfo = inspectArticleBody(res.text);
    const shell = !bodyInfo.parseable && !bodyInfo.isChallengePage &&
      (bodyInfo.isLoadingShell || bodyInfo.wordCount === 0) &&
      /<(?:body|script|div)\b/i.test(res.text);
    if (!direct && shell && new URL(res.finalUrl).origin === parsed.origin &&
        !extractArticleMetadata(res.text, res.finalUrl).isListingPage) {
      alternate = true;
      res = await safeFetchText(res.finalUrl, { ...request, maxRedirects: 0, userAgent: GOOGLEBOT_UA });
      bodyInfo = inspectArticleBody(res.text);
    }
    const metadata = alternate || request.mode === 'backfill' ? extractArticleMetadata(res.text, res.finalUrl) : null;
    if (!alternate || new URL(res.finalUrl).origin !== parsed.origin || !bodyInfo.parseable || metadata?.isListingPage) {
      renderHints.set(directory, -1);
    } else if (renderHints.get(directory) !== -1) {
      renderHints.set(directory, (renderHints.get(directory) || 0) + 1);
    }
    return { res, bodyInfo, metadata };
  } catch (err) {
    if (alternate) {
      renderHints.set(directory, -1);
      // Only a fallback has already received a successful response with the normal UA.
      if (!direct && isResourceGoneHttp(err)) return null;
    }
    throw err;
  }
}

async function fetchAndParseSingleArticle(
  url,
  { mode, year, fallbackTimestamp = null, fetchImpl, assertHostname, budget, renderHints },
) {
  try {
    const page = await fetchArticlePage(url, {
      mode, maxBytes: 1.5 * 1024 * 1024, fetchImpl, assertHostname, budget, timeoutMs: 4500, maxRedirects: 2,
    }, renderHints);
    if (!page) return { outcome: 'blocked', fetched: true };
    const { res, bodyInfo, metadata: extracted } = page;
    if (mode === 'backfill') {
      if (extracted.isListingPage) {
        return { outcome: 'skipped', fetched: true, reason: 'listing', title: extracted.title };
      }
      const effectiveTs = extracted.timestamp ?? fallbackTimestamp;
      if (!extracted.title || !bodyInfo.parseable) {
        return { outcome: 'unparseable', fetched: true, title: extracted.title };
      }
      const zoned = effectiveTs != null ? toZonedParts(effectiveTs, 'Asia/Shanghai') : null;
      return {
        outcome: 'ok',
        fetched: true,
        matchedYear: Boolean(zoned && zoned.year === year),
        zoned,
        effectiveTs,
        finalUrl: res.finalUrl || url,
        bodyInfo,
        extracted,
      };
    }
    if (!bodyInfo.parseable) {
      return { outcome: 'unparseable', fetched: true };
    }
    return {
      outcome: 'ok',
      fetched: true,
      finalUrl: res.finalUrl || url,
      bodyInfo,
      tags: extractArticleTags(res.text),
      excerpt: extractArticleExcerpt(res.text),
    };
  } catch (err) {
    if (isResourceGoneHttp(err)) {
      return { outcome: 'gone', fetched: false, error: err };
    }
    if (isNonRetryableHttp(err)) {
      return { outcome: 'blocked', fetched: false, error: err };
    }
    return {
      outcome: 'retryable',
      fetched: false,
      error: err,
      budgetExhausted: err?.code === 'BUDGET_EXHAUSTED',
    };
  }
}

export async function fetchArticleBatchCore(options = {}) {
  const {
    siteOrigin,
    year = TARGET_YEAR,
    mode = 'backfill',
    items = [],
    fetchImpl = fetch,
    assertHostname = async () => {},
    subrequestBudget = DEFAULT_ANALYZE_LIMITS.subrequestBudget,
  } = options;

  if (mode !== 'backfill' && mode !== 'hydrate') {
    throw new Error('无效的分批抓取模式');
  }
  const normalizedSite = normalizeBlogUrl(siteOrigin);
  const originHost = new URL(normalizedSite).hostname;
  await assertHostname(originHost);

  const budget = createSubrequestBudget(subrequestBudget);
  const renderHints = new Map();
  const rawItems = Array.isArray(items) ? items.slice(0, DEFAULT_ANALYZE_LIMITS.batchSize) : [];
  const validItems = [];
  const seenUrls = new Set();
  for (const raw of rawItems) {
    const rawUrl = typeof raw === 'string' ? raw : raw?.url || raw?.loc || '';
    if (!rawUrl) continue;
    try {
      const normalized = normalizeBlogUrl(rawUrl);
      const parsed = new URL(normalized);
      if (!sameSiteHostname(parsed.hostname, originHost)) continue;
      if (seenUrls.has(normalized)) continue;
      seenUrls.add(normalized);
      validItems.push({
        url: normalized,
        timestamp: typeof raw === 'object' && raw && Number.isFinite(raw.timestamp) ? raw.timestamp : null,
      });
    } catch {
      // Skip invalid or disallowed URLs
    }
  }

  const posts = [];
  const updates = [];
  let fetched = 0;
  let parsed = 0;
  let skippedGone = 0;
  let blockedCount = 0;
  let unparseableCount = 0;
  const retryQueue = [];
  const failedItems = [];

  async function processOne(entry, allowRetry) {
    const r = await fetchAndParseSingleArticle(entry.url, {
      renderHints,
      mode,
      year,
      fallbackTimestamp: entry.timestamp,
      fetchImpl,
      assertHostname,
      budget,
    });
    if (r.fetched) fetched += 1;

    if (r.outcome === 'ok') {
      parsed += 1;
      if (mode === 'backfill') {
        if (r.matchedYear && r.zoned) {
          const hasClock =
            r.extracted.hasExactTime ?? hasExplicitClockTime(new Date(r.effectiveTs).toISOString());
          const hour = hasClock && !(r.zoned.hour === 0 && r.zoned.minute === 0) ? r.zoned.hour : undefined;
          posts.push({
            date: r.zoned.dateKey,
            ...(hour != null ? { hour } : {}),
            title: r.extracted.title,
            href: r.extracted.link || r.finalUrl || entry.url,
            words: r.bodyInfo.wordCount,
            summary: false,
            tags: Array.isArray(r.extracted.categories) ? r.extracted.categories.slice(0, 20) : [],
          });
        }
      } else {
        updates.push({
          href: entry.url,
          finalUrl: r.finalUrl || entry.url,
          words: r.bodyInfo.wordCount,
          summary: false,
          tags: Array.isArray(r.tags) ? r.tags.slice(0, 20) : [],
        });
      }
      return;
    }

    if (r.outcome === 'skipped') {
      skippedGone += 1;
      return;
    }
    if (r.outcome === 'unparseable') {
      unparseableCount += 1;
      return;
    }
    if (r.outcome === 'blocked') {
      blockedCount += 1;
      return;
    }
    if (r.outcome === 'gone') {
      // Retry 404/410 once in case an overloaded origin/WAF emitted a transient 404 before marking gone
      if (allowRetry && budget.remaining > 0) {
        retryQueue.push(entry);
        return;
      }
      skippedGone += 1;
      return;
    }
    if (allowRetry && !r.budgetExhausted && budget.remaining > 0) {
      retryQueue.push(entry);
    } else {
      failedItems.push(mode === 'backfill' ? { url: entry.url, timestamp: entry.timestamp } : entry.url);
    }
  }

  await runPool(validItems, 6, (entry) => processOne(entry, true));
  if (retryQueue.length) {
    await new Promise((r) => setTimeout(r, 150));
    await runPool(retryQueue, 3, (entry) => processOne(entry, false));
  }

  const totalFailed = failedItems.length + blockedCount + unparseableCount;
  return {
    mode,
    year,
    requested: validItems.length,
    fetched,
    parsed,
    skipped: skippedGone,
    blocked: blockedCount,
    unparseable: unparseableCount,
    retryableFailed: failedItems.length,
    failed: totalFailed,
    complete: totalFailed === 0,
    subrequestsUsed: budget.used,
    ...(failedItems.length ? { failedItems } : {}),
    ...(mode === 'backfill' ? { posts } : { updates }),
  };
}

export async function analyzeBlogCore(rawUrl, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const assertHostname = options.assertHostname || (async () => {});
  const onProgress = options.onProgress || (() => {});
  const year = options.year || TARGET_YEAR;
  const subrequestBudget = options.subrequestBudget ?? DEFAULT_ANALYZE_LIMITS.subrequestBudget;
  const maxHydratePosts = options.maxHydratePosts ?? DEFAULT_ANALYZE_LIMITS.maxHydratePosts;
  const maxSitemapBackfill = options.maxSitemapBackfill ?? DEFAULT_ANALYZE_LIMITS.maxSitemapBackfill;
  const maxArticleFetches = options.maxArticleFetches ?? DEFAULT_ANALYZE_LIMITS.maxArticleFetches;
  const batchSize = options.batchSize ?? DEFAULT_ANALYZE_LIMITS.batchSize;
  const maxExtraBackfill = options.maxExtraBackfill ?? DEFAULT_ANALYZE_LIMITS.maxExtraBackfill;
  const maxExtraHydrate = options.maxExtraHydrate ?? DEFAULT_ANALYZE_LIMITS.maxExtraHydrate;
  const maxSpikeProbes = options.maxSpikeProbes ?? DEFAULT_ANALYZE_LIMITS.maxSpikeProbes;
  const allowSpikeEarlyStop = options.allowSpikeEarlyStop ?? DEFAULT_ANALYZE_LIMITS.allowSpikeEarlyStop;

  const budget = createSubrequestBudget(subrequestBudget);
  const renderHints = new Map();
  const normalizedUrl = normalizeBlogUrl(rawUrl);
  const parsed = new URL(normalizedUrl);
  await assertHostname(parsed.hostname);

  onProgress({ stage: 'home', percent: 10, message: '正在前往你的博客…' });

  let homepageHtml = '';
  let effectiveUrl = normalizedUrl;
  try {
    const home = await safeFetchText(normalizedUrl, {
      timeoutMs: 10_000,
      fetchImpl,
      assertHostname,
      budget,
      maxRedirects: 3,
    });
    homepageHtml = home.text;
    effectiveUrl = home.finalUrl || normalizedUrl;
  } catch (error) {
    throw new Error(`无法访问博客首页（${error.message}），请确认网址可公网访问且未拦截抓取`);
  }

  const origin = new URL(effectiveUrl).origin;
  const directFeed = parseFeed(homepageHtml, effectiveUrl);
  const meta =
    directFeed && directFeed.items.length > 0
      ? {
          title: directFeed.title || new URL(effectiveUrl).hostname,
          description: '',
          generator: '独立博客',
          themeColor: '',
          favicon: '',
          feedLinks: [],
        }
      : extractHomepageMetadata(homepageHtml, effectiveUrl);

  onProgress({
    stage: 'feed',
    percent: 25,
    message: `找到《${meta.title}》了，正在翻看文章…`,
  });

  const declaredFeedUrls = meta.feedLinks
    .sort((a, b) => {
      const score = (t) => (t.includes('rss') || t.includes('atom') ? 0 : 1);
      return score(a.type) - score(b.type);
    })
    .map((f) => f.url)
    .filter((u, idx, arr) => arr.indexOf(u) === idx);
  const declaredFeedSet = new Set(declaredFeedUrls);
  const feedCandidates = [
    ...declaredFeedUrls,
    ...COMMON_FEED_PATHS.map((p) => new URL(p, origin).href),
  ].filter((u, idx, arr) => arr.indexOf(u) === idx);

  const countFeedInYear = (feed) =>
    (feed?.items || []).filter((it) => toZonedParts(it.timestamp, 'Asia/Shanghai').year === year).length;
  const countFeedFullText = (feed) =>
    (feed?.items || []).filter((it) => it.hasFullContent).length;
  const isFeedBetter = (candidate, current) => {
    if (!current) return true;
    const candYear = countFeedInYear(candidate);
    const currYear = countFeedInYear(current);
    if (candYear !== currYear) return candYear > currYear;
    if (candidate.items.length !== current.items.length) return candidate.items.length > current.items.length;
    return countFeedFullText(candidate) > countFeedFullText(current);
  };
  const isFeedLikelyTruncatedForYear = (feed) => {
    if (!feed || !feed.items?.length) return true;
    const oldestTs = feed.items.reduce((m, it) => Math.min(m, it.timestamp), Infinity);
    if (!Number.isFinite(oldestTs)) return true;
    if (toZonedParts(oldestTs, 'Asia/Shanghai').year < year) return false;
    return feed.items.length <= 25;
  };

  let bestFeed = directFeed && directFeed.items.length > 0 ? directFeed : null;
  let bestFeedUrl = bestFeed ? effectiveUrl : null;
  if (!bestFeed) {
    let extraDeclaredTried = 0;
    for (const candidate of feedCandidates.slice(0, 7)) {
      if (budget.remaining <= 0) break;
      // If the first valid feed looks truncated (e.g. Typecho `/index.php/feed/` returning only 10 items),
      // keep checking up to 3 other explicitly declared `<link rel="alternate">` feeds for a fuller archive.
      if (bestFeed) {
        if (!isFeedLikelyTruncatedForYear(bestFeed)) break;
        if (!declaredFeedSet.has(candidate) || extraDeclaredTried >= 3) continue;
        extraDeclaredTried += 1;
      }
      try {
        const res = await safeFetchText(candidate, {
          timeoutMs: 7000,
          fetchImpl,
          assertHostname,
          budget,
          maxRedirects: 2,
        });
        const parsedFeed = parseFeed(res.text, res.finalUrl);
        if (parsedFeed && parsedFeed.items.length > 0) {
          if (isFeedBetter(parsedFeed, bestFeed)) {
            bestFeed = parsedFeed;
            bestFeedUrl = res.finalUrl;
          }
          if (!isFeedLikelyTruncatedForYear(bestFeed)) break;
        }
      } catch (err) {
        if (err?.code === 'BUDGET_EXHAUSTED') break;
      }
    }
  }

  // WordPress paged RSS
  if (bestFeed && bestFeed.format === 'rss' && bestFeedUrl && meta.generator === 'WordPress') {
    const seenLinks = new Set(bestFeed.items.map((it) => it.link).filter(Boolean));
    const oldest = bestFeed.items.reduce((m, it) => Math.min(m, it.timestamp), Infinity);
    if (new Date(oldest).getUTCFullYear() >= year) {
      for (let page = 2; page <= 20; page += 1) {
        if (budget.remaining <= 10) break;
        try {
          const pagedUrl = new URL(bestFeedUrl);
          pagedUrl.searchParams.set('paged', String(page));
          const res = await safeFetchText(pagedUrl.href, {
            timeoutMs: 5500,
            fetchImpl,
            assertHostname,
            budget,
            maxRedirects: 2,
          });
          const next = parseFeed(res.text, res.finalUrl);
          if (!next || !next.items.length) break;
          const freshItems = next.items.filter((it) => !it.link || !seenLinks.has(it.link));
          if (!freshItems.length) break;
          for (const it of freshItems) {
            if (it.link) seenLinks.add(it.link);
          }
          bestFeed.items.push(...freshItems);
          const minTs = freshItems.reduce((m, it) => Math.min(m, it.timestamp), Infinity);
          if (new Date(minTs).getUTCFullYear() < year) break;
        } catch {
          break;
        }
      }
    }
  }

  onProgress({ stage: 'index', percent: 42, message: '正在翻找这一年的文章目录…' });

  const [searchItems, sitemapUrls, faviconDataUrl] = await Promise.all([
    (async () => {
      for (const p of COMMON_SEARCH_INDEX_PATHS) {
        if (budget.remaining <= 0) break;
        try {
          const res = await safeFetchText(new URL(p, origin).href, {
            timeoutMs: 6000,
            fetchImpl,
            assertHostname,
            budget,
            maxRedirects: 2,
          });
          const items = parseSearchIndex(res.text, res.finalUrl, { preferredLang: meta.lang });
          if (items.length >= 3) return items;
        } catch (err) {
          if (err?.code === 'BUDGET_EXHAUSTED') break;
        }
      }
      return [];
    })(),
    (async () => {
      for (const smPath of ['/sitemap.xml', '/sitemap_index.xml', '/post-sitemap.xml']) {
        if (budget.remaining <= 0) break;
        try {
          const res = await safeFetchText(new URL(smPath, origin).href, {
            timeoutMs: 5500,
            fetchImpl,
            assertHostname,
            budget,
            maxRedirects: 2,
          });
          const parsedSm = parseSitemap(res.text);
          if (parsedSm.urls.length) return parsedSm.urls;
          if (parsedSm.sitemaps.length) {
            const subUrls = [];
            const filteredSubs = parsedSm.sitemaps.filter((s) => !NON_POST_SITEMAP_RE.test(s));
            const picks = (filteredSubs.length ? filteredSubs : parsedSm.sitemaps)
              .sort((a, b) => (/post|zh|article/i.test(b) ? 1 : 0) - (/post|zh|article/i.test(a) ? 1 : 0))
              .slice(0, 2);
            for (const sub of picks) {
              if (budget.remaining <= 0) break;
              try {
                const subRes = await safeFetchText(sub, {
                  timeoutMs: 4500,
                  fetchImpl,
                  assertHostname,
                  budget,
                  maxRedirects: 2,
                });
                subUrls.push(...parseSitemap(subRes.text).urls);
              } catch (err) {
                if (err?.code === 'BUDGET_EXHAUSTED') break;
              }
            }
            if (subUrls.length) return subUrls;
          }
        } catch (err) {
          if (err?.code === 'BUDGET_EXHAUSTED') break;
        }
      }
      return [];
    })(),
    (async () => {
      const iconPool = [
        ...(meta.faviconCandidates || []),
        meta.favicon,
        bestFeed?.icon,
        new URL('/favicon.ico', origin).href,
      ].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);
      let oversizedFallback = '';
      for (const candidate of iconPool.slice(0, 5)) {
        if (budget.remaining <= 0) break;
        const got = await fetchFaviconDataUrl(candidate, { fetchImpl, assertHostname, budget, referer: origin });
        if (!got) continue;
        // Prefer compact icons (<= 64KB base64); if first hit is bulky, check remaining candidates for a smaller one
        if (got.length <= 64 * 1024) return got;
        if (!oversizedFallback || got.length < oversizedFallback.length) oversizedFallback = got;
      }
      return oversizedFallback;
    })(),
  ]);
  meta.faviconDataUrl = faviconDataUrl;

  if ((!bestFeed || !bestFeed.items.length) && !searchItems.length) {
    throw new Error('未在该博客发现公开的 RSS / Atom / JSON Feed，暂时无法自动生成年度报告');
  }

  const preMerged = mergeFeedAndSearchItems(bestFeed?.items || [], searchItems);
  const existingKeys = new Set(
    preMerged.items.map((it) => canonicalItemKey(it.link, it.title, it.publishedAt)),
  );

  // Backfill missing target-year articles from Sitemap when RSS doesn't reach prior years & no search.json filled the year
  let backfilledCount = 0;
  let backfillAttempts = 0;
  let phase1BlockedBackfill = 0;
  let pendingBackfill = [];
  let backfillTruncated = false;
  let spikeStats = {
    spikeDetected: false,
    spikeCandidates: 0,
    spikeChecked: 0,
    spikeMatched: 0,
    spikeExcluded: 0,
    spikeUnverified: 0,
  };
  const oldestMerged = preMerged.items[0];
  const oldestZoned = oldestMerged ? toZonedParts(oldestMerged.timestamp, 'Asia/Shanghai') : null;
  const needsSitemapBackfill =
    preMerged.addedFromIndex === 0 &&
    oldestZoned &&
    oldestZoned.year >= year;

  if (needsSitemapBackfill && sitemapUrls.length && options.hydrateArticles !== false) {
    const rssProfile = inferRssUrlProfile(bestFeed?.items || [], origin);
    const seenSmKeys = new Set();
    const rawMissingSmUrls = [];
    for (const u of sitemapUrls) {
      if (
        !isLikelyArticleUrl(u.loc, origin, rssProfile) ||
        u.timestamp == null ||
        toZonedParts(u.timestamp, 'Asia/Shanghai').year !== year
      ) {
        continue;
      }
      const key = canonicalItemKey(u.loc, '', '');
      if (existingKeys.has(key) || seenSmKeys.has(key)) continue;
      seenSmKeys.add(key);
      rawMissingSmUrls.push(u);
    }

    // Detect bulk-rebuilt sitemap <lastmod> spike days (e.g. site rebuild updating 200+ old posts to one day).
    // Always prioritize genuine non-spike dates first, preserve/stratify spike-day probes according to mode,
    // and never fall back to a bulk-refreshed <lastmod> when HTML lacks an explicit publish date.
    const dayCounts = new Map();
    for (const u of rawMissingSmUrls) {
      const dk = toZonedParts(u.timestamp, 'Asia/Shanghai').dateKey;
      dayCounts.set(dk, (dayCounts.get(dk) || 0) + 1);
    }
    const spikeDays = new Set();
    if (rawMissingSmUrls.length >= 20) {
      for (const [dk, cnt] of dayCounts) {
        if (cnt >= 15 && cnt / rawMissingSmUrls.length >= 0.4) spikeDays.add(dk);
      }
    }
    const normalSmUrls = rawMissingSmUrls
      .filter((u) => !spikeDays.has(toZonedParts(u.timestamp, 'Asia/Shanghai').dateKey))
      .sort((a, b) => b.timestamp - a.timestamp)
      .map((u) => ({ loc: u.loc, timestamp: u.timestamp, isSpike: false }));
    const rawSpikeSmUrls = rawMissingSmUrls
      .filter((u) => spikeDays.has(toZonedParts(u.timestamp, 'Asia/Shanghai').dateKey))
      .map((u) => ({ loc: u.loc, timestamp: null, isSpike: true }));
    const spikeSmUrls = selectSpikeProbes(rawSpikeSmUrls, maxSpikeProbes);
    const spikeDroppedByProbeCap = Math.max(0, rawSpikeSmUrls.length - spikeSmUrls.length);

    const allMissingSmUrls = [...normalSmUrls, ...spikeSmUrls];

    const maxTotalBackfill = maxSitemapBackfill + maxExtraBackfill;
    const phase1BackfillCap = Math.max(0, Math.min(maxSitemapBackfill, maxArticleFetches, budget.remaining));
    const missingSmUrls = allMissingSmUrls.slice(0, phase1BackfillCap);
    const deferredNormalBackfill = [];
    const deferredSpikeBackfill = [];
    let phase1SpikeChecked = 0;
    let phase1SpikeMatched = 0;
    let phase1SpikeExcluded = 0;
    let phase1SpikeUnverified = 0;

    if (missingSmUrls.length) {
      backfillAttempts = missingSmUrls.length;
      let done = 0;
      await runPool(missingSmUrls, 6, async (entry) => {
        const r = await fetchAndParseSingleArticle(entry.loc, {
          renderHints,
          mode: 'backfill',
          year,
          fallbackTimestamp: entry.timestamp,
          fetchImpl,
          assertHostname,
          budget,
        });
        if (r.outcome === 'ok') {
          if (entry.isSpike) phase1SpikeChecked += 1;
          if (r.matchedYear && r.effectiveTs != null) {
            preMerged.items.push({
              title: r.extracted.title,
              link: r.extracted.link,
              publishedAt: new Date(r.effectiveTs).toISOString(),
              timestamp: r.effectiveTs,
              hasExactTime: r.extracted.hasExactTime,
              categories: r.extracted.categories,
              wordCount: r.bodyInfo.wordCount,
              excerpt: r.extracted.excerpt || '',
              hasFullContent: true,
              source: 'sitemap-backfill',
            });
            backfilledCount += 1;
            if (entry.isSpike) phase1SpikeMatched += 1;
          } else if (entry.isSpike) {
            phase1SpikeExcluded += 1;
          }
        } else if (r.outcome === 'skipped') {
          if (entry.isSpike) {
            phase1SpikeChecked += 1;
            phase1SpikeExcluded += 1;
          }
        } else if (r.outcome === 'blocked' || r.outcome === 'unparseable') {
          phase1BlockedBackfill += 1;
          if (entry.isSpike) phase1SpikeUnverified += 1;
        } else {
          // Both transient errors AND first-attempt 404/410 defer to Phase 2 for confirmation without burning Phase 1 budget
          const targetQueue = entry.isSpike ? deferredSpikeBackfill : deferredNormalBackfill;
          targetQueue.push({ url: entry.loc, timestamp: entry.timestamp });
        }
        done += 1;
        if (r.fetched) {
          onProgress({
            stage: 'backfill',
            percent: 45 + Math.round((done / missingSmUrls.length) * 20),
            current: done,
            total: missingSmUrls.length,
            articleTitle: r.extracted?.title || r.title || entry.loc,
            message: '正在收齐这一年的文章…',
          });
        }
      });
      preMerged.items.sort((a, b) => a.timestamp - b.timestamp);
    }

    const remainingBackfillPool = allMissingSmUrls.slice(phase1BackfillCap);
    // Early-stop remaining spike probes ONLY when allowed (live mode) and Phase 1 verified >=10 spikes with 0 matches
    const skipRemainingSpikes =
      allowSpikeEarlyStop && phase1SpikeChecked >= 10 && phase1SpikeMatched === 0;
    const spikeSkippedByEarlyStop = skipRemainingSpikes
      ? remainingBackfillPool.filter((u) => u.isSpike).length + deferredSpikeBackfill.length
      : 0;
    const activeDeferredSpike = skipRemainingSpikes ? [] : deferredSpikeBackfill;
    const filteredRemainingPool = skipRemainingSpikes
      ? remainingBackfillPool.filter((u) => !u.isSpike)
      : remainingBackfillPool;
    const extraBackfillCap = maxExtraBackfill > 0 ? Math.max(0, maxTotalBackfill - phase1BackfillCap) : 0;
    const queuedPool = extraBackfillCap > 0 ? filteredRemainingPool.slice(0, extraBackfillCap) : [];
    const droppedPool = filteredRemainingPool.slice(queuedPool.length);
    const droppedNormalCount = droppedPool.filter((u) => !u.isSpike).length;
    const droppedSpikeCount = droppedPool.filter((u) => u.isSpike).length;
    backfillTruncated = droppedNormalCount > 0 || (!allowSpikeEarlyStop && droppedSpikeCount > 0);
    const queuedNormalBackfill = queuedPool
      .filter((u) => !u.isSpike)
      .map((u) => ({ url: u.loc, timestamp: u.timestamp }));
    const queuedSpikeBackfill = queuedPool
      .filter((u) => u.isSpike)
      .map((u) => ({ url: u.loc, timestamp: null }));
    pendingBackfill = [
      ...deferredNormalBackfill,
      ...queuedNormalBackfill,
      ...activeDeferredSpike,
      ...queuedSpikeBackfill,
    ];

    spikeStats = {
      spikeDetected: rawSpikeSmUrls.length > 0,
      spikeCandidates: rawSpikeSmUrls.length,
      spikeChecked: phase1SpikeChecked,
      spikeMatched: phase1SpikeMatched,
      spikeExcluded: phase1SpikeExcluded,
      spikeUnverified:
        spikeDroppedByProbeCap + spikeSkippedByEarlyStop + droppedSpikeCount + phase1SpikeUnverified,
    };
  }

  // Hydrate full-text word counts within remaining Phase 1 budget, transferring unused Phase 1 capacity to Phase 2
  const preItemsInYear = preMerged.items.filter(
    (it) => toZonedParts(it.timestamp, 'Asia/Shanghai').year === year,
  );
  const allNeedHydration =
    options.hydrateArticles === false
      ? []
      : preItemsInYear.filter(
          (it) => !it.hasFullContent && it.source !== 'sitemap-backfill' && it.link && !isHashRoutedUrl(it.link),
        );
  const maxTotalHydrate = maxHydratePosts + maxExtraHydrate;
  const hydrateAllowance = Math.max(
    0,
    Math.min(maxHydratePosts, Math.max(0, maxArticleFetches - backfillAttempts), budget.remaining),
  );
  const needHydration = hydrateAllowance > 0 ? allNeedHydration.slice(-hydrateAllowance) : [];
  const deferredHydrate = [];

  let hydratedCount = 0;
  let phase1BlockedHydrate = 0;
  if (needHydration.length > 0) {
    let done = 0;
    await runPool(needHydration, 6, async (item) => {
      try {
        const r = await fetchAndParseSingleArticle(item.link, {
          renderHints,
          mode: 'hydrate',
          year,
          fetchImpl,
          assertHostname,
          budget,
        });
        if (r.outcome === 'ok') {
          if (r.bodyInfo.wordCount > (item.wordCount || 0)) {
            item.wordCount = r.bodyInfo.wordCount;
            hydratedCount += 1;
          }
          item.hasFullContent = true;
          if (!item.excerpt && r.excerpt) {
            item.excerpt = r.excerpt;
          }
          if (!item.categories?.length && r.tags?.length) {
            item.categories = r.tags;
          }
        } else if (r.outcome === 'blocked' || r.outcome === 'unparseable') {
          phase1BlockedHydrate += 1;
        } else {
          // Both transient errors AND first-attempt 404/410 defer to Phase 2 for confirmation
          deferredHydrate.push(item.link);
        }
      } finally {
        done += 1;
        onProgress({
          stage: 'hydrate',
          percent: 65 + Math.round((done / needHydration.length) * 28),
          current: done,
          total: needHydration.length,
          articleTitle: item.title,
          message: '正在逐篇细读你的文章…',
        });
      }
    });
  } else if (preItemsInYear.length > 0 && !pendingBackfill.length) {
    // Emit a quick burst of real 2026 titles so the editorial scanner feels alive even on instant search.json blogs
    const sampleTitles = preItemsInYear.slice(-6).map((it) => it.title);
    sampleTitles.forEach((title, idx) => {
      onProgress({
        stage: 'scan',
        percent: 65 + Math.round(((idx + 1) / sampleTitles.length) * 28),
        current: idx + 1,
        total: preItemsInYear.length,
        articleTitle: title,
        message: '正在整理这一年的文章…',
      });
    });
  }

  const remainingHydratePool = allNeedHydration.slice(0, allNeedHydration.length - needHydration.length);
  const extraHydrateCap = maxExtraHydrate > 0 ? Math.max(0, maxTotalHydrate - needHydration.length) : 0;
  const hydrateTruncated = remainingHydratePool.length > extraHydrateCap;
  const remainingHydrate = extraHydrateCap > 0
    ? remainingHydratePool.slice(-extraHydrateCap).map((it) => it.link)
    : [];
  const pendingHydrate = [...deferredHydrate, ...remainingHydrate];

  const truncated = backfillTruncated || hydrateTruncated;
  const pendingBatches =
    pendingBackfill.length || pendingHydrate.length
      ? {
          origin,
          year,
          batchSize,
          truncated,
          allowSpikeEarlyStop: Boolean(allowSpikeEarlyStop),
          totalItems: pendingBackfill.length + pendingHydrate.length,
          backfill: pendingBackfill,
          hydrate: pendingHydrate,
        }
      : null;

  onProgress({
    stage: pendingBatches ? 'backfill' : 'compile',
    percent: pendingBatches ? 65 : 96,
    message: pendingBatches
      ? (pendingBackfill.length ? '正在收齐这一年的文章…' : '正在逐篇细读你的文章…')
      : `正在装订你的 ${year} 年度报告…`,
  });

  return buildAnnualReport({
    siteUrl: effectiveUrl,
    meta,
    feedResult: {
      format: bestFeed?.format || 'search-index',
      title: bestFeed?.title || '',
      items: preMerged.items,
    },
    searchItems: [],
    sitemapUrls,
    hydratedCount,
    backfilledCount,
    addedFromIndexOverride: preMerged.addedFromIndex,
    pendingBatches,
    truncated,
    phase1BlockedBackfill,
    phase1BlockedHydrate,
    spikeStats,
    subrequestsUsed: budget.used,
    subrequestBudget: budget.limit,
    year,
  });
}
