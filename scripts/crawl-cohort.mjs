#!/usr/bin/env node
/**
 * Local-list indie-blog cohort scanner for calibrating Blog Wrapped Top X% thresholds.
 * Reads a local blog list (.txt / .csv / .json) and scans each site with checkpointing/resume.
 *
 * Usage:
 *   node scripts/crawl-cohort.mjs --input=blogs.txt --year=2026 --concurrency=6 --out=cohort-2026.json
 *   node scripts/crawl-cohort.mjs --input=blogs.json --limit=100 --resume --out=cohort-2026.json
 *
 * Supported input formats:
 *   - Plain text (.txt / .csv): one blog URL per line (optional second column for RSS URL, # comments ignored)
 *   - JSON (.json): array of URL strings or objects ({ address/url, rssAddress/rss?, name?, domainName? }),
 *                   or an object containing { blogs: [...] } / { results: [...] }
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeBlog, fetchArticleBatch } from './analyze-blog.mjs';
import { COHORT_ANALYZE_LIMITS } from '../functions/_lib/blog-analyzer-core.js';
import { completeWrappedFeed } from '../public/batch-runner.js';
import { summarize } from '../public/stats.js';
import { computeBlogScore, rankInfo } from '../public/rank.js';

export const ANALYZER_VERSION = 6;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const USAGE_TEXT = `Usage:
  node scripts/crawl-cohort.mjs --input=<blogs.txt|blogs.json> [options]

Options:
  --input=<path>        Local blog list file (.txt, .csv, or .json) [required]
  --year=<YYYY>         Target year to analyze (default: 2026)
  --limit=<N>           Max number of blogs to scan from the list (default: all)
  --concurrency=<N>     Concurrent site scans, 1-40 (default: 6)
  --timeout-ms=<ms>     Per-site timeout in milliseconds (default: 20000)
  --out=<path>          Output JSON path (also enables JSONL checkpointing)
  --resume              Resume from existing <out>.checkpoint.jsonl
  --no-retry            Disable final retry pass for timed-out sites
  -h, --help            Show this help message
`;

function parseArgs(argv) {
  const opts = {
    input: '',
    limit: 0,
    year: 2026,
    concurrency: 6,
    resume: false,
    retryTimeouts: true,
    timeoutMs: 20000,
    out: '',
    help: false,
  };
  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') { opts.help = true; continue; }
    if (arg === '--resume') { opts.resume = true; continue; }
    if (arg === '--no-retry') { opts.retryTimeouts = false; continue; }
    const m = /^--([a-z-]+)=(.+)$/i.exec(arg);
    if (m) {
      const [, k, v] = m;
      if (k === 'input') opts.input = v;
      else if (k === 'limit') opts.limit = Math.max(0, Number(v) || 0);
      else if (k === 'year') opts.year = Number(v) || 2026;
      else if (k === 'concurrency') opts.concurrency = Math.max(1, Math.min(40, Number(v) || 6));
      else if (k === 'timeout-ms') opts.timeoutMs = Math.max(5000, Number(v) || 20000);
      else if (k === 'out') opts.out = v;
      continue;
    }
    if (!arg.startsWith('-') && !opts.input) {
      opts.input = arg;
    }
  }
  return opts;
}

function normalizeAddress(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function blogEntryKey(item) {
  const addr = normalizeAddress(item?.address || item?.url || '');
  if (addr) {
    try {
      const u = new URL(addr);
      const pathname = u.pathname.replace(/\/+$/, '') || '';
      return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${pathname}${u.search}`;
    } catch {}
    return addr.toLowerCase();
  }
  return String(item?.domainName || '').trim().toLowerCase();
}

export function parseBlogListContent(content, { isJson = false, limit = 0 } = {}) {
  const text = String(content || '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];

  const maxItems = limit > 0 ? limit : Infinity;
  const rawItems = [];

  if (isJson || text.startsWith('[') || text.startsWith('{')) {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.blogs)
        ? parsed.blogs
        : Array.isArray(parsed?.results)
          ? parsed.results
          : Array.isArray(parsed?.items)
            ? parsed.items
            : null;
    if (!list) {
      throw new Error('JSON blog list must be an array or an object with a blogs/results/items array.');
    }
    for (const entry of list) {
      if (typeof entry === 'string') {
        rawItems.push({ address: entry });
      } else if (entry && typeof entry === 'object') {
        if (entry.deleted || entry.draft) continue;
        rawItems.push(entry);
      }
    }
  } else {
    let seenDataRow = false;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      // Support "address", "address,rssAddress", or whitespace-separated "address rssAddress"
      const cols = line.includes(',')
        ? line.split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''))
        : line.split(/\s+/);
      const first = cols[0] || '';
      if (!seenDataRow && /^(url|address|site|blog|domain)$/i.test(first)) {
        seenDataRow = true;
        continue;
      }
      seenDataRow = true;
      rawItems.push({
        address: first,
        rssAddress: cols[1] || '',
        name: cols[2] || '',
      });
    }
  }

  const blogs = [];
  const seen = new Set();
  for (const item of rawItems) {
    const address = normalizeAddress(item.address || item.url || item.site || item.link || '');
    if (!address) continue;
    let parsedUrl;
    try {
      parsedUrl = new URL(address);
    } catch {
      continue;
    }
    if (!/^https?:$/i.test(parsedUrl.protocol)) continue;
    const domainName = String(item.domainName || item.domain || parsedUrl.hostname || '').trim().toLowerCase();
    const rssRaw = String(item.rssAddress || item.rss || item.feed || '').trim();
    const rssAddress = rssRaw ? normalizeAddress(rssRaw) : '';
    const candidate = {
      rankOrder: blogs.length + 1,
      name: String(item.name || item.title || domainName || address).trim(),
      domainName,
      address,
      rssAddress,
    };
    const key = blogEntryKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    blogs.push(candidate);
    if (blogs.length >= maxItems) break;
  }

  return blogs;
}

export function loadLocalBlogs(inputPath, limit = 0) {
  const resolved = path.resolve(inputPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Blog list file not found: ${resolved}`);
  }
  const content = fs.readFileSync(resolved, 'utf8');
  const isJson = path.extname(resolved).toLowerCase() === '.json';
  return parseBlogListContent(content, { isJson, limit });
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms (${label})`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function scanOneBlog(blog, year, timeoutMs) {
  const startedAt = Date.now();
  const analyzeOpts = {
    year,
    ...COHORT_ANALYZE_LIMITS,
  };
  try {
    let usedSource = 'homepage';
    let report;
    try {
      report = await withTimeout(analyzeBlog(blog.address, analyzeOpts), timeoutMs, blog.address);
    } catch (homeErr) {
      if (blog.rssAddress && blog.rssAddress !== blog.address) {
        usedSource = 'rss-fallback';
        report = await withTimeout(analyzeBlog(blog.rssAddress, analyzeOpts), timeoutMs, blog.rssAddress);
        report._homeError = homeErr.message;
      } else {
        throw homeErr;
      }
    }
    const feed = report.wrappedFeed;
    await completeWrappedFeed(feed, {
      targetYear: year,
      executeBatch: (payload) =>
        withTimeout(
          fetchArticleBatch(payload),
          Math.min(timeoutMs, 15000),
          `${blog.address}#${payload.mode}`,
        ),
    });
    const summary = summarize(feed, year);
    const durationMs = Date.now() - startedAt;
    if (!summary) {
      const years = [...new Set((feed?.posts || []).map((p) => p.date.slice(0, 4)))].sort();
      return {
        ...blog,
        analyzerVersion: ANALYZER_VERSION,
        year,
        status: 'no_posts_in_year',
        usedSource,
        homeError: report._homeError || null,
        durationMs,
        totalFeedPosts: feed?.posts?.length || 0,
        availableYears: years,
        generator: report.site?.generator || '',
        incomplete: Boolean(feed?.incomplete),
        completeness: feed?.completeness || null,
      };
    }
    const postsInYear = (feed?.posts || []).filter((p) => p.date.startsWith(`${year}-`));
    const fullTextPosts = postsInYear.filter((p) => !p.summary && p.words > 0);
    const fullTextWordsSum = fullTextPosts.reduce((s, p) => s + p.words, 0);
    const summaryOnlyCount = postsInYear.length - fullTextPosts.length;
    const score = Number(computeBlogScore(summary).toFixed(2));
    const currentRank = rankInfo(summary);
    return {
      ...blog,
      analyzerVersion: ANALYZER_VERSION,
      year,
      status: 'ok',
      usedSource,
      homeError: report._homeError || null,
      durationMs,
      generator: report.site?.generator || '',
      title: summary.title,
      count: summary.count,
      words: summary.words,
      partial: summary.partial,
      incomplete: Boolean(feed.incomplete),
      completeness: feed.completeness || null,
      fullTextPostCount: fullTextPosts.length,
      fullTextWordsSum,
      summaryOnlyCount,
      avgWords: summary.count ? Math.round((summary.words || 0) / summary.count) : 0,
      avgFullTextWords: fullTextPosts.length ? Math.round(fullTextWordsSum / fullTextPosts.length) : 0,
      activeWeeks: summary.activeWeeks,
      activeMonths: summary.activeMonths,
      peakMonthCount: summary.months[summary.peak],
      hasAvatar: Boolean(summary.avatar),
      fromTags: Boolean(summary.fromTags),
      topicCount: summary.topics.length,
      topTopic: summary.topics[0]?.term || '',
      earliestYear: summary.earliestYear || null,
      badge: summary.badge.name,
      score,
      currentRank: currentRank.label || 'none',
    };
  } catch (err) {
    return {
      ...blog,
      analyzerVersion: ANALYZER_VERSION,
      year,
      status: 'error',
      durationMs: Date.now() - startedAt,
      error: err?.message || String(err),
    };
  }
}

export function isCheckpointCompatible(row, year, analyzerVersion = ANALYZER_VERSION) {
  return Boolean(row && row.analyzerVersion === analyzerVersion && row.year === year);
}

export function classifyCohortRow(row) {
  if (!row || row.status === 'error') return 'failed';
  const complete = !row.incomplete && row.completeness?.complete === true && !(row.completeness?.spikeUnverified > 0);
  if (row.status === 'ok') return complete ? 'complete_active' : 'partial_incomplete';
  if (row.status === 'no_posts_in_year') return complete ? 'confirmed_silent' : 'partial_incomplete';
  return 'failed';
}

export function summarizeCohortResults(results, meta = {}) {
  const completeActive = [];
  const confirmedSilent = [];
  const partialIncomplete = [];
  const errors = [];
  const excludedReasons = {};

  for (const r of results) {
    const bucket = classifyCohortRow(r);
    if (bucket === 'complete_active') {
      completeActive.push(r);
    } else if (bucket === 'confirmed_silent') {
      confirmedSilent.push(r);
    } else if (bucket === 'partial_incomplete') {
      partialIncomplete.push(r);
      const c = r.completeness;
      const reason = !c
        ? 'missingCompletenessMeta'
        : r.status === 'no_posts_in_year'
          ? 'silentIncomplete'
          : c.truncated
            ? 'truncated'
            : (c.failedBackfill || 0) > 0
              ? 'failedBackfill'
              : (c.failedHydrate || 0) > 0
                ? 'failedHydrate'
                : (c.failedBatches || 0) > 0
                  ? 'failedBatches'
                  : (c.spikeUnverified || 0) > 0
                    ? 'spikeUnverified'
                    : c.rssUnbackfilled
                      ? 'rssUnbackfilled'
                      : 'otherIncomplete';
      excludedReasons[reason] = (excludedReasons[reason] || 0) + 1;
    } else {
      errors.push(r);
    }
  }

  const rawOk = results.filter((r) => r.status === 'ok');
  const okHome = completeActive.filter((r) => r.usedSource === 'homepage');
  const okFullWords = completeActive.filter((r) => !r.partial && r.words > 0);
  const rankingScoresAll = [...completeActive.map((r) => r.score), ...confirmedSilent.map(() => 0)];

  const fullAvgList = okFullWords.map((r) => r.avgFullTextWords).filter((v) => v > 0);
  const medianPostWords = percentile(fullAvgList.slice().sort((a, b) => a - b), 0.5);

  const badgeCounts = {};
  const errorReasons = {};
  const generatorCounts = {};
  for (const r of completeActive) {
    badgeCounts[r.badge] = (badgeCounts[r.badge] || 0) + 1;
    const gen = r.generator || '未知';
    generatorCounts[gen] = (generatorCounts[gen] || 0) + 1;
  }
  for (const r of errors) {
    const msg = String(r?.error || '');
    const bucket = msg.includes('Timeout') ? 'Timeout'
      : msg.includes('RSS') || msg.includes('Feed') ? 'No public RSS/Feed'
      : msg.includes('无法访问博客首页') ? 'Homepage fetch failed'
      : msg.slice(0, 60);
    errorReasons[bucket] = (errorReasons[bucket] || 0) + 1;
  }

  return {
    meta: {
      analyzerVersion: ANALYZER_VERSION,
      scanned: results.length,
      ...meta,
    },
    coverage: {
      rankingEligibleTotal: completeActive.length + confirmedSilent.length,
      completeActive: completeActive.length,
      confirmedSilent: confirmedSilent.length,
      partialIncomplete: partialIncomplete.length,
      excludedReasons,
      errors: errors.length,
      rawOkWithPosts: rawOk.length,
      okViaHomepage: okHome.length,
      okViaRssFallback: completeActive.length - okHome.length,
      avatarRate: completeActive.length
        ? Number(((completeActive.filter((r) => r.hasAvatar).length / completeActive.length) * 100).toFixed(1))
        : 0,
      fromTagsRate: completeActive.length
        ? Number(((completeActive.filter((r) => r.fromTags).length / completeActive.length) * 100).toFixed(1))
        : 0,
      fullWordsRate: completeActive.length
        ? Number(((okFullWords.length / completeActive.length) * 100).toFixed(1))
        : 0,
      medianPostWords,
      errorReasons,
    },
    metricsActiveOnly: {
      count: summarizeMetric(completeActive.map((r) => r.count)),
      wordsAll: summarizeMetric(completeActive.map((r) => r.words)),
      wordsFullTextOnly: summarizeMetric(okFullWords.map((r) => r.words)),
      activeWeeks: summarizeMetric(completeActive.map((r) => r.activeWeeks)),
      activeMonths: summarizeMetric(completeActive.map((r) => r.activeMonths)),
      score: summarizeMetric(completeActive.map((r) => r.score)),
    },
    metricsAllReachable: {
      score: summarizeMetric(rankingScoresAll),
    },
    badgeCounts,
    topGenerators: Object.entries(generatorCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12),
    top20ByScore: completeActive
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map((r, i) => ({
        rank: i + 1,
        domain: r.domainName,
        title: r.title,
        count: r.count,
        words: r.words,
        partial: r.partial,
        activeWeeks: r.activeWeeks,
        badge: r.badge,
        score: r.score,
      })),
  };
}

function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return 0;
  const idx = (sortedAsc.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return Number((sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo)).toFixed(1));
}

function summarizeMetric(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    n: sorted.length,
    min: sorted[0] ?? 0,
    p25: percentile(sorted, 0.25),
    p50: percentile(sorted, 0.5),
    p70: percentile(sorted, 0.7),
    p80: percentile(sorted, 0.8),
    p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95),
    p97: percentile(sorted, 0.97),
    p99: percentile(sorted, 0.99),
    p995: percentile(sorted, 0.995),
    max: sorted[sorted.length - 1] ?? 0,
  };
}

async function runPool(items, concurrency, worker, { staggerMs = 80, onDone = null } = {}) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async (_, workerIdx) => {
      if (workerIdx > 0 && staggerMs > 0) await sleep(workerIdx * staggerMs);
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
        if (onDone) onDone(results[idx], idx);
      }
    }),
  );
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(USAGE_TEXT);
    return;
  }
  if (!opts.input) {
    process.stderr.write(`Error: missing --input=<file> argument.\n\n${USAGE_TEXT}`);
    process.exit(1);
  }

  const checkpointPath = opts.out ? `${opts.out}.checkpoint.jsonl` : '';
  const startedAt = Date.now();

  const blogs = loadLocalBlogs(opts.input, opts.limit);
  if (!blogs.length) {
    throw new Error(`No valid blog URLs found in ${opts.input}`);
  }
  process.stderr.write(
    `[cohort] Loaded ${blogs.length} blogs from ${opts.input}; scanning for ${opts.year} (concurrency=${opts.concurrency}, timeout=${opts.timeoutMs}ms)...\n`,
  );

  // Resume support from incremental JSONL checkpoint (only same year & analyzerVersion)
  const priorByKey = new Map();
  let skippedLegacy = 0;
  if (opts.resume && checkpointPath && fs.existsSync(checkpointPath)) {
    for (const line of fs.readFileSync(checkpointPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (!isCheckpointCompatible(row, opts.year, ANALYZER_VERSION)) {
          skippedLegacy += 1;
          continue;
        }
        priorByKey.set(blogEntryKey(row), row);
      } catch {}
    }
    process.stderr.write(
      `[cohort] Resumed ${priorByKey.size} compatible v${ANALYZER_VERSION} results from checkpoint (ignored ${skippedLegacy} outdated rows).\n`,
    );
  } else if (checkpointPath) {
    fs.mkdirSync(path.dirname(path.resolve(checkpointPath)), { recursive: true });
    fs.writeFileSync(checkpointPath, '', 'utf8');
  }

  const todo = [];
  const finalByKey = new Map();
  for (const blog of blogs) {
    const key = blogEntryKey(blog);
    if (priorByKey.has(key)) finalByKey.set(key, priorByKey.get(key));
    else todo.push(blog);
  }

  let doneCount = finalByKey.size;
  let okCount = [...finalByKey.values()].filter((r) => r.status === 'ok').length;
  let zeroCount = [...finalByKey.values()].filter((r) => r.status === 'no_posts_in_year').length;
  let errCount = [...finalByKey.values()].filter((r) => r.status === 'error').length;

  await runPool(
    todo,
    opts.concurrency,
    (blog) => scanOneBlog(blog, opts.year, opts.timeoutMs),
    {
      staggerMs: 25,
      onDone(row) {
        finalByKey.set(blogEntryKey(row), row);
        if (checkpointPath) fs.appendFileSync(checkpointPath, JSON.stringify(row) + '\n', 'utf8');
        doneCount += 1;
        if (row.status === 'ok') okCount += 1;
        else if (row.status === 'no_posts_in_year') zeroCount += 1;
        else errCount += 1;
        if (doneCount % 25 === 0 || doneCount === blogs.length) {
          const elapsedMin = ((Date.now() - startedAt) / 60000).toFixed(1);
          process.stderr.write(
            `[cohort] ${doneCount}/${blogs.length} (${elapsedMin}m) ok=${okCount} no${opts.year}=${zeroCount} err=${errCount}\n`,
          );
        }
      },
    },
  );

  // Optional single gentle retry for transient Timeout errors only
  if (opts.retryTimeouts) {
    const timedOut = blogs.filter((b) => {
      const row = finalByKey.get(blogEntryKey(b));
      return row?.status === 'error' && String(row.error || '').includes('Timeout');
    });
    if (timedOut.length > 0) {
      process.stderr.write(`[cohort] Retrying ${timedOut.length} timed-out blogs (concurrency=12, timeout=25000ms)...\n`);
      let recovered = 0;
      await runPool(
        timedOut,
        12,
        (blog) => scanOneBlog(blog, opts.year, 25000),
        {
          staggerMs: 40,
          onDone(row) {
            finalByKey.set(blogEntryKey(row), row);
            if (checkpointPath) fs.appendFileSync(checkpointPath, JSON.stringify(row) + '\n', 'utf8');
            if (row.status !== 'error') recovered += 1;
          },
        },
      );
      process.stderr.write(`[cohort] Timeout retry finished: recovered ${recovered}/${timedOut.length}\n`);
    }
  }

  const results = blogs.map((b) => finalByKey.get(blogEntryKey(b))).filter(Boolean);
  const summary = summarizeCohortResults(results, {
    source: path.basename(opts.input),
    mode: opts.limit > 0 ? 'local-list-limited' : 'local-list',
    year: opts.year,
    durationMinutes: Number(((Date.now() - startedAt) / 60000).toFixed(2)),
    generatedAt: new Date().toISOString(),
  });

  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify({ summary, results }, null, 2), 'utf8');
    process.stderr.write(`[cohort] Saved full dataset to ${opts.out}\n`);
  }

  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
