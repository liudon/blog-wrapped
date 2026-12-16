/**
 * Cloudflare Pages Function: POST /api/articles
 *
 * Fetches a single server-authorized follow-up batch (up to 20 same-site articles)
 * for Sitemap backfill or full-text hydration under a strict 45-subrequest budget.
 * - Verifies HMAC-SHA256 batch signature & expiration issued by `/api/report`
 * - Caches only complete batches (`complete: true`) for 24h; partial failures are never cached
 * - Signs a `retryBatch` token for any transiently failed items
 */

import {
  canonicalBlogCacheKey,
  DEFAULT_ANALYZE_LIMITS,
  fetchArticleBatchCore,
  normalizeBlogUrl,
} from '../_lib/blog-analyzer-core.js';
import {
  BATCH_TOKEN_TTL_MS,
  canonicalizeBatchItems,
  hasValidSigningSecret,
  signBatchToken,
  verifyBatchToken,
} from '../_lib/batch-token.js';
import { readPersistentBatch, writePersistentBatch } from '../_lib/report-cache.js';

const CACHE_TTL_SECONDS = 86400; // 24h for complete batches only
const MAX_BODY_BYTES = 32 * 1024;

function jsonResponse(status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost(context) {
  const { request } = context;
  const signingSecret = context.env?.BATCH_SIGNING_SECRET;
  const incomingUrl = new URL(request.url);

  if (!hasValidSigningSecret(signingSecret)) {
    return jsonResponse(
      503,
      { error: '服务端未配置 BATCH_SIGNING_SECRET，分批抓取接口未启用' },
      { 'Cache-Control': 'no-store' },
    );
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: '请求体过大' }, { 'Cache-Control': 'no-store' });
  }

  let body;
  try {
    body = JSON.parse(rawBody || '{}');
  } catch {
    return jsonResponse(400, { error: '请求体不是合法的 JSON' }, { 'Cache-Control': 'no-store' });
  }

  const mode = body.mode;
  if (mode !== 'backfill' && mode !== 'hydrate') {
    return jsonResponse(400, { error: '无效的抓取模式' }, { 'Cache-Control': 'no-store' });
  }

  const rawYear = Number(body.year);
  const year = Number.isInteger(rawYear) && rawYear >= 1990 && rawYear <= 2030 ? rawYear : 2026;
  const forceRefresh = body.refresh === true;

  let normalizedSite;
  try {
    normalizedSite = normalizeBlogUrl(String(body.siteOrigin || '').trim());
  } catch (err) {
    return jsonResponse(400, { error: err.message || '站点地址无效' }, { 'Cache-Control': 'no-store' });
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return jsonResponse(400, { error: '请提供待抓取的文章列表' }, { 'Cache-Control': 'no-store' });
  }

  const items = canonicalizeBatchItems(mode, body.items, DEFAULT_ANALYZE_LIMITS.batchSize);
  const verification = await verifyBatchToken({
    siteOrigin: normalizedSite,
    year,
    mode,
    items,
    exp: body.exp,
    sig: body.sig,
    secret: signingSecret,
  });
  if (!verification.ok) {
    return jsonResponse(403, { error: verification.reason || '批次签名校验失败' }, { 'Cache-Control': 'no-store' });
  }

  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const kvStore = context.env?.WRAPPED_CACHE || null;
  let cacheKey = null;
  let batchHash = '';

  if ((edgeCache || kvStore) && typeof crypto !== 'undefined' && crypto.subtle) {
    const keySeed = JSON.stringify({
      mode,
      year,
      site: canonicalBlogCacheKey(normalizedSite),
      items,
    });
    batchHash = await sha256Hex(keySeed);
    if (edgeCache) {
      cacheKey = new Request(new URL(`/_cache/articles/${batchHash}`, incomingUrl.origin).href, { method: 'GET' });
      if (!forceRefresh) {
        const cached = await edgeCache.match(cacheKey);
        if (cached) return cached;
      }
    }
    if (kvStore && !forceRefresh) {
      const kvHit = await readPersistentBatch(kvStore, batchHash);
      if (kvHit) {
        const kvRes = jsonResponse(
          200,
          { ...kvHit, cached: true },
          { 'Cache-Control': `public, max-age=300, s-maxage=${CACHE_TTL_SECONDS}` },
        );
        if (edgeCache && cacheKey && context.waitUntil) {
          context.waitUntil(edgeCache.put(cacheKey, kvRes.clone()).catch(() => {}));
        }
        return kvRes;
      }
    }
  }

  try {
    const result = await fetchArticleBatchCore({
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
        secret: signingSecret,
      });
      retryBatch = { mode, items: retryItems, exp: retryExp, sig: retrySig };
    }

    const payload = {
      ...result,
      ...(retryBatch ? { retryBatch } : {}),
      cached: false,
    };

    const cacheHeaders = result.complete
      ? { 'Cache-Control': `public, max-age=300, s-maxage=${CACHE_TTL_SECONDS}` }
      : { 'Cache-Control': 'no-store' };
    const res = jsonResponse(200, payload, cacheHeaders);

    // Only cache 100% complete batches so transient failures never poison caches
    if (result.complete) {
      const tasks = [];
      if (edgeCache && cacheKey) tasks.push(edgeCache.put(cacheKey, res.clone()).catch(() => {}));
      if (kvStore && batchHash) tasks.push(writePersistentBatch(kvStore, batchHash, result));
      if (tasks.length) {
        const all = Promise.all(tasks);
        if (context.waitUntil) context.waitUntil(all);
        else await all;
      }
    }
    return res;
  } catch (error) {
    return jsonResponse(
      422,
      { error: error.message || '暂时无法补全文章数据' },
      { 'Cache-Control': 'no-store' },
    );
  }
}
