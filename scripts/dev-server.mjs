#!/usr/bin/env node
/**
 * Zero-dependency local dev server for Blog Wrapped (`public/` + `/api/report` & `/api/articles`).
 * Mirrors Cloudflare Pages Functions locally with an ephemeral random signing secret.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { analyzeBlog, fetchArticleBatch, normalizeBlogUrl } from './analyze-blog.mjs';
import { canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS } from '../functions/_lib/blog-analyzer-core.js';
import {
  addRecentBlog,
  computeBatchCacheHash,
  hasPhase1BlockedArticles,
  hydrateFeedFromPersistentBatches,
  MAX_SHOWCASE_CARDS,
  normalizeSiteDomain,
  readPersistentBatch,
  readPersistentReport,
  readRecentBlogs,
  removeRecentBlog,
  REPORT_FRESH_TTL_MS,
  slimFeedForYear,
  writePersistentBatch,
  writePersistentReport,
} from '../functions/_lib/report-cache.js';
import {
  buildPublicConfig,
  isBlockedBlog,
  parseBlockedBlogs,
  parseExampleBlogs,
  toShareBlogParam,
} from '../functions/_lib/site-config.js';
import {
  BATCH_TOKEN_TTL_MS,
  canonicalizeBatchItems,
  SHOWCASE_TOKEN_TTL_MS,
  signBatchToken,
  signPendingBatches,
  signShowcaseToken,
  verifyBatchToken,
  verifyShowcaseToken,
} from '../functions/_lib/batch-token.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CACHE_DIR = path.resolve(process.env.CACHE_DIR || path.join(ROOT, '.cache', 'reports'));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4321);

const REPORT_CACHE_TTL_MS = REPORT_FRESH_TTL_MS; // 24h persistent disk cache
const articlesCache = new Map();
const refreshingKeys = new Set();
const SITE_DOMAIN = normalizeSiteDomain(process.env.SITE_DOMAIN || '');
const SIGNING_SECRET =
  process.env.BATCH_SIGNING_SECRET && process.env.BATCH_SIGNING_SECRET.trim().length >= 16
    ? process.env.BATCH_SIGNING_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

function diskFilePath(key) {
  const hash = crypto.createHash('sha256').update(key).digest('hex');
  return path.join(CACHE_DIR, `${hash}.json`);
}

const diskReportStore = {
  async get(key) {
    try {
      const file = diskFilePath(key);
      if (!fs.existsSync(file)) return null;
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  },
  async put(key, value) {
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      const file = diskFilePath(key);
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, value, 'utf8');
      fs.renameSync(tmp, file);
    } catch {}
  },
};

function scheduleBackgroundRefresh(rawUrl, canonicalKey, targetYear) {
  const dedup = `${canonicalKey}#${targetYear}`;
  if (refreshingKeys.has(dedup)) return;
  refreshingKeys.add(dedup);
  analyzeBlog(rawUrl, { year: targetYear, ...DEFAULT_ANALYZE_LIMITS })
    .then(async (fresh) => {
      if (!hasPhase1BlockedArticles(fresh)) {
        await writePersistentReport(diskReportStore, canonicalKey, targetYear, fresh);
        console.log(`[cache] Refreshed 24h disk cache for ${canonicalKey} (${targetYear})`);
      }
    })
    .catch((err) => {
      console.warn(`[cache] Background refresh failed for ${canonicalKey}: ${err?.message || err}`);
    })
    .finally(() => {
      refreshingKeys.delete(dedup);
    });
}

async function attachSignedPending(report, { normalizedUrl = '', targetYear = 2026 } = {}) {
  if (!report?.wrappedFeed) return report;
  const nextFeed = SITE_DOMAIN
    ? { ...report.wrappedFeed, serviceDomain: SITE_DOMAIN }
    : { ...report.wrappedFeed };

  const postsInYear = Array.isArray(nextFeed.posts)
    ? nextFeed.posts.filter((p) => String(p.date || '').startsWith(`${targetYear}-`)).length
    : 0;
  if (normalizedUrl && !hasPhase1BlockedArticles(report) && postsInYear >= 6) {
    const blocked = parseBlockedBlogs(process.env.BLOCKED_BLOGS);
    const blogSlug = toShareBlogParam(normalizedUrl);
    const pinned = parseExampleBlogs(process.env.EXAMPLE_BLOGS);
    const isPinned = pinned.some((p) => p.blog.toLowerCase() === blogSlug.toLowerCase());
    if (!isPinned && !isBlockedBlog(normalizedUrl, blocked)) {
      try {
        const exp = Date.now() + SHOWCASE_TOKEN_TTL_MS;
        const sig = await signShowcaseToken({ blog: normalizedUrl, year: targetYear, exp, secret: SIGNING_SECRET });
        const recent = await readRecentBlogs(diskReportStore, targetYear);
        nextFeed.showcaseToken = { blog: blogSlug, year: targetYear, exp, sig };
        nextFeed.showcased = recent.some((r) => r.blog.toLowerCase() === blogSlug.toLowerCase());
      } catch {}
    }
  }

  if (!nextFeed.pending) {
    return { ...report, wrappedFeed: nextFeed };
  }
  const signedPending = await signPendingBatches(nextFeed.pending, { secret: SIGNING_SECRET });
  return {
    ...report,
    wrappedFeed: {
      ...nextFeed,
      pending: signedPending,
    },
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg']);

function cacheControlFor(urlPath) {
  if (urlPath.startsWith('/fonts/')) return 'public, max-age=31536000, immutable';
  if (urlPath.endsWith('.mp3')) return 'public, max-age=2592000';
  return 'no-cache';
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(body.length),
  });
  res.end(body);
}

function writeSse(res, event, data) {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

async function handleReportApi(req, res, parsedUrl) {
  const startedAt = performance.now();
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  const rawTarget = (parsedUrl.searchParams.get('url') || '').trim();
  const forceRefresh = parsedUrl.searchParams.get('refresh') === '1';
  const wantStream = parsedUrl.searchParams.get('stream') === '1';
  const rawYear = Number(parsedUrl.searchParams.get('year'));
  const targetYear = Number.isInteger(rawYear) && rawYear >= 1990 && rawYear <= 2030 ? rawYear : 2026;

  if (!rawTarget) {
    sendJson(res, 400, { error: '请提供有效的博客网址 (?url=...)' });
    return;
  }

  let normalizedTarget;
  try {
    normalizedTarget = normalizeBlogUrl(rawTarget);
  } catch (error) {
    sendJson(res, 400, { error: error.message || '博客网址格式不正确' });
    return;
  }

  const canonicalKey = canonicalBlogCacheKey(normalizedTarget);
  const cached = await readPersistentReport(diskReportStore, canonicalKey, targetYear);
  const canUseDiskCache = cached?.report && (forceRefresh ? cached.withinCooldown : !cached.stale);
  if (canUseDiskCache) {
    const signedReport = await attachSignedPending(cached.report, { normalizedUrl: normalizedTarget, targetYear });
    const hasPending = Boolean(signedReport?.wrappedFeed?.pending?.batches?.length);
    const elapsed = (performance.now() - startedAt).toFixed(1);
    console.log(`[api] GET /api/report?url=${rawTarget}${wantStream ? '&stream=1' : ''} -> 200 (disk${forceRefresh ? '-cooldown' : ''}) ${elapsed}ms`);
    if (wantStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      if (hasPending) {
        writeSse(res, 'progress', {
          stage: 'cache',
          percent: 62,
          message: '正在收齐这一年的文章…',
        });
      } else {
        const sample = (signedReport.highlights || []).slice(0, 4);
        for (let i = 0; i < sample.length; i += 1) {
          writeSse(res, 'progress', {
            stage: 'cache',
            percent: 35 + i * 16,
            articleTitle: sample[i].title,
            message: '正在为你翻开年度报告…',
          });
        }
      }
      writeSse(res, 'complete', { report: signedReport, cached: true });
      res.end();
      return;
    }
    sendJson(res, 200, { report: signedReport, cached: true });
    return;
  }

  if (wantStream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    try {
      const report = await analyzeBlog(rawTarget, {
        year: targetYear,
        ...DEFAULT_ANALYZE_LIMITS,
        onProgress: (info) => writeSse(res, 'progress', info),
      });
      if (!hasPhase1BlockedArticles(report)) {
        await writePersistentReport(diskReportStore, canonicalKey, targetYear, report);
      }
      const signedReport = await attachSignedPending(report, { normalizedUrl: normalizedTarget, targetYear });
      const elapsed = Math.round(performance.now() - startedAt);
      console.log(
        `[api] SSE /api/report?url=${rawTarget} -> 200 (${report.stats.postsCount} posts, ${report.stats.totalWords} words, subreq=${report.coverage.subrequestsUsed}) ${elapsed}ms`,
      );
      writeSse(res, 'complete', { report: signedReport, cached: false });
    } catch (error) {
      const elapsed = Math.round(performance.now() - startedAt);
      console.warn(`[api] SSE /api/report?url=${rawTarget} -> error (${error.message}) ${elapsed}ms`);
      writeSse(res, 'error', { error: error.message || '无法分析该博客网址' });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return;
  }

  try {
    const report = await analyzeBlog(rawTarget, {
      year: targetYear,
      ...DEFAULT_ANALYZE_LIMITS,
    });
    if (!hasPhase1BlockedArticles(report)) {
      await writePersistentReport(diskReportStore, canonicalKey, targetYear, report);
    }
    const signedReport = await attachSignedPending(report, { normalizedUrl: normalizedTarget, targetYear });
    const elapsed = Math.round(performance.now() - startedAt);
    console.log(
      `[api] GET /api/report?url=${rawTarget} -> 200 (${report.stats.postsCount} posts, ${report.stats.totalWords} words, subreq=${report.coverage.subrequestsUsed}) ${elapsed}ms`,
    );
    sendJson(res, 200, { report: signedReport, cached: false });
  } catch (error) {
    const elapsed = Math.round(performance.now() - startedAt);
    console.warn(`[api] GET /api/report?url=${rawTarget} -> 422 (${error.message}) ${elapsed}ms`);
    sendJson(res, 422, { error: error.message || '无法分析该博客网址' });
  }
}

async function handleArticlesApi(req, res) {
  const startedAt = performance.now();
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: '仅支持 POST 请求' });
    return;
  }

  let rawBody = '';
  for await (const chunk of req) {
    rawBody += chunk;
    if (rawBody.length > 32 * 1024) {
      sendJson(res, 413, { error: '请求体过大' });
      return;
    }
  }

  let body;
  try {
    body = JSON.parse(rawBody || '{}');
  } catch {
    sendJson(res, 400, { error: '请求体不是合法的 JSON' });
    return;
  }

  const mode = body.mode;
  if (mode !== 'backfill' && mode !== 'hydrate') {
    sendJson(res, 400, { error: '无效的抓取模式' });
    return;
  }

  const rawYear = Number(body.year);
  const year = Number.isInteger(rawYear) && rawYear >= 1990 && rawYear <= 2030 ? rawYear : 2026;
  const forceRefresh = body.refresh === true;

  let normalizedSite;
  try {
    normalizedSite = normalizeBlogUrl(String(body.siteOrigin || '').trim());
  } catch (err) {
    sendJson(res, 400, { error: err.message || '站点地址无效' });
    return;
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    sendJson(res, 400, { error: '请提供待抓取的文章列表' });
    return;
  }

  const items = canonicalizeBatchItems(mode, body.items, DEFAULT_ANALYZE_LIMITS.batchSize);
  const verification = await verifyBatchToken({
    siteOrigin: normalizedSite,
    year,
    mode,
    items,
    exp: body.exp,
    sig: body.sig,
    secret: SIGNING_SECRET,
  });
  if (!verification.ok) {
    sendJson(res, 403, { error: verification.reason || '批次签名校验失败' });
    return;
  }

  const batchHash = await computeBatchCacheHash({
    mode,
    year,
    siteOrigin: normalizedSite,
    items,
  });
  const cacheKey = batchHash;
  const cached = !forceRefresh
    ? articlesCache.get(cacheKey)?.expiresAt > Date.now()
      ? articlesCache.get(cacheKey).result
      : await readPersistentBatch(diskReportStore, batchHash)
    : null;
  if (cached) {
    const elapsed = (performance.now() - startedAt).toFixed(1);
    console.log(`[api] POST /api/articles (${mode}, ${items.length}) -> 200 (disk-cached) ${elapsed}ms`);
    sendJson(res, 200, { ...cached, cached: true });
    return;
  }

  try {
    const result = await fetchArticleBatch({
      siteOrigin: normalizedSite,
      year,
      mode,
      items,
      subrequestBudget: DEFAULT_ANALYZE_LIMITS.subrequestBudget,
    });
    let retryBatch = null;
    if (result.retryableFailed > 0 && Array.isArray(result.failedItems) && result.failedItems.length) {
      const retryItems = canonicalizeBatchItems(mode, result.failedItems, DEFAULT_ANALYZE_LIMITS.batchSize);
      const retryExp = Date.now() + BATCH_TOKEN_TTL_MS;
      const retrySig = await signBatchToken({
        siteOrigin: normalizedSite,
        year,
        mode,
        items: retryItems,
        exp: retryExp,
        secret: SIGNING_SECRET,
      });
      retryBatch = { mode, items: retryItems, exp: retryExp, sig: retrySig };
    }
    if (result.complete) {
      articlesCache.set(cacheKey, { expiresAt: Date.now() + REPORT_CACHE_TTL_MS, result });
      await writePersistentBatch(diskReportStore, batchHash, result);
    }
    const elapsed = Math.round(performance.now() - startedAt);
    console.log(
      `[api] POST /api/articles (${mode}, ${result.fetched}/${result.requested}, failed=${result.failed}, subreq=${result.subrequestsUsed}) -> 200 ${elapsed}ms`,
    );
    sendJson(res, 200, { ...result, ...(retryBatch ? { retryBatch } : {}), cached: false });
  } catch (error) {
    const elapsed = Math.round(performance.now() - startedAt);
    console.warn(`[api] POST /api/articles (${mode}) -> 422 (${error.message}) ${elapsed}ms`);
    sendJson(res, 422, { error: error.message || '暂时无法补全文章数据' });
  }
}

async function handleShowcaseApi(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: '仅支持 POST 请求' });
    return;
  }
  let rawBody = '';
  for await (const chunk of req) {
    rawBody += chunk;
    if (rawBody.length > 4096) {
      sendJson(res, 413, { error: '请求体过大' });
      return;
    }
  }
  let body;
  try {
    body = JSON.parse(rawBody || '{}');
  } catch {
    sendJson(res, 400, { error: '请求体不是合法的 JSON' });
    return;
  }
  const rawBlog = String(body.blog || '').trim();
  const rawYear = Number(body.year);
  const year = Number.isInteger(rawYear) && rawYear >= 1990 && rawYear <= 2030 ? rawYear : 2026;
  const action = body.action === 'remove' ? 'remove' : 'add';
  let normalizedUrl;
  try {
    normalizedUrl = normalizeBlogUrl(rawBlog);
  } catch (err) {
    sendJson(res, 400, { error: err.message || '博客地址无效' });
    return;
  }
  const verified = await verifyShowcaseToken({
    blog: normalizedUrl,
    year,
    exp: body.exp,
    sig: body.sig,
    secret: SIGNING_SECRET,
  });
  if (!verified.ok) {
    sendJson(res, 403, { error: verified.reason || '签名校验失败' });
    return;
  }
  const blogSlug = toShareBlogParam(normalizedUrl);
  const host = new URL(normalizedUrl).host.toLowerCase();
  if (action === 'remove') {
    await removeRecentBlog(diskReportStore, year, blogSlug);
    sendJson(res, 200, { ok: true, showcased: false });
    return;
  }
  const blocked = parseBlockedBlogs(process.env.BLOCKED_BLOGS);
  if (isBlockedBlog(normalizedUrl, blocked)) {
    sendJson(res, 403, { error: '该博客暂不支持展示到首页' });
    return;
  }
  const pinned = parseExampleBlogs(process.env.EXAMPLE_BLOGS);
  if (pinned.some((p) => p.blog.toLowerCase() === blogSlug.toLowerCase())) {
    sendJson(res, 200, { ok: true, showcased: true, pinned: true });
    return;
  }
  const canonicalKey = canonicalBlogCacheKey(normalizedUrl);
  const cached = await readPersistentReport(diskReportStore, canonicalKey, year);
  if (!cached?.report?.wrappedFeed) {
    sendJson(res, 409, { error: '请先重新生成年报后再试' });
    return;
  }
  await addRecentBlog(diskReportStore, year, { blog: blogSlug, host });
  sendJson(res, 200, { ok: true, showcased: true });
}

const server = http.createServer((req, res) => {
  const startedAt = performance.now();
  const parsed = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (parsed.pathname === '/api/report') {
    handleReportApi(req, res, parsed);
    return;
  }
  if (parsed.pathname === '/api/articles') {
    handleArticlesApi(req, res);
    return;
  }
  if (parsed.pathname === '/api/showcase') {
    handleShowcaseApi(req, res);
    return;
  }
  if (parsed.pathname === '/api/config') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: '仅支持 GET 请求' });
      return;
    }
    const base = buildPublicConfig(process.env);
    const blocked = parseBlockedBlogs(process.env.BLOCKED_BLOGS);
    const pinnedKeys = new Set(base.examples.map((it) => it.blog.toLowerCase()));
    const hydrateItem = async (item, extra = {}) => {
      try {
        const normalizedUrl = normalizeBlogUrl(item.blog);
        const canonicalKey = canonicalBlogCacheKey(normalizedUrl);
        const hit = await readPersistentReport(diskReportStore, canonicalKey, 2026);
        if (hit?.report?.wrappedFeed) {
          if (hit.stale) scheduleBackgroundRefresh(normalizedUrl, canonicalKey, 2026);
          const mergedFeed = await hydrateFeedFromPersistentBatches(hit.report.wrappedFeed, diskReportStore);
          const slimmed = slimFeedForYear(mergedFeed, 2026);
          const signedReport = await attachSignedPending({ ...hit.report, wrappedFeed: slimmed });
          return { ...item, ...extra, feed: signedReport.wrappedFeed };
        }
      } catch {}
      return { ...item, ...extra };
    };
    (async () => {
      const pinned = await Promise.all(base.examples.map((item) => hydrateItem(item, { pinned: true })));
      const recent = [];
      const slots = Math.max(0, MAX_SHOWCASE_CARDS - pinned.length);
      if (slots > 0) {
        const list = await readRecentBlogs(diskReportStore, 2026);
        for (const entry of list) {
          if (recent.length >= slots) break;
          if (pinnedKeys.has(entry.blog.toLowerCase()) || isBlockedBlog(entry.blog, blocked)) continue;
          const hydrated = await hydrateItem(
            { blog: entry.blog, host: entry.host, label: '' },
            { recent: true },
          );
          if (hydrated.feed) recent.push(hydrated);
        }
      }
      sendJson(res, 200, { examples: [...pinned, ...recent] });
    })().catch(() => sendJson(res, 200, base));
    return;
  }

  let relPath = decodeURIComponent(parsed.pathname);
  if (relPath === '/' || relPath.endsWith('/')) relPath += 'index.html';

  const normalized = path.posix.normalize(relPath);
  if (normalized.includes('..') || normalized.startsWith('/_')) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const filePath = path.join(PUBLIC_DIR, ...normalized.slice(1).split('/'));
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const raw = fs.readFileSync(filePath);
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': cacheControlFor(normalized),
    'X-Content-Type-Options': 'nosniff',
  };

  let body = raw;
  if (COMPRESSIBLE.has(ext) && raw.length > 512) {
    if (acceptEncoding.includes('br')) {
      body = zlib.brotliCompressSync(raw);
      headers['Content-Encoding'] = 'br';
      headers.Vary = 'Accept-Encoding';
    } else if (acceptEncoding.includes('gzip')) {
      body = zlib.gzipSync(raw);
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
  }

  headers['Content-Length'] = String(body.length);
  res.writeHead(200, headers);
  if (req.method !== 'HEAD') res.end(body);
  else res.end();

  const elapsed = (performance.now() - startedAt).toFixed(1);
  console.log(
    `[dev] ${req.method} ${normalized} -> 200 (${(body.length / 1024).toFixed(1)} KiB${headers['Content-Encoding'] ? ' ' + headers['Content-Encoding'] : ''}) ${elapsed}ms`,
  );
});

server.listen(PORT, HOST, () => {
  console.log(`[dev] Blog Wrapped: http://${HOST}:${PORT}/`);
});
