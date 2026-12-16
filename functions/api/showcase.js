/**
 * Cloudflare Pages Function & Workers handler:
 *   POST /api/showcase
 *
 * Allows a blogger who just generated their own complete annual report to opt in (or withdraw)
 * from the homepage recent showcase list stored in `env.WRAPPED_CACHE` KV.
 * - Requires a server-signed HMAC-SHA256 `showcaseToken` issued by `/api/report`
 * - Enforces `BLOCKED_BLOGS` denylist and prevents duplicating pinned `EXAMPLE_BLOGS`
 */

import { canonicalBlogCacheKey, normalizeBlogUrl } from '../_lib/blog-analyzer-core.js';
import { hasValidSigningSecret, verifyShowcaseToken } from '../_lib/batch-token.js';
import {
  addRecentBlog,
  CONFIG_EDGE_CACHE_PATH,
  readPersistentReport,
  removeRecentBlog,
} from '../_lib/report-cache.js';
import { isBlockedBlog, parseBlockedBlogs, parseExampleBlogs, toShareBlogParam } from '../_lib/site-config.js';

const MAX_BODY_BYTES = 4096;

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function onRequestPost(context) {
  const { request, env } = context || {};
  const signingSecret = env?.BATCH_SIGNING_SECRET;
  const kvStore = env?.WRAPPED_CACHE || null;

  if (!kvStore || !hasValidSigningSecret(signingSecret)) {
    return jsonResponse(503, { error: '当前环境未启用首页展示墙存储' });
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: '请求体过大' });
  }

  let body;
  try {
    body = JSON.parse(rawBody || '{}');
  } catch {
    return jsonResponse(400, { error: '请求体不是合法的 JSON' });
  }

  const rawBlog = String(body.blog || '').trim();
  const rawYear = Number(body.year);
  const year = Number.isInteger(rawYear) && rawYear >= 1990 && rawYear <= 2030 ? rawYear : 2026;
  const action = body.action === 'remove' ? 'remove' : 'add';

  let normalizedUrl;
  try {
    normalizedUrl = normalizeBlogUrl(rawBlog);
  } catch (err) {
    return jsonResponse(400, { error: err.message || '博客地址无效' });
  }

  const verified = await verifyShowcaseToken({
    blog: normalizedUrl,
    year,
    exp: body.exp,
    sig: body.sig,
    secret: signingSecret,
  });
  if (!verified.ok) {
    return jsonResponse(403, { error: verified.reason || '签名校验失败' });
  }

  const blogSlug = toShareBlogParam(normalizedUrl);
  const host = new URL(normalizedUrl).host.toLowerCase();
  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const bustConfigCache = async () => {
    if (!edgeCache || !request?.url) return;
    const origin = new URL(request.url).origin;
    await edgeCache.delete(new Request(new URL(CONFIG_EDGE_CACHE_PATH, origin).href, { method: 'GET' })).catch(() => {});
  };

  if (action === 'remove') {
    await removeRecentBlog(kvStore, year, blogSlug);
    await bustConfigCache();
    return jsonResponse(200, { ok: true, showcased: false });
  }

  const blocked = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  if (isBlockedBlog(normalizedUrl, blocked)) {
    return jsonResponse(403, { error: '该博客暂不支持展示到首页' });
  }

  const pinned = parseExampleBlogs(env?.EXAMPLE_BLOGS);
  if (pinned.some((p) => p.blog.toLowerCase() === blogSlug.toLowerCase())) {
    return jsonResponse(200, { ok: true, showcased: true, pinned: true });
  }

  const canonicalKey = canonicalBlogCacheKey(normalizedUrl);
  const cached = await readPersistentReport(kvStore, canonicalKey, year);
  if (!cached?.report?.wrappedFeed) {
    return jsonResponse(409, { error: '请先重新生成年报后再试' });
  }

  await addRecentBlog(kvStore, year, { blog: blogSlug, host });
  await bustConfigCache();
  return jsonResponse(200, { ok: true, showcased: true });
}
