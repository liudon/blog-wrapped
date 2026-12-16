/**
 * Stateless HMAC-SHA256 batch token signing & verification for `/api/articles`.
 * Uses standard Web Crypto (`crypto.subtle`) so it runs identically on Cloudflare
 * Workers / Pages Functions and Node.js 20+ with zero `node:*` imports.
 *
 * Security: no hardcoded public fallback secret is allowed. Production deployments
 * must configure `BATCH_SIGNING_SECRET` (at least 16 characters); local dev server
 * generates an ephemeral random key at startup when the env var is unset.
 */

import { canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS, normalizeBlogUrl } from './blog-analyzer-core.js';

export const BATCH_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const SHOWCASE_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const MIN_SIGNING_SECRET_LENGTH = 16;

const keyCache = new Map();

export function hasValidSigningSecret(secret) {
  return typeof secret === 'string' && secret.trim().length >= MIN_SIGNING_SECRET_LENGTH;
}

async function getHmacKey(secret) {
  if (!hasValidSigningSecret(secret)) {
    throw new Error(`服务端未配置有效的 BATCH_SIGNING_SECRET（至少 ${MIN_SIGNING_SECRET_LENGTH} 位随机字符串）`);
  }
  const effective = secret.trim();
  let promise = keyCache.get(effective);
  if (!promise) {
    promise = crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(effective),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    keyCache.set(effective, promise);
  }
  return promise;
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function canonicalizeBatchItems(mode, items, maxItems = DEFAULT_ANALYZE_LIMITS.batchSize) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, maxItems).map((it) => {
    if (mode === 'backfill') {
      const url = typeof it === 'string' ? it : String(it?.url || it?.loc || '');
      const ts = typeof it === 'object' && it && Number.isFinite(it.timestamp) ? Math.trunc(it.timestamp) : null;
      return { url, timestamp: ts };
    }
    return typeof it === 'string' ? it : String(it?.url || it?.loc || '');
  });
}

function buildSigningPayload({ siteOrigin, year, mode, items, exp }) {
  const site = canonicalBlogCacheKey(normalizeBlogUrl(siteOrigin));
  const canonicalItems = canonicalizeBatchItems(mode, items);
  return JSON.stringify({
    v: 1,
    site,
    year: Number(year),
    mode,
    exp: Math.trunc(Number(exp)),
    items: canonicalItems,
  });
}

export async function signBatchToken({ siteOrigin, year, mode, items, exp, secret }) {
  const key = await getHmacKey(secret);
  const payload = buildSigningPayload({ siteOrigin, year, mode, items, exp });
  const raw = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(raw), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyBatchToken({ siteOrigin, year, mode, items, exp, sig, secret, now = Date.now() }) {
  if (!hasValidSigningSecret(secret)) {
    return { ok: false, configError: true, reason: '服务端未配置 BATCH_SIGNING_SECRET，已禁用分批抓取接口' };
  }
  if (!sig || typeof sig !== 'string') {
    return { ok: false, reason: '缺少批次签名' };
  }
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum <= now) {
    return { ok: false, reason: '批次签名已过期，请刷新重试' };
  }
  let expected;
  try {
    expected = await signBatchToken({ siteOrigin, year, mode, items, exp: expNum, secret });
  } catch {
    return { ok: false, reason: '无效的批次参数' };
  }
  if (!constantTimeEqual(sig, expected)) {
    return { ok: false, reason: '批次签名校验失败' };
  }
  return { ok: true };
}

function buildShowcasePayload({ blog, year, exp }) {
  const site = canonicalBlogCacheKey(normalizeBlogUrl(blog));
  return JSON.stringify({
    v: 1,
    scope: 'showcase',
    site,
    year: Number(year),
    exp: Math.trunc(Number(exp)),
  });
}

export async function signShowcaseToken({ blog, year, exp, secret }) {
  const key = await getHmacKey(secret);
  const payload = buildShowcasePayload({ blog, year, exp });
  const raw = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(raw), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyShowcaseToken({ blog, year, exp, sig, secret, now = Date.now() }) {
  if (!hasValidSigningSecret(secret)) {
    return { ok: false, configError: true, reason: '服务端未配置 BATCH_SIGNING_SECRET' };
  }
  if (!sig || typeof sig !== 'string') {
    return { ok: false, reason: '缺少签名参数' };
  }
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum <= now) {
    return { ok: false, reason: '操作已过期，请重新生成年报后再试' };
  }
  let expected;
  try {
    expected = await signShowcaseToken({ blog, year, exp: expNum, secret });
  } catch {
    return { ok: false, reason: '博客地址无效' };
  }
  if (!constantTimeEqual(sig, expected)) {
    return { ok: false, reason: '签名校验失败' };
  }
  return { ok: true };
}

/**
 * Splits a `wrappedFeed.pending` descriptor into signed, time-limited batches so
 * `/api/articles` only executes batches authorized by Phase 1 `/api/report`.
 */
export async function signPendingBatches(pending, { secret, ttlMs = BATCH_TOKEN_TTL_MS, now = Date.now() } = {}) {
  if (!pending) return null;
  if (!hasValidSigningSecret(secret)) {
    throw new Error(`服务端未配置有效的 BATCH_SIGNING_SECRET（至少 ${MIN_SIGNING_SECRET_LENGTH} 位随机字符串）`);
  }
  const chunkSize = Math.max(
    1,
    Math.min(DEFAULT_ANALYZE_LIMITS.batchSize, Number(pending.batchSize) || DEFAULT_ANALYZE_LIMITS.batchSize),
  );
  const exp = now + ttlMs;
  const batches = [];

  const rawBackfill = Array.isArray(pending.backfill) ? pending.backfill : [];
  const normalBackfill = rawBackfill.filter((it) => !(typeof it === 'object' && it && it.timestamp == null));
  const spikeBackfill = rawBackfill.filter((it) => typeof it === 'object' && it && it.timestamp == null);

  for (const [mode, list] of [
    ['backfill', normalBackfill],
    ['backfill', spikeBackfill],
    ['hydrate', Array.isArray(pending.hydrate) ? pending.hydrate : []],
  ]) {
    for (let i = 0; i < list.length; i += chunkSize) {
      const items = canonicalizeBatchItems(mode, list.slice(i, i + chunkSize), chunkSize);
      if (!items.length) continue;
      const sig = await signBatchToken({
        siteOrigin: pending.origin,
        year: pending.year,
        mode,
        items,
        exp,
        secret,
      });
      batches.push({ mode, items, exp, sig });
    }
  }

  return {
    origin: pending.origin,
    year: pending.year,
    batchSize: chunkSize,
    truncated: Boolean(pending.truncated),
    baseIncomplete: Boolean(pending.baseIncomplete),
    allowSpikeEarlyStop: pending.allowSpikeEarlyStop !== false,
    phase1BlockedBackfill: Number(pending.phase1BlockedBackfill) || 0,
    phase1BlockedHydrate: Number(pending.phase1BlockedHydrate) || 0,
    ...(pending.spike ? { spike: pending.spike } : {}),
    totalItems: batches.reduce((sum, b) => sum + b.items.length, 0),
    batches,
  };
}
