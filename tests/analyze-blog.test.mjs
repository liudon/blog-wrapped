import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAnnualReport,
  countBlogWords,
  extractArticleMetadata,
  extractHomepageMetadata,
  extractKeywords,
  isPrivateIp,
  normalizeBlogUrl,
  parseFeed,
  parseSitemap,
} from '../scripts/analyze-blog.mjs';
import { analyzeBlogCore } from '../functions/_lib/blog-analyzer-core.js';

test('SSRF guards block loopback, private, link-local, and metadata IPs', () => {
  assert.equal(isPrivateIp('127.0.0.1'), true);
  assert.equal(isPrivateIp('10.0.0.5'), true);
  assert.equal(isPrivateIp('169.254.169.254'), true);
  assert.equal(isPrivateIp('192.168.1.10'), true);
  assert.equal(isPrivateIp('172.20.0.1'), true);
  assert.equal(isPrivateIp('::1'), true);
  assert.equal(isPrivateIp('1.1.1.1'), false);
  assert.equal(isPrivateIp('8.8.8.8'), false);

  assert.throws(() => normalizeBlogUrl('http://127.0.0.1:4321/'), /内网|本地/);
  assert.throws(() => normalizeBlogUrl('http://localhost:8080'), /内网|本地/);
  assert.throws(() => normalizeBlogUrl('ftp://example.com'), /仅支持/);
  assert.equal(normalizeBlogUrl('liudon.com'), 'https://liudon.com/');
});

test('countBlogWords accurately counts mixed CJK characters and English words', () => {
  assert.equal(countBlogWords('<p>Hello world 你好世界 2026!</p>'), 7);
  assert.equal(countBlogWords('<script>alert(1)</script><div>Hugo 博客优化</div>'), 5);
});

test('extractHomepageMetadata finds generator, description, favicon, and alternate feeds', () => {
  const html = `<!doctype html><html><head>
    <title>流动</title>
    <meta name="description" content="生活就是一个流动的过程。">
    <meta name="generator" content="Hugo 0.158.0">
    <link rel="alternate" type="application/rss+xml" href="/index.xml">
    <link rel="alternate" type="application/feed+json" href="/index.json">
    <link rel="icon" href="/favicon.svg">
  </head><body></body></html>`;
  const meta = extractHomepageMetadata(html, 'https://liudon.com/');
  assert.equal(meta.title, '流动');
  assert.equal(meta.generator, 'Hugo');
  assert.equal(meta.feedLinks.length, 2);
  assert.equal(meta.feedLinks[0].url, 'https://liudon.com/index.xml');
  assert.equal(meta.favicon, 'https://liudon.com/favicon.svg');
});

test('parseFeed supports RSS 2.0, Atom 1.0, and JSON Feed 1.1', () => {
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Demo</title>
    <item>
      <title><![CDATA[Hugo 博客加速实践]]></title>
      <link>https://example.com/posts/hugo/</link>
      <pubDate>Tue, 08 Dec 2026 01:30:00 +0800</pubDate>
      <category>Hugo</category>
      <description>这是一篇关于博客加速的实践笔记。</description>
    </item></channel></rss>`;
  const r = parseFeed(rss, 'https://example.com/index.xml');
  assert.equal(r.format, 'rss');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].title, 'Hugo 博客加速实践');
  assert.deepEqual(r.items[0].categories, ['Hugo']);

  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>AtomBlog</title>
    <entry>
      <title>IPFS Archive</title>
      <link rel="alternate" href="/posts/ipfs/"/>
      <published>2026-06-15T14:00:00Z</published>
      <category term="IPFS"/>
      <summary>Decentralized blog snapshot</summary>
    </entry></feed>`;
  const a = parseFeed(atom, 'https://example.com/atom.xml');
  assert.equal(a.format, 'atom');
  assert.equal(a.items[0].link, 'https://example.com/posts/ipfs/');

  const jsonFeed = JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: 'JsonBlog',
    items: [
      {
        title: 'JSON Feed Post',
        url: 'https://example.com/posts/json/',
        date_published: '2026-03-10T08:00:00+08:00',
        tags: ['Web'],
        content_text: 'Hello JSON feed world',
      },
    ],
  });
  const j = parseFeed(jsonFeed, 'https://example.com/index.json');
  assert.equal(j.format, 'jsonfeed');
  assert.equal(j.items.length, 1);
});

test('parseSitemap parses urlset and sitemapindex', () => {
  const sm = `<urlset><url><loc>https://example.com/posts/a/</loc><lastmod>2026-10-01T00:00:00Z</lastmod></url></urlset>`;
  const parsed = parseSitemap(sm);
  assert.equal(parsed.urls.length, 1);
  assert.equal(parsed.urls[0].loc, 'https://example.com/posts/a/');
});

test('buildAnnualReport computes 2026 calendar, chronotype, keywords, and persona stamp', () => {
  const feedResult = {
    format: 'rss',
    title: 'Test Blog',
    items: [
      {
        title: '深夜写 Hugo 时光机',
        link: 'https://example.com/posts/1/',
        publishedAt: '2026-02-10T17:30:00Z', // 01:30 Asia/Shanghai (lateNight)
        timestamp: Date.parse('2026-02-10T17:30:00Z'),
        categories: ['Hugo', 'IPFS'],
        wordCount: 1800,
        hasFullContent: true,
      },
      {
        title: '继续打磨 Hugo 博客',
        link: 'https://example.com/posts/2/',
        publishedAt: '2026-09-24T18:10:00Z', // 02:10 Asia/Shanghai (lateNight)
        timestamp: Date.parse('2026-09-24T18:10:00Z'),
        categories: ['Hugo'],
        wordCount: 2400,
        hasFullContent: true,
      },
      {
        title: '2025 旧文章',
        link: 'https://example.com/posts/old/',
        publishedAt: '2025-11-01T10:00:00Z',
        timestamp: Date.parse('2025-11-01T10:00:00Z'),
        categories: ['Legacy'],
        wordCount: 500,
        hasFullContent: true,
      },
    ],
  };

  const report = buildAnnualReport({
    siteUrl: 'https://example.com/',
    meta: { title: 'Test Blog', generator: 'Hugo', description: 'Demo', favicon: '' },
    feedResult,
    sitemapUrls: [],
    year: 2026,
  });

  assert.equal(report.stats.postsCount, 2);
  assert.equal(report.stats.totalWords, 4200);
  assert.equal(report.stats.activeMonths, 2);
  assert.equal(report.rhythm.topHourBucket, 'lateNight');
  assert.equal(report.rhythm.hourlyCounts.length, 24);
  assert.equal(report.rhythm.hourlyCounts[1], 1);
  assert.equal(report.rhythm.hourlyCounts[2], 1);
  assert.equal(report.rhythm.peakHour, 1);
  assert.equal(report.rhythm.peakHourCount, 1);
  assert.equal(report.rhythm.dailyWords['2026-02-11'], 1800);
  assert.equal(report.rhythm.dailyWords['2026-09-25'], 2400);
  assert.ok(report.rhythm.busiestWeekday && report.rhythm.busiestWeekday.count === 1);
  assert.equal(report.stats.readingMinutes, 12);
  assert.equal(report.stats.readingDurationLabel, '12 分钟');
  assert.deepEqual(report.stats.lengthBreakdown, { long: 0, medium: 2, short: 0 });
  assert.ok(report.stats.longestGap && report.stats.longestGap.days > 200);
  assert.equal(report.stats.longestGap.resumePost.title, '继续打磨 Hugo 博客');
  assert.equal(report.rhythm.latestClockPost.time, '02:10');
  assert.equal(report.rhythm.earliestClockPost.time, '01:30');
  assert.ok(Array.isArray(report.topics) && report.topics[0].label === 'Hugo' && report.topics[0].posts === 2);
  assert.equal(report.catalog.length, 2);
  assert.ok(report.rank && report.rank.grade, 'should compute writer rank grade');
  assert.ok(Array.isArray(report.achievements) && report.achievements.length >= 2, 'should unlock achievements');
  assert.equal(report.persona.stamp, '深夜像素行者');
  assert.equal(report.site.earliestYear, 2025);
  assert.equal(extractKeywords(feedResult.items, 3)[0].label, 'Hugo');
});

test('extractArticleMetadata extracts og:title, published_time, tags, and clean article body words', () => {
  const html = `<!doctype html><html><head>
    <meta property="og:title" content="在 2026 年搭建独立博客">
    <meta property="article:published_time" content="2026-04-12T23:45:00+08:00">
    <meta property="article:tag" content="Hugo">
    <meta property="article:tag" content="独立博客">
  </head><body>
    <nav>首页 归档 关于</nav>
    <article>
      <h1>在 2026 年搭建独立博客</h1>
      <p>这是一篇测试正文，包含中文字符与 English words。</p>
      <div id="comments">评论区文字不应计入正文统计</div>
    </article>
  </body></html>`;
  const meta = extractArticleMetadata(html, 'https://example.com/posts/2026-setup/');
  assert.equal(meta.title, '在 2026 年搭建独立博客');
  assert.equal(meta.hasExactTime, true);
  assert.equal(meta.timestamp, Date.parse('2026-04-12T23:45:00+08:00'));
  assert.deepEqual(meta.categories, ['Hugo', '独立博客']);
  assert.ok(meta.wordCount >= 25 && meta.wordCount < 45, `unexpected wordCount ${meta.wordCount}`);
});

test('analyzeBlogCore backfills truncated RSS via Sitemap, hydrates full text, and emits SSE progress', async () => {
  const longBodyA = '记录独立博客架构演进与性能优化的深度笔记。'.repeat(25);
  const longBodyB = '从年初立下的写作计划到年末整理归档的全过程。'.repeat(20);

  const routes = new Map([
    [
      'https://mockblog.example/',
      `<!doctype html><html><head>
        <title>模拟独立博客</title>
        <meta name="generator" content="Hugo 0.158.0">
        <link rel="alternate" type="application/rss+xml" href="/index.xml">
      </head><body></body></html>`,
    ],
    [
      'https://mockblog.example/index.xml',
      `<?xml version="1.0"?><rss version="2.0"><channel><title>模拟独立博客</title>
        <item>
          <title>三月性能深潜</title>
          <link>https://mockblog.example/posts/march-perf/</link>
          <pubDate>Sun, 15 Mar 2026 23:20:00 +0800</pubDate>
          <category>WebPerf</category>
          <description>简短摘要。</description>
        </item>
      </channel></rss>`,
    ],
    [
      'https://mockblog.example/sitemap.xml',
      `<urlset>
        <url><loc>https://mockblog.example/posts/march-perf/</loc><lastmod>2026-03-15T15:20:00Z</lastmod></url>
        <url><loc>https://mockblog.example/posts/jan-kickoff/</loc><lastmod>2026-01-08T10:00:00Z</lastmod></url>
      </urlset>`,
    ],
    [
      'https://mockblog.example/posts/march-perf/',
      `<html><head><title>三月性能深潜</title></head><body><article>${longBodyA}</article></body></html>`,
    ],
    [
      'https://mockblog.example/posts/jan-kickoff/',
      `<html><head>
        <meta property="og:title" content="一月开篇计划">
        <meta property="article:published_time" content="2026-01-08T08:15:00+08:00">
        <meta property="article:tag" content="年度计划">
      </head><body><article>${longBodyB}</article></body></html>`,
    ],
  ]);

  const mockFetch = async (url) => {
    const body = routes.get(url);
    if (!body) return new Response('Not Found', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };

  const progressEvents = [];
  const report = await analyzeBlogCore('https://mockblog.example/', {
    fetchImpl: mockFetch,
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(report.stats.postsCount, 2);
  assert.equal(report.coverage.backfilledCount, 1);
  assert.equal(report.coverage.hydratedCount, 1);
  assert.ok(report.stats.totalWords >= 800, `expected hydrated words >= 800, got ${report.stats.totalWords}`);
  assert.equal(report.rhythm.hourlyCounts[8], 1);
  assert.equal(report.rhythm.hourlyCounts[23], 1);

  const stages = new Set(progressEvents.map((e) => e.stage));
  for (const required of ['home', 'feed', 'index', 'backfill', 'hydrate', 'compile']) {
    assert.ok(stages.has(required), `missing progress stage: ${required}`);
  }
  const seenTitles = progressEvents.map((e) => e.articleTitle).filter(Boolean);
  assert.ok(seenTitles.includes('一月开篇计划'), 'should emit backfilled article title');
  assert.ok(seenTitles.includes('三月性能深潜'), 'should emit hydrated article title');
});

test('analyzeBlogCore supports /archives/*.html backfill, excludes non-article promo pages, and extracts article tag links', async () => {
  const bodyText = '独立博客从 WordPress 迁移到 Hugo 与 Obsidian 的完整折腾笔记。'.repeat(18);
  const routes = new Map([
    [
      'https://hugo-archives.example/',
      `<!doctype html><html><head><title>老张测试站</title><link rel=alternate type=application/rss+xml href=/index.xml></head><body></body></html>`,
    ],
    [
      'https://hugo-archives.example/index.xml',
      `<?xml version="1.0"?><rss version="2.0"><channel><title>老张测试站</title>
        <item><title>十二月新篇</title><link>https://hugo-archives.example/archives/300.html</link><pubDate>Sat, 12 Dec 2026 14:35:24 +0000</pubDate><description>摘要</description></item>
        <item><title>十一月新篇</title><link>https://hugo-archives.example/archives/299.html</link><pubDate>Fri, 12 Nov 2026 14:35:24 +0000</pubDate><description>摘要</description></item>
        <item><title>十月新篇</title><link>https://hugo-archives.example/archives/298.html</link><pubDate>Mon, 12 Oct 2026 14:35:24 +0000</pubDate><description>摘要</description></item>
      </channel></rss>`,
    ],
    [
      'https://hugo-archives.example/sitemap.xml',
      `<urlset>
        <url><loc>https://hugo-archives.example/archives/300.html</loc><lastmod>2026-12-12T14:35:24+08:00</lastmod></url>
        <url><loc>https://hugo-archives.example/archives/299.html</loc><lastmod>2026-11-12T14:35:24+08:00</lastmod></url>
        <url><loc>https://hugo-archives.example/archives/298.html</loc><lastmod>2026-10-12T14:35:24+08:00</lastmod></url>
        <url><loc>https://hugo-archives.example/archives/200.html</loc><lastmod>2026-03-10T10:00:00+08:00</lastmod></url>
        <url><loc>https://hugo-archives.example/archives/tag/hugo/</loc><lastmod>2026-12-12T14:35:24+08:00</lastmod></url>
        <url><loc>https://hugo-archives.example/promo.html</loc><lastmod>2026-04-01T10:00:00+08:00</lastmod></url>
      </urlset>`,
    ],
    [
      'https://hugo-archives.example/archives/300.html',
      `<html><body><nav><a href=/archives/tag/nav-noise/>侧边栏噪声</a></nav><article><h1>十二月新篇</h1><p>${bodyText}</p><a href=/archives/tag/hugo/># Hugo</a><a href=/archives/tag/obsidian/># Obsidian</a></article></body></html>`,
    ],
    [
      'https://hugo-archives.example/archives/299.html',
      `<html><body><article><h1>十一月新篇</h1><p>${bodyText}</p><a href=/archives/tag/obsidian/># Obsidian</a></article></body></html>`,
    ],
    [
      'https://hugo-archives.example/archives/298.html',
      `<html><body><article><h1>十月新篇</h1><p>${bodyText}</p><a href=/archives/tag/hugo/># Hugo</a></article></body></html>`,
    ],
    [
      'https://hugo-archives.example/archives/200.html',
      `<html><head><title>三月回填篇 - 老张测试站</title></head><body><article><h1>三月回填篇</h1><time datetime=2026-03-10T10:00:00+08:00>2026-03-10</time><p>${bodyText}</p><a href=/archives/tag/obsidian/># Obsidian</a></article></body></html>`,
    ],
    [
      'https://hugo-archives.example/promo.html',
      `<html><head><title>服务器推广单页</title></head><body><article><h1>服务器推广单页</h1><p>${bodyText}</p></article></body></html>`,
    ],
  ]);

  const mockFetch = async (url) => {
    const body = routes.get(url);
    if (!body) return new Response('Not Found', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };

  const report = await analyzeBlogCore('https://hugo-archives.example/', { fetchImpl: mockFetch });
  const titles = report.wrappedFeed.posts.map((p) => p.title);
  assert.equal(report.stats.postsCount, 4, 'should backfill /archives/200.html and ignore /promo.html & /archives/tag/hugo/');
  assert.ok(titles.includes('三月回填篇'));
  assert.ok(!titles.includes('服务器推广单页'));

  const allTags = report.wrappedFeed.posts.flatMap((p) => p.tags);
  assert.ok(allTags.includes('Obsidian'), 'should extract Obsidian tag from article HTML');
  assert.ok(allTags.includes('Hugo'), 'should extract Hugo tag from article HTML');
  assert.ok(!allTags.includes('侧边栏噪声'), 'should ignore tag links outside <article>');
});
