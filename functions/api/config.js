/**
 * Cloudflare Pages Function & Workers handler:
 *   GET /api/config[?mode=random&exclude=blog1,blog2]
 *
 * Exposes public runtime UI configuration:
 *  - Default mode: pinned `EXAMPLE_BLOGS` first + newest opted-in recent blogs from
 *    `env.WRAPPED_CACHE` KV up to 9 cards, cached in Edge Cache (`caches.default`, 60s).
 *  - Random mode (`?mode=random`): picks 9 random blogs across the ENTIRE showcase pool
 *    (pinned + all opted-in recent blogs together), preferring unseen blogs not in `exclude`.
 *  - Also returns `totalShowcase` (pool size) and `openedCount` (deduplicated 2026 blog count).
 */

import { analyzeBlogCore, canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS, normalizeBlogUrl } from '../_lib/blog-analyzer-core.js';
import { hasValidSigningSecret, signPendingBatches } from '../_lib/batch-token.js';
import {
  CONFIG_EDGE_CACHE_PATH,
  hasPhase1BlockedArticles,
  hydrateFeedFromPersistentBatches,
  MAX_SHOWCASE_AVATAR_CHARS,
  MAX_SHOWCASE_CARDS,
  normalizeSiteDomain,
  readOpenedBlogsCount,
  readPersistentReport,
  readRecentBlogs,
  slimFeedForYear,
  writePersistentReport,
} from '../_lib/report-cache.js';
import { buildPublicConfig, isBlockedBlog, parseBlockedBlogs } from '../_lib/site-config.js';

const REPORT_YEAR = 2026;

function shuffleArray(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function toClientConfigResponse(body, cacheable) {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // Use `no-cache` for browsers so Cloudflare's default 4h Browser Cache TTL never
      // overrides a short max-age; L1 Edge Cache (`caches.default`, 60s) still accelerates TTFB.
      'Cache-Control': cacheable ? 'no-cache' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function prepareEmbeddedFeed(rawFeed, { siteDomain, signingSecret, kvStore, reportYear }) {
  if (!rawFeed) return { feed: null, mergedNow: false, oversizedAvatar: false };
  const hadPending = Boolean(rawFeed.pending);
  const hydrated = await hydrateFeedFromPersistentBatches(rawFeed, kvStore);
  const mergedNow = hadPending && !hydrated.pending;
  const slimmed = slimFeedForYear(hydrated, reportYear);
  const oversizedAvatar =
    typeof slimmed?.avatar === 'string' && slimmed.avatar.length > MAX_SHOWCASE_AVATAR_CHARS;
  const trimmedAvatar = oversizedAvatar ? { ...slimmed, avatar: '' } : slimmed;
  const withDomain = siteDomain ? { ...trimmedAvatar, serviceDomain: siteDomain } : trimmedAvatar;
  if (!withDomain.pending) return { feed: withDomain, mergedNow, oversizedAvatar, fullMerged: hydrated };
  if (!hasValidSigningSecret(signingSecret)) return { feed: null, mergedNow: false, oversizedAvatar };
  const signedPending = await signPendingBatches(withDomain.pending, { secret: signingSecret });
  return { feed: { ...withDomain, pending: signedPending }, mergedNow: false, oversizedAvatar };
}

export async function buildConfigPayload({
  env = {},
  kvStore = env?.WRAPPED_CACHE || null,
  edgeCache = null,
  origin = 'https://localhost',
  waitUntil = null,
  signingSecret = env?.BATCH_SIGNING_SECRET,
  mode = 'default',
  excludeKeys = [],
  reportYear = REPORT_YEAR,
  scheduleRefresh = null,
} = {}) {
  const base = buildPublicConfig(env);
  const blocked = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  const siteDomain = normalizeSiteDomain(env?.SITE_DOMAIN || '');

  let scheduledRefresh = false;
  let allEmbedded = true;
  let hasSignedPending = false;

  const pinnedCandidates = base.examples.map((item) => ({ ...item, pinned: true }));
  const pinnedKeys = new Set(pinnedCandidates.map((it) => it.blog.toLowerCase()));

  const [recentRaw, openedCount] = await Promise.all([
    kvStore ? readRecentBlogs(kvStore, reportYear) : Promise.resolve([]),
    kvStore ? readOpenedBlogsCount(kvStore, reportYear, { waitUntil }) : Promise.resolve(null),
  ]);

  const recentCandidates = recentRaw
    .filter((r) => !pinnedKeys.has(r.blog.toLowerCase()) && !isBlockedBlog(r.blog, blocked))
    .map((entry) => ({
      blog: entry.blog,
      host: entry.host || '',
      label: '',
      recent: true,
    }));

  const triggerStaleRefresh = (normalizedUrl, canonicalKey) => {
    if (scheduledRefresh) return;
    if (typeof scheduleRefresh === 'function') {
      scheduledRefresh = true;
      scheduleRefresh(normalizedUrl, canonicalKey, reportYear);
      return;
    }
    if (waitUntil && kvStore) {
      scheduledRefresh = true;
      waitUntil(
        analyzeBlogCore(normalizedUrl, { year: reportYear, ...DEFAULT_ANALYZE_LIMITS })
          .then((fresh) => {
            if (!hasPhase1BlockedArticles(fresh)) {
              return writePersistentReport(kvStore, canonicalKey, reportYear, fresh);
            }
          })
          .catch(() => {}),
      );
    }
  };

  const hydrateCandidate = async (candidate) => {
    let normalizedUrl = '';
    let canonicalKey = '';
    try {
      normalizedUrl = normalizeBlogUrl(candidate.blog);
      canonicalKey = canonicalBlogCacheKey(normalizedUrl);
    } catch {
      if (candidate.pinned) allEmbedded = false;
      return candidate.pinned ? { ...candidate } : null;
    }

    let cachedFeed = null;

    if (kvStore) {
      const hit = await readPersistentReport(kvStore, canonicalKey, reportYear);
      if (hit?.report?.wrappedFeed) {
        const prepared = await prepareEmbeddedFeed(hit.report.wrappedFeed, {
          siteDomain,
          signingSecret,
          kvStore,
          reportYear,
        });
        cachedFeed = prepared.feed;
        if (prepared.mergedNow && prepared.fullMerged) {
          const writeMerged = writePersistentReport(
            kvStore,
            canonicalKey,
            reportYear,
            { ...hit.report, wrappedFeed: prepared.fullMerged },
            hit.savedAt || Date.now(),
          );
          if (waitUntil) waitUntil(writeMerged);
          else await writeMerged;
        }
        if (hit.stale || prepared.oversizedAvatar) triggerStaleRefresh(normalizedUrl, canonicalKey);
      }
    }

    if (!cachedFeed && candidate.pinned && edgeCache) {
      try {
        const cacheKeyUrl = new URL('/api/report', origin);
        cacheKeyUrl.searchParams.set('url', canonicalKey);
        const matched = await edgeCache.match(new Request(cacheKeyUrl.href, { method: 'GET' }));
        if (matched) {
          const data = await matched.json();
          if (data?.report?.wrappedFeed) {
            const prepared = await prepareEmbeddedFeed(data.report.wrappedFeed, {
              siteDomain,
              signingSecret,
              kvStore,
              reportYear,
            });
            cachedFeed = prepared.feed;
          }
        }
      } catch {}
    }

    if (!cachedFeed) {
      if (candidate.pinned) {
        allEmbedded = false;
        return { ...candidate };
      }
      return null;
    }

    if (cachedFeed.pending) hasSignedPending = true;
    const host = candidate.host || new URL(normalizedUrl).host.toLowerCase();
    return { ...candidate, host, feed: cachedFeed };
  };

  const hydrateFromQueue = async (queue, limit) => {
    const collected = [];
    let skippedMissing = 0;
    let cursor = 0;
    while (collected.length < limit && cursor < queue.length) {
      const needed = limit - collected.length;
      const batch = queue.slice(cursor, cursor + needed);
      cursor += batch.length;
      const results = await Promise.all(batch.map(hydrateCandidate));
      for (const item of results) {
        if (item) collected.push(item);
        else skippedMissing += 1;
      }
    }
    return { items: collected.slice(0, limit), skippedMissing };
  };

  const allPool = [...pinnedCandidates, ...recentCandidates];
  let examples = [];
  let skippedMissing = 0;

  if (mode === 'random' && allPool.length > 0) {
    const excludeSet = new Set(
      (Array.isArray(excludeKeys) ? excludeKeys : [])
        .map((k) => String(k || '').trim().toLowerCase())
        .filter(Boolean),
    );
    const unseen = shuffleArray(allPool.filter((c) => !excludeSet.has(c.blog.toLowerCase())));
    const seen = shuffleArray(allPool.filter((c) => excludeSet.has(c.blog.toLowerCase())));
    const queue = [...unseen, ...seen];
    const hydrated = await hydrateFromQueue(queue, MAX_SHOWCASE_CARDS);
    skippedMissing = hydrated.skippedMissing;
    examples = shuffleArray(hydrated.items);
  } else {
    const pinnedHydrated = await Promise.all(pinnedCandidates.slice(0, MAX_SHOWCASE_CARDS).map(hydrateCandidate));
    const pinnedClean = pinnedHydrated.filter(Boolean);
    const slotsRemaining = Math.max(0, MAX_SHOWCASE_CARDS - pinnedClean.length);
    let recentClean = [];
    if (slotsRemaining > 0 && recentCandidates.length > 0) {
      const hydrated = await hydrateFromQueue(recentCandidates, slotsRemaining);
      recentClean = hydrated.items;
      skippedMissing = hydrated.skippedMissing;
    }
    examples = [...pinnedClean, ...recentClean];
  }

  const totalShowcase = Math.max(examples.length, allPool.length - skippedMissing);
  if (examples.length === 0) allEmbedded = true;
  const cacheable = mode !== 'random' && (examples.length === 0 || (allEmbedded && !hasSignedPending));

function normalizeWorthUrl(rawValue) {
  const raw = String(rawValue || '').trim();
  if (!raw || raw.length > 512) return '';
  const hasExplicitHttp = /^https?:\/\//i.test(raw);
  const looksLikeHostPort = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(raw);
  if (!hasExplicitHttp && !looksLikeHostPort && /^[a-z][a-z0-9+.-]*:/i.test(raw)) return '';
  try {
    const parsed = new URL(hasExplicitHttp ? raw : `https://${raw}`);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

  return {
    payload: {
      examples,
      totalShowcase,
      openedCount,
      worthUrl: normalizeWorthUrl(env?.WORTH_URL),
    },
    cacheable,
  };
}

export async function onRequestGet(context) {
  const { request, env, waitUntil } = context || {};
  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const parsedUrl = request?.url ? new URL(request.url) : new URL('https://localhost/api/config');
  const origin = parsedUrl.origin;
  const mode = parsedUrl.searchParams.get('mode') === 'random' ? 'random' : 'default';
  const excludeKeys = (parsedUrl.searchParams.get('exclude') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 20);
  const configCacheKey = new Request(new URL(CONFIG_EDGE_CACHE_PATH, origin).href, { method: 'GET' });

  // Fast L1 Edge Cache hit for default view (~2-5ms TTFB without KV round-trips)
  if (mode !== 'random' && edgeCache) {
    try {
      const edgeHit = await edgeCache.match(configCacheKey);
      if (edgeHit) return toClientConfigResponse(edgeHit.body, true);
    } catch {}
  }

  const { payload, cacheable } = await buildConfigPayload({
    env,
    kvStore: env?.WRAPPED_CACHE || null,
    edgeCache,
    origin,
    waitUntil,
    mode,
    excludeKeys,
    reportYear: REPORT_YEAR,
  });

  const jsonBody = JSON.stringify(payload);
  if (cacheable && edgeCache) {
    const edgeResponse = new Response(jsonBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, s-maxage=60',
        'X-Content-Type-Options': 'nosniff',
      },
    });
    const putTask = edgeCache.put(configCacheKey, edgeResponse).catch(() => {});
    if (waitUntil) waitUntil(putTask);
    else await putTask;
  }

  return toClientConfigResponse(jsonBody, cacheable);
}
