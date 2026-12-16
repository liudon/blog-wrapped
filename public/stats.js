const ignored = new Set('一个 这个 这些 那些 以及 如何 什么 我们 你们 他们 自己 可以 可能 关于 还是 今天 现在 最近 使用 分享 记录 博客 文章 随笔 笔记 总结 教程 指南 更新 实践 体验 对比 问题 解决 方案 未分类 默认分类 其他 其它 无题 in an to is of on or as at by it be if up my me us do so we its our had has she him her his can will when where which are were the and for from with that this into how what why your about you was out new have not all but uncategorized'.split(' '))

function topicsOf(posts) {
  const counts = new Map()
  function collect(terms) {
    const seen = new Set()
    for (const term of terms) {
      const key = term.toLowerCase()
      if (ignored.has(key) || seen.has(key)) continue
      seen.add(key)
      const tag = counts.get(key) || { term, count: 0 }
      tag.count++
      counts.set(key, tag)
    }
  }
  for (const post of posts) collect(post.tags)
  const fromTags = counts.size > 0
  if (!fromTags) {
    const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
    for (const post of posts) {
      const terms = [...segmenter.segment(post.title)]
        .filter(s => s.isWordLike && s.segment.length >= 2 && !/^\d+$/.test(s.segment))
      collect(terms.map(s => s.segment))
    }
  }
  const topics = [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 5)
  // A post may have multiple tags. The chart represents shares of mentions
  // of the displayed terms, not mutually exclusive shares of all articles.
  const top = topics.slice(0, 3)
  const total = top.reduce((sum, topic) => sum + topic.count, 0)
  let cumulative = 0
  const topicMix = top.map(topic => {
    const start = Math.round(cumulative * 100 / total)
    cumulative += topic.count
    return { ...topic, percent: Math.round(cumulative * 100 / total) - start }
  })
  return { topics, fromTags, topicMix }
}

export const weekdayNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

// Monday–Sunday, clipped to the reporting year.
function weeklyActivity(year, days) {
  const day = 86400000
  const first = Date.UTC(year, 0, 1)
  const last = Date.UTC(year, 11, 31)
  const monday = first - ((new Date(first).getUTCDay() + 6) % 7) * day
  const iso = time => new Date(time).toISOString().slice(0, 10)
  const weeks = []
  for (let start = monday; start <= last; start += 7 * day) {
    weeks.push({ start: iso(Math.max(first, start)), end: iso(Math.min(last, start + 6 * day)), count: 0 })
  }
  for (const [date, count] of days) weeks[Math.floor((Date.parse(date) - monday) / (7 * day))].count += count
  const peak = Math.max(...weeks.map(w => w.count))
  for (const w of weeks) w.intensity = w.count ? .38 + .62 * Math.sqrt((w.count - 1) / Math.max(1, peak - 1)) : .1
  return weeks
}

// First matching distinction wins. Keep its evidence with the title for export.
function blogBadge({ count, days, activeMonths, activeWeeks, weekdays, words, partial }) {
  const weekend = weekdays[5] + weekdays[6]
  if (count >= 300 && activeWeeks >= 40) return { name: '日更传奇', reason: `一年写下 ${count} 篇，几乎天天在场` }
  if (!partial && words >= 500000) return { name: '著作等身', reason: `${count} 篇文章 · ${words.toLocaleString('en-US')} 字` }
  if (count >= 100) return { name: '百篇作家', reason: `一年发表 ${count} 篇文章` }
  if (!partial && words >= 100000) return { name: '笔耕不辍', reason: `${count} 篇文章 · ${words.toLocaleString('en-US')} 字` }
  if (days.size >= 5 && weekend / count >= .6) return { name: '周末写手', reason: `${weekend} 篇发在周末` }
  if (!partial && count >= 3 && words / count >= 2500) return { name: '长文匠人', reason: `篇均 ${Math.round(words / count).toLocaleString('en-US')} 字` }
  if (activeWeeks >= 36) return { name: '周更常客', reason: `${activeWeeks} 周都有更新` }
  if (activeMonths === 12) return { name: '全年全勤', reason: '全年 12 个月都有更新' }
  if (count >= 40) return { name: '高产作者', reason: `一年发表 ${count} 篇文章` }
  if (activeMonths >= 6) return { name: '月刊主编', reason: `${activeMonths} 个月都有更新` }
  if (!partial && words >= 10000) return { name: '万字选手', reason: `${count} 篇文章 · ${words.toLocaleString('en-US')} 字` }
  if (count === 1) return { name: '一篇成名', reason: '这一年留下 1 篇文章' }
  return { name: '自由选手', reason: `${days.size} 天里留下 ${count} 篇` }
}

const timeSlots = [
  { name: '凌晨', from: 0, to: 6, label: '00:00 – 06:00' },
  { name: '清晨', from: 6, to: 9, label: '06:00 – 09:00' },
  { name: '上午', from: 9, to: 12, label: '09:00 – 12:00' },
  { name: '中午', from: 12, to: 14, label: '12:00 – 14:00' },
  { name: '下午', from: 14, to: 18, label: '14:00 – 18:00' },
  { name: '晚上', from: 18, to: 22, label: '18:00 – 22:00' },
  { name: '深夜', from: 22, to: 24, label: '22:00 – 24:00' },
]

function publishWindow(posts) {
  const hours = Array(24).fill(0)
  const dates = new Set()
  for (const { hour, date } of posts) {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue
    hours[hour]++
    dates.add(date)
  }
  const sample = hours.reduce((a, b) => a + b, 0)
  const slotCounts = timeSlots.map(s => {
    let total = 0
    for (let h = s.from; h < s.to; h++) total += hours[h]
    return total
  })
  const slotCount = Math.max(...slotCounts)
  if (sample < Math.max(5, posts.length / 2) || dates.size < 3 || slotCount < 2) return null
  const bestIdx = slotCounts.indexOf(slotCount)
  const bestSlot = timeSlots[bestIdx]
  let peak = bestSlot.from
  for (let h = bestSlot.from + 1; h < bestSlot.to; h++) {
    if (hours[h] > hours[peak]) peak = h
  }
  const label = h => String(h).padStart(2, '0') + ':00'
  return {
    hours, sample, peak, count: hours[peak],
    slot: bestSlot.name, slotRange: bestSlot.label, slotCount,
    slotFrom: bestSlot.from, slotTo: bestSlot.to,
    start: label(peak), end: label(peak + 1),
    tied: slotCounts.filter(n => n === slotCount).length > 1
  }
}

// Posts arrive sorted chronologically, normalized to Beijing calendar days.
export function summarize(feed, year) {
  const posts = feed.posts.filter(p => p.date.startsWith(year + '-'))
  if (!posts.length) return null
  const months = Array(12).fill(0)
  const monthWords = Array(12).fill(0)
  const weekdays = Array(7).fill(0)
  const days = new Map()
  let words = 0
  let longest = posts[0]
  for (const post of posts) {
    const mIdx = Number(post.date.slice(5, 7)) - 1
    months[mIdx]++
    monthWords[mIdx] += post.words || 0
    weekdays[(new Date(post.date).getUTCDay() + 6) % 7]++
    days.set(post.date, (days.get(post.date) ?? 0) + 1)
    words += post.words
    if (post.words > longest.words) longest = post
  }
  let streak = 0, run = 0, previous = 0
  let start, streakStart, streakEnd
  for (const date of days.keys()) {
    const time = Date.parse(date)
    run = time - previous === 86400000 ? run + 1 : 1
    if (run === 1) start = date
    if (run > streak) {
      streak = run
      streakStart = start
      streakEnd = date
    }
    previous = time
  }
  const maxMonthCount = Math.max(...months)
  const tiedIndices = months.map((c, idx) => (c === maxMonthCount && c > 0 ? idx : -1)).filter(idx => idx >= 0)
  let peak = tiedIndices[0] ?? 0
  for (const idx of tiedIndices.slice(1)) {
    if (monthWords[idx] > monthWords[peak] || (monthWords[idx] === monthWords[peak] && idx > peak)) {
      peak = idx
    }
  }
  const weekday = weekdays.indexOf(Math.max(...weekdays))
  const activeMonths = months.filter(Boolean).length
  const weeks = weeklyActivity(year, days)
  const activeWeeks = weeks.filter(w => w.count).length
  const span = (Date.parse(posts.at(-1).date) - Date.parse(posts[0].date)) / 86400000
  const fullTextPosts = posts.filter(p => !p.summary && p.words > 0).length
  const partial = fullTextPosts < Math.ceil(posts.length * .6)
  const tiedMonths = tiedIndices.map(idx => idx + 1)
  const monthMode = tiedMonths.length >= 3 ? 'steady' : 'single'
  const runnerUpMonth = tiedMonths.length === 2 ? tiedMonths.find(m => m !== peak + 1) ?? null : null
  const wonByWords = Boolean(runnerUpMonth && monthWords[peak] > monthWords[runnerUpMonth - 1])
  const monthSummary = {
    mode: monthMode,
    tiedMonths,
    peakMonth: peak + 1,
    peakCount: months[peak],
    runnerUpMonth,
    wonByWords,
    poster: monthMode === 'steady'
      ? ['活跃月份', activeMonths + ' 个月']
      : ['高产月份', peak + 1 + ' 月'],
    markdown: monthMode === 'steady'
      ? `- 活跃月份：${activeMonths} 个月（单月最高 ${months[peak]} 篇）`
      : runnerUpMonth
        ? `- 高产月份：${peak + 1} 月（${months[peak]} 篇，与 ${runnerUpMonth} 月并列最多${wonByWords ? '，字数更胜一筹' : ''}）`
        : `- 高产月份：${peak + 1} 月（${months[peak]} 篇）`,
  }
  const postYears = feed.posts.map(p => Number(p.date.slice(0, 4))).filter(y => y >= 1990 && y <= year)
  const earliestYear = [feed.earliestYear, ...postYears].filter(y => Number.isInteger(y) && y >= 1990 && y <= year)
    .reduce((min, y) => (min == null || y < min ? y : min), null)
  const completeness = feed.completeness || null
  const incomplete = Boolean(
    feed.incomplete ||
    feed.next ||
    (completeness && !completeness.complete && (
      (completeness.failedBackfill || 0) > 0 ||
      completeness.truncated ||
      completeness.rssUnbackfilled ||
      (completeness.failedBatches || 0) > 0
    )),
  )
  return {
    year, title: feed.title, avatar: feed.avatar || '', serviceDomain: feed.serviceDomain || '',
    showcaseToken: feed.showcaseToken || null, showcased: Boolean(feed.showcased),
    earliestYear, monthSummary, incomplete, completeness, undated: feed.undated ?? 0,
    first: posts[0], last: posts.at(-1), count: posts.length, longest, words,
    streakStart, streakEnd, weekdays, weekday, sample: feed.sample,
    host: feed.site ? new URL(feed.site).hostname : '',
    clock: publishWindow(posts), partial, months, peak, days, streak, activeMonths, weeks, activeWeeks,
    averageGap: posts.length > 1 ? span / (posts.length - 1) : null,
    showWeekday: days.size >= 3 && weekdays[weekday] > 1,
    badge: blogBadge({ count: posts.length, days, activeMonths, activeWeeks, weekdays, words, partial }),
    ...topicsOf(posts)
  }
}

export const samples = [
  {
    title: '林间来信', kind: '生活随笔', layout: 0, palette: 0,
    months: [4, 2, 6, 4, 7, 3, 5, 9, 4, 6, 3, 1], run: 4,
    tags: ['生活', '编程', '摄影', '旅行', '读书', '设计'],
    titles: ['带上相机，走进春天', '给博客换一套新字体', '日常里的光和影', '在海边等一趟慢车', '读书笔记，关于时间', '一个人的工作室'],
    first: '新的一年，从好好写字开始', longest: '沿着海岸线，去看一场日落'
  },
  {
    title: '像素工坊', kind: '技术笔记', layout: 1, palette: 1,
    months: [9, 7, 10, 8, 17, 13, 10, 6, 12, 14, 9, 3], run: 12,
    tags: ['前端', '开源', '工具', 'CSS', '设计', '性能'],
    titles: ['给网页加一个命令面板', '我的第一次开源贡献', '更快的本地构建', '用 CSS 画出星空', '一款字体的诞生', '从首屏开始优化'],
    first: '自己动手搭一个像素编辑器', longest: '在浏览器中实现一个迷你排版引擎'
  },
  {
    title: '岛屿放映室', kind: '深度长文', layout: 2, palette: 2,
    months: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], run: 1, avgWords: 5050,
    tags: ['电影', '胶片', '影展', '配乐', '访谈', '旅行'],
    titles: ['黑白电影里的雨', '胶片冲洗的第十次尝试', '露天放映夜', '声音的风景', '和放映员聊了聊', '摄影机绕岛一周'],
    first: '新年的第一场放映', longest: '一座海岛，三代人的电影院'
  }
]

export function example(year, index = 0) {
  const posts = []
  const { title, tags, titles, months, run, first, longest, avgWords } = samples[index]
  const high = Math.max(...months)
  months.forEach((total, m) => {
    for (let i = 0; i < total; i++) {
      const n = posts.length
      const tag = (n * 7 + m) % tags.length
      const start = 1 + (m * 5 + index + 1) % 3
      const day = total === high && i < run ? start + i : start + Math.floor(i * (m === 11 ? 10 : 27) / total)
      const special = total === high && i === run
      const baseWords = avgWords
        ? Math.round(avgWords * (.82 + ((n * 37) % 36) / 100))
        : 418 + (n * 673) % 2300
      posts.push({
        date: `${year}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        hour: n % 4 === 0 ? [21, 10, 23][index] : (n * 7 + m * 3 + index) % 24,
        title: n === 0 ? first : special ? longest : titles[tag],
        words: special ? Math.max(5236, baseWords + 1200) : baseWords, href: '',
        tags: n % 3 === 0 ? [tags[0], tags[tag]] : [tags[tag]]
      })
    }
  })
  return { title, posts, sample: index }
}

// Builds a safe `?blog=` parameter.
// - Bare default-port HTTPS root domain omits protocol (`liudon.com`)
// - All other valid public URLs retain protocol, port, case-sensitive path, trailing slash, and query
// - Rejects non-HTTP(S) protocols, embedded credentials, and localhost/private hosts
export function shareableBlogParam(rawInput) {
  try {
    const trimmed = String(rawInput || '').trim()
    if (!trimmed) return ''
    const hasExplicitHttp = /^https?:\/\//i.test(trimmed)
    const looksLikeHostPort = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(trimmed)
    if (!hasExplicitHttp && !looksLikeHostPort && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return ''
    const parsed = new URL(hasExplicitHttp ? trimmed : 'https://' + trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    if (parsed.username || parsed.password) return ''
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) return ''
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname)) return ''
    if (hostname.includes(':') && /^(::1|::|0:0:0:0:0:0:0:1|fc|fd|fe[89ab]|::ffff:(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.))/.test(hostname)) return ''
    const host = parsed.host.toLowerCase()
    if (parsed.protocol === 'https:' && !parsed.port && parsed.pathname === '/' && !parsed.search) {
      return host
    }
    const pathPart = parsed.pathname === '/' && !parsed.search ? '' : parsed.pathname
    return `${parsed.protocol.toLowerCase()}//${host}${pathPart}${parsed.search}`
  } catch {
    return ''
  }
}

function postHrefKey(raw) {
  try {
    const u = new URL(raw)
    const h = /^#(?:\/|!\/?)/.test(u.hash || '') ? u.hash.replace(/\/+$/, '').toLowerCase() : ''
    return `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}${h}`
  } catch {
    return String(raw || '').trim().toLowerCase().replace(/\/+$/, '')
  }
}

function postTitleKey(date, title) {
  return `${date || ''}|${String(title || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')}`
}

// Merges a `/api/articles` batch response (either `backfill` posts or `hydrate` updates)
// directly into a `wrappedFeed` while preserving deduplication and chronological order.
export function mergeWrappedBatch(feed, batch) {
  if (!feed || !Array.isArray(feed.posts) || !batch) return feed
  if (batch.mode === 'backfill' && Array.isArray(batch.posts) && batch.posts.length) {
    const seenHref = new Set()
    const seenTitle = new Set()
    for (const p of feed.posts) {
      if (p.href) seenHref.add(postHrefKey(p.href))
      seenTitle.add(postTitleKey(p.date, p.title))
    }
    let added = 0
    for (const p of batch.posts) {
      if (!p || !p.date || !p.title) continue
      const hk = p.href ? postHrefKey(p.href) : ''
      const tk = postTitleKey(p.date, p.title)
      if ((hk && seenHref.has(hk)) || seenTitle.has(tk)) continue
      if (hk) seenHref.add(hk)
      seenTitle.add(tk)
      feed.posts.push({
        date: p.date,
        ...(Number.isInteger(p.hour) ? { hour: p.hour } : {}),
        title: p.title,
        href: p.href || '',
        words: p.words || 0,
        summary: Boolean(p.summary),
        tags: Array.isArray(p.tags) ? p.tags.slice(0, 20) : [],
      })
      added += 1
    }
    if (added > 0) {
      feed.posts.sort((a, b) =>
        a.date.localeCompare(b.date) || ((a.hour ?? -1) - (b.hour ?? -1)) || a.title.localeCompare(b.title),
      )
    }
  } else if (batch.mode === 'hydrate' && Array.isArray(batch.updates) && batch.updates.length) {
    const byHref = new Map()
    for (const p of feed.posts) {
      if (p.href) byHref.set(postHrefKey(p.href), p)
    }
    for (const upd of batch.updates) {
      if (!upd) continue
      const post = (upd.href && byHref.get(postHrefKey(upd.href))) || (upd.finalUrl && byHref.get(postHrefKey(upd.finalUrl)))
      if (!post) continue
      if ((upd.words || 0) > (post.words || 0)) {
        post.words = upd.words
      }
      if (!upd.summary && (upd.words || 0) > 0) {
        post.summary = false
      }
      if ((!post.tags || !post.tags.length) && Array.isArray(upd.tags) && upd.tags.length) {
        post.tags = upd.tags.slice(0, 20)
      }
    }
  }
  return feed
}
