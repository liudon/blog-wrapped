/**
 * Cloudflare Pages Function: GET /api/report?url=<blogUrl>[&stream=1][&refresh=1]
 *
 * Lives at project root `functions/api/report.js` per Cloudflare Pages file-based routing:
 *  - Automatically compiled & deployed by `wrangler pages deploy public` and Cloudflare Git Integration
 *  - Zero `node:*` dependencies (imports portable `functions/_lib/blog-analyzer-core.js`)
 *  - Runs on Cloudflare Workers Free Plan (100k req/day free, 0 credit card)
 *  - Uses Cloudflare Edge Cache (`caches.default`) to cache each blog's 2026 report for 24h
 *  - Supports both JSON and real-time SSE (`&stream=1`) progress streaming
 *  - Uses a unified 45-subrequest budget per invocation to stay safely under Free Plan's 50 limit
 */

import { analyzeBlogCore, canonicalBlogCacheKey, DEFAULT_ANALYZE_LIMITS, normalizeBlogUrl } from '../_lib/blog-analyzer-core.js';
import { hasValidSigningSecret, signPendingBatches } from '../_lib/batch-token.js';

const CACHE_TTL_SECONDS = 86400; // 24h per normalized blog URL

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

function encodeSse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function hasPhase1BlockedArticles(report) {
  const wf = report?.wrappedFeed;
  if (!wf) return false;
  if (wf.pending) {
    return (wf.pending.phase1BlockedBackfill || 0) > 0 || (wf.pending.phase1BlockedHydrate || 0) > 0;
  }
  return (wf.completeness?.failedBackfill || 0) > 0 || (wf.completeness?.failedHydrate || 0) > 0;
}

function normalizeSiteDomain(raw) {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

async function attachSignedPending(report, secret, siteDomain = '') {
  if (!report?.wrappedFeed) return report;
  const withDomain = siteDomain
    ? { ...report.wrappedFeed, serviceDomain: siteDomain }
    : report.wrappedFeed;
  if (!withDomain.pending) {
    return siteDomain ? { ...report, wrappedFeed: withDomain } : report;
  }
  if (!hasValidSigningSecret(secret)) {
    const pending = withDomain.pending;
    console.error('[api/report] Missing BATCH_SIGNING_SECRET env var; follow-up article batches disabled.');
    const nextFeed = {
      ...withDomain,
      incomplete: true,
      completeness: {
        complete: false,
        truncated: Boolean(pending.truncated),
        rssUnbackfilled: Boolean(pending.baseIncomplete),
        failedBackfill: (pending.phase1BlockedBackfill || 0) + (pending.backfill?.length || 0),
        failedHydrate: (pending.phase1BlockedHydrate || 0) + (pending.hydrate?.length || 0),
        failedBatches: 0,
        configError: 'BATCH_SIGNING_SECRET_MISSING',
      },
    };
    delete nextFeed.pending;
    return {
      ...report,
      coverage: {
        ...report.coverage,
        pendingConfigError: '服务端未配置 BATCH_SIGNING_SECRET，已暂停后续分批补全',
      },
      wrappedFeed: nextFeed,
    };
  }
  const signedPending = await signPendingBatches(withDomain.pending, { secret });
  return {
    ...report,
    wrappedFeed: {
      ...withDomain,
      pending: signedPending,
    },
  };
}

export async function onRequestGet(context) {
  const { request } = context;
  const signingSecret = context.env?.BATCH_SIGNING_SECRET;
  const siteDomain = normalizeSiteDomain(context.env?.SITE_DOMAIN || '');
  const incomingUrl = new URL(request.url);
  const rawTarget = (incomingUrl.searchParams.get('url') || '').trim();
  const wantStream = incomingUrl.searchParams.get('stream') === '1';
  const forceRefresh = incomingUrl.searchParams.get('refresh') === '1';
  const rawYear = Number(incomingUrl.searchParams.get('year'));
  const targetYear = Number.isInteger(rawYear) && rawYear >= 1990 && rawYear <= 2030 ? rawYear : 2026;

  if (!rawTarget) {
    return jsonResponse(400, { error: '请提供有效的博客网址 (?url=...)' }, { 'Cache-Control': 'no-store' });
  }

  let normalizedUrl;
  try {
    normalizedUrl = normalizeBlogUrl(rawTarget);
  } catch (err) {
    return jsonResponse(400, { error: err.message }, { 'Cache-Control': 'no-store' });
  }

  // Canonical edge cache key (always caches JSON payload regardless of stream=1)
  const cacheKeyUrl = new URL('/api/report', incomingUrl.origin);
  cacheKeyUrl.searchParams.set('url', canonicalBlogCacheKey(normalizedUrl));
  if (targetYear !== 2026) cacheKeyUrl.searchParams.set('year', String(targetYear));
  const cacheKey = new Request(cacheKeyUrl.href, { method: 'GET' });
  const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;

  if (!forceRefresh && edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const data = await cached.json();
      const signedReport = await attachSignedPending(data.report, signingSecret, siteDomain);
      if (!wantStream) {
        return jsonResponse(
          200,
          { report: signedReport, cached: true },
          { 'Cache-Control': 'no-store' },
        );
      }
      const hasPending = Boolean(signedReport?.wrappedFeed?.pending?.batches?.length);
      const body =
        encodeSse('progress', {
          stage: 'cache',
          percent: hasPending ? 62 : 95,
          message: hasPending ? '正在收齐这一年的文章…' : '正在为你翻开年度报告…',
        }) +
        encodeSse('complete', { report: signedReport, cached: true });
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
  }

  // Unified 45-subrequest budget stays safely below Cloudflare Free Plan's 50-subrequest limit
  const analyzeOpts = {
    year: targetYear,
    ...DEFAULT_ANALYZE_LIMITS,
  };

  if (!wantStream) {
    try {
      const report = await analyzeBlogCore(normalizedUrl, analyzeOpts);
      const cacheableReport = !hasPhase1BlockedArticles(report);
      if (cacheableReport && edgeCache && context.waitUntil) {
        const cacheable = jsonResponse(
          200,
          { report, cached: false },
          { 'Cache-Control': `public, max-age=300, s-maxage=${CACHE_TTL_SECONDS}` },
        );
        context.waitUntil(edgeCache.put(cacheKey, cacheable));
      }
      const signedReport = await attachSignedPending(report, signingSecret, siteDomain);
      return jsonResponse(
        200,
        { report: signedReport, cached: false },
        {
          'Cache-Control':
            !cacheableReport || signedReport?.wrappedFeed?.pending || signedReport?.coverage?.pendingConfigError
              ? 'no-store'
              : 'public, max-age=300',
        },
      );
    } catch (error) {
      return jsonResponse(
        422,
        { error: error.message || '暂时无法分析该博客' },
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  // Real-time SSE streaming mode
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();

  const runStream = (async () => {
    try {
      const report = await analyzeBlogCore(normalizedUrl, {
        ...analyzeOpts,
        onProgress: (info) => {
          writer.write(encoder.encode(encodeSse('progress', info))).catch(() => {});
        },
      });
      if (!hasPhase1BlockedArticles(report) && edgeCache) {
        const cacheable = jsonResponse(
          200,
          { report, cached: false },
          { 'Cache-Control': `public, max-age=300, s-maxage=${CACHE_TTL_SECONDS}` },
        );
        await edgeCache.put(cacheKey, cacheable);
      }
      const signedReport = await attachSignedPending(report, signingSecret, siteDomain);
      await writer.write(encoder.encode(encodeSse('complete', { report: signedReport, cached: false })));
    } catch (error) {
      await writer.write(
        encoder.encode(encodeSse('error', { error: error.message || '暂时无法分析该博客' })),
      );
    } finally {
      await writer.close().catch(() => {});
    }
  })();

  if (context.waitUntil) context.waitUntil(runStream);

  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
