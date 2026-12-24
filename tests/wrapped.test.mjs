import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeBlogCore,
  buildAnnualReport,
  canonicalBlogCacheKey,
  COHORT_ANALYZE_LIMITS,
  DEFAULT_ANALYZE_LIMITS,
  extractArticleMetadata,
  extractHomepageMetadata,
  fetchArticleBatchCore,
  inspectArticleBody,
  mergeFeedAndSearchItems,
  normalizeBlogUrl,
  parseSearchIndex,
  safeFetchText,
} from '../functions/_lib/blog-analyzer-core.js';
import { signBatchToken, signPendingBatches, verifyBatchToken } from '../functions/_lib/batch-token.js';
import { onRequestPost as articlesHandler } from '../functions/api/articles.js';
import { onRequestGet as configHandler } from '../functions/api/config.js';
import { onRequestGet as reportHandler } from '../functions/api/report.js';
import { onRequestPost as showcaseHandler } from '../functions/api/showcase.js';
import { parseExampleBlogs } from '../functions/_lib/site-config.js';
import { buildVsPath, compareBlogs, parseVsParams } from '../public/vs-core.js';
import {
  addRecentBlog,
  computeBatchCacheHash,
  OPENED_SYNC_INTERVAL_MS,
  readOpenedBlogsCount,
  readPersistentReport,
  REFRESH_COOLDOWN_MS,
  REPORT_FRESH_TTL_MS,
  slimFeedForYear,
  writePersistentBatch,
  writePersistentReport,
} from '../functions/_lib/report-cache.js';
import {
  ANALYZER_VERSION,
  classifyCohortRow,
  isCheckpointCompatible,
  parseBlogListContent,
  summarizeCohortResults,
} from '../scripts/crawl-cohort.mjs';
import { completeWrappedFeed } from '../public/batch-runner.js';
import { example, mergeWrappedBatch, shareableBlogParam, summarize } from '../public/stats.js';
import { bookLength, compactWords, getServiceDomain, posterFacts } from '../public/poster.js';
import { COHORTS, computeBlogScore, rankBadge, rankInfo } from '../public/rank.js';
import { markdownReport, pagesFor, shareCopyText } from '../public/story.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('buildAnnualReport produces wrappedFeed directly consumable by wrapped stats.summarize', () => {
  const report = buildAnnualReport({
    siteUrl: 'https://example.com/',
    meta: { title: '示例博客', description: '', generator: 'Hugo' },
    feedResult: {
      format: 'rss',
      title: '示例博客',
      items: [
        {
          title: '2026 第一篇',
          link: 'https://example.com/p/1',
          publishedAt: '2026-01-12T21:15:00+08:00',
          timestamp: Date.parse('2026-01-12T21:15:00+08:00'),
          hasExactTime: true,
          categories: ['前端', 'CSS'],
          wordCount: 3200,
          hasFullContent: true,
        },
        {
          title: '2026 第二篇',
          link: 'https://example.com/p/2',
          publishedAt: '2026-03-08T21:40:00+08:00',
          timestamp: Date.parse('2026-03-08T21:40:00+08:00'),
          hasExactTime: true,
          categories: ['前端'],
          wordCount: 4100,
          hasFullContent: true,
        },
        {
          title: '2025 旧文',
          link: 'https://example.com/p/0',
          publishedAt: '2025-11-01T10:00:00+08:00',
          timestamp: Date.parse('2025-11-01T10:00:00+08:00'),
          hasExactTime: true,
          categories: ['随笔'],
          wordCount: 1500,
          hasFullContent: true,
        },
      ],
    },
    year: 2026,
  });

  assert.ok(report.wrappedFeed);
  assert.equal(report.wrappedFeed.title, '示例博客');
  assert.equal(report.wrappedFeed.posts.length, 3);

  const summary2026 = summarize(report.wrappedFeed, 2026);
  assert.ok(summary2026);
  assert.equal(summary2026.count, 2);
  assert.equal(summary2026.words, 7300);
  assert.equal(summary2026.partial, false);
  assert.equal(summary2026.host, 'example.com');
  assert.equal(summary2026.first.title, '2026 第一篇');
  assert.equal(summary2026.topics[0].term, '前端');

  const summary2025 = summarize(report.wrappedFeed, 2025);
  assert.ok(summary2025);
  assert.equal(summary2025.count, 1);
});

test('rank module applies calibrated 2026 percentile tiers, tail hiding, and per-year isolation', () => {
  const quiet = { year: 2026, count: 1, words: 800, activeWeeks: 1 };
  assert.equal(rankBadge(quiet), '');
  assert.equal(rankInfo(quiet).isTop, false);

  // v6 calibrated 749-blog 2026 cohort metadata (excluding 1 confirmed migration outlier)
  assert.equal(COHORTS[2026].total, 749);
  assert.equal(COHORTS[2026].active, 623);
  assert.equal(COHORTS[2026].silent, 126);
  assert.equal(COHORTS[2026].analyzerVersion, 6);
  assert.equal(COHORTS[2026].excludedOutlierCount, 1);

  // Exact boundary checks across all 7 tiers: 850 / 750 / 295 / 235 / 170 / 95 / 60
  // Helper: with words = 0 and activeWeeks = 0, score = count * 2; fine-tune fractional score via words = delta * 1500
  const atScore = (target) => {
    const base = Math.floor(target / 2);
    const rem = target - base * 2;
    return { year: 2026, count: base, words: Math.round(rem * 1500), activeWeeks: 0 };
  };
  for (const [minScore, expected, belowExpected] of [
    [850, 'Top 0.5%', 'Top 1%'],
    [750, 'Top 1%', 'Top 3%'],
    [295, 'Top 3%', 'Top 5%'],
    [235, 'Top 5%', 'Top 10%'],
    [170, 'Top 10%', 'Top 20%'],
    [95, 'Top 20%', 'Top 30%'],
    [60, 'Top 30%', ''],
  ]) {
    const on = atScore(minScore);
    const below = { year: 2026, count: 0, words: 0, activeWeeks: 0 };
    // Construct score strictly below minScore by 0.5 using words = 0 and exact integer/half arithmetic
    const targetBelow = minScore - 0.5;
    below.count = Math.floor(targetBelow / 2);
    below.words = Math.round((targetBelow - below.count * 2) * 1500);
    assert.ok(computeBlogScore(on) >= minScore);
    assert.ok(computeBlogScore(below) < minScore);
    assert.equal(rankBadge(on), expected, `score=${minScore} should be ${expected}`);
    assert.equal(rankBadge(below), belowExpected, `score=${targetBelow} should be ${belowExpected || 'none'}`);
  }

  // Real spotlight blogs
  assert.equal(rankBadge({ year: 2026, count: 428, words: 1930670, activeWeeks: 51 }), 'Top 0.5%'); // 1012.5
  assert.equal(rankBadge({ year: 2026, count: 335, words: 416157, activeWeeks: 51 }), 'Top 1%');    // 826.5
  assert.equal(rankBadge({ year: 2026, count: 271, words: 1265602, activeWeeks: 45 }), 'Top 3%');   // 689.5
  assert.equal(rankBadge({ year: 2026, count: 42, words: 102122, activeWeeks: 19 }), 'Top 10%');    // 180.58
  assert.equal(rankBadge({ year: 2026, count: 45, words: 42835, activeWeeks: 41 }), 'Top 10%');     // 180.06
  assert.equal(rankBadge({ year: 2026, count: 12, words: 53027, activeWeeks: 12 }), 'Top 30%');     // 77.35
  assert.equal(rankBadge({ year: 2026, count: 12, words: 20000, activeWeeks: 12 }), '');            // 55.33

  // Uncalibrated years hide percentile cleanly
  const uncalibrated = rankInfo({ year: 2025, count: 200, words: 200000, activeWeeks: 50 });
  assert.equal(uncalibrated.label, '');
  assert.equal(uncalibrated.cohort, null);

  // Built-in examples use the same formula (no hardcoded sample ranks)
  assert.equal(rankBadge(summarize(example(2026, 0), 2026)), 'Top 10%'); // 林间来信 229.9
  assert.equal(rankBadge(summarize(example(2026, 1), 2026)), 'Top 3%');  // 像素工坊 391.0
  assert.equal(rankBadge(summarize(example(2026, 2), 2026)), 'Top 30%'); // 岛屿放映室 77.4

  // Scheme A top badge hierarchy: 日更传奇 (300+ & >=40 weeks) / 著作等身 (500k+ words) / 百篇作家 (100+ posts)
  const mkDate = (idx) => {
    const d = new Date(Date.UTC(2026, 0, 1 + idx));
    return d.toISOString().slice(0, 10);
  };
  const dailyLegend = summarize({
    title: '日更站',
    site: 'https://daily.example/',
    posts: Array.from({ length: 335 }, (_, i) => ({ date: mkDate(i), title: `D${i}`, words: 1000, href: '', tags: [] })),
  }, 2026);
  assert.equal(dailyLegend.badge.name, '日更传奇');

  const megaWords = summarize({
    title: '巨著站',
    site: 'https://mega.example/',
    posts: Array.from({ length: 120 }, (_, i) => ({ date: mkDate(i * 2), title: `M${i}`, words: 5000, href: '', tags: [] })),
  }, 2026);
  assert.equal(megaWords.badge.name, '著作等身');

  const hundredAuthor = summarize({
    title: '百篇站',
    site: 'https://hundred.example/',
    posts: Array.from({ length: 118 }, (_, i) => ({ date: mkDate(i * 2), title: `H${i}`, words: 1200, href: '', tags: [] })),
  }, 2026);
  assert.equal(hundredAuthor.badge.name, '百篇作家');

  // Shared crawler limits stay frozen across prod, dev, and cohort scan
  assert.deepEqual(DEFAULT_ANALYZE_LIMITS, {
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
  assert.equal(COHORT_ANALYZE_LIMITS.maxExtraBackfill, 500);
  assert.equal(COHORT_ANALYZE_LIMITS.maxExtraHydrate, 500);
  assert.equal(COHORT_ANALYZE_LIMITS.maxSpikeProbes, 500);
  assert.equal(COHORT_ANALYZE_LIMITS.allowSpikeEarlyStop, false);
});

test('unified 45-subrequest budget holds on 45-post blog with redirects, and batch runner completes all 45', async () => {
  const mkHtml = (n, date) =>
    `<!doctype html><html><head><title>文章 ${n}</title><meta property="article:published_time" content="${date}T10:00:00+08:00"></head>` +
    `<body><article><h1>文章 ${n}</h1><p>${'完整正文测试文字。'.repeat(25)}</p><a href="/tags/开发/">开发</a></article></body></html>`;

  const fixtures = new Map();
  fixtures.set(
    'https://budget45.example/',
    '<!doctype html><html><head><title>预算测试站</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body></body></html>',
  );
  const rssItems = [];
  const smEntries = [];
  for (let i = 1; i <= 45; i += 1) {
    const month = String(Math.min(12, Math.ceil(i / 4))).padStart(2, '0');
    const day = String(((i - 1) % 27) + 1).padStart(2, '0');
    const date = `2026-${month}-${day}`;
    const url = `https://budget45.example/posts/p${i}/`;
    const canonical = `https://budget45.example/posts/p${i}`;
    fixtures.set(url, { redirect: canonical }); // Every 3rd post redirects to stress redirect budget counting
    fixtures.set(i % 3 === 0 ? canonical : url, mkHtml(i, date));
    if (i > 35) {
      rssItems.push(`<item><title>文章 ${i}</title><link>${url}</link><pubDate>${date}T10:00:00+08:00</pubDate><description>短摘要</description></item>`);
    }
    smEntries.push(`<url><loc>${url}</loc><lastmod>${date}</lastmod></url>`);
  }
  fixtures.set(
    'https://budget45.example/feed.xml',
    `<?xml version="1.0"?><rss version="2.0"><channel><title>预算测试站</title>${rssItems.reverse().join('')}</channel></rss>`,
  );
  fixtures.set(
    'https://budget45.example/sitemap.xml',
    `<?xml version="1.0"?><urlset>${smEntries.join('')}</urlset>`,
  );

  let phase1Calls = 0;
  let batchCalls = 0;
  const makeFetch = (counter) => async (url) => {
    counter();
    const u = String(url);
    const hit = fixtures.get(u);
    if (!hit) return new Response('Not Found', { status: 404 });
    if (typeof hit === 'object' && hit.redirect) {
      return new Response('', { status: 301, headers: { location: hit.redirect } });
    }
    return new Response(hit, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };

  // Phase 1 must NEVER exceed 45 subrequests even with 404 probes + 301 redirects
  const report = await analyzeBlogCore('https://budget45.example/', {
    year: 2026,
    fetchImpl: makeFetch(() => { phase1Calls += 1; }),
    ...DEFAULT_ANALYZE_LIMITS,
  });
  assert.ok(phase1Calls <= 45, `Phase 1 made ${phase1Calls} fetches, exceeding 45 budget`);
  assert.equal(report.coverage.subrequestsUsed, phase1Calls);
  assert.ok(report.wrappedFeed.pending, 'Overflow articles must move to pending');

  // Drain all pending batches through shared completeWrappedFeed
  const signedPending = await signPendingBatches(report.wrappedFeed.pending, { secret: 'test-secret-0123456789' });
  report.wrappedFeed.pending = signedPending;
  assert.ok(signedPending.batches.length >= 1);

  await completeWrappedFeed(report.wrappedFeed, {
    targetYear: 2026,
    executeBatch: async (payload) => {
      batchCalls = 0;
      const verified = await verifyBatchToken({ ...payload, secret: 'test-secret-0123456789' });
      assert.equal(verified.ok, true);
      const res = await fetchArticleBatchCore({
        siteOrigin: payload.siteOrigin,
        year: payload.year,
        mode: payload.mode,
        items: payload.items,
        fetchImpl: makeFetch(() => { batchCalls += 1; }),
      });
      assert.ok(batchCalls <= 45, `Batch made ${batchCalls} fetches, exceeding 45 budget`);
      return res;
    },
  });

  const summary = summarize(report.wrappedFeed, 2026);
  assert.equal(summary.count, 45);
  assert.equal(report.wrappedFeed.incomplete, false);
  assert.equal(report.wrappedFeed.completeness.complete, true);
  assert.equal(report.wrappedFeed.completeness.failedBackfill, 0);
  assert.equal(report.wrappedFeed.completeness.failedHydrate, 0);
});

test('partial failure stays incomplete, redirects to private IPs are blocked, and batch tokens reject tampering', async () => {
  const mkHtml = (title, date) =>
    `<!doctype html><html><head><title>${title}</title><meta property="article:published_time" content="${date}T10:00:00+08:00"></head>` +
    `<body><article><h1>${title}</h1><p>这是一篇简短的图文日志正文。</p></article></body></html>`;

  // 1) Redirect to private IP must be blocked before fetching 127.0.0.1
  let hitPrivate = false;
  const redirectFetch = async (url) => {
    const u = String(url);
    if (u.includes('127.0.0.1')) {
      hitPrivate = true;
      return new Response('SECRET', { status: 200 });
    }
    if (u === 'https://redir.example/p-evil') {
      return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
    }
    if (u === 'https://redir.example/p-ok') {
      return new Response(mkHtml('短文一篇', '2026-04-01'), { status: 200 });
    }
    if (u === 'https://redir.example/p-fail') {
      return new Response('Upstream Unavailable', { status: 503 });
    }
    return new Response('Not Found', { status: 404 });
  };

  const partialBatch = await fetchArticleBatchCore({
    siteOrigin: 'https://redir.example',
    year: 2026,
    mode: 'backfill',
    items: [
      { url: 'https://redir.example/p-ok', timestamp: Date.parse('2026-04-01') },
      { url: 'https://redir.example/p-evil', timestamp: Date.parse('2026-04-02') },
      { url: 'https://redir.example/p-fail', timestamp: Date.parse('2026-04-03') },
    ],
    fetchImpl: redirectFetch,
  });

  assert.equal(hitPrivate, false, 'Must NEVER follow redirect to private IP');
  assert.equal(partialBatch.complete, false);
  assert.equal(partialBatch.posts.length, 1);
  // Short real article page (fetched HTML with >0 words) must be marked full content consistently
  assert.equal(partialBatch.posts[0].summary, false);
  assert.ok(partialBatch.failed >= 1);

  // 2) Partial backfill failure must keep feed.incomplete === true (NOT flip to false because 1 succeeded!)
  const feed = {
    title: '残缺测试',
    site: 'https://redir.example/',
    incomplete: true,
    pending: {
      origin: 'https://redir.example',
      year: 2026,
      batchSize: 20,
      truncated: false,
      baseIncomplete: false,
      backfill: [
        { url: 'https://redir.example/p-ok', timestamp: Date.parse('2026-04-01') },
        { url: 'https://redir.example/p-fail', timestamp: Date.parse('2026-04-03') },
      ],
      hydrate: [],
    },
    posts: [
      { date: '2026-10-01', title: '已有文章', href: 'https://redir.example/p-existing', words: 500, summary: false, tags: [] },
    ],
  };

  await completeWrappedFeed(feed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: redirectFetch }),
  });
  assert.equal(feed.posts.length, 2);
  assert.equal(feed.incomplete, true, 'Partial backfill failure must remain marked incomplete');
  assert.equal(feed.completeness.complete, false);
  assert.equal(feed.completeness.failedBackfill, 1);

  // 3) HMAC batch token verification requires a real production secret and rejects missing/tampered/expired tokens
  const testSecret = 'unit-secret-0123456789abcdef';
  await assert.rejects(() =>
    signBatchToken({
      siteOrigin: 'https://batch.example',
      year: 2026,
      mode: 'backfill',
      items: [{ url: 'https://batch.example/a', timestamp: null }],
      exp: Date.now() + 60_000,
      secret: '',
    }),
  );

  const noSecretRes = await articlesHandler({
    env: {},
    request: new Request('https://time.example/api/articles', {
      method: 'POST',
      body: JSON.stringify({
        siteOrigin: 'https://batch.example',
        year: 2026,
        mode: 'backfill',
        items: [{ url: 'https://batch.example/a', timestamp: null }],
      }),
    }),
  });
  assert.equal(noSecretRes.status, 503);

  const exp = Date.now() + 60_000;
  const sig = await signBatchToken({
    siteOrigin: 'https://batch.example',
    year: 2026,
    mode: 'backfill',
    items: [{ url: 'https://batch.example/a', timestamp: null }],
    exp,
    secret: testSecret,
  });

  const missingSigRes = await articlesHandler({
    env: { BATCH_SIGNING_SECRET: testSecret },
    request: new Request('https://time.example/api/articles', {
      method: 'POST',
      body: JSON.stringify({
        siteOrigin: 'https://batch.example',
        year: 2026,
        mode: 'backfill',
        items: [{ url: 'https://batch.example/a', timestamp: null }],
      }),
    }),
  });
  assert.equal(missingSigRes.status, 403);

  const tamperedRes = await articlesHandler({
    env: { BATCH_SIGNING_SECRET: testSecret },
    request: new Request('https://time.example/api/articles', {
      method: 'POST',
      body: JSON.stringify({
        siteOrigin: 'https://batch.example',
        year: 2026,
        mode: 'backfill',
        items: [{ url: 'https://batch.example/b', timestamp: null }],
        exp,
        sig,
      }),
    }),
  });
  assert.equal(tamperedRes.status, 403);

  const expiredVerify = await verifyBatchToken({
    siteOrigin: 'https://batch.example',
    year: 2026,
    mode: 'backfill',
    items: [{ url: 'https://batch.example/a', timestamp: null }],
    exp: Date.now() - 1000,
    sig,
    secret: testSecret,
  });
  assert.equal(expiredVerify.ok, false);
});

test('403 blocked articles mark batch & feed incomplete without caching, while 404 gone articles stay clean', async () => {
  const mkHtml = (title, date) =>
    `<!doctype html><html><head><title>${title}</title><meta property="article:published_time" content="${date}T10:00:00+08:00"></head>` +
    `<body><article><h1>${title}</h1><p>这是一篇正常抓取到的完整博文内容。</p></article></body></html>`;

  const fetchCounts = new Map();
  const mockFetch = async (url) => {
    const u = String(url);
    fetchCounts.set(u, (fetchCounts.get(u) || 0) + 1);
    if (u.endsWith('/ok')) return new Response(mkHtml('正常文章', '2026-04-01'), { status: 200 });
    if (u.endsWith('/gone')) return new Response('Not Found', { status: 404 });
    if (u.endsWith('/blocked1') || u.endsWith('/blocked2')) return new Response('Forbidden', { status: 403 });
    return new Response('Not Found', { status: 404 });
  };

  // 1) 403 must NOT retry, must mark batch incomplete, and must NOT produce retryBatch
  const blockedBatch = await fetchArticleBatchCore({
    siteOrigin: 'https://guard.example',
    year: 2026,
    mode: 'backfill',
    items: [
      { url: 'https://guard.example/ok', timestamp: Date.parse('2026-04-01') },
      { url: 'https://guard.example/gone', timestamp: Date.parse('2026-04-02') },
      { url: 'https://guard.example/blocked1', timestamp: Date.parse('2026-04-03') },
      { url: 'https://guard.example/blocked2', timestamp: Date.parse('2026-04-04') },
    ],
    fetchImpl: mockFetch,
  });
  assert.equal(blockedBatch.fetched, 1);
  assert.equal(blockedBatch.skipped, 1);
  assert.equal(blockedBatch.blocked, 2);
  assert.equal(blockedBatch.retryableFailed, 0);
  assert.equal(blockedBatch.failed, 2);
  assert.equal(blockedBatch.complete, false);
  assert.equal(fetchCounts.get('https://guard.example/blocked1'), 1, '403 must not waste budget retrying');

  // Feed completed with 403 batch stays incomplete
  const feed = {
    title: '防爬站',
    site: 'https://guard.example/',
    incomplete: true,
    pending: {
      origin: 'https://guard.example',
      year: 2026,
      batchSize: 20,
      truncated: false,
      baseIncomplete: false,
      backfill: [
        { url: 'https://guard.example/ok', timestamp: Date.parse('2026-04-01') },
        { url: 'https://guard.example/blocked1', timestamp: Date.parse('2026-04-03') },
        { url: 'https://guard.example/blocked2', timestamp: Date.parse('2026-04-04') },
      ],
      hydrate: [],
    },
    posts: [{ date: '2026-10-01', title: '已有', href: 'https://guard.example/p0', words: 500, summary: false, tags: [] }],
  };
  await completeWrappedFeed(feed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: mockFetch }),
  });
  assert.equal(feed.incomplete, true);
  assert.equal(feed.completeness.complete, false);
  assert.equal(feed.completeness.failedBackfill, 2);

  // 2) Only 404 (confirmed deleted) still counts as complete
  const goneOnly = await fetchArticleBatchCore({
    siteOrigin: 'https://guard.example',
    year: 2026,
    mode: 'backfill',
    items: [
      { url: 'https://guard.example/ok', timestamp: Date.parse('2026-04-01') },
      { url: 'https://guard.example/gone', timestamp: Date.parse('2026-04-02') },
    ],
    fetchImpl: mockFetch,
  });
  assert.equal(goneOnly.complete, true);
  assert.equal(goneOnly.skipped, 1);
  assert.equal(goneOnly.failed, 0);

  // 3) Cloudflare /api/articles returns Cache-Control: no-store for 403-degraded batch (never 24h cached)
  const secret = 'cache-guard-secret-0123456789';
  const items = [
    { url: 'https://guard.example/ok', timestamp: Date.parse('2026-04-01') },
    { url: 'https://guard.example/blocked1', timestamp: Date.parse('2026-04-03') },
  ];
  const exp = Date.now() + 60_000;
  const sig = await signBatchToken({ siteOrigin: 'https://guard.example', year: 2026, mode: 'backfill', items, exp, secret });
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    const res = await articlesHandler({
      env: { BATCH_SIGNING_SECRET: secret },
      request: new Request('https://time.example/api/articles', {
        method: 'POST',
        body: JSON.stringify({ siteOrigin: 'https://guard.example', year: 2026, mode: 'backfill', items, exp, sig }),
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const json = await res.json();
    assert.equal(json.complete, false);
    assert.equal(json.blocked, 1);
    assert.equal(json.retryBatch, undefined);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('safeFetchText enforces timeout across full body download and caps chunked streams without Content-Length', async () => {
  // 1) Headers return instantly, body stalls mid-stream -> timeout must abort download cleanly
  const stalledFetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('partial-chunk-'));
          // Never closes -> would hang forever if timer were cleared after headers!
        },
      }),
      { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } },
    );

  const t0 = Date.now();
  await assert.rejects(
    () => safeFetchText('https://slow.example/post', { timeoutMs: 90, fetchImpl: stalledFetch }),
    /请求超时/,
  );
  assert.ok(Date.now() - t0 < 1500, 'Timeout should abort stalled body promptly');

  // 2) Chunked stream without Content-Length stops reading once maxBytes is reached
  let chunksPulled = 0;
  const hugeChunkFetch = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          chunksPulled += 1;
          controller.enqueue(new Uint8Array(64).fill(65)); // 64 bytes of 'A' per pull
          if (chunksPulled >= 100) controller.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } },
    );

  const capped = await safeFetchText('https://huge.example/post', { maxBytes: 120, fetchImpl: hugeChunkFetch });
  assert.equal(capped.text.length, 120);
  assert.ok(chunksPulled <= 4, `Expected early cancel after ~2 chunks, got ${chunksPulled}`);
});

test('cohort summary excludes incomplete & silent-incomplete blogs from ranking and validates checkpoint version', () => {
  assert.equal(isCheckpointCompatible({ analyzerVersion: ANALYZER_VERSION, year: 2026 }, 2026), true);
  assert.equal(isCheckpointCompatible({ year: 2026 }, 2026), false);
  assert.equal(isCheckpointCompatible({ analyzerVersion: ANALYZER_VERSION - 1, year: 2026 }, 2026), false);
  assert.equal(isCheckpointCompatible({ analyzerVersion: ANALYZER_VERSION, year: 2025 }, 2026), false);

  const rows = [
    {
      domainName: 'a.example', status: 'ok', usedSource: 'homepage', count: 50, words: 80000, partial: false,
      avgFullTextWords: 1600, activeWeeks: 30, activeMonths: 10, hasAvatar: true, fromTags: true, badge: '高产作者',
      score: 198.33, incomplete: false, completeness: { complete: true },
    },
    {
      domainName: 'b.example', status: 'ok', usedSource: 'homepage', count: 10, words: 15000, partial: false,
      avgFullTextWords: 1500, activeWeeks: 8, activeMonths: 6, hasAvatar: true, fromTags: true, badge: '月刊主编',
      score: 42, incomplete: false, completeness: { complete: true },
    },
    {
      domainName: 'silent.example', status: 'no_posts_in_year', incomplete: false, completeness: { complete: true },
    },
    {
      // 403 degraded blog: still ok for personal report, MUST be excluded from formal ranking cohort
      domainName: 'partial403.example', status: 'ok', usedSource: 'homepage', count: 37, words: 30000, partial: false,
      activeWeeks: 20, activeMonths: 9, score: 500, incomplete: true,
      completeness: { complete: false, failedBackfill: 8 },
    },
    {
      // Failed/truncated silent blog: MUST NOT be misclassified as confirmed 0-post silent!
      domainName: 'bad-silent.example', status: 'no_posts_in_year', incomplete: true,
      completeness: { complete: false, failedBackfill: 5 },
    },
    {
      domainName: 'down.example', status: 'error', error: 'Timeout after 20000ms',
    },
  ];

  assert.equal(classifyCohortRow(rows[0]), 'complete_active');
  assert.equal(classifyCohortRow(rows[2]), 'confirmed_silent');
  assert.equal(classifyCohortRow(rows[3]), 'partial_incomplete');
  assert.equal(classifyCohortRow(rows[4]), 'partial_incomplete');
  assert.equal(classifyCohortRow(rows[5]), 'failed');

  const summary = summarizeCohortResults(rows, { year: 2026 });
  assert.equal(summary.coverage.rankingEligibleTotal, 3); // a + b + silent
  assert.equal(summary.coverage.completeActive, 2);
  assert.equal(summary.coverage.confirmedSilent, 1);
  assert.equal(summary.coverage.partialIncomplete, 2);
  assert.equal(summary.coverage.errors, 1);
  assert.equal(summary.coverage.excludedReasons.failedBackfill, 1);
  assert.equal(summary.coverage.excludedReasons.silentIncomplete, 1);
  assert.equal(summary.metricsActiveOnly.score.n, 2);
  assert.equal(summary.metricsAllReachable.score.n, 3);
  assert.equal(summary.top20ByScore.length, 2);
  assert.equal(summary.top20ByScore[0].domain, 'a.example'); // partial403 (score 500) excluded!
});

test('parseBlogListContent parses local txt/csv and json blog lists with normalization and dedup', () => {
  const txt = [
    '# Local indie blog list',
    'url,rss',
    'alpha.example',
    'https://alpha.example/',
    'https://beta.example, https://beta.example/feed.xml',
    'http://gamma.example:8080/blog https://gamma.example/rss.xml',
    'invalid-protocol://bad.example',
  ].join('\n');
  const fromTxt = parseBlogListContent(txt);
  assert.equal(fromTxt.length, 3);
  assert.equal(fromTxt[0].address, 'https://alpha.example');
  assert.equal(fromTxt[0].domainName, 'alpha.example');
  assert.equal(fromTxt[1].rssAddress, 'https://beta.example/feed.xml');
  assert.equal(fromTxt[2].address, 'http://gamma.example:8080/blog');

  const json = JSON.stringify({
    blogs: [
      'https://one.example',
      { address: 'https://two.example', rss: 'https://two.example/atom.xml', name: 'Two' },
      { address: 'https://draft.example', draft: true },
      { url: 'https://three.example/blog' },
    ],
  });
  const fromJson = parseBlogListContent(json, { isJson: true, limit: 2 });
  assert.equal(fromJson.length, 2);
  assert.equal(fromJson[0].domainName, 'one.example');
  assert.equal(fromJson[1].name, 'Two');
  assert.equal(fromJson[1].rssAddress, 'https://two.example/atom.xml');
});

test('high-volume hydrate capacity transfers unused Phase 1 budget and flags true truncation accurately', async () => {
  const mkHtml = (n, date) =>
    `<!doctype html><html><head><title>高产篇 ${n}</title><meta property="article:published_time" content="${date}T10:00:00+08:00"></head>` +
    `<body><article><h1>高产篇 ${n}</h1><p>${'完整正文测试文字。'.repeat(20)}</p></article></body></html>`;

  const buildFixtures = (summaryCount, smExtraCount) => {
    const fixtures = new Map();
    fixtures.set(
      'https://mega.example/',
      '<!doctype html><html><head><title>高产站</title><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head><body></body></html>',
    );
    const rssItems = [];
    const smEntries = [];
    const total = summaryCount + smExtraCount;
    for (let i = 1; i <= total; i += 1) {
      const m = String(Math.min(12, Math.ceil((i / total) * 11) + 1)).padStart(2, '0');
      const d = String(((i - 1) % 27) + 1).padStart(2, '0');
      const date = `2026-${m}-${d}`;
      const url = `https://mega.example/posts/p${i}/`;
      fixtures.set(url, mkHtml(i, date));
      smEntries.push(`<url><loc>${url}</loc><lastmod>${date}</lastmod></url>`);
      if (i > smExtraCount) {
        rssItems.push(`<item><title>高产篇 ${i}</title><link>${url}</link><pubDate>${date}T10:00:00+08:00</pubDate><description>短摘要</description></item>`);
      }
    }
    fixtures.set(
      'https://mega.example/rss.xml',
      `<?xml version="1.0"?><rss version="2.0"><channel><title>高产站</title>${rssItems.reverse().join('')}</channel></rss>`,
    );
    fixtures.set(
      'https://mega.example/sitemap.xml',
      `<?xml version="1.0"?><urlset>${smEntries.join('')}</urlset>`,
    );
    return async (url) => {
      const body = fixtures.get(String(url));
      if (!body) return new Response('Not Found', { status: 404 });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    };
  };

  // Case 1: 260 summary RSS + 26 Sitemap (exact repro of GPT's 286-post scenario) -> 0 left as summary!
  const fetch286 = buildFixtures(260, 26);
  const report286 = await analyzeBlogCore('https://mega.example/', {
    year: 2026,
    fetchImpl: fetch286,
    ...DEFAULT_ANALYZE_LIMITS,
  });
  assert.ok(report286.coverage.subrequestsUsed <= 45);
  assert.equal(report286.wrappedFeed.pending?.truncated, false);
  await completeWrappedFeed(report286.wrappedFeed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: fetch286 }),
  });
  assert.equal(report286.wrappedFeed.posts.length, 286);
  const leftSummary286 = report286.wrappedFeed.posts.filter((p) => p.summary).length;
  assert.equal(leftSummary286, 0, 'All 260 summary RSS posts must be hydrated');
  assert.equal(report286.wrappedFeed.completeness.complete, true);
  assert.equal(report286.wrappedFeed.incomplete, false);

  // Case 2: 410 summary RSS + 26 Sitemap (exceeds 28 + 380 = 408 hydrate cap by 2) -> MUST flag truncated & incomplete!
  const fetch436 = buildFixtures(410, 26);
  const report436 = await analyzeBlogCore('https://mega.example/', {
    year: 2026,
    fetchImpl: fetch436,
    ...DEFAULT_ANALYZE_LIMITS,
  });
  assert.equal(report436.wrappedFeed.pending?.truncated, true);
  await completeWrappedFeed(report436.wrappedFeed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: fetch436 }),
  });
  assert.equal(report436.wrappedFeed.completeness.truncated, true);
  assert.equal(report436.wrappedFeed.completeness.complete, false);
  assert.equal(report436.wrappedFeed.incomplete, true);
});

test('HTTP 200 blank/challenge pages fail parsing without caching, and incomplete feeds degrade copy & hide Top rank', async () => {
  const okHtml =
    '<!doctype html><html><head><title>真文章</title><meta property="article:published_time" content="2026-04-01T10:00:00+08:00"></head>' +
    '<body><article><h1>真文章</h1><p>这是一篇真实可读的独立博客文章正文内容。</p></article></body></html>';
  const blankHtml = '<!doctype html><html><head><title>空白页</title></head><body></body></html>';
  const spaShellHtml = '<!doctype html><html><head><title>SPA</title></head><body><div id="root">Loading...</div></body></html>';
  const challengeHtml =
    '<!doctype html><html><head><title>Just a moment...</title></head>' +
    '<body><div id="cf-browser-verification">Checking your browser before accessing. Please enable JavaScript and cookies.</div></body></html>';

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/ok')) return new Response(okHtml, { status: 200 });
    if (u.endsWith('/blank')) return new Response(blankHtml, { status: 200 });
    if (u.endsWith('/spa')) return new Response(spaShellHtml, { status: 200 });
    if (u.endsWith('/cf')) return new Response(challengeHtml, { status: 200 });
    return new Response('Not Found', { status: 404 });
  };

  const batch = await fetchArticleBatchCore({
    siteOrigin: 'https://parse.example',
    year: 2026,
    mode: 'backfill',
    items: [
      { url: 'https://parse.example/ok', timestamp: Date.parse('2026-04-01') },
      { url: 'https://parse.example/blank', timestamp: Date.parse('2026-04-02') },
      { url: 'https://parse.example/spa', timestamp: Date.parse('2026-04-03') },
      { url: 'https://parse.example/cf', timestamp: Date.parse('2026-04-04') },
    ],
    fetchImpl: mockFetch,
  });
  assert.equal(batch.fetched, 4);
  assert.equal(batch.parsed, 1);
  assert.equal(batch.unparseable, 3);
  assert.equal(batch.failed, 3);
  assert.equal(batch.complete, false);

  // Verify /api/articles returns no-store for HTTP 200 unparseable batch
  const secret = 'parse-secret-0123456789abcdef';
  const items = [
    { url: 'https://parse.example/ok', timestamp: Date.parse('2026-04-01') },
    { url: 'https://parse.example/blank', timestamp: Date.parse('2026-04-02') },
  ];
  const exp = Date.now() + 60_000;
  const sig = await signBatchToken({ siteOrigin: 'https://parse.example', year: 2026, mode: 'backfill', items, exp, secret });
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    const res = await articlesHandler({
      env: { BATCH_SIGNING_SECRET: secret },
      request: new Request('https://time.example/api/articles', {
        method: 'POST',
        body: JSON.stringify({ siteOrigin: 'https://parse.example', year: 2026, mode: 'backfill', items, exp, sig }),
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const json = await res.json();
    assert.equal(json.complete, false);
    assert.equal(json.unparseable, 1);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Frontend lightweight degradation for incomplete feed: keeps badge, hides Top %, uses honest copy
  const incompleteData = summarize({
    title: '半完整博客',
    site: 'https://partial.example/',
    incomplete: true,
    completeness: { complete: false, failedBackfill: 8, failedHydrate: 0 },
    posts: Array.from({ length: 42 }, (_, i) => ({
      date: `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 25) + 1).padStart(2, '0')}`,
      title: `文章 ${i + 1}`,
      words: 2500,
      summary: false,
      href: `https://partial.example/p/${i + 1}`,
      tags: ['随笔'],
    })),
  }, 2026);

  assert.equal(incompleteData.incomplete, true);
  assert.equal(incompleteData.badge.name, '笔耕不辍'); // Annual badge preserved!
  assert.equal(rankBadge(incompleteData), '');         // Top % rank hidden when incomplete!
  assert.equal(posterFacts(incompleteData).total[0], '可见字数');
  const pages = pagesFor(incompleteData);
  assert.match(pages.find((p) => p.name === 'posts').body, /这一年，我们找到了/);
  assert.match(pages.find((p) => p.name === 'words').body, /WORDS[\s\S]*可见字数/);
  assert.match(pages.find((p) => p.name === 'words').body, /按可见内容估算/);
});

test('sitemap backfill filters tag/listing/bilingual-mirror URLs, honors JSON-LD datePublished, and guards lastmod spikes', async () => {
  const mkArticle = (title, pubDate, { metaType = 'jsonld', body = '这是一篇真实发布的独立博客文章正文内容。'.repeat(6) } = {}) => {
    const headDate =
      metaType === 'jsonld'
        ? `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","datePublished":"${pubDate}","dateModified":"2026-12-04T23:00:00+08:00"}</script>`
        : metaType === 'bytedance'
          ? `<meta property="bytedance:published_time" content="${pubDate}"><meta property="bytedance:updated_time" content="2026-12-04T23:00:00+08:00">`
          : '';
    return `<!doctype html><html><head><title>${title}</title>${headDate}</head><body><article><h1>${title}</h1><p>${body}</p></article></body></html>`;
  };
  const tagListingHtml =
    '<!doctype html><html><head><title>iOS 分类</title></head><body><main>' +
    '<article><h2>文章A</h2><p>摘要A</p></article><article><h2>文章B</h2><p>摘要B</p></article><article><h2>文章C</h2><p>摘要C</p></article>' +
    '</main></body></html>';
  const shortPhotoHtml =
    '<!doctype html><html><head><title>随手拍</title><meta property="article:published_time" content="2026-03-10T10:00:00+08:00"></head>' +
    '<body><article><h1>随手拍</h1><p>晚霞</p><img src="/sunset.jpg" alt="sunset"></article></body></html>';

  const fixtures = new Map([
    [
      'https://clean.example/',
      '<!doctype html><html><head><title>干净博客</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body></body></html>',
    ],
    [
      'https://clean.example/feed.xml',
      `<?xml version="1.0"?><rss version="2.0"><channel><title>干净博客</title>
        <item><title>新文3</title><link>https://clean.example/ios/300.html</link><pubDate>2026-12-04T10:00:00+08:00</pubDate><description>短摘要</description></item>
        <item><title>新文2</title><link>https://clean.example/skill/299.html</link><pubDate>2026-10-01T10:00:00+08:00</pubDate><description>短摘要</description></item>
        <item><title>新文1</title><link>https://clean.example/talk/298.html</link><pubDate>2026-08-01T10:00:00+08:00</pubDate><description>短摘要</description></item>
      </channel></rss>`,
    ],
    [
      'https://clean.example/sitemap.xml',
      `<?xml version="1.0"?><sitemapindex>
        <sitemap><loc>https://clean.example/tag-sitemap.xml</loc></sitemap>
        <sitemap><loc>https://clean.example/page-sitemap.xml</loc></sitemap>
        <sitemap><loc>https://clean.example/post-sitemap.xml</loc></sitemap>
      </sitemapindex>`,
    ],
    [
      'https://clean.example/tag-sitemap.xml',
      '<?xml version="1.0"?><urlset><url><loc>https://clean.example/custom-tag-leak/</loc><lastmod>2026-12-04</lastmod></url></urlset>',
    ],
    [
      'https://clean.example/post-sitemap.xml',
      `<?xml version="1.0"?><urlset>
        <url><loc>https://clean.example/list.html</loc><lastmod>2026-12-04</lastmod></url>
        <url><loc>https://clean.example/home.html</loc><lastmod>2026-12-04</lastmod></url>
        <url><loc>https://clean.example/tag/ios/</loc><lastmod>2026-12-04</lastmod></url>
        <url><loc>https://clean.example/en/ios/300.html</loc><lastmod>2026-12-04</lastmod></url>
        <url><loc>https://clean.example/ios-section/</loc><lastmod>2026-05-01</lastmod></url>
        <url><loc>https://clean.example/ios/300.html</loc><lastmod>2026-12-04</lastmod></url>
        <url><loc>https://clean.example/skill/299.html</loc><lastmod>2026-10-01</lastmod></url>
        <url><loc>https://clean.example/talk/298.html</loc><lastmod>2026-08-01</lastmod></url>
        <url><loc>https://clean.example/ios/250.html</loc><lastmod>2026-03-10</lastmod></url>
        <url><loc>https://clean.example/ios/100.html</loc><lastmod>2026-12-04</lastmod></url>
        <url><loc>https://clean.example/ios/99.html</loc><lastmod>2026-12-04</lastmod></url>
      </urlset>`,
    ],
    ['https://clean.example/ios/300.html', mkArticle('新文3', '2026-12-04T10:00:00+08:00')],
    ['https://clean.example/skill/299.html', mkArticle('新文2', '2026-10-01T10:00:00+08:00')],
    ['https://clean.example/talk/298.html', mkArticle('新文1', '2026-08-01T10:00:00+08:00')],
    ['https://clean.example/ios/250.html', shortPhotoHtml],
    // Old 2024 articles whose sitemap <lastmod> was bumped to 2026-12-04 -> MUST be filtered out!
    ['https://clean.example/ios/100.html', mkArticle('2024旧文JSONLD', '2024-10-14T18:12:00+08:00', { metaType: 'jsonld' })],
    ['https://clean.example/ios/99.html', mkArticle('2023旧文Meta', '2023-06-01T12:00:00+08:00', { metaType: 'bytedance' })],
    // Custom-slug listing page with 3 <article> cards -> MUST be skipped, NOT counted!
    ['https://clean.example/ios-section/', tagListingHtml],
  ]);

  let fetchedTagSitemap = false;
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('tag-sitemap.xml')) fetchedTagSitemap = true;
    const body = fixtures.get(u);
    if (!body) return new Response('Not Found', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };

  const report = await analyzeBlogCore('https://clean.example/', {
    year: 2026,
    fetchImpl: mockFetch,
    ...DEFAULT_ANALYZE_LIMITS,
  });
  await completeWrappedFeed(report.wrappedFeed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: mockFetch }),
  });

  assert.equal(fetchedTagSitemap, false, 'Must skip tag-sitemap.xml from sitemap index');
  const summary = summarize(report.wrappedFeed, 2026);
  // Only the 3 RSS posts + 1 genuine 2026 short photo post = 4 posts (zero tag/listing/mirror/old-lastmod leaks!)
  assert.equal(summary.count, 4);
  assert.deepEqual(
    report.wrappedFeed.posts.map((p) => p.title),
    ['随手拍', '新文1', '新文2', '新文3'],
  );
  assert.equal(report.wrappedFeed.completeness.complete, true);

  // Bulk <lastmod> spike day test: 5 real Jan-Jul 2026 posts + 80 old 2023 posts bumped to 2026-12-04
  // Non-spike posts MUST run first, spike probes MUST early-stop without fetching all 80 old posts!
  const spikeFixtures = new Map([
    [
      'https://spike.example/',
      '<!doctype html><html><head><title>改版博客</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body></body></html>',
    ],
    [
      'https://spike.example/feed.xml',
      `<?xml version="1.0"?><rss version="2.0"><channel><title>改版博客</title>
        <item><title>最新1</title><link>https://spike.example/p/901.html</link><pubDate>2026-12-04T10:00:00+08:00</pubDate><description>短摘要</description></item>
        <item><title>最新2</title><link>https://spike.example/p/902.html</link><pubDate>2026-11-01T10:00:00+08:00</pubDate><description>短摘要</description></item>
        <item><title>最新3</title><link>https://spike.example/p/903.html</link><pubDate>2026-10-01T10:00:00+08:00</pubDate><description>短摘要</description></item>
      </channel></rss>`,
    ],
  ]);
  const smRows = [
    '<url><loc>https://spike.example/p/901.html</loc><lastmod>2026-12-04</lastmod></url>',
    '<url><loc>https://spike.example/p/902.html</loc><lastmod>2026-11-01</lastmod></url>',
    '<url><loc>https://spike.example/p/903.html</loc><lastmod>2026-10-01</lastmod></url>',
  ];
  spikeFixtures.set('https://spike.example/p/901.html', mkArticle('最新1', '2026-12-04T10:00:00+08:00'));
  spikeFixtures.set('https://spike.example/p/902.html', mkArticle('最新2', '2026-11-01T10:00:00+08:00'));
  spikeFixtures.set('https://spike.example/p/903.html', mkArticle('最新3', '2026-10-01T10:00:00+08:00'));
  // 5 real earlier 2026 posts with genuine non-spike lastmod dates
  for (let i = 1; i <= 5; i += 1) {
    const d = `2026-0${i}-15`;
    const u = `https://spike.example/p/80${i}.html`;
    smRows.push(`<url><loc>${u}</loc><lastmod>${d}</lastmod></url>`);
    spikeFixtures.set(u, mkArticle(`真2026-${i}`, `${d}T10:00:00+08:00`));
  }
  // 80 old 2023 posts whose sitemap <lastmod> was bulk-bumped to 2026-12-04
  for (let i = 1; i <= 80; i += 1) {
    const u = `https://spike.example/p/10${i}.html`;
    smRows.push(`<url><loc>${u}</loc><lastmod>2026-12-04</lastmod></url>`);
    spikeFixtures.set(u, mkArticle(`旧文-${i}`, '2023-05-01T10:00:00+08:00'));
  }
  spikeFixtures.set('https://spike.example/sitemap.xml', `<?xml version="1.0"?><urlset>${smRows.join('')}</urlset>`);

  let spikeArticleFetches = 0;
  const spikeFetch = async (url) => {
    const u = String(url);
    if (u.includes('/p/10')) spikeArticleFetches += 1;
    const body = spikeFixtures.get(u);
    if (!body) return new Response('Not Found', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };
  const spikeReport = await analyzeBlogCore('https://spike.example/', {
    year: 2026,
    fetchImpl: spikeFetch,
    ...DEFAULT_ANALYZE_LIMITS,
  });
  await completeWrappedFeed(spikeReport.wrappedFeed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: spikeFetch }),
  });
  assert.equal(summarize(spikeReport.wrappedFeed, 2026).count, 8); // 3 RSS + 5 real 2026 (0 of 80 old 2023 posts!)
  assert.ok(spikeArticleFetches <= 25, `Expected early-stop on spike-day old posts, fetched ${spikeArticleFetches}`);
  assert.equal(spikeReport.wrappedFeed.completeness.complete, true);
  assert.equal(spikeReport.wrappedFeed.completeness.confidence, 'medium');
  assert.ok(spikeReport.wrappedFeed.completeness.spikeUnverified > 0);
});

test('v5 edge cases: spike failures, tail-ordered spike posts, updated time vs URL date, related aside cards, pure-photo posts, and Jan backfill', async () => {
  // 1) <time class="updated"> MUST NOT override URL publish date /2024/02/03/
  const updatedOldHtml =
    '<!doctype html><html><head><title>旧文章</title></head><body><article><h1>旧文章</h1>' +
    '<time class="updated" datetime="2026-12-04T10:00:00+08:00">2026-12-04</time>' +
    '<p>这是一篇发布于2024年但在2026年修改过的文章正文内容。</p></article></body></html>';
  const metaOld = extractArticleMetadata(updatedOldHtml, 'https://date.example/2024/02/03/test/');
  assert.equal(new Date(metaOld.timestamp).getUTCFullYear(), 2024);

  // 2) Article with BlogPosting JSON-LD + <aside> containing 2 related <article> cards is NOT a listing page
  const relatedAsideHtml =
    '<!doctype html><html><head><title>正文页</title>' +
    '<script type="application/ld+json">{"@type":"BlogPosting","datePublished":"2026-06-01T10:00:00+08:00"}</script></head>' +
    '<body><article><h1>正文页</h1><p>这是一篇正文页，侧边栏带有相关文章推荐卡片。</p></article>' +
    '<aside><article>推荐A</article><article>推荐B</article></aside></body></html>';
  assert.equal(extractArticleMetadata(relatedAsideHtml, 'https://date.example/p/1').isListingPage, false);

  // Also without JSON-LD, <aside> related articles must NOT trigger listing-page detection
  const relatedNoSchemaHtml =
    '<!doctype html><html><head><title>正文页2</title></head>' +
    '<body><article><h1>正文页2</h1><p>正文内容在这里。</p></article>' +
    '<aside><article>推荐A</article><article>推荐B</article><article>推荐C</article></aside></body></html>';
  assert.equal(extractArticleMetadata(relatedNoSchemaHtml, 'https://date.example/p/2').isListingPage, false);

  // 3) Pure photo post (0 text words, <img> inside <article>) passes; navbar avatar + "加载中" fails
  const purePhotoHtml =
    '<!doctype html><html><head><title>摄影</title></head><body><article><img src="/photo.jpg"></article></body></html>';
  assert.equal(inspectArticleBody(purePhotoHtml).parseable, true);
  assert.equal(inspectArticleBody(purePhotoHtml).wordCount, 0);

  const navAvatarLoadingHtml =
    '<!doctype html><html><head><title>SPA</title></head><body>' +
    '<header><nav><img src="/avatar.png"></nav></header>' +
    '<article>加载中...</article></body></html>';
  assert.equal(inspectArticleBody(navAvatarLoadingHtml).parseable, false);

  // 4) Spike batch HTTP failure MUST mark incomplete & confidence='low' (never silently complete: true)
  const failingSpikeFeed = {
    title: '失败尖峰站',
    site: 'https://failspike.example/',
    incomplete: true,
    pending: {
      origin: 'https://failspike.example',
      year: 2026,
      batchSize: 20,
      truncated: false,
      baseIncomplete: false,
      allowSpikeEarlyStop: true,
      spike: { spikeDetected: true, spikeCandidates: 20, spikeChecked: 0, spikeMatched: 0, spikeExcluded: 0, spikeUnverified: 0 },
      backfill: Array.from({ length: 20 }, (_, i) => ({ url: `https://failspike.example/p/${i}`, timestamp: null })),
      hydrate: [],
    },
    posts: [{ date: '2026-12-01', title: '已有', href: 'https://failspike.example/p/ok', words: 500, summary: false, tags: [] }],
  };
  await completeWrappedFeed(failingSpikeFeed, {
    targetYear: 2026,
    executeBatch: async () => { throw new Error('Network 502'); },
  });
  assert.equal(failingSpikeFeed.completeness.complete, false);
  assert.equal(failingSpikeFeed.completeness.confidence, 'low');
  assert.equal(failingSpikeFeed.completeness.failedBatches, 1);
  assert.equal(failingSpikeFeed.completeness.failedBackfill, 20);
  assert.equal(failingSpikeFeed.incomplete, true);

  // 5) Tail-ordered new posts in 80-item spike sitemap:
  //    - Cohort mode (COHORT_ANALYZE_LIMITS) checks all 80 -> finds all 8, high confidence, 0 unverified
  //    - Live mode (DEFAULT_ANALYZE_LIMITS) stratified front+back+middle -> also finds tail 5!
  const mkPost = (title, date) =>
    `<!doctype html><html><head><title>${title}</title>` +
    `<script type="application/ld+json">{"@type":"Article","datePublished":"${date}T10:00:00+08:00"}</script></head>` +
    `<body><article><h1>${title}</h1><p>${'完整正文测试文字。'.repeat(12)}</p></article></body></html>`;

  const tailFixtures = new Map([
    ['https://tail.example/', '<!doctype html><html><head><title>尾排测试</title><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head><body></body></html>'],
    [
      'https://tail.example/rss.xml',
      `<?xml version="1.0"?><rss version="2.0"><channel><title>尾排测试</title>
        <item><title>R3</title><link>https://tail.example/p/r3.html</link><pubDate>2026-06-01T10:00:00+08:00</pubDate><description>短摘要</description></item>
        <item><title>R2</title><link>https://tail.example/p/r2.html</link><pubDate>2026-03-01T10:00:00+08:00</pubDate><description>短摘要</description></item>
        <item><title>R1</title><link>https://tail.example/p/r1.html</link><pubDate>2026-01-19T10:00:00+08:00</pubDate><description>短摘要</description></item>
      </channel></rss>`,
    ],
  ]);
  tailFixtures.set('https://tail.example/p/r3.html', mkPost('R3', '2026-06-01'));
  tailFixtures.set('https://tail.example/p/r2.html', mkPost('R2', '2026-03-01'));
  tailFixtures.set('https://tail.example/p/r1.html', mkPost('R1', '2026-01-19'));
  const smEntries = [
    // 6) Also test January backfill when RSS oldest post is Jan 19 and Sitemap has Jan 1!
    '<url><loc>https://tail.example/p/jan1.html</loc><lastmod>2026-01-01</lastmod></url>',
  ];
  tailFixtures.set('https://tail.example/p/jan1.html', mkPost('一月一日首篇', '2026-01-01'));
  // 75 old 2023 posts first, THEN 5 real 2026 posts at the very end, all with lastmod=2026-12-04
  for (let i = 1; i <= 75; i += 1) {
    const u = `https://tail.example/p/old-${i}.html`;
    smEntries.push(`<url><loc>${u}</loc><lastmod>2026-12-04</lastmod></url>`);
    tailFixtures.set(u, mkPost(`旧文${i}`, '2023-08-01'));
  }
  for (let i = 1; i <= 5; i += 1) {
    const u = `https://tail.example/p/new-${i}.html`;
    smEntries.push(`<url><loc>${u}</loc><lastmod>2026-12-04</lastmod></url>`);
    tailFixtures.set(u, mkPost(`尾部新文${i}`, `2026-0${i}-10`));
  }
  tailFixtures.set('https://tail.example/sitemap.xml', `<?xml version="1.0"?><urlset>${smEntries.join('')}</urlset>`);

  const tailFetch = async (url) => {
    const body = tailFixtures.get(String(url));
    if (!body) return new Response('Not Found', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };

  // Cohort mode verifies ALL 80 spike candidates + Jan 1 backfill -> 3 RSS + 1 Jan1 + 5 tail = 9 posts, confidence='high'
  const cohortRep = await analyzeBlogCore('https://tail.example/', {
    year: 2026,
    fetchImpl: tailFetch,
    ...COHORT_ANALYZE_LIMITS,
  });
  await completeWrappedFeed(cohortRep.wrappedFeed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: tailFetch }),
  });
  assert.equal(summarize(cohortRep.wrappedFeed, 2026).count, 9);
  assert.equal(cohortRep.wrappedFeed.completeness.complete, true);
  assert.equal(cohortRep.wrappedFeed.completeness.confidence, 'high');
  assert.equal(cohortRep.wrappedFeed.completeness.spikeUnverified, 0);
  assert.equal(cohortRep.wrappedFeed.posts[0].title, '一月一日首篇');
});

test('batched backfill & hydration complete truncated archives while blocking cross-site URLs', async () => {
  const mkHtml = (title, date, body, tag) =>
    `<!doctype html><html><head><title>${title}</title><meta property="article:published_time" content="${date}T10:00:00+08:00"></head>` +
    `<body><article><h1>${title}</h1><p>${body}</p><a href="/tags/${tag}/">${tag}</a></article></body></html>`;
  const longText = '独立博客持续写作记录生活与思考的完整正文内容。'.repeat(20);
  const fixtures = new Map([
    [
      'https://batch.example/',
      '<!doctype html><html><head><title>分批博客</title><link rel="alternate" type="application/rss+xml" href="/index.xml"></head><body></body></html>',
    ],
    [
      'https://batch.example/index.xml',
      `<?xml version="1.0"?><rss version="2.0"><channel><title>分批博客</title>
        <item><title>第5篇</title><link>https://batch.example/posts/p5/</link><pubDate>Tue, 10 Nov 2026 10:00:00 +0800</pubDate><description>短摘要</description></item>
        <item><title>第4篇</title><link>https://batch.example/posts/p4/</link><pubDate>Mon, 05 Oct 2026 10:00:00 +0800</pubDate><description>短摘要</description></item>
      </channel></rss>`,
    ],
    [
      'https://batch.example/sitemap.xml',
      `<?xml version="1.0"?><urlset>
        <url><loc>https://batch.example/posts/p5/</loc><lastmod>2026-11-10</lastmod></url>
        <url><loc>https://batch.example/posts/p4/</loc><lastmod>2026-10-05</lastmod></url>
        <url><loc>https://batch.example/posts/p3/</loc><lastmod>2026-08-01</lastmod></url>
        <url><loc>https://batch.example/posts/p2/</loc><lastmod>2026-05-01</lastmod></url>
        <url><loc>https://batch.example/posts/p1/</loc><lastmod>2026-02-01</lastmod></url>
      </urlset>`,
    ],
    ['https://batch.example/posts/p5/', mkHtml('第5篇', '2026-11-10', longText, '随笔')],
    ['https://batch.example/posts/p4/', mkHtml('第4篇', '2026-10-05', longText, '工具')],
    ['https://batch.example/posts/p3/', mkHtml('第3篇', '2026-08-01', longText, '技术')],
    ['https://batch.example/posts/p2/', mkHtml('第2篇', '2026-05-01', longText, '阅读')],
    ['https://batch.example/posts/p1/', mkHtml('第1篇', '2026-02-01', longText, '旅行')],
  ]);

  const mockFetch = async (url) => {
    const body = fixtures.get(String(url));
    if (!body) return new Response('Not Found', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };

  // Phase 1 intentionally capped to 1 backfill + 1 hydrate so remaining items enter `pending`
  const report = await analyzeBlogCore('https://batch.example/', {
    year: 2026,
    fetchImpl: mockFetch,
    maxSitemapBackfill: 1,
    maxHydratePosts: 1,
    maxArticleFetches: 2,
    batchSize: 2,
    maxExtraBackfill: 10,
    maxExtraHydrate: 10,
  });

  const feed = report.wrappedFeed;
  assert.equal(feed.posts.length, 3); // p5, p4 from RSS + p3 from Phase 1 backfill
  assert.ok(feed.pending);
  assert.equal(feed.pending.backfill.length, 2); // p2, p1
  assert.equal(feed.pending.hydrate.length, 1);  // p4 (older RSS summary post)

  // Phase 2 backfill (also inject a cross-site URL to ensure same-site guard drops it)
  const bfBatch = await fetchArticleBatchCore({
    siteOrigin: feed.pending.origin,
    year: 2026,
    mode: 'backfill',
    items: [...feed.pending.backfill, { url: 'https://evil.example/leak', timestamp: Date.parse('2026-03-01') }],
    fetchImpl: mockFetch,
  });
  assert.equal(bfBatch.requested, 2);
  assert.equal(bfBatch.posts.length, 2);
  mergeWrappedBatch(feed, bfBatch);
  assert.equal(feed.posts.length, 5);
  assert.deepEqual(feed.posts.map((p) => p.title), ['第1篇', '第2篇', '第3篇', '第4篇', '第5篇']);

  // Phase 2 hydrate upgrades p4 from summary to full-text + restores its tag
  const p4Before = feed.posts.find((p) => p.title === '第4篇');
  assert.equal(p4Before.summary, true);
  const hyBatch = await fetchArticleBatchCore({
    siteOrigin: feed.pending.origin,
    year: 2026,
    mode: 'hydrate',
    items: feed.pending.hydrate,
    fetchImpl: mockFetch,
  });
  mergeWrappedBatch(feed, hyBatch);
  const p4After = feed.posts.find((p) => p.title === '第4篇');
  assert.equal(p4After.summary, false);
  assert.ok(p4After.words > 200);
  assert.deepEqual(p4After.tags, ['工具']);

  // Cloudflare Pages Function /api/articles rejects bad mode & private host cleanly
  const testSecret = 'unit-secret-0123456789abcdef';
  const badModeRes = await articlesHandler({
    env: { BATCH_SIGNING_SECRET: testSecret },
    request: new Request('https://time.example/api/articles', {
      method: 'POST',
      body: JSON.stringify({ siteOrigin: 'https://batch.example', mode: 'invalid', items: ['https://batch.example/a'] }),
    }),
  });
  assert.equal(badModeRes.status, 400);

  const ssrfRes = await articlesHandler({
    env: { BATCH_SIGNING_SECRET: testSecret },
    request: new Request('https://time.example/api/articles', {
      method: 'POST',
      body: JSON.stringify({ siteOrigin: 'http://127.0.0.1:8080', mode: 'backfill', items: ['http://127.0.0.1:8080/a'] }),
    }),
  });
  assert.equal(ssrfRes.status, 400);
});

test('pagesFor builds tailored stories for 1-post, low-frequency, solo-topic, and steady-month blogs', () => {
  // 1-post dedicated warm story
  const onePost = summarize({
    title: '独行记',
    site: 'https://solo.example/',
    posts: [{ date: '2026-06-01', title: '夏日独白', words: 1800, href: '', tags: ['随笔'] }],
  }, 2026);
  const onePages = pagesFor(onePost);
  assert.deepEqual(onePages.map(p => p.name), ['cover', 'hello', 'words', 'summary']);
  assert.match(onePages[1].body, /这一年，你只写了一篇/);
  assert.match(onePages[1].body, /谢谢你，把它留了下来/);
  assert.match(onePages[3].body, /badge-climax/);

  // 3-post low-frequency blog with distinct single-mention topics
  const threePosts = summarize({
    title: '轻笔记',
    site: 'https://three.example/',
    posts: [
      { date: '2026-02-01', title: 'A', words: 900, href: '', tags: ['咖啡'] },
      { date: '2026-05-03', title: 'B', words: 1100, href: '', tags: ['电影'] },
      { date: '2026-09-10', title: 'C', words: 1300, href: '', tags: ['徒步'] },
    ],
  }, 2026);
  const threePages = pagesFor(threePosts);
  assert.deepEqual(threePages.map(p => p.name), ['cover', 'hello', 'posts', 'topics', 'words', 'days', 'summary']);
  const topicsSlide = threePages.find(p => p.name === 'topics');
  assert.match(topicsSlide.body, /每篇都在聊不同的事/);

  // Sample 3: 12 long-form posts (1/month) triggers steady-cadence rhythm slide + 长文匠人 badge
  const sample3 = summarize(example(2026, 2), 2026);
  assert.equal(sample3.count, 12);
  assert.equal(sample3.badge.name, '长文匠人');
  const s3Pages = pagesFor(sample3);
  const monthSlide = s3Pages.find(p => p.name === 'months');
  assert.match(monthSlide.body, /RHYTHM/);
  assert.match(monthSlide.body, /没有突然爆发/);

  // Recap first post + blog age + tied topic ranks + Chinese compactWords + Markdown rank/words
  const recapFeed = {
    title: '流动',
    site: 'https://liudon.com/',
    earliestYear: 2011,
    posts: [
      { date: '2026-04-07', title: '我的2025年', words: 35000, href: '', tags: ['博客优化', 'Gecko'] },
      { date: '2026-09-01', title: 'P2', words: 20000, href: '', tags: ['博客优化', 'macOS'] },
      { date: '2026-11-02', title: 'P3', words: 15000, href: '', tags: ['博客优化', 'Gecko'] },
      { date: '2026-11-05', title: 'P4', words: 15000, href: '', tags: ['macOS'] },
      { date: '2026-11-08', title: 'P5', words: 10000, href: '', tags: ['Hugo'] },
      { date: '2026-11-12', title: 'P6', words: 8000, href: '', tags: ['Hugo'] },
    ],
  };
  const recapData = summarize(recapFeed, 2026);
  assert.equal(recapData.badge.name, '笔耕不辍');
  assert.equal(compactWords(102122), '10.2万');
  assert.equal(bookLength({ words: 290, partial: false }), '像一张明信片');
  assert.equal(bookLength({ words: 900, partial: false }), '约一篇作文');
  assert.equal(bookLength({ words: 3200, partial: false }), '约一篇散文');
  assert.equal(bookLength({ words: 12400, partial: false }), '约一篇短篇小说');
  assert.equal(bookLength({ words: 102122, partial: false }), '约一本《活着》');
  assert.equal(getServiceDomain('127.0.0.1:4322'), 'Blog Wrapped');
  assert.equal(getServiceDomain('127.0.0.1:4322', 'https://blog-wrapped.example.com/'), 'blog-wrapped.example.com');
  assert.equal(getServiceDomain('demo.pages.dev', 'blog-wrapped.example.com'), 'blog-wrapped.example.com');
  assert.equal(getServiceDomain('demo.workers.dev', 'blog-wrapped.example.com'), 'blog-wrapped.example.com');
  assert.equal(getServiceDomain('demo.pages.dev'), 'demo.pages.dev');
  assert.equal(getServiceDomain('wrapped.example.com'), 'wrapped.example.com');
  assert.equal(getServiceDomain('wrapped.example.com', 'fallback.example.com'), 'wrapped.example.com');
  const recapPages = pagesFor(recapData, { fromShareLink: true, blogSlug: 'liudon.com' });
  assert.match(recapPages.find(p => p.name === 'hello').body, /你的 2026，从回顾去年开始/);
  // Non-recap titles merely mentioning 2025 (e.g. hardware/CVE) must NOT trigger the recap easter egg
  const nonRecapData = summarize({
    title: '技术站',
    site: 'https://tech.example/',
    posts: [
      { date: '2026-01-10', title: '2025 款 MacBook Pro 评测', words: 1800, href: '', tags: ['硬件'] },
      { date: '2026-02-12', title: '第二篇', words: 1200, href: '', tags: ['硬件'] },
    ],
  }, 2026);
  assert.doesNotMatch(pagesFor(nonRecapData).find(p => p.name === 'hello').body, /从回顾去年开始/);
  assert.match(recapPages.find(p => p.name === 'months').body, /比上半年还多/);
  assert.match(recapPages.find(p => p.name === 'topics').body, /又是「博客优化」/);
  assert.match(recapPages.find(p => p.name === 'days').body, /从 2011 到 2026，已经 15 年了/);
  assert.match(recapPages.find(p => p.name === 'days').body, /谢谢你，还在写。/);
  assert.doesNotMatch(recapPages.find(p => p.name === 'days').body, /周有新作/);
  assert.match(recapPages.find(p => p.name === 'summary').body, /生成我的年报/);
  assert.match(recapPages.find(p => p.name === 'summary').body, /open-share/);
  assert.match(recapPages.find(p => p.name === 'summary').body, /点击查看大图/);
  assert.doesNotMatch(recapPages.find(p => p.name === 'summary').body, /embed-code/);
  assert.doesNotMatch(recapPages.find(p => p.name === 'summary').body, /复制 MD/);
  // Single summary-only post among many full-text posts must NOT flip partial to true
  const mixedFeed = {
    title: '混排测试',
    site: 'https://mixed.example/',
    posts: [
      { date: '2026-01-01', title: 'P1', words: 3000, summary: false, href: '', tags: [] },
      { date: '2026-02-01', title: 'P2', words: 3000, summary: false, href: '', tags: [] },
      { date: '2026-03-01', title: 'P3', words: 3000, summary: false, href: '', tags: [] },
      { date: '2026-04-01', title: 'P4', words: 3000, summary: false, href: '', tags: [] },
      { date: '2026-05-01', title: '短图贴', words: 80, summary: true, href: '', tags: [] },
    ],
  };
  assert.equal(summarize(mixedFeed, 2026).partial, false);
  // Zero ellipses in story slide copy
  for (const page of recapPages) {
    assert.doesNotMatch(page.body, /…/, `slide ${page.name} should not use ellipsis`);
  }
  assert.equal(
    shareCopyText(recapData, 'https://blog-wrapped.example.com/?blog=liudon.com&year=2026'),
    'https://blog-wrapped.example.com/?blog=liudon.com&year=2026',
  );
  const md = markdownReport(recapData);
  assert.match(md, /103,000/);
  assert.match(md, /笔耕不辍/);

  // Sample report summary should omit Share button and offer "生成我的年报" directly
  const demoData = summarize(example(2026, 0), 2026);
  const demoSummary = pagesFor(demoData).at(-1);
  assert.match(demoSummary.body, /生成我的年报/);
  assert.doesNotMatch(demoSummary.body, /复制链接/);
});

test('URL round-trip preserves ports, case-sensitive paths, trailing slashes, and queries consistently', () => {
  const roundTripCases = [
    ['liudon.com', 'liudon.com', 'https://liudon.com'],
    ['https://liudon.com/', 'liudon.com', 'https://liudon.com'],
    ['http://example.org/rss', 'http://example.org/rss', 'http://example.org/rss'],
    ['https://example.org/Blog/Feed.xml', 'https://example.org/Blog/Feed.xml', 'https://example.org/Blog/Feed.xml'],
    ['https://example.org/?feed=rss2', 'https://example.org/?feed=rss2', 'https://example.org/?feed=rss2'],
    ['https://example.org/Rss/?cat=Go', 'https://example.org/Rss/?cat=Go', 'https://example.org/Rss/?cat=Go'],
    ['https://example.org:8443/rss', 'https://example.org:8443/rss', 'https://example.org:8443/rss'],
    ['example.org:8443/rss', 'https://example.org:8443/rss', 'https://example.org:8443/rss'],
    ['https://example.org/feed', 'https://example.org/feed', 'https://example.org/feed'],
    ['https://example.org/feed/', 'https://example.org/feed/', 'https://example.org/feed/'],
  ];

  for (const [raw, expectedSlug, expectedCacheKey] of roundTripCases) {
    const slug = shareableBlogParam(raw);
    assert.equal(slug, expectedSlug, `slug mismatch for ${raw}`);
    const origKey = canonicalBlogCacheKey(normalizeBlogUrl(raw));
    const roundTrippedKey = canonicalBlogCacheKey(normalizeBlogUrl(slug));
    assert.equal(origKey, expectedCacheKey, `cache key mismatch for ${raw}`);
    assert.equal(roundTrippedKey, origKey, `round-trip mismatch for ${raw}`);
  }

  // Distinct trailing-slash paths must not collide in share param or cache key
  assert.notEqual(
    canonicalBlogCacheKey(normalizeBlogUrl('https://example.org/feed')),
    canonicalBlogCacheKey(normalizeBlogUrl('https://example.org/feed/')),
  );

  // Unsafe protocols, credentials, and local/private hosts must be rejected
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,hi',
    'https://user:pass@private.example/feed.xml',
    'http://127.0.0.1:4322/feed.xml',
    'http://localhost/feed.xml',
    'http://[::1]/feed.xml',
  ]) {
    assert.equal(shareableBlogParam(bad), '', `should block ${bad}`);
  }
});

test('month-tie summary is consistent across story, poster, and markdown, and burst posting is detected', () => {
  // 6 months × 1 post each (steady)
  const steadyData = summarize({
    title: '月记',
    site: 'https://steady.example/',
    posts: [1, 2, 3, 4, 5, 6].map(m => ({
      date: `2026-0${m}-10`, title: `第${m}篇`, words: 1200, href: '', tags: ['生活'],
    })),
  }, 2026);
  assert.equal(steadyData.monthSummary.mode, 'steady');
  assert.deepEqual(posterFacts(steadyData).marks[0], ['活跃月份', '6 个月']);
  assert.match(markdownReport(steadyData), /活跃月份：6 个月/);

  // Dual-tie months (March 3 posts / 3000w vs August 3 posts / 5400w -> August wins by words)
  const dualData = summarize({
    title: '双峰',
    site: 'https://dual.example/',
    posts: [
      { date: '2026-03-01', title: 'A1', words: 1000, href: '', tags: ['技术'] },
      { date: '2026-03-10', title: 'A2', words: 1000, href: '', tags: ['技术'] },
      { date: '2026-03-20', title: 'A3', words: 1000, href: '', tags: ['技术'] },
      { date: '2026-08-01', title: 'B1', words: 1800, href: '', tags: ['技术'] },
      { date: '2026-08-10', title: 'B2', words: 1800, href: '', tags: ['技术'] },
      { date: '2026-08-20', title: 'B3', words: 1800, href: '', tags: ['技术'] },
    ],
  }, 2026);
  assert.equal(dualData.monthSummary.mode, 'single');
  assert.equal(dualData.monthSummary.peakMonth, 8);
  assert.equal(dualData.monthSummary.runnerUpMonth, 3);
  assert.equal(dualData.monthSummary.wonByWords, true);
  assert.deepEqual(posterFacts(dualData).marks[0], ['高产月份', '8 月']);
  assert.match(markdownReport(dualData), /高产月份：8 月（3 篇，与 3 月并列最多，字数更胜一筹）/);
  // When peak month <= 8 posts, month chart renders 1 block per post (3 posts -> 3 blocks, not stretched to 8)
  const dualMonthsBody = pagesFor(dualData).find(p => p.name === 'months').body;
  assert.match(dualMonthsBody, /与 3 月并列最多，字数更胜一筹/);
  assert.doesNotMatch(dualMonthsBody, /3·8/);
  const marchCol = dualMonthsBody.match(/aria-label="3 月 · 3 篇"[\s\S]*?<\/div>/)?.[0] || '';
  assert.equal((marchCol.match(/<i\b/g) || []).length, 3);

  // Dual-tie with equal words breaks cleanly to the more recent month without "字数更胜一筹"
  const equalWordsTie = summarize({
    title: '平手',
    site: 'https://tie.example/',
    posts: [
      { date: '2026-03-01', title: 'A1', words: 1000, href: '', tags: ['技术'] },
      { date: '2026-03-10', title: 'A2', words: 1000, href: '', tags: ['技术'] },
      { date: '2026-03-20', title: 'A3', words: 1000, href: '', tags: ['技术'] },
      { date: '2026-08-01', title: 'B1', words: 1000, href: '', tags: ['技术'] },
      { date: '2026-08-10', title: 'B2', words: 1000, href: '', tags: ['技术'] },
      { date: '2026-08-20', title: 'B3', words: 1000, href: '', tags: ['技术'] },
    ],
  }, 2026);
  assert.equal(equalWordsTie.monthSummary.peakMonth, 8);
  assert.equal(equalWordsTie.monthSummary.runnerUpMonth, 3);
  assert.equal(equalWordsTie.monthSummary.wonByWords, false);
  assert.deepEqual(posterFacts(equalWordsTie).marks[0], ['高产月份', '8 月']);
  const tieBody = pagesFor(equalWordsTie).find(p => p.name === 'months').body;
  assert.match(tieBody, /与 3 月并列最多/);
  assert.doesNotMatch(tieBody, /字数更胜一筹/);

  // 7 posts burst in 1 single week -> should NOT claim "几乎每天都在更新"
  const burstData = summarize({
    title: '国庆连更',
    site: 'https://burst.example/',
    posts: [1, 2, 3, 4, 5, 6, 7].map(d => ({
      date: `2026-10-0${d}`, title: `Day ${d}`, words: 800, href: '', tags: ['旅行'],
    })),
  }, 2026);
  const burstPostsPage = pagesFor(burstData).find(p => p.name === 'posts');
  assert.match(burstPostsPage.body, /那几天，灵感集中爆发/);
  assert.doesNotMatch(burstPostsPage.body, /几乎每天都在更新/);
});

test('v6 edge cases: Bear Blog multi-time archive page, static pages, redirect-to-root guard, transient 404 retry, and Astro search-index', async () => {
  // 1) Multi-<time> archive page with og:type="article" (Bear Blog /daily/) MUST be detected as a listing page
  const bearDailyHtml =
    '<!doctype html><html><head><title>Daily</title><meta property="og:type" content="article"></head><body><main>' +
    Array.from({ length: 12 }, (_, i) => `<li><time datetime="2026-0${Math.min(9, i + 1)}-0${(i % 9) + 1}T10:00Z">d</time><a href="/2026010${i}/">Day ${i}</a></li>`).join('') +
    '</main></body></html>';
  assert.equal(extractArticleMetadata(bearDailyHtml, 'https://bear.example/archive-list/').isListingPage, true);

  // Real single Bear Blog post with 1 <time> tag and og:type="article" MUST NOT be a listing page
  const bearPostHtml =
    '<!doctype html><html><head><title>今天很开心</title><meta property="og:type" content="article"></head>' +
    '<body><main><h1>今天很开心</h1><time datetime="2026-06-01T15:00Z">01 Jun, 2026</time>' +
    '<p>这是一篇普通的 Bear Blog 每日记录正文内容。</p></main></body></html>';
  assert.equal(extractArticleMetadata(bearPostHtml, 'https://bear.example/20260601/').isListingPage, false);

  // 2) Redirect-to-root guard & transient 404 retry inside fetchArticleBatchCore
  let transientAttempts = 0;
  const batchMockFetch = async (url) => {
    const u = String(url);
    if (u === 'https://guard.example/post-redir/') {
      return new Response('', { status: 302, headers: { location: 'https://guard.example/' } });
    }
    if (u === 'https://guard.example/') {
      return new Response(
        '<!doctype html><html><head><title>Site Home</title></head><body><main><time datetime="2026-12-14T10:00Z"></time><p>首页简介内容很长足够被当成正文。</p></main></body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }
    if (u === 'https://guard.example/post-flaky-404/') {
      transientAttempts += 1;
      if (transientAttempts === 1) return new Response('Not Found', { status: 404 });
      return new Response(bearPostHtml, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response('Not Found', { status: 404 });
  };
  const guardRes = await fetchArticleBatchCore({
    siteOrigin: 'https://guard.example',
    year: 2026,
    mode: 'backfill',
    items: [
      { url: 'https://guard.example/post-redir/', timestamp: Date.parse('2026-05-01T00:00:00Z') },
      { url: 'https://guard.example/post-flaky-404/', timestamp: Date.parse('2026-06-01T00:00:00Z') },
    ],
    fetchImpl: batchMockFetch,
  });
  assert.equal(guardRes.posts.length, 1, 'Transient 404 recovered via retry, redirect-to-root rejected');
  assert.equal(guardRes.posts[0].title, '今天很开心');
  assert.equal(guardRes.blocked, 1, 'Redirect from article URL to site root must mark blocked');
  assert.equal(guardRes.complete, false);

  // 3) Astro search-index.json: filters alternate lang, handles nested data.*, detects uniformly truncated excerpts
  const truncBody = '这是一段被截断的摘要正文内容。'.repeat(80).slice(0, 1200);
  const astroIndex = JSON.stringify([
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `post-${i}`,
      collection: 'ai',
      data: {
        lang: 'zh-CN',
        title: `中文文章 ${i}`,
        tags: ['AI'],
        createdAt: `2026-0${(i % 9) + 1}-10T00:00:00.000Z`,
        custom_url: `/ai/post-${i}/`,
      },
      body: truncBody,
    })),
    {
      id: 'post-en-0',
      collection: 'ai',
      data: {
        lang: 'en',
        title: 'English Mirror',
        tags: ['AI'],
        createdAt: '2026-05-10T00:00:00.000Z',
        custom_url: '/en/ai/post-0/',
      },
      body: truncBody,
    },
  ]);
  const parsedSi = parseSearchIndex(astroIndex, 'https://astro.example/search-index.json', { preferredLang: 'zh-cn' });
  assert.equal(parsedSi.length, 12, 'Must exclude lang=en mirrors when preferredLang is zh-cn');
  assert.equal(parsedSi[0].link, 'https://astro.example/ai/post-0/');
  assert.equal(parsedSi[0].hasFullContent, false, 'Must detect uniformly truncated 1200-char index bodies');
});

test('Phase 1 transient 404 defer, Phase 1 hydrate redirect-to-root guard, and separated spike batches keep exact spike invariants within 45 subrequests', async () => {
  const mkPostHtml = (title, date, words) =>
    `<!doctype html><html><head><title>${title}</title>` +
    `<meta property="article:published_time" content="${date}T10:00:00+08:00"></head>` +
    `<body><article><h1>${title}</h1><p>${'字'.repeat(words)}</p></article></body></html>`;

  // 1) Phase 1 Sitemap backfill transient 404: 1 RSS post + 1 Sitemap post (404 first, 200 second) -> recovers both
  let sm404Hits = 0;
  const mock1 = async (url) => {
    const u = String(url);
    if (u === 'https://p1-404.example/') {
      return new Response('<!doctype html><html><head><title>双篇站</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body></body></html>', { status: 200 });
    }
    if (u === 'https://p1-404.example/feed.xml') {
      return new Response(
        '<?xml version="1.0"?><rss version="2.0"><channel><title>双篇站</title>' +
          '<item><title>最新篇</title><link>https://p1-404.example/p/2/</link><pubDate>2026-12-01T10:00:00+08:00</pubDate><description>' + '文'.repeat(500) + '</description></item>' +
          '</channel></rss>',
        { status: 200 },
      );
    }
    if (u === 'https://p1-404.example/sitemap.xml') {
      return new Response(
        '<?xml version="1.0"?><urlset>' +
          '<url><loc>https://p1-404.example/p/2/</loc><lastmod>2026-12-01</lastmod></url>' +
          '<url><loc>https://p1-404.example/p/1/</loc><lastmod>2026-06-01</lastmod></url>' +
          '</urlset>',
        { status: 200 },
      );
    }
    if (u === 'https://p1-404.example/p/1/') {
      sm404Hits += 1;
      if (sm404Hits === 1) return new Response('Not Found', { status: 404 });
      return new Response(mkPostHtml('早些时候的文章', '2026-06-01', 300), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };
  const r1 = await analyzeBlogCore('https://p1-404.example/', {
    year: 2026,
    fetchImpl: mock1,
    ...DEFAULT_ANALYZE_LIMITS,
  });
  assert.ok(r1.coverage.subrequestsUsed <= 45);
  assert.equal(r1.wrappedFeed.pending?.backfill?.length, 1, 'Phase 1 404 must defer to Phase 2 for confirmation');
  await completeWrappedFeed(r1.wrappedFeed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: mock1 }),
  });
  assert.equal(sm404Hits, 2);
  assert.equal(summarize(r1.wrappedFeed, 2026).count, 2);
  assert.equal(r1.wrappedFeed.completeness.complete, true);
  assert.equal(r1.wrappedFeed.completeness.confidence, 'high');

  // 2) Phase 1 RSS hydrate: post #2 redirects to 600-word homepage -> MUST NOT add homepage words; post #3 transient 404 recovers in Phase 2
  let hyd404Hits = 0;
  const homeHtml600 =
    `<!doctype html><html><head><title>首页站</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head>` +
    `<body><main><h1>欢迎</h1><p>${'首'.repeat(600)}</p></main></body></html>`;
  const mock2 = async (url) => {
    const u = String(url);
    if (u === 'https://p1-hyd.example/') return new Response(homeHtml600, { status: 200 });
    if (u === 'https://p1-hyd.example/feed.xml') {
      return new Response(
        '<?xml version="1.0"?><rss version="2.0"><channel><title>首页站</title>' +
          `<item><title>篇一</title><link>https://p1-hyd.example/p/1/</link><pubDate>2026-03-01T10:00:00+08:00</pubDate><description>${'摘'.repeat(80)}</description></item>` +
          `<item><title>篇二</title><link>https://p1-hyd.example/p/2/</link><pubDate>2026-06-01T10:00:00+08:00</pubDate><description>${'摘'.repeat(80)}</description></item>` +
          `<item><title>篇三</title><link>https://p1-hyd.example/p/3/</link><pubDate>2026-09-01T10:00:00+08:00</pubDate><description>${'摘'.repeat(80)}</description></item>` +
          '</channel></rss>',
        { status: 200 },
      );
    }
    if (u === 'https://p1-hyd.example/p/1/') return new Response(mkPostHtml('篇一', '2026-03-01', 200), { status: 200 });
    if (u === 'https://p1-hyd.example/p/2/') return new Response('', { status: 302, headers: { location: 'https://p1-hyd.example/' } });
    if (u === 'https://p1-hyd.example/p/3/') {
      hyd404Hits += 1;
      if (hyd404Hits === 1) return new Response('Not Found', { status: 404 });
      return new Response(mkPostHtml('篇三', '2026-09-01', 300), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };
  const r2 = await analyzeBlogCore('https://p1-hyd.example/', {
    year: 2026,
    fetchImpl: mock2,
    ...DEFAULT_ANALYZE_LIMITS,
  });
  assert.ok(r2.coverage.subrequestsUsed <= 45);
  await completeWrappedFeed(r2.wrappedFeed, {
    targetYear: 2026,
    executeBatch: (payload) => fetchArticleBatchCore({ ...payload, fetchImpl: mock2 }),
  });
  const byTitle2 = Object.fromEntries(r2.wrappedFeed.posts.map((p) => [p.title, p.words]));
  assert.equal(byTitle2['篇一'], 202);
  assert.equal(byTitle2['篇二'], 80, 'Redirect-to-root must NOT overwrite article words with 600-word homepage');
  assert.equal(byTitle2['篇三'], 302, 'Phase 1 hydrate transient 404 must recover in Phase 2');
  assert.equal(r2.wrappedFeed.completeness.failedHydrate, 1);
  assert.equal(r2.wrappedFeed.completeness.complete, false);
  assert.equal(r2.wrappedFeed.completeness.confidence, 'low');

  // 3) Mixed normal + spike candidates: batches NEVER mix normal & spike, and spike invariant holds strictly
  const mixFixtures = new Map([
    [
      'https://mixspike.example/',
      '<!doctype html><html><head><title>混合尖峰站</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body></body></html>',
    ],
    [
      'https://mixspike.example/feed.xml',
      '<?xml version="1.0"?><rss version="2.0"><channel><title>混合尖峰站</title>' +
        `<item><title>RSS篇</title><link>https://mixspike.example/p/rss1/</link><pubDate>2026-12-10T10:00:00+08:00</pubDate><description>${'文'.repeat(500)}</description></item>` +
        '</channel></rss>',
    ],
  ]);
  const smEntries = ['<url><loc>https://mixspike.example/p/rss1/</loc><lastmod>2026-12-10</lastmod></url>'];
  // 15 normal non-spike 2026 posts
  for (let i = 1; i <= 15; i += 1) {
    const u = `https://mixspike.example/p/norm-${i}/`;
    const d = `2026-0${(i % 9) + 1}-${String(10 + (i % 15)).padStart(2, '0')}`;
    smEntries.push(`<url><loc>${u}</loc><lastmod>${d}</lastmod></url>`);
    mixFixtures.set(u, { status: 200, body: mkPostHtml(`正常篇-${i}`, d, 250) });
  }
  // 35 spike-day URLs (2026-12-04): 5 real 2026, 27 old 2023, 1 permanent 404, 1 transient 404 (old 2023), 1 blocked 403
  for (let i = 1; i <= 35; i += 1) {
    const u = `https://mixspike.example/p/spike-${i}/`;
    smEntries.push(`<url><loc>${u}</loc><lastmod>2026-12-04</lastmod></url>`);
    if (i <= 5) mixFixtures.set(u, { status: 200, body: mkPostHtml(`尖峰新文-${i}`, '2026-05-05', 250) });
    else if (i === 33) mixFixtures.set(u, { status: 404, body: 'Not Found' });
    else if (i === 34) mixFixtures.set(u, { status: 'flaky404', body: mkPostHtml('尖峰瞬时旧文', '2023-03-03', 250) });
    else if (i === 35) mixFixtures.set(u, { status: 403, body: 'Forbidden' });
    else mixFixtures.set(u, { status: 200, body: mkPostHtml(`尖峰旧文-${i}`, '2023-01-01', 250) });
  }
  mixFixtures.set('https://mixspike.example/sitemap.xml', { status: 200, body: `<?xml version="1.0"?><urlset>${smEntries.join('')}</urlset>` });

  let flakySpikeHits = 0;
  const mixFetch = async (url) => {
    const entry = mixFixtures.get(String(url));
    if (!entry) return new Response('Not Found', { status: 404 });
    if (typeof entry === 'string') return new Response(entry, { status: 200 });
    if (entry.status === 'flaky404') {
      flakySpikeHits += 1;
      if (flakySpikeHits === 1) return new Response('Not Found', { status: 404 });
      return new Response(entry.body, { status: 200 });
    }
    return new Response(entry.body, { status: entry.status });
  };

  const mixReport = await analyzeBlogCore('https://mixspike.example/', {
    year: 2026,
    fetchImpl: mixFetch,
    ...COHORT_ANALYZE_LIMITS,
  });
  assert.ok(mixReport.coverage.subrequestsUsed <= 45);

  // Verify signPendingBatches NEVER mixes normal (timestamp != null) and spike (timestamp == null) items in one batch
  const signedPending = await signPendingBatches(mixReport.wrappedFeed.pending, {
    secret: 'test-signing-secret-123456',
  });
  for (const b of signedPending.batches.filter((x) => x.mode === 'backfill')) {
    const spikeCount = b.items.filter((it) => it.timestamp == null).length;
    assert.ok(
      spikeCount === 0 || spikeCount === b.items.length,
      `Signed backfill batch must not mix normal & spike items (got ${spikeCount}/${b.items.length})`,
    );
  }

  // Run batch runner and check every batch stays <= 45 subrequests and never mixes normal & spike
  const observedBatches = [];
  await completeWrappedFeed(mixReport.wrappedFeed, {
    targetYear: 2026,
    executeBatch: async (payload) => {
      if (payload.mode === 'backfill') {
        const sc = payload.items.filter((it) => typeof it === 'object' && it && it.timestamp == null).length;
        assert.ok(sc === 0 || sc === payload.items.length, `Raw backfill batch mixed normal & spike (${sc}/${payload.items.length})`);
      }
      const res = await fetchArticleBatchCore({ ...payload, fetchImpl: mixFetch });
      assert.ok(res.subrequestsUsed <= 45);
      observedBatches.push(res);
      return res;
    },
  });

  const c = mixReport.wrappedFeed.completeness;
  assert.equal(summarize(mixReport.wrappedFeed, 2026).count, 1 + 15 + 5, '1 RSS + 15 normal + 5 real spike 2026 posts');
  assert.equal(c.spikeCandidates, 35);
  assert.equal(c.spikeChecked + c.spikeUnverified, c.spikeCandidates, 'spikeCandidates === spikeChecked + spikeUnverified');
  assert.equal(c.spikeMatched + c.spikeExcluded, c.spikeChecked, 'spikeChecked === spikeMatched + spikeExcluded');
  assert.equal(c.spikeMatched, 5);
  assert.equal(c.spikeUnverified, 1, 'Only the 1 blocked 403 spike item stays unverified');
  assert.equal(c.spikeExcluded, 29, '27 old + 1 permanent 404 + 1 recovered flaky old 2023');
});

test('public/ contains complete Blog Wrapped frontend assets, Cloudflare routes, and valid JS syntax', () => {
  const publicDir = path.join(ROOT, 'public');
  for (const file of [
    'index.html',
    'style.css',
    'story.css',
    'app.js',
    'batch-runner.js',
    'story.js',
    'stats.js',
    'poster.js',
    'rank.js',
    'cohorts/2026.js',
    'vs.css',
    'vs.js',
    'vs-core.js',
    'vs-poster.js',
    'logo.svg',
    'paper-trails.mp3',
    'fonts/unbounded.woff2',
    '_headers',
    '_routes.json',
  ]) {
    assert.ok(fs.existsSync(path.join(publicDir, file)), `missing public/${file}`);
  }
  const routes = JSON.parse(fs.readFileSync(path.join(publicDir, '_routes.json'), 'utf8'));
  assert.deepEqual(routes.include, ['/api/*']);
  for (const jsFile of ['app.js', 'batch-runner.js', 'story.js', 'stats.js', 'poster.js', 'rank.js', 'cohorts/2026.js', 'vs.js', 'vs-core.js', 'vs-poster.js']) {
    execFileSync(process.execPath, ['--check', path.join(publicDir, jsFile)], {
      stdio: 'pipe',
    });
  }
  for (const fnFile of [
    'worker.js',
    'functions/_lib/blog-analyzer-core.js',
    'functions/_lib/batch-token.js',
    'functions/_lib/report-cache.js',
    'functions/_lib/site-config.js',
    'functions/api/report.js',
    'functions/api/articles.js',
    'functions/api/config.js',
    'functions/api/showcase.js',
    'scripts/dev-server.mjs',
    'scripts/cf-deploy.mjs',
  ]) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, fnFile)], {
      stdio: 'pipe',
    });
  }
  const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  assert.match(indexHtml, /id="examples-section"/);
  assert.match(indexHtml, /id="examples"/);
  assert.match(indexHtml, /id="vs-entry"/);
  assert.match(indexHtml, /id="vs-dialog"/);
  assert.match(indexHtml, /id="vs"/);
  const wrangler = JSON.parse(fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8'));
  assert.equal(wrangler.main, 'worker.js');
  assert.equal(wrangler.keep_vars, true);
  assert.equal(wrangler.assets.directory, './public');
  assert.deepEqual(wrangler.assets.run_worker_first, ['/api/*']);
});

test('worker.js entrypoint routes /api/report, /api/articles, and static assets cleanly', async () => {
  const { default: worker } = await import('../worker.js');
  const rBad = await worker.fetch(new Request('https://wrapped.example/api/report'), {}, { waitUntil() {} });
  assert.equal(rBad.status, 400);
  const rMethod = await worker.fetch(new Request('https://wrapped.example/api/report', { method: 'POST' }), {}, { waitUntil() {} });
  assert.equal(rMethod.status, 405);
  const rArtGet = await worker.fetch(new Request('https://wrapped.example/api/articles', { method: 'GET' }), {}, { waitUntil() {} });
  assert.equal(rArtGet.status, 405);
  const rArtNoSecret = await worker.fetch(new Request('https://wrapped.example/api/articles', { method: 'POST', body: '{}' }), {}, { waitUntil() {} });
  assert.equal(rArtNoSecret.status, 503);
  const rApi404 = await worker.fetch(new Request('https://wrapped.example/api/unknown'), {}, { waitUntil() {} });
  assert.equal(rApi404.status, 404);
  const rAsset = await worker.fetch(
    new Request('https://wrapped.example/'),
    { ASSETS: { fetch: async () => new Response('ok', { status: 200 }) } },
    { waitUntil() {} },
  );
  assert.equal(rAsset.status, 200);

  // /api/config routing + EXAMPLE_BLOGS runtime parsing
  const rCfgEmpty = await worker.fetch(new Request('https://wrapped.example/api/config'), {}, { waitUntil() {} });
  assert.equal(rCfgEmpty.status, 200);
  assert.deepEqual(await rCfgEmpty.json(), { examples: [], totalShowcase: 0, openedCount: null, worthUrl: '' });

  const rCfgMethod = await worker.fetch(new Request('https://wrapped.example/api/config', { method: 'POST' }), {}, { waitUntil() {} });
  assert.equal(rCfgMethod.status, 405);

  const rCfgFilled = await worker.fetch(
    new Request('https://wrapped.example/api/config'),
    { EXAMPLE_BLOGS: '流动|liudon.com， yufm.com\nhttps://LIUDON.COM/\nhttp://127.0.0.1:8080, javascript:alert(1), 博客|https://sub.example.org/blog/' },
    { waitUntil() {} },
  );
  assert.equal(rCfgFilled.status, 200);
  assert.equal(rCfgFilled.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await rCfgFilled.json(), {
    examples: [
      { blog: 'liudon.com', host: 'liudon.com', label: '流动', pinned: true },
      { blog: 'yufm.com', host: 'yufm.com', label: '', pinned: true },
      { blog: 'https://sub.example.org/blog/', host: 'sub.example.org', label: '博客', pinned: true },
    ],
    totalShowcase: 3,
    openedCount: null,
    worthUrl: '',
  });

  // Direct Pages Function handler + max 12 cap
  const many = Array.from({ length: 16 }, (_, i) => `blog${i}.example.org`).join(',');
  assert.equal(parseExampleBlogs(many).length, 12);
  const directRes = await configHandler({ env: { EXAMPLE_BLOGS: 'liudon.com, yufm.com' } });
  assert.equal(directRes.status, 200);
  assert.deepEqual(await directRes.json(), {
    examples: [
      { blog: 'liudon.com', host: 'liudon.com', label: '', pinned: true },
      { blog: 'yufm.com', host: 'yufm.com', label: '', pinned: true },
    ],
    totalShowcase: 2,
    openedCount: null,
    worthUrl: '',
  });

  // Persistent 24h KV cache: /api/config embeds warm feeds directly & /api/report serves L2 KV hit
  const kvMap = new Map();
  const mockKv = {
    async get(k) { return kvMap.get(k) ?? null; },
    async put(k, v) { kvMap.set(k, v); },
  };
  const fakeReport = {
    wrappedFeed: {
      title: '流动',
      site: 'https://liudon.com/',
      posts: [{ date: '2026-04-07', title: '测试', words: 1200, summary: false, href: '', tags: [] }],
    },
  };
  const canonical = canonicalBlogCacheKey('https://liudon.com/');
  await writePersistentReport(mockKv, canonical, 2026, fakeReport, Date.now());
  const freshHit = await readPersistentReport(mockKv, canonical, 2026, Date.now());
  assert.equal(freshHit.stale, false);
  assert.equal(freshHit.withinCooldown, true);
  const pastCooldownHit = await readPersistentReport(mockKv, canonical, 2026, Date.now() + REFRESH_COOLDOWN_MS + 1000);
  assert.equal(pastCooldownHit.stale, false);
  assert.equal(pastCooldownHit.withinCooldown, false);
  const staleHit = await readPersistentReport(mockKv, canonical, 2026, Date.now() + REPORT_FRESH_TTL_MS + 1000);
  assert.equal(staleHit.stale, true);

  // Forced refresh=1 within 60s cooldown returns cached KV cleanly to prevent rapid-fire hammering
  const refreshCooldownRes = await reportHandler({
    request: new Request('https://wrapped.example/api/report?url=liudon.com&year=2026&refresh=1'),
    env: { SITE_DOMAIN: 'blog-wrapped.liudon.xyz', WRAPPED_CACHE: mockKv },
  });
  assert.equal(refreshCooldownRes.status, 200);
  assert.equal((await refreshCooldownRes.json()).cached, true);

  const cfgFromKv = await configHandler({
    request: new Request('https://wrapped.example/api/config'),
    env: {
      EXAMPLE_BLOGS: '流动|liudon.com, 慢墨|yufm.com',
      SITE_DOMAIN: 'blog-wrapped.liudon.xyz',
      WRAPPED_CACHE: mockKv,
    },
  });
  assert.equal(cfgFromKv.status, 200);
  const cfgPayload = await cfgFromKv.json();
  assert.equal(cfgPayload.examples.length, 2);
  assert.equal(cfgPayload.examples[0].feed?.title, '流动');
  assert.equal(cfgPayload.examples[0].feed?.serviceDomain, 'blog-wrapped.liudon.xyz');
  assert.equal(cfgPayload.examples[1].feed, undefined);

  const cfgWarmOnly = await configHandler({
    request: new Request('https://wrapped.example/api/config'),
    env: {
      EXAMPLE_BLOGS: '流动|liudon.com',
      SITE_DOMAIN: 'blog-wrapped.liudon.xyz',
      WRAPPED_CACHE: mockKv,
    },
  });
  assert.equal(cfgWarmOnly.status, 200);
  assert.equal(cfgWarmOnly.headers.get('cache-control'), 'no-cache');

  const reportFromKv = await reportHandler({
    request: new Request('https://wrapped.example/api/report?url=liudon.com&year=2026'),
    env: { SITE_DOMAIN: 'blog-wrapped.liudon.xyz', WRAPPED_CACHE: mockKv },
  });
  assert.equal(reportFromKv.status, 200);
  const kvReportBody = await reportFromKv.json();
  assert.equal(kvReportBody.cached, true);
  assert.equal(kvReportBody.report.wrappedFeed.title, '流动');
  assert.equal(kvReportBody.report.wrappedFeed.serviceDomain, 'blog-wrapped.liudon.xyz');

  // Expired (>24h) KV entry is NOT served by /api/report (triggers fresh crawl), while /api/config still embeds stale snapshot
  await writePersistentReport(mockKv, canonical, 2026, fakeReport, Date.now() - REPORT_FRESH_TTL_MS - 60_000);
  const staleCfg = await configHandler({
    request: new Request('https://wrapped.example/api/config'),
    env: { EXAMPLE_BLOGS: '流动|liudon.com', WRAPPED_CACHE: mockKv },
  });
  assert.equal((await staleCfg.json()).examples[0].feed?.title, '流动');
});

test('server-side KV batch merge completes pending cards in /api/config and opt-in /api/showcase appends recent blogs cleanly', async () => {
  const { default: worker } = await import('../worker.js');
  const secret = 'test-showcase-signing-secret-123456';
  const kvMap = new Map();
  const mockKv = {
    async get(k) { return kvMap.get(k) ?? null; },
    async put(k, v) { kvMap.set(k, v); },
  };

  // 1. Pinned blog with 1 pending hydrate batch already stored in KV -> /api/config merges it server-side (pending=0, cacheable!)
  const yufmCanon = canonicalBlogCacheKey('https://yufm.example/');
  const yufmPendingReport = {
    wrappedFeed: {
      title: '慢墨',
      site: 'https://yufm.example/',
      posts: [
        { date: '2026-10-01', title: 'P1', href: 'https://yufm.example/p1', words: 50, summary: true, tags: [] },
      ],
      pending: {
        origin: 'https://yufm.example',
        year: 2026,
        batchSize: 20,
        truncated: false,
        baseIncomplete: false,
        allowSpikeEarlyStop: true,
        phase1BlockedBackfill: 0,
        phase1BlockedHydrate: 0,
        backfill: [],
        hydrate: ['https://yufm.example/p1'],
      },
    },
  };
  await writePersistentReport(mockKv, yufmCanon, 2026, yufmPendingReport);
  const batchHash = await computeBatchCacheHash({
    mode: 'hydrate',
    year: 2026,
    siteOrigin: 'https://yufm.example',
    items: ['https://yufm.example/p1'],
  });
  await writePersistentBatch(mockKv, batchHash, {
    mode: 'hydrate',
    complete: true,
    updates: [{ href: 'https://yufm.example/p1', words: 1600, summary: false, tags: ['写字'] }],
  });

  // 2. Non-pinned qualifying blog (>= 6 posts) stored in KV -> /api/report issues signed showcaseToken
  const guestCanon = canonicalBlogCacheKey('https://guest.example/');
  const guestReport = {
    wrappedFeed: {
      title: '访客博客',
      site: 'https://guest.example/',
      posts: Array.from({ length: 8 }, (_, i) => ({
        date: `2026-0${i + 1}-10`,
        title: `文章 ${i + 1}`,
        href: `https://guest.example/p${i + 1}`,
        words: 1500,
        summary: false,
        tags: ['随笔'],
      })),
    },
  };
  await writePersistentReport(mockKv, guestCanon, 2026, guestReport);

  const env = {
    BATCH_SIGNING_SECRET: secret,
    EXAMPLE_BLOGS: 'yufm.example',
    SITE_DOMAIN: 'blog-wrapped.example.com',
    WRAPPED_CACHE: mockKv,
  };

  const guestRes = await reportHandler({
    request: new Request('https://wrapped.example/api/report?url=guest.example&year=2026'),
    env,
  });
  assert.equal(guestRes.status, 200);
  const guestFeed = (await guestRes.json()).report.wrappedFeed;
  assert.ok(guestFeed.showcaseToken?.sig, 'Qualifying non-pinned blog should receive signed showcaseToken');
  assert.equal(guestFeed.showcased, false);

  // Finale slide renders "展示到首页" ONLY on user's own report (not fromShareLink)
  const guestSummary = summarize(guestFeed, 2026);
  const ownEnding = pagesFor(guestSummary, { fromShareLink: false, blogSlug: 'guest.example' }).at(-1).body;
  const sharedEnding = pagesFor(guestSummary, { fromShareLink: true, blogSlug: 'guest.example' }).at(-1).body;
  assert.match(ownEnding, /展示到首页/);
  assert.doesNotMatch(sharedEnding, /展示到首页/);

  // Tampered showcase signature is rejected
  const badShowcase = await worker.fetch(
    new Request('https://wrapped.example/api/showcase', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...guestFeed.showcaseToken, sig: '0'.repeat(64) }),
    }),
    env,
    { waitUntil() {} },
  );
  assert.equal(badShowcase.status, 403);

  // Valid opt-in showcase succeeds & appears right after pinned EXAMPLE_BLOGS in /api/config
  const okShowcase = await worker.fetch(
    new Request('https://wrapped.example/api/showcase', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...guestFeed.showcaseToken, action: 'add' }),
    }),
    env,
    { waitUntil() {} },
  );
  assert.equal(okShowcase.status, 200);
  assert.equal((await okShowcase.json()).showcased, true);

  const cfgRes = await configHandler({
    request: new Request('https://wrapped.example/api/config'),
    env,
  });
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.headers.get('cache-control'), 'no-cache');
  const cfgData = await cfgRes.json();
  assert.equal(cfgData.examples.length, 2);
  assert.equal(cfgData.examples[0].blog, 'yufm.example');
  assert.equal(cfgData.examples[0].pinned, true);
  assert.equal(cfgData.examples[0].feed.pending, undefined, 'Cached KV hydrate batch should be merged server-side');
  assert.equal(cfgData.examples[0].feed.posts[0].words, 1600);
  assert.equal(cfgData.examples[1].blog, 'guest.example');
  assert.equal(cfgData.examples[1].recent, true);
  assert.equal(cfgData.examples[1].feed.title, '访客博客');

  // BLOCKED_BLOGS hides recent blog immediately without touching KV
  const blockedCfg = await configHandler({
    request: new Request('https://wrapped.example/api/config'),
    env: { ...env, BLOCKED_BLOGS: 'guest.example' },
  });
  assert.deepEqual((await blockedCfg.json()).examples.map((e) => e.blog), ['yufm.example']);

  // Opt-out withdraw removes guest.example cleanly
  const rmRes = await showcaseHandler({
    request: new Request('https://wrapped.example/api/showcase', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...guestFeed.showcaseToken, action: 'remove' }),
    }),
    env,
  });
  assert.equal(rmRes.status, 200);
  assert.equal((await rmRes.json()).showcased, false);
  const afterRmCfg = await configHandler({
    request: new Request('https://wrapped.example/api/config'),
    env,
  });
  assert.deepEqual((await afterRmCfg.json()).examples.map((e) => e.blog), ['yufm.example']);

  // slimFeedForYear strips non-2026 posts while preserving earliestYear for blog-age Easter egg
  const multiYear = {
    title: '老博客',
    site: 'https://old.example/',
    posts: [
      { date: '2014-05-01', title: 'Old', words: 500, summary: false, href: '', tags: [] },
      { date: '2026-06-01', title: 'New', words: 1200, summary: false, href: '', tags: ['生活'] },
    ],
  };
  const slimmed = slimFeedForYear(multiYear, 2026);
  assert.equal(slimmed.posts.length, 1);
  assert.equal(slimmed.earliestYear, 2014);
  assert.equal(summarize(slimmed, 2026).earliestYear, 2014);
});

test('favicon fetch forwards page origin Referer for CDN hotlink protection without https->http downgrade', async () => {
  const seenReferer = new Map();
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const ref = init?.headers?.Referer || init?.headers?.referer || '';
    if (u === 'https://refblog.example/') {
      return new Response(
        '<!doctype html><html><head><title>RefBlog</title>' +
          '<link rel="alternate" type="application/rss+xml" href="/feed.xml">' +
          '<link rel="icon" href="https://img.refblog.example/avatar.png" sizes="192x192">' +
          '<link rel="shortcut icon" href="http://insecure.example/icon.png">' +
          '</head><body></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    if (u === 'https://refblog.example/feed.xml') {
      return new Response(
        '<?xml version="1.0"?><rss version="2.0"><channel><title>RefBlog</title>' +
          '<item><title>2026 篇</title><link>https://refblog.example/p1</link>' +
          '<pubDate>Mon, 01 Jun 2026 10:00:00 +0800</pubDate>' +
          `<description>${'这是一篇完整测试正文内容。'.repeat(40)}</description></item></channel></rss>`,
        { status: 200, headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } },
      );
    }
    if (u === 'https://img.refblog.example/avatar.png') {
      seenReferer.set(u, ref);
      if (ref !== 'https://refblog.example/') {
        return new Response('hotlink blocked', { status: 567, headers: { 'Content-Type': 'text/html' } });
      }
      return new Response(pngBytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
    }
    return new Response('not found', { status: 404 });
  };

  const report = await analyzeBlogCore('https://refblog.example/', {
    year: 2026,
    fetchImpl: mockFetch,
    assertHostname: async () => {},
  });
  assert.equal(seenReferer.get('https://img.refblog.example/avatar.png'), 'https://refblog.example/');
  assert.match(report.wrappedFeed.avatar, /^data:image\/png;base64,/);
});

test('mergeFeedAndSearchItems preserves meaningful query-param URLs while still deduplicating tracking params', () => {
  const feedItems = [
    {
      title: 'WordPress 文章 A',
      link: 'https://wp.example/?p=101',
      publishedAt: '2026-03-01T10:00:00Z',
      timestamp: Date.parse('2026-03-01T10:00:00Z'),
      wordCount: 500,
      hasFullContent: true,
      categories: [],
    },
    {
      title: 'WordPress 文章 B',
      link: 'https://wp.example/?p=102',
      publishedAt: '2026-04-01T10:00:00Z',
      timestamp: Date.parse('2026-04-01T10:00:00Z'),
      wordCount: 600,
      hasFullContent: true,
      categories: [],
    },
    {
      title: '带跟踪参数的文章',
      link: 'https://wp.example/posts/hello/?utm_source=rss&utm_medium=feed',
      publishedAt: '2026-05-01T10:00:00Z',
      timestamp: Date.parse('2026-05-01T10:00:00Z'),
      wordCount: 300,
      hasFullContent: false,
      categories: [],
    },
  ];
  const searchItems = [
    {
      title: '带跟踪参数的文章',
      link: 'https://wp.example/posts/hello/',
      publishedAt: '2026-05-01T10:00:00Z',
      timestamp: Date.parse('2026-05-01T10:00:00Z'),
      wordCount: 1200,
      hasFullContent: true,
      categories: ['技术'],
    },
  ];

  const merged = mergeFeedAndSearchItems(feedItems, searchItems);
  assert.equal(merged.items.length, 3);
  assert.equal(merged.addedFromIndex, 0);
  const hello = merged.items.find((it) => it.title === '带跟踪参数的文章');
  assert.equal(hello.wordCount, 1200);
  assert.deepEqual(hello.categories, ['技术']);
});

test('/api/config returns 9 default cards, randomizes across full pool with exclude preference, and tracks deduplicated openedCount monotonically', async () => {
  const kvMap = new Map();
  const mockKv = {
    async get(k) { return kvMap.get(k) ?? null; },
    async put(k, v) { kvMap.set(k, v); },
    async delete(k) { kvMap.delete(k); },
    async list({ prefix = '' } = {}) {
      const keys = [...kvMap.keys()]
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };

  const makeReport = (slug, title) => ({
    year: 2026,
    site: { url: `https://${slug}/`, host: slug, title },
    stats: { postsCount: 8, totalWords: 12000, activeWeeks: 6 },
    coverage: { subrequestsUsed: 4, subrequestBudget: 45 },
    wrappedFeed: {
      title,
      site: `https://${slug}/`,
      posts: Array.from({ length: 8 }, (_, idx) => ({
        date: `2026-0${(idx % 8) + 1}-10`,
        title: `文章 ${idx + 1}`,
        href: `https://${slug}/p/${idx + 1}`,
        words: 1500,
        summary: false,
        tags: ['写作'],
      })),
    },
  });

  // 2 pinned + 10 recent opted-in + 3 non-showcased opened blogs = 15 total opened, 12 showcase pool
  const pinned = ['pin1.example', 'pin2.example'];
  const recent = Array.from({ length: 10 }, (_, i) => `rec${i + 1}.example`);
  const privateOpened = ['priv1.example', 'priv2.example', 'priv3.example'];

  const t0 = Date.now();
  for (const slug of [...pinned, ...recent, ...privateOpened]) {
    await writePersistentReport(mockKv, canonicalBlogCacheKey(normalizeBlogUrl(slug)), 2026, makeReport(slug, slug), t0);
  }
  for (let i = 0; i < recent.length; i += 1) {
    await addRecentBlog(mockKv, 2026, { blog: recent[i], host: recent[i] }, t0 + i * 1000);
  }

  const env = {
    EXAMPLE_BLOGS: pinned.join(', '),
    WRAPPED_CACHE: mockKv,
  };

  // Default mode: 2 pinned first + 7 newest recent (rec10 down to rec4) = 9 cards
  const defaultRes = await configHandler({
    request: new Request('https://wrapped.example/api/config'),
    env,
  });
  assert.equal(defaultRes.status, 200);
  assert.equal(defaultRes.headers.get('cache-control'), 'no-cache');
  const defaultData = await defaultRes.json();
  assert.equal(defaultData.examples.length, 9);
  assert.equal(defaultData.totalShowcase, 12);
  assert.equal(defaultData.openedCount, 15);
  assert.deepEqual(
    defaultData.examples.map((e) => e.blog),
    ['pin1.example', 'pin2.example', 'rec10.example', 'rec9.example', 'rec8.example', 'rec7.example', 'rec6.example', 'rec5.example', 'rec4.example'],
  );

  // Random mode: picks 9 across ALL 12 (pinned + recent), prioritizing the 3 unseen blogs not in `exclude`
  const exclude = defaultData.examples.map((e) => e.blog).join(',');
  const randRes = await configHandler({
    request: new Request(`https://wrapped.example/api/config?mode=random&exclude=${encodeURIComponent(exclude)}`),
    env,
  });
  assert.equal(randRes.status, 200);
  assert.equal(randRes.headers.get('cache-control'), 'no-store');
  const randData = await randRes.json();
  assert.equal(randData.examples.length, 9);
  assert.equal(randData.totalShowcase, 12);
  const randBlogs = new Set(randData.examples.map((e) => e.blog));
  assert.equal(randBlogs.size, 9);
  assert.ok(randBlogs.has('rec1.example'), 'Unseen rec1 should appear in random batch');
  assert.ok(randBlogs.has('rec2.example'), 'Unseen rec2 should appear in random batch');
  assert.ok(randBlogs.has('rec3.example'), 'Unseen rec3 should appear in random batch');

  // Opened count stays monotonic when old report expires AND never double-counts when the same blog returns!
  const priv1Key = `report:v6:2026:${canonicalBlogCacheKey(normalizeBlogUrl('priv1.example'))}`;
  await mockKv.delete(priv1Key);
  const afterExpire = await readOpenedBlogsCount(mockKv, 2026, { now: t0 + OPENED_SYNC_INTERVAL_MS + 1000 });
  assert.equal(afterExpire, 15, 'Expired report cache must not reduce openedCount');

  // Re-opening priv1.example after expiration MUST deduplicate (still 15), while a brand-new blog increments to 16
  await writePersistentReport(mockKv, canonicalBlogCacheKey(normalizeBlogUrl('priv1.example')), 2026, makeReport('priv1.example', 'priv1'), t0 + OPENED_SYNC_INTERVAL_MS * 2);
  const afterReopenSame = await readOpenedBlogsCount(mockKv, 2026, { now: t0 + OPENED_SYNC_INTERVAL_MS * 2 + 2000 });
  assert.equal(afterReopenSame, 15, 'Re-opening an expired blog must NOT double-count');

  await writePersistentReport(mockKv, canonicalBlogCacheKey(normalizeBlogUrl('brandnew.example')), 2026, makeReport('brandnew.example', 'brandnew'), t0 + OPENED_SYNC_INTERVAL_MS * 3);
  const afterBrandNew = await readOpenedBlogsCount(mockKv, 2026, { now: t0 + OPENED_SYNC_INTERVAL_MS * 3 + 3000 });
  assert.equal(afterBrandNew, 16, 'Brand-new unique blog should increment openedCount by 1');

  // Icon scoring prefers 96-220px crisp PNG over 300x300 PNG and ignores monochrome mask-icon
  const meta = extractHomepageMetadata(
    '<!doctype html><html><head><title>IconTest</title>' +
      '<link rel="mask-icon" href="/safari-pinned.svg" color="#000">' +
      '<link rel="icon" href="/avatar-150x150.png" sizes="32x32">' +
      '<link rel="apple-touch-icon" href="/avatar-300x300.png">' +
      '</head><body></body></html>',
    'https://icontest.example/',
  );
  assert.equal(meta.favicon, 'https://icontest.example/avatar-150x150.png');
});

test('hash-routed SPA blogs preserve distinct #/article/... items without collapsing or fetching homepage for hydration', async () => {
  let homeFetches = 0;
  const mockFetch = async (url) => {
    const u = String(url);
    if (u === 'https://spa.example/' || u.startsWith('https://spa.example/#')) {
      homeFetches += 1;
      return new Response(
        '<!doctype html><html><head><title>SPA Blog</title></head><body><div id="app">Loading...</div></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    if (u === 'https://spa.example/rss.xml') {
      const items = Array.from({ length: 15 }, (_, i) => {
        const idx = i + 1;
        return `<item><title>文章 ${idx}</title><link>https://spa.example/#/article/post-${idx}</link>` +
          `<pubDate>Mon, ${String((i % 20) + 1).padStart(2, '0')} Nov 2026 00:00:00 GMT</pubDate>` +
          `<description>这是第 ${idx} 篇文章的摘要内容，记录折腾与随记。</description></item>`;
      }).join('');
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>SPA Blog</title>${items}</channel></rss>`,
        { status: 200, headers: { 'Content-Type': 'text/xml; charset=utf-8' } },
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  const report = await analyzeBlogCore('https://spa.example/', {
    year: 2026,
    fetchImpl: mockFetch,
    assertHostname: async () => {},
  });
  assert.equal(report.wrappedFeed.posts.length, 15, 'All 15 hash-routed posts must be preserved');
  assert.equal(homeFetches, 1, 'Must not waste HTTP hydration fetches on #/ hash-routed URLs');
  assert.equal(report.wrappedFeed.posts.every((p) => p.summary === true), true);

  // Regular #comments anchor must still deduplicate against clean URL
  const deduped = mergeFeedAndSearchItems(
    [
      {
        title: '普通文章',
        link: 'https://blog.example/posts/a#comments',
        publishedAt: '2026-06-01T10:00:00Z',
        timestamp: Date.parse('2026-06-01T10:00:00Z'),
        wordCount: 100,
        hasFullContent: false,
        categories: [],
      },
    ],
    [
      {
        title: '普通文章',
        link: 'https://blog.example/posts/a',
        publishedAt: '2026-06-01T10:00:00Z',
        timestamp: Date.parse('2026-06-01T10:00:00Z'),
        wordCount: 900,
        hasFullContent: true,
        categories: ['随笔'],
      },
    ],
  );
  assert.equal(deduped.items.length, 1);
  assert.equal(deduped.items[0].wordCount, 900);
});

test('vs-core compares 4 core metrics + 2 bonus contrasts, handles 2-2 ties, and parses/builds /?vs= URLs', () => {
  const blogA = {
    year: 2026,
    title: '流动',
    host: 'liudon.com',
    count: 43,
    words: 102000,
    activeWeeks: 19,
    peak: 5,
    monthSummary: { poster: ['高产月份', '6 月'] },
    topics: [{ term: 'AI', count: 14 }],
    partial: false,
    incomplete: false,
  };
  const blogB = {
    year: 2026,
    title: '慢墨',
    host: 'yufm.com',
    count: 40,
    words: 23000,
    activeWeeks: 15,
    peak: 8,
    monthSummary: { poster: ['高产月份', '9 月'] },
    topics: [{ term: '写字', count: 37 }],
    partial: false,
    incomplete: false,
  };

  const res = compareBlogs(blogA, blogB);
  assert.equal(res.overallWinner, 'left');
  assert.equal(res.leftScore, 4);
  assert.equal(res.rightScore, 0);
  assert.equal(res.scoreDisplay, '4–0');
  assert.equal(res.headline, '流动 拿下这一局');
  assert.deepEqual(res.rows.map((r) => r.label), ['发文篇数', '年度总字数', '活跃周数', '篇均字数']);
  assert.equal(res.rows[3].leftVal, Math.round(102000 / 43));
  assert.equal(res.bonus[0].leftDisplay, '6 月');
  assert.equal(res.bonus[1].rightDisplay, '写字');
  assert.equal(res.hasPartialWords, false);

  // 2-2 tie: high-volume short writer vs low-volume long-form essayist
  const shortWriter = {
    ...blogA,
    title: '日更派',
    count: 50,
    words: 30000, // avg 600
    activeWeeks: 30,
  };
  const longWriter = {
    ...blogB,
    title: '长文派',
    count: 10,
    words: 45000, // avg 4500
    activeWeeks: 10,
    partial: true,
  };
  const tied = compareBlogs(shortWriter, longWriter);
  assert.equal(tied.overallWinner, 'tie');
  assert.equal(tied.leftScore, 2);
  assert.equal(tied.rightScore, 2);
  assert.equal(tied.scoreDisplay, '2–2');
  assert.equal(tied.headline, '势均力敌，打成平手');
  assert.equal(tied.hasPartialWords, true);

  assert.deepEqual(parseVsParams('?vs=liudon.com,yufm.com'), { left: 'liudon.com', right: 'yufm.com' });
  assert.equal(parseVsParams('?vs=onlyone.com'), null);
  assert.equal(buildVsPath('/', 'liudon.com', 'yufm.com'), '/?vs=liudon.com,yufm.com');
});

test('multi-feed discovery upgrades from truncated first alternate feed to fuller declared alternate feed', async () => {
  const fetched = [];
  const makeItems = (count, startYear, startMonth) =>
    Array.from({ length: count }, (_, i) => {
      const m = ((startMonth - 1 + Math.floor(i / 4)) % 12) + 1;
      const d = (i % 25) + 1;
      const y = i === count - 1 && startYear < 2026 ? startYear : 2026;
      return `<item><title>文章 ${i + 1}</title><link>https://multi.example/p/${i + 1}/</link>` +
        `<pubDate>${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T10:00:00+08:00</pubDate>` +
        `<description>${'完整的中文正文内容段落。'.repeat(25)}</description></item>`;
    }).join('');

  const mockFetch = async (url) => {
    const u = String(url);
    fetched.push(u);
    if (u === 'https://multi.example/') {
      return new Response(
        '<!doctype html><html><head><title>MultiFeed</title>' +
          '<link rel="alternate" type="application/rss+xml" href="/index.php/feed/">' +
          '<link rel="alternate" type="application/rss+xml" href="/rss.xml">' +
          '<link rel="alternate" type="application/atom+xml" href="/atom.xml">' +
          '</head><body></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    if (u === 'https://multi.example/index.php/feed/') {
      return new Response(
        `<?xml version="1.0"?><rss version="2.0"><channel><title>MultiFeed</title>${makeItems(10, 2026, 11)}</channel></rss>`,
        { status: 200, headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } },
      );
    }
    if (u === 'https://multi.example/rss.xml') {
      return new Response(
        `<?xml version="1.0"?><rss version="2.0"><channel><title>MultiFeed</title>${makeItems(40, 2025, 1)}</channel></rss>`,
        { status: 200, headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } },
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  const report = await analyzeBlogCore('https://multi.example/', {
    year: 2026,
    fetchImpl: mockFetch,
    assertHostname: async () => {},
  });
  assert.equal(report.wrappedFeed.posts.filter((p) => p.date.startsWith('2026-')).length, 39);
  assert.equal(report.wrappedFeed.incomplete, false);
  assert.ok(!fetched.includes('https://multi.example/atom.xml'), 'Should stop once full multi-year feed is found');
});

test('/api/config strips oversized cached avatars (>96KB) while preserving compact avatars', async () => {
  const kvMap = new Map();
  const mockKv = {
    async get(k) { return kvMap.get(k) ?? null; },
    async put(k, v) { kvMap.set(k, v); },
    async list() { return { keys: [], list_complete: true }; },
  };
  const makeReport = (slug, avatar) => ({
    year: 2026,
    site: { url: `https://${slug}/`, host: slug, title: slug },
    stats: { postsCount: 8, totalWords: 10000, activeWeeks: 5 },
    coverage: { subrequestsUsed: 3, subrequestBudget: 45 },
    wrappedFeed: {
      title: slug,
      site: `https://${slug}/`,
      avatar,
      posts: [{ date: '2026-06-01', title: 'P1', href: `https://${slug}/1`, words: 1000, summary: false, tags: [] }],
    },
  });
  const smallAvatar = 'data:image/png;base64,' + 'A'.repeat(8000);
  const giantAvatar = 'data:image/jpeg;base64,' + 'B'.repeat(200_000);
  await writePersistentReport(mockKv, canonicalBlogCacheKey(normalizeBlogUrl('small.example')), 2026, makeReport('small.example', smallAvatar));
  await writePersistentReport(mockKv, canonicalBlogCacheKey(normalizeBlogUrl('giant.example')), 2026, makeReport('giant.example', giantAvatar));

  const res = await configHandler({
    request: new Request('https://wrapped.example/api/config'),
    env: { EXAMPLE_BLOGS: 'small.example, giant.example', WRAPPED_CACHE: mockKv },
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.examples[0].feed.avatar, smallAvatar);
  assert.equal(data.examples[1].feed.avatar, '', 'Oversized >96KB avatar must be stripped from /api/config');
});

test('WordPress RSS pagination continues past 5 pages and stops on duplicate pages', async () => {
  const makePageRss = (host, pageNum, count, year) => {
    const items = Array.from({ length: count }, (_, i) => {
      const idx = (pageNum - 1) * 10 + i + 1;
      const month = Math.max(1, 12 - pageNum);
      const day = Math.max(1, 20 - i);
      return `<item><title>WP ${idx}</title><link>https://${host}/post/${idx}/</link>` +
        `<pubDate>${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T08:00:00Z</pubDate>` +
        `<description>Summary text for post ${idx}</description></item>`;
    }).join('');
    return `<?xml version="1.0"?><rss version="2.0"><channel><title>${host}</title>${items}</channel></rss>`;
  };

  const wpFetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/') {
      return new Response(
        '<!doctype html><html><head><title>WP Multi</title><meta name="generator" content="WordPress 6.7"><link rel="alternate" type="application/rss+xml" href="/feed/"></head><body></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    if (u.pathname === '/feed/') {
      const paged = Number(u.searchParams.get('paged') || '1');
      if (paged >= 1 && paged <= 6) {
        return new Response(makePageRss('wpmulti.example', paged, 10, 2026), {
          status: 200,
          headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' },
        });
      }
      if (paged === 7) {
        return new Response(makePageRss('wpmulti.example', paged, 5, 2025), {
          status: 200,
          headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' },
        });
      }
    }
    return new Response('Not Found', { status: 404 });
  };

  const multiReport = await analyzeBlogCore('https://wpmulti.example/', {
    year: 2026,
    fetchImpl: wpFetch,
    assertHostname: async () => {},
  });
  assert.equal(
    multiReport.wrappedFeed.posts.filter((p) => p.date.startsWith('2026-')).length,
    60,
    'Should collect all 60 2026 posts across 6 pages',
  );

  let dupPagedCalls = 0;
  const dupFetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/') {
      return new Response(
        '<!doctype html><html><head><title>WP Dup</title><meta name="generator" content="WordPress 6.7"><link rel="alternate" type="application/rss+xml" href="/feed/"></head><body></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    if (u.pathname === '/feed/') {
      if (u.searchParams.get('paged')) dupPagedCalls += 1;
      return new Response(makePageRss('wpdup.example', 1, 10, 2026), {
        status: 200,
        headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  const dupReport = await analyzeBlogCore('https://wpdup.example/', {
    year: 2026,
    fetchImpl: dupFetch,
    assertHostname: async () => {},
  });
  assert.equal(dupPagedCalls, 1, 'Should stop immediately when ?paged=2 repeats page 1');
  assert.equal(dupReport.wrappedFeed.posts.length, 10);
});

test('文章空壳才尝试一次 Googlebot，补全正文并优先使用真实发布日期', async () => {
  const siteOrigin = 'https://spa.example';
  const shell = '<html><body><div id="app"></div><script type="module" src="/app.js"></script></body></html>';
  const article = '<meta property="article:published_time" content="2026-12-24T08:32:15Z"><article><h1>冬日</h1><p>今天天气晴朗适合出去散步晒太阳。</p></article>';
  for (const mode of ['backfill', 'hydrate']) {
    const calls = [];
    const result = await fetchArticleBatchCore({
      siteOrigin, mode, items: [{ url: siteOrigin + '/post/1/', timestamp: Date.parse('2026-12-25') }],
      fetchImpl: async (url, { headers }) => {
        calls.push(headers['User-Agent']);
        return new Response(calls.length === 1 ? shell : article);
      },
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0], 'BlogWrapped/2026');
    assert.match(calls[1], /Googlebot\/2\.1/);
    assert.equal(result.subrequestsUsed, 2);
    assert.equal(result.fetched, 1);
    assert.equal(result.parsed, 1);
    assert.equal((result.posts || result.updates)[0].words, inspectArticleBody(article).wordCount);
    if (mode === 'backfill') assert.equal(result.posts[0].date, '2026-12-24');
  }

  for (const [body, status, limit, expected] of [
    [article, 200, 2, 1], ['Checking your browser', 200, 2, 1],
    [shell, 403, 2, 1], [shell, 200, 1, 1], [shell, 200, 5, 2],
  ]) {
    const result = await fetchArticleBatchCore({
      siteOrigin, mode: 'hydrate', items: [siteOrigin + '/post/1/'], subrequestBudget: limit,
      fetchImpl: async () => new Response(body, { status }),
    });
    assert.equal(result.subrequestsUsed, expected);
    assert.equal(result.complete, body === article);
  }
});

test('SPA rendering hints are limited to sibling articles in one batch', async () => {
  const siteOrigin = 'https://spa.example';
  const items = Array.from({ length: 20 }, (_, i) => siteOrigin + '/post/' + i + '/');
  const calls = [];
  const fetchImpl = async (url, { headers }) => {
    const ua = headers['User-Agent'];
    calls.push([url, ua]);
    if (url.endsWith('/19/')) return Response.redirect('https://cdn.example/post/19.html', 301);
    if (ua.includes('Googlebot')) return new Response('<article>今天在公园里看到了很多好看的花。</article>');
    return new Response('<body><div id="app"></div></body>');
  };
  const run = (urls) => fetchArticleBatchCore({ siteOrigin, mode: 'hydrate', items: urls, fetchImpl });
  const result = await run(items);
  assert.equal(result.subrequestsUsed, 27);
  assert.equal(result.parsed, 19);
  assert.equal(calls.find(([url]) => url.startsWith('https://cdn.example'))[1], 'BlogWrapped/2026');
  assert.equal((await run(items.slice(0, 1))).subrequestsUsed, 2);
  calls.length = 0;
  await run([...items.slice(0, 8), siteOrigin + '/notes/a']);
  assert.equal(calls.find(([url]) => url.endsWith('/notes/a'))[1], 'BlogWrapped/2026');
});

test('SPA fallback distinguishes refusal and network timeout from invalid content', async () => {
  const siteOrigin = 'https://spa.example';
  for (const status of [403, 567, 0]) {
    const result = await fetchArticleBatchCore({
      siteOrigin, mode: 'hydrate', items: [siteOrigin + '/post/1/'],
      fetchImpl: async (url, { headers }) => {
        if (!headers['User-Agent'].includes('Googlebot')) return new Response('<body>Loading...</body>');
        if (!status) throw new DOMException('timeout', 'TimeoutError');
        return new Response('', { status });
      },
    });
    assert.equal(result.unparseable, 0);
    assert.equal(result.blocked, status ? 1 : 0);
    assert.equal(result.retryableFailed, status ? 0 : 1);
    assert.equal(result.subrequestsUsed, status ? 2 : 4);
  }
});

test('SPA direct 404/410 retries with normal UA, but a fallback miss cannot prove a live URL gone', async () => {
  const siteOrigin = 'https://spa.example';
  const siblings = Array.from({ length: 6 }, (_, i) => siteOrigin + '/post/' + i + '/');
  const missing = siteOrigin + '/post/missing/';
  for (const status of [404, 410]) {
    const calls = [];
    const fetchImpl = async (url, { headers }) => {
      const bot = headers['User-Agent'].includes('Googlebot');
      if (url === missing) {
        calls.push(bot ? 'bot' : 'normal');
        return new Response(null, { status });
      }
      if (!bot) return new Response('<body>Loading...</body>');
      if (url.endsWith('/live/')) return new Response(null, { status });
      return new Response('<article>这是一篇可以正常读取的博客文章。</article>');
    };
    const run = (items) => fetchArticleBatchCore({ siteOrigin, mode: 'hydrate', items, fetchImpl });
    const batch = await run([...siblings, missing]);
    assert.deepEqual(calls, ['bot', 'normal']);
    assert.equal(batch.skipped, 1);
    assert.equal(batch.blocked, 0);
    assert.equal(batch.complete, true);

    const live = await run([siteOrigin + '/post/live/']);
    assert.equal(live.skipped, 0);
    assert.equal(live.complete, false);
  }
});
