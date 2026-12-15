#!/usr/bin/env node
/**
 * Node.js wrapper & CLI around the portable blog-analyzer-core.
 * Adds Node `dns.lookup` SSRF resolution guard on top of pure literal IP validation.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeBlogCore,
  buildAnnualReport,
  choosePersonaStamp,
  countBlogWords,
  decodeHtmlEntities,
  detectGenerator,
  extractArticleBodyWords,
  extractArticleMetadata,
  extractHomepageMetadata,
  extractKeywords,
  fetchArticleBatchCore,
  isPrivateIp,
  mergeFeedAndSearchItems,
  normalizeBlogUrl,
  parseFeed,
  parseSearchIndex,
  parseSitemap,
  stripHtml,
} from '../functions/_lib/blog-analyzer-core.js';
import { completeWrappedFeed } from '../public/batch-runner.js';
import { summarize } from '../public/stats.js';

export {
  buildAnnualReport,
  choosePersonaStamp,
  countBlogWords,
  decodeHtmlEntities,
  detectGenerator,
  extractArticleBodyWords,
  extractArticleMetadata,
  extractHomepageMetadata,
  extractKeywords,
  fetchArticleBatchCore,
  isPrivateIp,
  mergeFeedAndSearchItems,
  normalizeBlogUrl,
  parseFeed,
  parseSearchIndex,
  parseSitemap,
  stripHtml,
};

export async function assertPublicHostname(hostname, lookup = dns.lookup) {
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) throw new Error('目标地址属于受限内网 IP');
    return;
  }
  const records = await lookup(hostname, { all: true });
  if (!records || !records.length) throw new Error(`无法解析域名：${hostname}`);
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error('目标域名解析到了受限内网地址');
    }
  }
}

export function analyzeBlog(rawUrl, options = {}) {
  const lookup = options.lookup || dns.lookup;
  return analyzeBlogCore(rawUrl, {
    ...options,
    assertHostname: (host) => assertPublicHostname(host, lookup),
  });
}

export function fetchArticleBatch(options = {}) {
  const lookup = options.lookup || dns.lookup;
  return fetchArticleBatchCore({
    ...options,
    assertHostname: (host) => assertPublicHostname(host, lookup),
  });
}

export async function analyzeBlogComplete(rawUrl, options = {}) {
  const report = await analyzeBlog(rawUrl, options);
  const year = options.year || report.year || 2026;
  await completeWrappedFeed(report.wrappedFeed, {
    targetYear: year,
    executeBatch: (payload) => fetchArticleBatch({ ...payload, lookup: options.lookup }),
  });
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const urls = process.argv.slice(2);
  if (!urls.length) {
    console.error('Usage: node scripts/analyze-blog.mjs <url1> [url2 ...]');
    process.exit(1);
  }
  (async () => {
    for (const url of urls) {
      const started = Date.now();
      try {
        const report = await analyzeBlogComplete(url);
        const summary = summarize(report.wrappedFeed, report.year || 2026);
        const ms = Date.now() - started;
        const c = report.wrappedFeed.completeness;
        console.log(`\n=== ${report.site.title} (${report.site.host}) [${ms}ms] ===`);
        console.log(`Generator: ${report.site.generator} | Complete: ${c?.complete ?? true} | Phase1 Subreq: ${report.coverage.subrequestsUsed}/${report.coverage.subrequestBudget}`);
        console.log(
          `${report.year || 2026} Posts: ${summary?.count ?? 0} | Words: ${(summary?.words ?? 0).toLocaleString()} | Active Weeks: ${summary?.activeWeeks ?? 0} | Badge: ${summary?.badge?.name || '-'}`,
        );
      } catch (err) {
        console.error(`\n=== ${url} FAILED: ${err.message} ===`);
      }
    }
  })();
}
