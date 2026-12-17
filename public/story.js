import { bookLength, avatar, colors, drawHorizontalPoster, drawPoster, format, layoutNames, palettes, posterFacts, shortDate, wideLayoutNames } from './poster.js'
import { rankInfo } from './rank.js'
import { samples, weekdayNames } from './stats.js'

const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`
const esc = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const delay = (ms, content, tag = 'div', name = '') =>
  `<${tag} class="reveal ${name}" style="--at:${ms}ms">${content}</${tag}>`
const brand = `<span class="story-mark">${icon('feed')}</span>Blog Wrapped`
const label = str => delay(90, str.replace(' / ', ' <i aria-hidden="true"></i> '), 'small', 'label')
const corner = (ms, title, sub = '') => delay(ms, `<b>${title}</b>${sub ? `<span>${sub}</span>` : ''}`, 'div', 'corner')
const spark = '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 0Q20 20 40 20Q20 20 20 40Q20 20 0 20Q20 20 20 0" fill="currentColor"/></svg>'
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const cells = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('')

const fullWeekdays = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日']
const weekdayCorners = [
  '别人周一上班，你周一发文',
  '周二，也可以很有灵感',
  '一周过半，正好写点什么',
  '周末还没到，文章先到了',
  '下班之前，再发一篇？',
  '周末，是自己的时间',
  '给这一周写个结尾',
]
const slotCorners = {
  凌晨: '世界睡了，你的博客醒着',
  清晨: '比闹钟更早的是灵感',
  上午: '上午好，今天也更新了',
  中午: '午饭之外，还有一篇博客',
  下午: '一杯咖啡，一篇文章',
  晚上: '白天忙生活，晚上写生活',
  深夜: '又是一个舍不得睡的夜晚',
}

function lead(first, second, final, beatMs) {
  return `<h2 class="lead" style="--beat:${beatMs}ms">
    <span aria-hidden="true">${first}</span>
    <span aria-hidden="true">${second}</span>
    <span>${final}</span>
  </h2>`
}

function numberAt(introMs, value, ms = 1400) {
  const startMs = introMs + ms
  const size = Math.min(54, 95 / format(value).length)
  return delay(startMs, `<span data-value="${value}" data-start="${startMs}" style="--digits:${size}cqw">${format(value)}</span>`, 'strong', 'number')
}

function dateLabel(date) {
  return Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(8)) + ' 日'
}

function isRecapTitle(title, year) {
  const s = String(title || '').trim()
  const prev = String(year - 1)
  if (/(年度总结|年终总结|年度回顾|年终回顾|年终盘点|年度盘点|year in review)/i.test(s)) return true
  if (!s.includes(prev)) return false
  return new RegExp(
    `^(?:我的\\s*)?${prev}\\s*年?$|` +
    `(?:我的|告别|再见|挥别|回顾|总结|盘点|复盘|致|写在)[^，。！？!?]{0,6}${prev}|` +
    `${prev}\\s*年?\\s*(?:总结|回顾|盘点|复盘|年终|年度|小结|纪事|记事|年记|再见|告别|收官|流水账|recap|wrapped|review)`,
    'i',
  ).test(s)
}

function firstPostBlock(post, year, solo = false) {
  const isLong = Array.from(post.title).length > 10
  const titleText = `《${esc(post.title)}》`
  if (solo) {
    return {
      html: `<div class="article">
        <div class="first-lead">
          <span aria-hidden="true">这一年，你只写了一篇</span>
          <span>${dateLabel(post.date)}，你写下了</span>
        </div>
        ${delay(3050, titleText, 'strong', isLong ? 'long-article' : '')}
      </div>`,
      cornerText: '谢谢你，把它留了下来。',
    }
  }
  if (isRecapTitle(post.title, year)) {
    return {
      html: `<div class="article">
        <div class="first-lead">
          <span aria-hidden="true">还记得今年的第一篇吗？</span>
          <span>你的 ${year}，从回顾去年开始</span>
        </div>
        ${delay(3050, titleText, 'strong', isLong ? 'long-article' : '')}
        ${delay(3320, dateLabel(post.date), 'div', 'first-date-note')}
      </div>`,
      cornerText: '有些故事，值得回头看看',
    }
  }
  return {
    html: `<div class="article">
      <div class="first-lead">
        <span aria-hidden="true">还记得今年怎么开始的吗？</span>
        <span>${dateLabel(post.date)}，你写下了</span>
      </div>
      ${delay(3050, titleText, 'strong', isLong ? 'long-article' : '')}
    </div>`,
    cornerText: '故事，就从这里开始',
  }
}

function monthChart(months, peak, introMs, highlightAllTop = false) {
  const max = months[peak]
  const columns = months.map((count, i) => {
    const height = max <= 8
      ? count
      : count === max ? 8 : Math.min(7, Math.max(count > 0 ? 1 : 0, Math.round(8 * count / max)))
    const isTop = count === max && count > 0
    const blocks = cells(height, row => {
      if (i === peak && row === height - 1) return '<i class="peek"></i>'
      const at = introMs + 1020 + row * 120 + i * 24
      return delay(at, '', 'i')
    })
    const aria = `${i + 1} 月 · ${count} 篇`
    const cls = (highlightAllTop ? isTop : i === peak) ? ' winner' : ''
    return `<div class="month-column${cls}" role="img" aria-label="${aria}" title="${aria}">
      ${delay(200, i + 1, 'span')}${blocks}
    </div>`
  })
  return `<div class="month-strip">${columns.join('')}</div>`
}

function weekdayList(weekday, counts, introMs) {
  const names = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']
  const start = introMs + 1150, step = 165
  const lap = weekdayNames.length * step
  const stop = start + lap + weekday * step
  const rows = weekdayNames.map((day, i) => {
    const pass = start + i * step
    const state = i < weekday ? 'repeat' : i === weekday ? 'winner' : ''
    const titleMarkup = i === weekday
      ? `<b class="en">${names[i]}</b><b class="zh">${fullWeekdays[i]}</b>`
      : `<b>${names[i]}</b>`
    return `<div class="${state}" aria-label="${day}，${counts[i]} 篇" style="--count-size:${14 / format(counts[i]).length}cqw;--at:${introMs + 360 + i * 85}ms;--pass:${pass}ms;--return:${pass + lap}ms">
      ${titleMarkup}<span>${format(counts[i])}</span>
    </div>`
  })
  return { html: `<div class="week-list" style="--results:${stop + 460}ms">${rows.join('')}</div>`, stop }
}

// Each arc spans one hour. Place midnight at the top and advance clockwise.
function hourDial(clock, introMs) {
  const angle = (clock.peak + .5) * 15
  const radians = angle * Math.PI / 180
  const radius = 143 / 320 * 100
  const x = 50 + radius * Math.sin(radians)
  const y = 50 - radius * Math.cos(radians)
  const maxHour = Math.max(1, ...clock.hours)
  const segments = clock.hours.map((count, h) => {
    if (h === clock.peak) return ''
    const inSlot = h >= clock.slotFrom && h < clock.slotTo
    const intensity = count ? .26 + .65 * Math.sqrt(count / maxHour) : .12
    return `<circle class="${inSlot && count ? 'peak' : ''}" cx="160" cy="160" r="143"
      pathLength="240" stroke-dasharray="8 232" transform="rotate(${h * 15 - 88.5} 160 160)"
      style="--at:${introMs + 420 + h * 48}ms;--intensity:${intensity}"><title>${h} 时 · ${count} 篇</title></circle>`
  })
  return `<div class="hour-dial">
    <svg viewBox="0 0 320 320" role="img" aria-label="北京时间每小时发布篇数，颜色越亮篇数越多">
      ${segments.join('')}
      <g aria-hidden="true">
        <text x="160" y="53">00</text><text x="272" y="165">06</text>
        <text x="160" y="277">12</text><text x="48" y="165">18</text>
      </g>
    </svg>
    <i class="peek" title="${clock.slot} · ${clock.slotCount} 篇" style="left:${x}%;top:${y}%;rotate:${angle % 90 > 45 ? angle % 90 - 90 : angle % 90}deg"></i>
    ${delay(introMs + 1950, clock.slot, 'h3')}
  </div>`
}

function weekMap(weeks, introMs) {
  const tiles = weeks.map(({ start, end, count, intensity }, i) => {
    const range = start === end ? shortDate(start) : shortDate(start) + ' — ' + shortDate(end)
    const aria = `${range} · ${count} 篇`
    return `<i role="img" aria-label="${aria}" title="${aria}" style="--at:${introMs + 560 + i * 38}ms;--ink-level:${intensity}"></i>`
  })
  return `<div class="week-map">${tiles.join('')}</div>
    ${delay(introMs + 560, '一格一周<span>少</span><i></i><i></i><i></i><i></i>多', 'small', 'heat-key')}`
}

function postCornerByCount(count) {
  if (count === 1) return '至少，今年没有交白卷'
  if (count <= 5) return '偶尔出现，也算常在'
  if (count <= 12) return '不紧不慢，自有节奏'
  if (count <= 30) return '博客还在，你也还在'
  if (count <= 60) return '还挺勤快嘛'
  if (count <= 99) return '键盘辛苦了'
  if (count <= 199) return '百篇达成！'
  return '你是不是住在编辑器里？'
}

function postCadenceCopy(data) {
  const { count, averageGap, activeWeeks, activeMonths, peak } = data
  if (averageGap != null && averageGap <= 1.5 && activeWeeks >= 4) return '几乎每天都在更新'
  if (averageGap != null && averageGap <= 2 && activeWeeks <= 2) return '那几天，灵感集中爆发'
  if (averageGap != null && averageGap < 30 && activeWeeks >= 3) return `平均每 ${Math.max(1, Math.round(averageGap))} 天一篇`
  if (activeMonths === 1) return `在 ${peak + 1} 月，集中留下了 ${format(count)} 篇`
  return `跨越 ${activeMonths} 个月，自有节奏`
}

export function markdownReport(data) {
  const literal = value => String(value).replace(/\s+/g, ' ').replace(/[\\`*_{}\[\]<>#|~&]/g, '\\$&')
  const rank = rankInfo(data)
  const monthLine = data.monthSummary?.markdown || `- 高产月份：${data.peak + 1} 月（${data.months[data.peak]} 篇）`
  const lines = [
    `## ${literal(data.title)} · ${data.year} 博客年报`, '',
    `这一年，我发表了 **${format(data.count)}** 篇文章${data.words ? `，共写下约 **${format(data.words)}** 字` : ''}，点亮了 **${data.activeWeeks}** 周。`, '',
    `- 年度称号：${data.badge.name}${rank.label ? `（${rank.label}）` : ''}`,
    monthLine,
  ]
  if (data.showWeekday) lines.push(`- 活跃星期：${weekdayNames[data.weekday]}（${data.weekdays[data.weekday]} 篇）`)
  if (data.topicMix.length) lines.push('- 年度关键词：' + data.topicMix.map(t => literal(t.term)).join('、'))
  lines.push('- 第一篇：' + literal(data.first.title))
  return lines.join('\n')
}

function posterAlt(data, layout) {
  const { rank, total, comparison, marks } = posterFacts(data, layout)
  const topicList = (data.topics?.length ? data.topics : data.topicMix).slice(0, 5)
  return [data.title, data.year + ' 年度报告', rank, data.count + ' 篇', total.join(' '), comparison, '年度称号 ' + data.badge.name,
    ...marks.map(mark => mark.join(' ').trim()), '写作足迹，每格一周', topicList.length && '年度关键词',
    ...topicList.map(t => `${t.term} ${t.count} 篇`)].filter(Boolean).join('，')
}

export function shareCopyText(_data, shareUrl = '') {
  return String(shareUrl || '').trim()
}

function sharePage(data, { fromShareLink = false, blogSlug = '' } = {}) {
  const alt = posterAlt(data, samples[data.sample]?.layout ?? 0)
  const rank = rankInfo(data)
  const isSample = data.sample != null
  const showMakeMine = isSample || fromShareLink
  const canShare = !isSample && Boolean(blogSlug)
  const canShowcase = !isSample && !fromShareLink && !data.incomplete && data.count >= 6 && Boolean(data.showcaseToken)
  const primaryActions = isSample
    ? `<a class="save" download="blog-wrapped-${data.year}.png">${icon('download')}保存图片</a>
       <button type="button" class="open-share make-mine return">生成我的年报 ${icon('arrow')}</button>`
    : canShare
      ? `<a class="save" download="blog-wrapped-${data.year}.png">${icon('download')}保存图片</a>
         <button type="button" class="open-share share-link"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg><span>复制链接</span></button>`
      : `<a class="save" download="blog-wrapped-${data.year}.png">${icon('download')}保存图片</a>`
  const showcaseBtn = canShowcase
    ? `<button type="button" class="showcase-btn${data.showcased ? ' is-active' : ''}" aria-pressed="${data.showcased ? 'true' : 'false'}"><span>${data.showcased ? '✓ 已展示到首页' : '✦ 展示到首页'}</span></button>`
    : ''
  const challengeBtn = canShare
    ? `<button type="button" class="vs-challenge-btn">博客对战</button>`
    : ''
  const footerLinks = isSample
    ? `<button type="button" class="replay">${icon('repeat')}重播</button>`
    : `<button type="button" class="replay">${icon('repeat')}重播</button>${challengeBtn}${showcaseBtn}<button type="button" class="return">${showMakeMine ? '生成我的年报' : '返回首页'} ${icon('arrow')}</button>`
  return `
    <div class="badge-climax" role="button" tabindex="0" aria-label="年度称号揭晓，轻触查看分享卡片">
      <div class="climax-sparks" aria-hidden="true">${cells(4, () => `<i>${spark}</i>`)}</div>
      <small class="climax-kicker">你的年度称号</small>
      <h2 class="climax-title">${esc(data.badge.name)}</h2>
      ${rank.label ? `<div class="climax-rank">${esc(rank.label)}</div>` : ''}
      <p class="climax-reason">${esc(data.badge.reason)}</p>
      <small class="climax-skip">轻触进入分享卡片</small>
    </div>
    <div class="poster-stage">
      <div class="preview-slot">
        <div class="preview">
          <button type="button" class="neighbor" aria-label="上一款版式"><canvas aria-hidden="true"></canvas></button>
          <img alt="${esc(alt)}" draggable="false" tabindex="0" role="button" aria-label="点击放大查看海报">
          <button type="button" class="neighbor" aria-label="下一款版式"><canvas aria-hidden="true"></canvas></button>
        </div>
        <span class="zoom-hint" aria-hidden="true" hidden>点击查看大图</span>
      </div>
      <div class="poster-controls">
        <div class="mode-bar">
          <div class="orient-toggle" role="group" aria-label="卡片方向">
            <button type="button" data-mode="portrait" aria-pressed="true">竖版</button>
            <button type="button" data-mode="wide" aria-pressed="false">横版</button>
          </div>
          <div class="layouts" role="group" aria-label="卡片版式"></div>
        </div>
        <div class="swatches" role="group" aria-label="卡片配色">
          ${palettes.map((color, i) => `<button type="button" style="--color:${color}" aria-label="${['经典黑', '青柠', '樱粉', '钴蓝', '米白'][i]}配色"></button>`).join('')}
        </div>
        <div class="save-row">${primaryActions}</div>
        <div class="end-links">${footerLinks}</div>
      </div>
      <p class="feedback" role="status"></p>
    </div>`
}

export function pagesFor(data, options = {}) {
  const { year, title, count, first, words, partial, months, peak, weeks, activeWeeks, activeMonths,
    weekdays, weekday, showWeekday, clock, topicMix, monthSummary } = data
  const pages = []
  const add = (name, color, body, duration = 7400) => pages.push({ name, color, body, duration })
  const chapter = (name, color, beatMs, holdMs, render) => {
    const introMs = 2 * beatMs + 300
    const body = render({
      introMs,
      lead: (a, b, c) => lead(a, b, c, beatMs),
      reveal: (ms, content, tag = 'div', cls = '') => delay(introMs + ms, content, tag, cls),
      number: (val, ms = 1400) => numberAt(introMs, val, ms),
      cornerAt: (ms, main, sub = '') => corner(introMs + ms, main, sub),
    })
    pages.push({ name, color, body, intro: introMs, duration: introMs + holdMs })
  }
  const yearRow = (str, ms) => delay(ms, `<svg viewBox="0 0 300 150"><text x="-4" y="147" textLength="302" lengthAdjust="spacingAndGlyphs">${str}</text></svg>`, 'div', 'year-row')

  // 01 · 年份封面
  add('cover', colors.lime, `
    <div class="cover-year" aria-label="${year}">${yearRow(String(year).slice(0, 2), 40)}${yearRow(String(year).slice(2), 240)}</div>
    ${delay(610, '<svg viewBox="0 0 200 108" aria-hidden="true"><path d="M5 36C66 16 95 61 66 76C31 94 45 8 111 30Q144 42 170 83M146 75L174 87L178 57"/></svg>', 'div', 'cover-arrow')}
    ${delay(820, spark + spark, 'div', 'cover-glints')}
    ${delay(1160, `<h2>字里行间，你的这一年</h2><small>${icon('arrow')}</small>`, 'div', 'cover-foot')}`, 4200)

  // 02 · 博客介绍与第一篇文章（1 篇走专属温情叙事；年度总结首篇触发回忆彩蛋）
  const soloPost = count === 1
  const firstBlock = firstPostBlock(first, year, soloPost)
  add('hello', colors.green, `
    ${delay(120, `<div class="portrait-wrap"><canvas class="portrait" aria-hidden="true"></canvas>${icon('rays')}</div><div class="hello-id"><small>HELLO · ${year}</small><b>${esc(title)}</b></div>`, 'div', 'hello-head')}
    <div class="greeting">
      ${firstBlock.html}
    </div>
    ${corner(3450, firstBlock.cornerText)}`, 5800)

  // 1 篇博客专属短故事：封面 → 这唯一一篇 → 字数（若有）→ 称号揭晓与海报
  if (soloPost) {
    if (words) {
      const comparison = bookLength(data)
      const wordCornerText = partial
        ? '按可见内容估算'
        : comparison.replace(/^约/, '差不多是')
      chapter('words', colors.black, 1180, 3800, ({ lead: L, reveal, number, cornerAt }) => `
        ${label('WORDS / 这一篇的字数')}
        ${L('虽然只写了一篇', '从第一个字到最后句号', '你认真留下了约')}
        <div class="answer">${number(words, 760)}
          ${reveal(1650, '字', 'h3')}
        </div>
        <div class="word-sparks" aria-hidden="true">${cells(5, i => reveal(480 + 360 * i, spark, 'i'))}</div>
        ${cornerAt(2050, wordCornerText)}`)
    }
    add('summary', colors.black, sharePage(data, options), Infinity)
    return pages.map((page, i) => ({ ...page, nextColor: pages[i + 1]?.color }))
  }

  // 03 · 年度发文数量
  const postWatermark = Array.from({ length: 6 }, (_, i) =>
    `<span>${i % 2 ? 'PUBLISH · ARCHIVE · WRITE · BLOG' : 'WRITE · BLOG · PUBLISH · ARCHIVE'}</span>`
  ).join('')
  chapter('posts', colors.pink, 1220, 4000, ({ lead: L, reveal, number, cornerAt }) => `
    <div class="post-watermark" aria-hidden="true">${postWatermark}</div>
    <div class="post-count">
      ${label('POSTS / 年度发文')}
      ${L('还记得年初的更新计划吗？', '不管当时怎么说', data.incomplete ? '这一年，我们找到了' : '这一年，你写了')}
      ${number(count, 780)}
      ${reveal(1560, '篇', 'h3')}
      ${reveal(1960, postCadenceCopy(data), 'p')}
    </div>
    ${cornerAt(2320, postCornerByCount(count))}`)

  const richBlog = count >= 6

  // 04 · 高产月份（6 篇以上且跨月时展示；统一复用 stats.js 的 monthSummary）
  const tiedMonths = monthSummary?.tiedMonths || [peak + 1]
  const monthMode = monthSummary?.mode || 'single'
  const monthShare = Math.round(100 * months[peak] / count)
  const firstHalfCount = months.slice(0, 6).reduce((a, b) => a + b, 0)
  if (richBlog && activeMonths > 1) {
    const allSteady = monthMode === 'steady'
    const runnerUpMonth = monthSummary?.runnerUpMonth || null
    const wonByWords = Boolean(monthSummary?.wonByWords)
    chapter('months', colors.orange, 1020, 4100, ({ introMs, lead: L, reveal }) => {
      const leadHtml = allSteady
        ? L('没有突然爆发', '也没有突然消失', '这一年，稳稳更新了')
        : L('有那么一个月', '你的博客突然忙了起来', '你写得最多的是')
      const beatFirstHalf = peak >= 6 && firstHalfCount > 0 && months[peak] > firstHalfCount
      const singleSub = runnerUpMonth
        ? `一口气写了 ${format(months[peak])} 篇<br>与 ${runnerUpMonth} 月并列最多${wonByWords ? '，字数更胜一筹' : ''}`
        : beatFirstHalf
          ? `一口气写了 ${format(months[peak])} 篇<br>比上半年还多`
          : monthShare < 100
            ? `一口气写了 ${format(months[peak])} 篇<br>占全年 ${monthShare}%`
            : `一口气写了 ${format(months[peak])} 篇`
      const answerHtml = allSteady
        ? `${reveal(360, `<b>${activeMonths}</b>个月${icon('rays')}`, 'h3', 'month steady')}
           ${reveal(780, tiedMonths.length === activeMonths
             ? `每个活跃月，都写了 ${format(months[peak])} 篇`
             : `有 ${tiedMonths.length} 个月并列最高<br>各 ${format(months[peak])} 篇`, 'p')}`
        : `${reveal(360, `<b>${peak + 1}</b>月${icon('rays')}`, 'h3', 'month')}
           ${reveal(780, singleSub, 'p')}`
      return `
        ${label(allSteady ? 'RHYTHM / 更新节奏' : 'BEST MONTH / 高产月份')}
        ${leadHtml}
        <div class="answer">${answerHtml}</div>
        ${monthChart(months, peak, introMs, allSteady)}`
    })
  }

  // 05 · 活跃星期（6 篇以上展示，锁定项切中文）
  if (richBlog && showWeekday) {
    const weekdayIntro = 2 * 880 + 300
    const week = weekdayList(weekday, weekdays, weekdayIntro)
    chapter('weekdays', colors.violet, 880, week.stop - weekdayIntro + 1950, ({ lead: L }) => `
      ${label('BEST DAY / 活跃星期')}
      ${L('一周有七天', '你却格外偏爱其中一天', '猜猜是哪天？')}
      ${week.html}
      ${corner(week.stop + 460, weekdayCorners[weekday])}`)
  }

  // 06 · 发布时段（6 篇以上且时钟样本可靠时展示）
  if (richBlog && clock) {
    chapter('hours', colors.blue, 1020, 4100, ({ introMs, lead: L, cornerAt }) => `
      ${label('PEAK HOUR / 发布时段')}
      ${L('有人早起，有人晚睡', '你呢？', '你最常更新博客的时段是')}
      ${hourDial(clock, introMs)}
      ${cornerAt(2450, slotCorners[clock.slot] || `${clock.slotRange} · 北京时间`)}`)
  }

  // 07 · 年度关键词（区分单关键词大字、全单次、正常榜单）
  if (topicMix.length) {
    const shownTopics = data.topics.slice(0, 4)
    const isSolo = shownTopics.length === 1
    const allOnce = shownTopics.every(t => t.count === 1)
    const top = shownTopics[0]
    const topChars = Array.from(top.term).length
    const topicCorner = isSolo
      ? `总绕不开「${esc(top.term)}」`
      : allOnce
        ? '每一篇，都是新的方向'
        : topChars <= 5
          ? `又是「${esc(top.term)}」！`
          : '写满关切与热爱'

    chapter('topics', colors.paper, 880, 3900, ({ lead: L, reveal, cornerAt }) => {
      const leadHtml = isSolo
        ? L('翻了翻你的博客', '有一个词总能见到', '今年最常出现的词')
        : allOnce
          ? L('翻了翻你的博客', '每篇都在聊不同的事', '今年写到了这些词')
          : L('翻了翻你的博客', '有些话题，写了又写', '你最常写的是')

      let currentRank = 1
      const bodyHtml = isSolo
        ? `<div class="topic-solo">
            ${reveal(680, `<div class="solo-card"><span>#01</span><strong class="${topChars > 8 ? 'long-term' : ''}">${esc(top.term)}</strong></div>`)}
            ${reveal(1260, `你写了 ${format(top.count)} 篇与它有关的文章`, 'p')}
          </div>`
        : `<div class="ranking">${shownTopics.map((topic, i) => {
            if (i > 0 && topic.count < shownTopics[i - 1].count) currentRank = i + 1
            const len = Array.from(topic.term).length
            return reveal(680 + i * 380, `<span>0${currentRank}</span><strong class="${len > 8 ? 'long-term' : ''}">${esc(topic.term)}</strong><b>${format(topic.count)} 篇</b>`, 'div')
          }).join('')}</div>`

      return `
        ${label('KEYWORDS / 年度关键词')}
        ${leadHtml}
        ${bodyHtml}
        ${cornerAt(2400, topicCorner)}`
    })
  }

  // 08 · 年度字数（名著对照保持在左下角）
  if (words) {
    const visibleOnly = partial || data.incomplete
    const comparison = bookLength(data)
    const wordCornerText = visibleOnly
      ? '按可见内容估算'
      : comparison.replace(/^约/, '差不多是')
    chapter('words', colors.black, 1260, 3900, ({ lead: L, reveal, number, cornerAt }) => `
      ${label(visibleOnly ? 'WORDS / 可见字数' : 'WORDS / 年度字数')}
      ${L('如果把你的文章印成一本书', '你猜，会有多少字？', data.incomplete ? '这一年，已收录约' : '这一年，你写下了')}
      <div class="answer">${number(words, 820)}
        ${reveal(1720, '字', 'h3')}
      </div>
      <div class="word-sparks" aria-hidden="true">${cells(5, i => reveal(500 + 360 * i, spark, 'i'))}</div>
      ${cornerAt(2150, wordCornerText)}`)
  }

  // 09 · 写作足迹（情绪收束 + 博龄彩蛋；全报告唯独在最后一句保留句号）
  const blogAge = data.earliestYear && year - data.earliestYear >= 3 ? year - data.earliestYear : 0
  chapter('days', colors.green, 1140, 4900, ({ introMs, lead: L, reveal, number, cornerAt }) => `
    ${label('WEEK BY WEEK / 写作足迹')}
    ${L('写一篇博客不难', '难的是，写完还有下一篇', '这一年，你点亮了')}
    <div class="calendars">${weekMap(weeks, introMs)}</div>
    <div class="day-count">${number(activeWeeks, 2380)}${reveal(3160, '周', 'h3')}</div>
    ${blogAge
      ? cornerAt(3560, `从 ${data.earliestYear} 到 ${year}，已经 ${blogAge} 年了`, '谢谢你，还在写。')
      : cornerAt(3560, '谢谢你，还在写。')}`)

  // 10 · 年度称号高潮揭晓 + 分享海报
  add('summary', colors.black, sharePage(data, options), Infinity)
  return pages.map((page, i) => ({ ...page, nextColor: pages[i + 1]?.color }))
}

// Local background soundtrack (`./paper-trails.mp3`), loops gently when enabled.
function soundtrack() {
  let audio
  function start() {
    if (!audio) {
      audio = new Audio('./paper-trails.mp3')
      audio.loop = true
      audio.volume = 0.55
    }
    audio.play().catch(() => {})
  }
  function pause() {
    audio?.pause()
  }
  function stop() {
    if (!audio) return
    audio.pause()
    audio.currentTime = 0
  }
  return { start, pause, stop }
}

// Expand the visible teaser in place. Navigation stays above the transition.
function expand(tile, parent, color) {
  if (!tile || reducedMotion()) return
  const side = tile.offsetWidth
  if (!side) return
  const rect = tile.getBoundingClientRect()
  const stage = parent.getBoundingClientRect()
  const fill = document.createElement('i')
  fill.className = 'wash'
  Object.assign(fill.style, {
    background: color, width: side + 'px', height: side + 'px',
    left: rect.left - stage.left + (rect.width - side) / 2 + 'px',
    top: rect.top - stage.top + (rect.height - side) / 2 + 'px'
  })
  parent.append(fill)
  const rotation = getComputedStyle(tile).rotate
  const animation = fill.animate([
    { transform: 'rotate(' + (rotation === 'none' ? '0deg' : rotation) + ') scale(1)' },
    { transform: 'rotate(0deg) scale(' + (3 * parent.clientHeight / side) + ')' }
  ], { duration: 410, easing: 'cubic-bezier(.62,.02,.42,1)', fill: 'forwards' })
  return animation.finished.catch(() => {})
}

const LANDING_THEME_COLOR = '#f8f6f0'
let activeChromeColor = null

function applyStageChrome(color) {
  activeChromeColor = color || null
  if (typeof document === 'undefined') return
  const storyEl = document.getElementById('story')
  let meta = document.querySelector('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head?.append(meta)
  }
  if (!activeChromeColor) {
    storyEl?.style.removeProperty('--stage-bg')
    document.documentElement.style.backgroundColor = ''
    document.body.style.backgroundColor = ''
    if (meta.getAttribute('content') !== LANDING_THEME_COLOR) {
      meta.setAttribute('content', LANDING_THEME_COLOR)
    }
    return
  }
  storyEl?.style.setProperty('--stage-bg', activeChromeColor)
  const mobile = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 680px)')?.matches
  const chromeColor = mobile ? activeChromeColor : '#101012'
  document.documentElement.style.backgroundColor = chromeColor
  document.body.style.backgroundColor = chromeColor
  if (meta.getAttribute('content') !== chromeColor) {
    meta.setAttribute('content', chromeColor)
  }
}

// The percentage is an animation of generation progress, not bytes downloaded.
export function prologue(year, cancel, signal, demo = false) {
  const el = document.getElementById('loading')
  el.hidden = false
  if (document.getElementById('story')?.hidden !== false) applyStageChrome(colors.black)
  el.innerHTML = `<div class="player loader" tabindex="-1">
    <div class="player-nav"><strong>${brand}</strong><button class="leave" aria-label="取消生成">${icon('close')}</button></div>
    <div class="load-title"><small>${year} / BLOG WRAPPED</small><b>0%</b></div>
    <div class="load-grid">${cells(7 * 6 - 1, () => '<i></i>')}</div>
    <div class="load-copy" role="status"></div>
    <small class="corner">接下来，翻开你的 ${year} 年</small><div class="peek" hidden></div>
  </div>`
  const player = el.querySelector('.player')
  const button = el.querySelector('button')
  const tiles = el.querySelectorAll('.load-grid i')
  const peek = player.querySelector('.peek')
  const counter = el.querySelector('.load-title b')
  const message = el.querySelector('.load-copy')
  button.onclick = cancel
  player.focus({ preventScroll: true })
  const escape = e => { if (e.key === 'Escape') cancel() }
  document.addEventListener('keydown', escape)
  const start = performance.now()
  let readyAt, resolve, id, holdTimer, disposed = false
  let serverPercent = 0, serverMessage = ''
  const done = new Promise(r => { resolve = r })
  const reduce = reducedMotion()
  function update(now) {
    if (disposed) return
    const elapsed = Math.max(0, now - start)
    const estimated = 76 * (1 - Math.exp(-elapsed / 590)) + Math.min(elapsed / 480, 15)
    const paced = Math.max(estimated, Math.min(95, serverPercent))
    const final = readyAt == null ? 0 : (now - readyAt) / 470 * 100
    const percent = reduce ? (readyAt == null ? 0 : 100) : Math.min(100, Math.floor(Math.max(paced, final)))
    counter.textContent = percent + '%'
    const lit = Math.floor(percent * tiles.length / 100)
    tiles.forEach((tile, i) => tile.classList.toggle('lit', i < lit))
    const next = readyAt != null && percent >= 45 ? '正在整理这一年的点滴…' : serverMessage || (demo ? '正在翻开示例博客…' : '正在前往你的博客…')
    if (next !== message.textContent) message.textContent = next
    if (percent < 100) id = requestAnimationFrame(update)
    else {
      message.textContent = '准备好了'
      peek.hidden = false
      holdTimer = setTimeout(() => {
        Promise.resolve(expand(peek, player, colors.lime)).then(resolve)
      }, 1100)
    }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    document.removeEventListener('keydown', escape)
    cancelAnimationFrame(id)
    clearTimeout(holdTimer)
    el.hidden = true
    el.replaceChildren()
    if (document.getElementById('story')?.hidden !== false) applyStageChrome(null)
    resolve()
  }
  signal?.addEventListener('abort', dispose, { once: true })
  update(start)
  return {
    dispose,
    setProgress(pct, text) {
      if (Number.isFinite(pct)) serverPercent = Math.max(serverPercent, pct)
      if (text) serverMessage = text
    },
    finish() {
      readyAt = Math.max(performance.now() - 120, start + (demo ? 870 : 590))
      return done
    }
  }
}

// A single shower on entry. Keep the particles outside the exported image.
function celebrate(slide) {
  if (reducedMotion()) return
  const layer = document.createElement('div')
  layer.className = 'confetti'
  layer.setAttribute('aria-hidden', 'true')
  slide.append(layer)
  const tones = [colors.lime, colors.pink, colors.violet, colors.green, colors.orange, colors.paper, colors.blue]
  const animations = []
  for (let i = 0; i < 48; i++) {
    const piece = document.createElement('i')
    const size = 1.6 + Math.random() * 1.8
    const drift = (Math.random() - .5) * 28
    const phase = Math.random() * Math.PI * 2
    const spin = (Math.random() > .5 ? 1 : -1) * (250 + Math.random() * 540)
    piece.style.cssText = `left:${Math.random() * 100}%;width:${size}cqw;color:${tones[i % tones.length]}`
    if (i % 9 === 0) piece.innerHTML = spark
    layer.append(piece)
    const frames = Array.from({ length: 21 }, (_, j) => {
      const t = j / 20
      const x = drift * t + 4 * Math.sin(phase + 10 * t)
      const y = -6 + 112 * t * (.7 + .3 * t)
      const flip = .12 + .88 * Math.abs(Math.cos(phase + 10 * t))
      return {
        transform: `translate(${x}cqw,${y}cqh) rotate(${spin * t}deg) scaleX(${flip})`,
        opacity: Math.min(.95, (1 - t) * 4)
      }
    })
    animations.push(piece.animate(frames, {
      delay: 520 + Math.random() * 750, duration: 1450 + Math.random() * 1200
    }).finished)
  }
  Promise.allSettled(animations).then(() => layer.remove())
}

function setupPoster(slide, data, replay, exit, {
  skipClimax = false,
  shareUrl = '',
  blogSlug = '',
  fromShareLink = false,
  onShowcaseChange = null,
  onChallenge = null,
  state,
  storyRoot,
  setOverlayInert,
} = {}) {
  const sample = samples[data.sample]
  const posterState = state || {
    mode: 'portrait',
    portraitLayout: sample?.layout ?? 0,
    wideLayout: 0,
    palette: sample?.palette ?? 0,
    zoomHintShown: false,
  }
  const showMakeMine = data.sample != null || fromShareLink
  const canvas = document.createElement('canvas')
  const wideCanvas = document.createElement('canvas')
  const preview = slide.querySelector('.preview')
  const image = slide.querySelector('.preview img')
  const zoomHint = slide.querySelector('.zoom-hint')
  const save = slide.querySelector('.save')
  const shareLinkBtn = slide.querySelector('.share-link')
  const status = slide.querySelector('.feedback')
  const climax = slide.querySelector('.badge-climax')
  const posterStage = slide.querySelector('.poster-stage')
  const layoutsWrap = slide.querySelector('.layouts')
  const orientBtns = [...slide.querySelectorAll('.orient-toggle button')]
  const posterCache = new Map()
  const wideCache = new Map()
  let feedbackTimer, copyTimer, zoomHintTimer, climaxTimer, climaxDismissed = false
  let climaxRemaining = 3600, climaxStartedAt = 0
  let lightboxOpen = false
  let overlayReturnFocus = null
  let lastSwipeAt = 0

  // Mount viewport-level Lightbox directly inside #story so portrait/landscape mobile & desktop
  // both get full viewport width and underlying player controls can be cleanly locked with `inert`.
  const overlayHost = storyRoot || slide
  const lightboxEl = document.createElement('div')
  lightboxEl.className = 'lightbox-backdrop'
  lightboxEl.hidden = true
  lightboxEl.innerHTML = `
    <div class="lightbox-dialog" role="dialog" aria-modal="true" aria-label="海报放大预览" tabindex="-1">
      <button type="button" class="lightbox-close" aria-label="关闭大图预览">${icon('close')}</button>
      <button type="button" class="lightbox-nav prev" aria-label="上一款版式">${icon('arrow')}</button>
      <div class="lightbox-media"><img draggable="false" alt=""></div>
      <button type="button" class="lightbox-nav next" aria-label="下一款版式">${icon('arrow')}</button>
      <div class="lightbox-bar">
        <span class="lightbox-caption"></span>
        <span class="lightbox-tip tip-touch">长按图片可保存</span>
        <span class="lightbox-tip tip-desktop">右键保存图片</span>
      </div>
    </div>`
  overlayHost.append(lightboxEl)
  const lightboxDialog = lightboxEl.querySelector('.lightbox-dialog')
  const lightboxImg = lightboxEl.querySelector('.lightbox-media img')
  const lightboxCaption = lightboxEl.querySelector('.lightbox-caption')
  const lightboxClose = lightboxEl.querySelector('.lightbox-close')
  const lightboxPrev = lightboxEl.querySelector('.lightbox-nav.prev')
  const lightboxNext = lightboxEl.querySelector('.lightbox-nav.next')

  function feedback(text) {
    clearTimeout(feedbackTimer)
    status.textContent = text
    if (text) feedbackTimer = setTimeout(() => { status.textContent = '' }, 3200)
  }
  function flashShareCopied() {
    if (!shareLinkBtn) return
    clearTimeout(copyTimer)
    const label = shareLinkBtn.querySelector('span')
    if (label) label.textContent = '✓ 已复制'
    shareLinkBtn.classList.add('is-copied')
    copyTimer = setTimeout(() => {
      if (label) label.textContent = '复制链接'
      shareLinkBtn.classList.remove('is-copied')
    }, 1500)
  }
  function hideZoomHint() {
    clearTimeout(zoomHintTimer)
    if (!zoomHint) return
    zoomHint.classList.remove('visible')
    zoomHint.hidden = true
  }
  function showZoomHintOnce() {
    if (!zoomHint || posterState.zoomHintShown) return
    posterState.zoomHintShown = true
    zoomHint.hidden = false
    requestAnimationFrame(() => zoomHint.classList.add('visible'))
    zoomHintTimer = setTimeout(() => {
      zoomHint.classList.remove('visible')
      zoomHintTimer = setTimeout(() => { zoomHint.hidden = true }, 320)
    }, 2600)
  }

  const swatches = [...slide.querySelectorAll('.swatches button')]
  const neighbors = [...slide.querySelectorAll('.neighbor')]
  const activeNames = () => (posterState.mode === 'wide' ? wideLayoutNames : layoutNames)
  const activeLayout = () => (posterState.mode === 'wide' ? posterState.wideLayout : posterState.portraitLayout)
  const setActiveLayout = val => {
    if (posterState.mode === 'wide') posterState.wideLayout = val
    else posterState.portraitLayout = val
  }
  const wrap = i => {
    const n = activeNames().length
    return (i + n) % n
  }
  function turn(direction) {
    setActiveLayout(wrap(activeLayout() + direction))
    paint({ direction })
  }
  neighbors.forEach((btn, i) => btn.onclick = () => turn(i ? 1 : -1))
  function cancelAnimations(els) {
    for (const el of els) el?.getAnimations?.().forEach(a => a.cancel())
  }
  function slideCards(direction) {
    const outgoing = neighbors[direction > 0 ? 0 : 1]
    const incoming = neighbors[direction > 0 ? 1 : 0]
    cancelAnimations([image, outgoing, incoming])
    const timing = { duration: 280, easing: 'cubic-bezier(.2,.76,.24,1)' }
    const distance = direction > 0 ? 'calc(100% + 3cqw)' : 'calc(-100% - 3cqw)'
    image.animate([
      { translate: distance, scale: .94, opacity: .35, transformOrigin: direction > 0 ? 'left' : 'right' },
      { translate: '0px', scale: 1, opacity: 1 }
    ], timing)
    outgoing.animate([{ translate: distance, scale: 1, opacity: 1 }, { translate: '0px' }], timing)
    incoming.animate([{ opacity: 0 }, { opacity: .3 }], { ...timing, delay: 70, fill: 'backwards' })
  }
  function fadeModeSwap() {
    cancelAnimations([image])
    image.animate([
      { opacity: .4, scale: .96 },
      { opacity: 1, scale: 1 }
    ], { duration: 220, easing: 'cubic-bezier(.2,.76,.24,1)' })
  }
  function getWideDataUrl(layoutIdx, forceRedraw = false) {
    const key = `${posterState.palette}-${layoutIdx}`
    let url = !forceRedraw && wideCache.get(key)
    if (!url) {
      drawHorizontalPoster(wideCanvas, data, posterState.palette, layoutIdx, 2)
      url = wideCanvas.toDataURL('image/png')
      wideCache.set(key, url)
    }
    return url
  }
  function syncLightbox(direction = 0) {
    const names = activeNames()
    const idx = activeLayout()
    lightboxImg.src = image.src
    lightboxImg.alt = image.alt
    lightboxImg.classList.toggle('is-wide', posterState.mode === 'wide')
    lightboxCaption.textContent = `${names[idx]} · ${idx + 1} / ${names.length}`
    if (direction && !reducedMotion()) {
      cancelAnimations([lightboxImg])
      lightboxImg.animate([
        { opacity: .35, translate: `${direction > 0 ? 28 : -28}px 0px`, scale: .98 },
        { opacity: 1, translate: '0px 0px', scale: 1 }
      ], { duration: 220, easing: 'cubic-bezier(.2,.76,.24,1)' })
    }
  }
  function renderLayoutButtons() {
    const names = activeNames()
    const current = activeLayout()
    layoutsWrap.innerHTML = names.map((name, i) => `<button type="button" aria-pressed="${i === current}">${name}</button>`).join('')
    layoutsWrap.querySelectorAll('button').forEach((btn, i) => {
      btn.onclick = () => {
        if (i === activeLayout()) return
        const direction = i === wrap(activeLayout() + 1) ? 1 : i === wrap(activeLayout() - 1) ? -1 : 0
        setActiveLayout(i)
        paint({ direction })
      }
    })
  }
  function paint({ direction = 0, modeSwap = false, forceRedraw = false } = {}) {
    const isWide = posterState.mode === 'wide'
    preview.classList.toggle('is-wide', isWide)
    orientBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.mode === posterState.mode)))
    renderLayoutButtons()
    let url
    if (isWide) {
      url = getWideDataUrl(posterState.wideLayout, forceRedraw)
      neighbors.forEach((btn, i) => {
        drawHorizontalPoster(btn.firstElementChild, data, posterState.palette, wrap(posterState.wideLayout + (i ? 1 : -1)), 1)
      })
      image.alt = `${data.title} ${data.year} 横版年报卡片`
      save.download = `blog-wrapped-${data.year}-wide.png`
    } else {
      const key = `${posterState.portraitLayout}-${posterState.palette}`
      url = !forceRedraw && posterCache.get(key)
      if (!url) {
        drawPoster(canvas, data, posterState.portraitLayout, posterState.palette)
        url = canvas.toDataURL('image/png')
        posterCache.set(key, url)
      }
      neighbors.forEach((btn, i) => {
        drawPoster(btn.firstElementChild, data, wrap(posterState.portraitLayout + (i ? 1 : -1)), posterState.palette, 1)
      })
      image.alt = posterAlt(data, posterState.portraitLayout)
      save.download = `blog-wrapped-${data.year}.png`
    }
    image.src = save.href = url
    if (!reducedMotion()) {
      if (direction) slideCards(direction)
      else if (modeSwap) fadeModeSwap()
    }
    swatches.forEach((btn, i) => btn.setAttribute('aria-pressed', String(i === posterState.palette)))
    if (lightboxOpen) syncLightbox(direction)
    feedback('')
  }
  orientBtns.forEach(btn => btn.onclick = () => {
    if (btn.dataset.mode === posterState.mode) return
    posterState.mode = btn.dataset.mode
    paint({ modeSwap: true })
  })
  swatches.forEach((btn, i) => btn.onclick = () => {
    if (posterState.palette === i) return
    posterState.palette = i
    paint()
  })
  save.onclick = () => {
    const isDesktop = matchMedia('(hover: hover) and (pointer: fine)').matches
    feedback(isDesktop ? '也可以右键保存上方图片' : '也可以长按上方图片保存')
  }

  function trapTab(event) {
    if (!lightboxOpen) return
    const focusables = [...lightboxDialog.querySelectorAll('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
      .filter(el => !el.hidden && el.offsetParent !== null)
    if (!focusables.length) {
      event.preventDefault()
      lightboxDialog.focus({ preventScroll: true })
      return
    }
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (event.shiftKey) {
      if (document.activeElement === first || document.activeElement === lightboxDialog) {
        event.preventDefault()
        last.focus({ preventScroll: true })
      }
    } else if (document.activeElement === last) {
      event.preventDefault()
      first.focus({ preventScroll: true })
    }
  }
  function lockUnderlying(locked) {
    if (setOverlayInert) setOverlayInert(locked)
    else if (posterStage) posterStage.inert = locked
  }
  function openLightbox() {
    hideZoomHint()
    syncLightbox()
    lightboxOpen = true
    overlayReturnFocus = image
    lightboxEl.hidden = false
    lockUnderlying(true)
    lightboxDialog.focus({ preventScroll: true })
  }
  function closeOverlay() {
    if (!lightboxOpen) return false
    lightboxOpen = false
    lightboxEl.hidden = true
    lockUnderlying(false)
    overlayReturnFocus?.focus?.({ preventScroll: true })
    overlayReturnFocus = null
    return true
  }

  image.onclick = () => {
    if (performance.now() - lastSwipeAt < 260) return
    openLightbox()
  }
  image.onkeydown = e => {
    if (e.key === 'Enter' || e.code === 'Space') {
      e.preventDefault()
      openLightbox()
    }
  }
  lightboxClose.onclick = closeOverlay
  lightboxPrev.onclick = () => turn(-1)
  lightboxNext.onclick = () => turn(1)
  lightboxEl.onclick = e => {
    if (e.target === lightboxEl || e.target === lightboxDialog || e.target.classList.contains('lightbox-media')) {
      closeOverlay()
    }
  }
  let lbTouchX = 0, lbTouchY = 0
  lightboxEl.ontouchstart = e => {
    lbTouchX = e.touches[0].clientX
    lbTouchY = e.touches[0].clientY
  }
  lightboxEl.ontouchend = e => {
    const dx = e.changedTouches[0].clientX - lbTouchX
    const dy = e.changedTouches[0].clientY - lbTouchY
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      turn(dx < 0 ? 1 : -1)
    }
  }

  if (shareLinkBtn) {
    shareLinkBtn.onclick = async () => {
      const target = shareCopyText(data, shareUrl || location.href)
      try {
        await navigator.clipboard.writeText(target)
        flashShareCopied()
      } catch {
        window.prompt('复制下方的年报链接', target)
      }
    }
  }
  const vsChallengeBtn = slide.querySelector('.vs-challenge-btn')
  if (vsChallengeBtn && onChallenge) {
    vsChallengeBtn.onclick = () => onChallenge(blogSlug)
  }
  const showcaseBtn = slide.querySelector('.showcase-btn')
  if (showcaseBtn && data.showcaseToken) {
    let busyShowcase = false
    showcaseBtn.onclick = async () => {
      if (busyShowcase) return
      busyShowcase = true
      const currentlyActive = showcaseBtn.classList.contains('is-active')
      const nextAction = currentlyActive ? 'remove' : 'add'
      const span = showcaseBtn.querySelector('span')
      showcaseBtn.disabled = true
      try {
        const res = await fetch('/api/showcase', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            blog: data.showcaseToken.blog,
            year: data.showcaseToken.year,
            exp: data.showcaseToken.exp,
            sig: data.showcaseToken.sig,
            action: nextAction,
          }),
        })
        const payload = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(payload.error || '操作失败，请稍后重试')
        const active = Boolean(payload.showcased)
        data.showcased = active
        showcaseBtn.classList.toggle('is-active', active)
        showcaseBtn.setAttribute('aria-pressed', String(active))
        if (span) span.textContent = active ? '✓ 已展示到首页' : '✦ 展示到首页'
        onShowcaseChange?.(active)
        feedback(active ? '已展示到首页「看看大家的 2026」' : '已从首页撤下')
      } catch (err) {
        feedback(err?.message || '操作失败，请稍后重试')
      } finally {
        busyShowcase = false
        showcaseBtn.disabled = false
      }
    }
  }
  slide.querySelector('.replay').onclick = replay
  slide.querySelectorAll('.return').forEach(btn => {
    btn.onclick = () => exit({ clearInput: showMakeMine, focusInput: true })
  })

  paint()
  if (data._avatarImg && !data._avatarImg.complete) {
    data._avatarImg.addEventListener('load', () => {
      posterCache.clear()
      wideCache.clear()
      if (image.isConnected) paint({ forceRedraw: true })
    }, { once: true })
  }
  if (document.fonts.status === 'loading') {
    document.fonts.ready.then(() => {
      posterCache.clear()
      wideCache.clear()
      if (image.isConnected) paint({ forceRedraw: true })
    })
  }

  function syncLayerAccess(showingPoster) {
    if (climax) {
      climax.inert = showingPoster
      climax.setAttribute('aria-hidden', String(showingPoster))
    }
    if (posterStage) {
      posterStage.inert = !showingPoster
      posterStage.setAttribute('aria-hidden', String(!showingPoster))
    }
  }

  function revealPoster() {
    if (climaxDismissed) return
    climaxDismissed = true
    clearTimeout(climaxTimer)
    slide.classList.remove('climax-active')
    slide.classList.add('climax-done')
    syncLayerAccess(true)
    celebrate(slide)
    showZoomHintOnce()
  }

  function scheduleClimax() {
    clearTimeout(climaxTimer)
    if (climaxDismissed || document.hidden) return
    climaxStartedAt = performance.now()
    climaxTimer = setTimeout(revealPoster, Math.max(0, climaxRemaining))
  }

  if (skipClimax || reducedMotion() || !climax) {
    climaxDismissed = true
    slide.classList.add('climax-done', 'no-climax')
    syncLayerAccess(true)
    if (!reducedMotion()) celebrate(slide)
    showZoomHintOnce()
  } else {
    slide.classList.add('climax-active')
    syncLayerAccess(false)
    climax.onclick = revealPoster
    climax.onkeydown = e => { if (e.key === 'Enter' || e.code === 'Space') { e.preventDefault(); revealPoster() } }
    scheduleClimax()
  }

  return {
    turn,
    markSwipe() { lastSwipeAt = performance.now() },
    hasOverlay: () => lightboxOpen,
    isLightboxOpen: () => lightboxOpen,
    closeOverlay,
    trapTab,
    setHidden(hidden) {
      if (climaxDismissed) return
      if (hidden) {
        clearTimeout(climaxTimer)
        if (climaxStartedAt) climaxRemaining = Math.max(0, climaxRemaining - (performance.now() - climaxStartedAt))
        climaxStartedAt = 0
      } else {
        scheduleClimax()
      }
    },
    cleanup() {
      if (lightboxOpen) closeOverlay()
      clearTimeout(climaxTimer)
      clearTimeout(feedbackTimer)
      clearTimeout(copyTimer)
      clearTimeout(zoomHintTimer)
      lightboxEl.remove()
    }
  }
}

export function openStory(data, exit, { shareUrl = '', blogSlug = '', fromShareLink = false, onShowcaseChange = null, onChallenge = null } = {}) {
  if (data.avatar && !data._avatarImg) {
    const img = new Image()
    img.src = data.avatar
    data._avatarImg = img
  }
  const story = document.getElementById('story')
  const pages = pagesFor(data, { fromShareLink, blogSlug, shareUrl })
  const last = pages.length - 1
  const reduce = reducedMotion()
  const sound = soundtrack()
  const sampleDefaults = samples[data.sample]
  const posterState = {
    mode: 'portrait',
    portraitLayout: sampleDefaults?.layout ?? 0,
    wideLayout: 0,
    palette: sampleDefaults?.palette ?? 0,
    zoomHintShown: false,
  }
  let posterSeen = false
  let index = -1, elapsed = 0, currentDuration = 0, frame
  let manualPaused = reduce, holdPaused = false, music = false
  let previousTime = performance.now()
  const isPaused = () => manualPaused || holdPaused || document.hidden
  const priorTitle = document.title
  document.title = `${data.title} · ${data.year} Blog Wrapped`
  story.innerHTML = `
    <button class="side prev" aria-label="上一页">${icon('arrow')}</button>
    <div class="player" tabindex="-1">
      <div class="progress">${pages.map((_, i) => `<button aria-label="第 ${i + 1} 页"><i></i></button>`).join('')}</div>
      <div class="player-nav">
        <strong>${brand}${data.sample != null ? '<em>示例</em>' : ''}</strong>
        <button class="pause"></button>
        <button class="music" aria-label="开启音乐"></button>
        <button class="leave" aria-label="关闭报告">${icon('close')}</button>
      </div>
      <div class="screen" aria-live="polite"></div>
    </div>
    <button class="side next" aria-label="下一页">${icon('arrow')}</button>`
  const find = selector => story.querySelector(selector)
  const player = find('.player')
  const progress = [...story.querySelectorAll('.progress button')]
  const backwards = find('.prev')
  const forwards = find('.next')
  const pause = find('.pause')
  const speaker = find('.music')
  const screen = find('.screen')
  let number, posterCtrl, loader, disposed = false
  const mobileMedia = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 680px)') : null
  const onViewportChange = () => {
    if (!disposed && activeChromeColor) applyStageChrome(activeChromeColor)
  }
  mobileMedia?.addEventListener?.('change', onViewportChange)

  function playback() {
    const activePause = isPaused()
    pause.innerHTML = icon(activePause ? 'play' : 'pause')
    pause.setAttribute('aria-label', activePause ? '继续播放' : '暂停播放')
    player.classList.toggle('paused', activePause)
  }
  // True freeze: pauses CSS animations and numeric counter at the exact current frame without spoiling.
  function toggle() {
    manualPaused = !manualPaused
    holdPaused = false
    previousTime = performance.now()
    playback()
  }
  function go(i) {
    if (i < 0 || i > last || i === index || disposed) return
    const prevIndex = index
    const skipClimax = i === last && posterSeen
    if (i === last) posterSeen = true
    const previous = find('.slide:not(.leaving)')
    const page = pages[i]
    const adjacent = previous && i === prevIndex + 1 && !reduce && !manualPaused
    posterCtrl?.cleanup()
    posterCtrl = null
    screen.querySelectorAll('.leaving,.wash').forEach(el => el.remove())
    index = i
    previousTime = performance.now()
    elapsed = 0
    currentDuration = page.duration
    holdPaused = false
    const slide = document.createElement('div')
    slide.className = 'slide ' + page.name
    slide.style.background = page.color
    if (page.intro) slide.style.setProperty('--intro', page.intro + 'ms')
    player.style.setProperty('--chapter', page.color)
    const showFinal = reduce || manualPaused
    if (showFinal) slide.classList.add('revealed')
    slide.innerHTML = page.body
    if (page.nextColor) {
      slide.style.setProperty('--next-color', page.nextColor)
      const peek = slide.querySelector('.peek') || document.createElement('div')
      peek.className = 'peek'
      peek.style.background = page.nextColor
      if (page.nextColor === colors.black) peek.classList.add('dark-tile')
      if (page.name === 'cover') peek.innerHTML = icon('feed')
      if (page.name === 'days') peek.innerHTML = spark
      if (!peek.parentNode) slide.append(peek)
    }
    if (adjacent) {
      previous.classList.add('leaving')
      previous.inert = true
      previous.setAttribute('aria-hidden', 'true')
      const transition = expand(previous.querySelector('.peek'), screen, page.color)
      const wash = screen.querySelector('.wash')
      slide.classList.add('entering')
      Promise.resolve(transition).then(() => {
        previous.remove()
        wash?.remove()
        slide.classList.remove('entering')
        if (!disposed && index === i) applyStageChrome(page.color)
      })
    } else {
      previous?.remove()
      applyStageChrome(page.color)
    }
    screen.append(slide)
    player.classList.toggle('light-ink', page.color === colors.blue || page.color === colors.black)
    player.classList.toggle('ending', i === last)
    if (page.name === 'hello') {
      const slot = slide.querySelector('canvas')
      if (data.avatar) {
        const img = document.createElement('img')
        img.className = 'portrait site-logo'
        img.alt = ''
        img.src = data.avatar
        img.onerror = () => img.replaceWith(Object.assign(avatar(data), { className: 'portrait' }))
        slot.replaceWith(img)
      } else {
        slot.replaceWith(Object.assign(avatar(data), { className: 'portrait' }))
      }
    }
    number = showFinal ? null : slide.querySelector('[data-value]')
    if (number) number.textContent = '0'
    backwards.disabled = i === 0
    forwards.disabled = i === last
    pause.hidden = i === last
    const fillCurrent = i === last || reduce || manualPaused
    progress.forEach((btn, j) => {
      btn.firstChild.style.transform = `scaleX(${j < i || (j === i && fillCurrent) ? 1 : 0})`
      btn.setAttribute('aria-current', j === i ? 'step' : 'false')
    })
    playback()
    if (i === last) {
      posterCtrl = setupPoster(slide, data, () => {
        posterSeen = false
        manualPaused = reduce
        holdPaused = false
        playback()
        go(0)
      }, exit, {
        skipClimax,
        shareUrl,
        blogSlug,
        fromShareLink,
        onShowcaseChange,
        onChallenge,
        state: posterState,
        storyRoot: story,
        setOverlayInert(locked) {
          for (const el of [player, backwards, forwards]) {
            el.inert = locked
            el.setAttribute('aria-hidden', String(locked))
          }
        }
      })
    }
  }
  function tick(now) {
    if (!isPaused() && index < last) {
      elapsed += Math.max(0, Math.min(180, now - previousTime))
      progress[index].firstChild.style.transform = `scaleX(${Math.min(1, elapsed / currentDuration)})`
      if (number) {
        const fraction = Math.min(1, Math.max(0, (elapsed - Number(number.dataset.start)) / 1080))
        const value = format(Math.round(Number(number.dataset.value) * (1 - (1 - fraction) ** 3)))
        if (value !== number.textContent) number.textContent = value
        if (fraction === 1) number = null
      }
      if (elapsed >= currentDuration) go(index + 1)
    }
    previousTime = now
    frame = requestAnimationFrame(tick)
  }
  function key(event) {
    if (document.querySelector('dialog[open]') || event.target?.closest?.('input,textarea,dialog')) return
    if (posterCtrl?.hasOverlay()) {
      if (event.key === 'Escape') {
        event.preventDefault()
        posterCtrl.closeOverlay()
        return
      }
      if (event.key === 'Tab') {
        posterCtrl.trapTab(event)
        return
      }
      if (posterCtrl.isLightboxOpen() && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault()
        posterCtrl.turn(event.key === 'ArrowRight' ? 1 : -1)
      }
      return
    }
    if (index === last && event.target.closest('.preview,.layouts') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault()
      posterCtrl?.turn(event.key === 'ArrowRight' ? 1 : -1)
      screen.querySelector('.layouts [aria-pressed="true"]').focus({ preventScroll: true })
      return
    }
    if (event.key === 'ArrowLeft') go(index - 1)
    if (event.key === 'ArrowRight') go(index + 1)
    if (event.key === 'Escape') exit()
    if (event.code === 'Space' && index < last && !event.target.closest('.player-nav button,a')) {
      event.preventDefault()
      toggle()
    }
  }
  function syncMusic() {
    if (music && !document.hidden) sound.start()
    else sound.pause()
    speaker.innerHTML = icon(music ? 'volume' : 'muted')
    speaker.classList.toggle('active', music)
    speaker.setAttribute('aria-label', music ? '关闭音乐' : '开启音乐')
    speaker.setAttribute('aria-pressed', String(music))
  }
  function onVisibilityChange() {
    previousTime = performance.now()
    playback()
    syncMusic()
    posterCtrl?.setHidden(document.hidden)
  }

  // Long-press to pause + horizontal-dominant swipe + tap navigation (zero hold/swipe conflict)
  let touchX = 0, touchY = 0, swiped = false
  let holdTimer = null, didHold = false, downX = 0, downY = 0
  function clearHold() {
    clearTimeout(holdTimer)
    holdTimer = null
    if (holdPaused) {
      holdPaused = false
      previousTime = performance.now()
      playback()
    }
  }
  screen.onpointerdown = e => {
    if (index === last || e.target.closest('button,a') || e.button > 0) return
    downX = e.clientX
    downY = e.clientY
    didHold = false
    clearTimeout(holdTimer)
    holdTimer = setTimeout(() => {
      if (!manualPaused && index < last) {
        holdPaused = true
        didHold = true
        playback()
      }
    }, 220)
  }
  screen.onpointermove = e => {
    if (holdTimer && Math.hypot(e.clientX - downX, e.clientY - downY) > 10) {
      clearTimeout(holdTimer)
      holdTimer = null
    }
  }
  screen.onpointerup = clearHold
  screen.onpointercancel = clearHold
  screen.onpointerleave = clearHold
  screen.ontouchstart = e => {
    touchX = e.touches[0].clientX
    touchY = e.touches[0].clientY
    swiped = false
  }
  screen.ontouchend = e => {
    if (didHold) {
      clearHold()
      return
    }
    const dx = e.changedTouches[0].clientX - touchX
    const dy = e.changedTouches[0].clientY - touchY
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      swiped = true
      clearHold()
      const direction = dx < 0 ? 1 : -1
      if (index === last && e.target.closest('.preview')) {
        posterCtrl?.markSwipe()
        posterCtrl?.turn(direction)
      } else go(index + direction)
    }
  }
  screen.ontouchcancel = clearHold
  screen.onclick = e => {
    if (swiped || didHold) { swiped = false; didHold = false; return }
    if (index === last || e.target.closest('button,a')) return
    const { left, width } = screen.getBoundingClientRect()
    go(index + (e.clientX - left < width * .33 ? -1 : 1))
  }
  progress.forEach((button, i) => button.onclick = () => go(i))
  backwards.onclick = () => go(index - 1)
  forwards.onclick = () => go(index + 1)
  pause.onclick = toggle
  speaker.onclick = () => { music = !music; syncMusic() }
  find('.leave').onclick = () => exit()
  function start() {
    if (disposed) return
    loader?.dispose()
    story.hidden = false
    document.addEventListener('keydown', key)
    document.addEventListener('visibilitychange', onVisibilityChange)
    playback()
    syncMusic()
    go(0)
    player.focus({ preventScroll: true })
    frame = requestAnimationFrame(tick)
  }
  if (data.sample != null && !reduce) {
    loader = prologue(data.year, exit, null, true)
    loader.finish().then(start)
  } else start()
  return () => {
    disposed = true
    clearHold()
    mobileMedia?.removeEventListener?.('change', onViewportChange)
    posterCtrl?.cleanup()
    loader?.dispose()
    document.removeEventListener('keydown', key)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    sound.stop()
    cancelAnimationFrame(frame)
    story.hidden = true
    story.replaceChildren()
    if (document.getElementById('loading')?.hidden !== false) applyStageChrome(null)
    document.title = priorTitle
  }
}
