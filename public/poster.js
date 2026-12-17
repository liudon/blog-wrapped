import { weekdayNames, samples } from './stats.js'
import { rankBadge } from './rank.js'

export const colors = {
  black: '#0e0e0f', lime: '#dcff54', green: '#70d16b', blue: '#3439f5',
  pink: '#f666b0', orange: '#ff8039', violet: '#c5b5ff', paper: '#f8f6f0'
}
const { black, lime, pink, blue, orange, violet, paper } = colors
export const palettes = [black, lime, pink, blue, paper]
export const layoutNames = ['拼贴', '大字', '画报', '格纸']
export const wideLayoutNames = ['拼贴', '画报']
export const defaultServiceDomain = 'Blog Wrapped'
export function getServiceDomain(hostOverride, configuredDomain = '') {
  const configured = String(configuredDomain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase()
  const host = String(hostOverride ?? (typeof location !== 'undefined' ? location.host : '')).trim().toLowerCase()
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  const isLocal = !hostname || hostname === 'localhost' || hostname === '::1' || hostname.endsWith('.local') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname)
  if (isLocal) return configured || defaultServiceDomain
  if (configured && (hostname.endsWith('.pages.dev') || hostname.endsWith('.workers.dev'))) return configured
  return host
}
export const format = n => n.toLocaleString('en-US')
export const shortDate = iso => iso.slice(5).replace('-', '.')
const display = 'Unbounded, "PingFang SC", "Microsoft YaHei", Arial, sans-serif'
const body = 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif'

// The same little portrait identifies a blog in the gallery, greeting and PNG.
// Real blogs use a local monogram, avoiding any third-party image requests.
export function avatar(data) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 288
  const ctx = canvas.getContext('2d')
  if (data._avatarImg && data._avatarImg.complete && data._avatarImg.naturalWidth > 0) {
    ctx.fillStyle = paper
    ctx.fillRect(0, 0, 288, 288)
    const img = data._avatarImg
    const isSvg = typeof data.avatar === 'string' && data.avatar.startsWith('data:image/svg+xml')
    if (isSvg || img.naturalWidth === img.naturalHeight) {
      // Use 5-arg drawImage for SVGs (avoids browser 9-arg viewBox crop bug when SVG lacks width/height)
      // and for already-square rasters.
      ctx.drawImage(img, 0, 0, 288, 288)
    } else {
      const side = Math.min(img.naturalWidth, img.naturalHeight)
      const sx = (img.naturalWidth - side) / 2
      const sy = (img.naturalHeight - side) / 2
      ctx.drawImage(img, sx, sy, side, side, 0, 0, 288, 288)
    }
    return canvas
  }
  ctx.scale(18, 18)
  const art = [
    [
      '       g  gg    ', '       gggg     ', '        g       ', '   bb   g  bb   ',
      '   bwbbbbbbwb   ', '   bwwwwwwwwb   ', '  bwwwwwwwwwwb  ', '  bwwwbwwwwbwb  ',
      '  bwwwbwwwwbwb  ', '  bwwppwbbwppb  ', '   bwwwwwwwwb   ', '    bbbbbbbb    ',
      '   bggggggggb   ', '   bwbggggbwb   ', '   bwwbbbbwwb   ', '  bwwwwwwwwwwb  '
    ],
    [
      '                ', '  bbbbbbbbbbb   ', '  bwwwwwwwwwbb  ', '  bwbbbbbbbwbb  ',
      '  bwbgbbgbbwbb  ', '  bwbbbbbbbwbb  ', '  bwbbgggbbwbb  ', '  bwbbbbbbbwbb  ',
      '  bwwwwwwwgwbb  ', '  bbbbbbbbbbbb  ', '   bwwwwwwwbb   ', '   bbbbbbbbb    ',
      '  bwwwwwwwwwb   ', ' bwbwbbwbwbwwb  ', ' bbbbbbbbbbbbb  ', '                '
    ],
    [
      '                ', '     bbbbb      ', '  bb bwwwb      ', ' bbbbbbbbbbbbbb ',
      ' bwwwwwwwwwppwb ', ' bwwwwbbbbwwwwb ', ' bbbbbwwwwbbbbb ', ' bggbwbbbbwbggb ',
      ' bggbwbwbbwbggb ', ' bggbwbbbbwbggb ', ' bbbbbwwwwbbbbb ', ' bwwwwbbbbwwwwb ',
      ' bbbbbbbbbbbbbb ', '                ', '                ', '                '
    ]
  ]
  const tiles = { b: black, w: paper, p: pink, g: [colors.green, lime, blue][data.sample] }
  ctx.fillStyle = [lime, violet, orange][data.sample] ?? [lime, pink, orange, violet][data.title.codePointAt(0) % 4]
  ctx.fillRect(0, 0, 16, 16)
  if (art[data.sample]) {
    art[data.sample].forEach((row, y) => [...row].forEach((cell, x) => {
      if (!tiles[cell]) return
      ctx.fillStyle = tiles[cell]
      ctx.fillRect(x, y, 1, 1)
    }))
  } else {
    ctx.fillStyle = black
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '900 10px ' + body
    ctx.fillText(Array.from(data.title)[0].toUpperCase(), 8, 8.55, 14)
  }
  return canvas
}

export function compactWords(words) {
  if (words < 10000) return format(words)
  const wan = words / 10000
  return (wan >= 100 ? Math.round(wan) : +wan.toFixed(1)) + '万'
}

// Continuous writing & book length comparisons (no dead zones, no mechanical page counts).
export function bookLength({ words, partial, incomplete }) {
  if (!words || partial || incomplete) return ''
  if (words < 500) return '像一张明信片'
  if (words < 1500) return '约一篇作文'
  if (words < 5000) return '约一篇散文'
  if (words < 15000) return '约一篇短篇小说'
  const books = [
    [26000, '约一本《小王子》'],
    [46000, '约一本《老人与海》'],
    [78000, '约一本《边城》'],
    [125000, '约一本《活着》'],
    [175000, '约一本《围城》'],
    [240000, '约一本《三体》'],
    [400000, '约一本《百年孤独》'],
    [650000, '约一本《白鹿原》'],
    [1000000, '约一部《红楼梦》'],
  ]
  const match = books.find(([upper]) => words < upper)
  return match ? match[1] : '约一部《平凡的世界》'
}

export function posterFacts(data, layout = 0) {
  const { words, partial, incomplete, clock, peak, weekday, monthSummary } = data
  const rank = rankBadge(data)
  const total = words ? [(partial || incomplete) ? '可见字数' : '年度总字数', compactWords(words)] : ['发文天数', format(data.days.size)]
  const comparison = layout === 0 ? bookLength(data) : ''
  const marks = [
    monthSummary?.poster || ['高产月份', peak + 1 + ' 月'],
    clock ? ['发布时段', clock.slot]
      : data.showWeekday ? ['活跃星期', weekdayNames[weekday]] : ['首篇日期', shortDate(data.first.date)],
    ['活跃周数', data.activeWeeks + ' 周']
  ]
  return { rank, total, comparison, marks }
}

function layoutTopicLegend(ctx, items, { startX, y, totalW, dotSize, termSize, lineHeight, maxLines = 2 }) {
  const dotOffset = dotSize + 5
  const countGap = 4
  const itemGap = 13
  const placed = []
  let cx = startX
  let line = 0
  for (const item of items) {
    const countStr = `${item.count}篇`
    ctx.font = `650 ${termSize - 1}px ${body}`
    const countW = Math.ceil(ctx.measureText(countStr).width)
    const maxTermW = Math.max(24, totalW - dotOffset - countGap - countW)
    ctx.font = `700 ${termSize}px ${body}`
    const termW = Math.min(maxTermW, Math.ceil(ctx.measureText(item.term).width))
    const itemW = dotOffset + termW + countGap + countW
    if (cx > startX && cx + itemW > startX + totalW) {
      line += 1
      if (line >= maxLines) break
      cx = startX
    }
    placed.push({ item, x: cx, y: y + line * lineHeight, maxTermW, countStr, dotOffset, countGap })
    cx += itemW + itemGap
  }
  return placed
}

function drawTopicSection(ctx, {
  items, series, fg, box, text,
  startX, headerY, barY, barW, barH, barR,
  legendY, dotSize, termSize, lineHeight, headerSize = 13, topTermSize = 17,
}) {
  const placed = layoutTopicLegend(ctx, items, {
    startX, y: legendY, totalW: barW, dotSize, termSize, lineHeight, maxLines: 2,
  })
  if (!placed.length) return
  ctx.globalAlpha = .72
  text('年度关键词', startX, headerY, headerSize, 145, fg, 700)
  ctx.globalAlpha = 1
  text(placed[0].item.term, startX + barW, headerY + 1, topTermSize, Math.max(120, barW - 155), fg, 900, body, true)
  const totalCount = placed.reduce((sum, p) => sum + p.item.count, 0) || 1
  let barCursor = startX
  ctx.save()
  box(startX, barY, barW, barH, fg, barR)
  ctx.clip()
  placed.forEach(({ item }, i) => {
    const w = barW * item.count / totalCount
    box(barCursor, barY, w + 1, barH, series[i % series.length])
    barCursor += w
  })
  ctx.restore()
  placed.forEach(({ item, x, y, maxTermW, countStr, dotOffset, countGap }, i) => {
    box(x, y - dotSize + 1, dotSize, dotSize, series[i % series.length], Math.max(2, dotSize * .25))
    const termW = text(item.term, x + dotOffset, y, termSize, maxTermW, fg, 700, body)
    ctx.font = `650 ${termSize - 1}px ${body}`
    ctx.textAlign = 'left'
    ctx.fillStyle = fg
    ctx.globalAlpha = .72
    ctx.fillText(countStr, x + dotOffset + termW + countGap, y)
    ctx.globalAlpha = 1
  })
}

export function drawPoster(canvas, data, layout = 0, palette = 0, scale = 3) {
  canvas.width = 360 * scale
  canvas.height = 640 * scale
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)
  const { year, count, months, peak, topics: allTopics, topicMix } = data
  const posterTopics = (allTopics?.length ? allTopics : topicMix).slice(0, 5)
  const bg = palettes[palette]
  const fg = bg === black || bg === blue ? paper : black
  const accent = fg === paper ? lime : black
  const highlights = [lime, pink, violet, orange, blue].map(c => c === bg ? paper : c)
  const series = bg === black ? [lime, pink, violet, orange, blue]
    : bg === blue ? [lime, paper, pink, orange, violet]
    : bg === pink ? [black, paper, lime, blue, violet]
    : [black, blue, '#d83079', orange, '#5b3cc4']
  const { rank, total: [metric, amount], comparison, marks } = posterFacts(data, layout)
  function box(x, y, w, h, fill, r = 0) {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
    ctx.fill()
  }
  function text(str, x, y, size, width, color = fg, weight = 750, family = body, right = false) {
    ctx.font = `${weight} ${size}px ${family}`
    ctx.fillStyle = color
    ctx.textAlign = right ? 'right' : 'left'
    const letters = Array.from(String(str))
    if (ctx.measureText(str).width > width) {
      size = Math.max(size * .68, size * width / ctx.measureText(str).width)
      ctx.font = `${weight} ${size}px ${family}`
      if (ctx.measureText(str).width > width) {
        while (letters.length && ctx.measureText(letters.join('') + '…').width > width) letters.pop()
        letters.push('…')
      }
    }
    const out = letters.join('')
    ctx.fillText(out, x, y, width)
    return Math.min(width, Math.ceil(ctx.measureText(out).width))
  }
  function numeral(str, x, y, size, w, color = fg, right = false) {
    ctx.font = '900 ' + size + 'px ' + display
    ctx.textAlign = right ? 'right' : 'left'
    ctx.fillStyle = color
    ctx.fillText(str, x, y, w)
  }
  function star(x, y, r, fill) {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.moveTo(x, y - r)
    ctx.quadraticCurveTo(x + 1, y - 1, x + r, y)
    ctx.quadraticCurveTo(x + 1, y + 1, x, y + r)
    ctx.quadraticCurveTo(x - 1, y + 1, x - r, y)
    ctx.quadraticCurveTo(x - 1, y - 1, x, y - r)
    ctx.fill()
  }
  function identity() {
    ctx.save()
    box(17, 20, 64, 64, fg, 13)
    ctx.clip()
    ctx.drawImage(avatar(data), 17, 20, 64, 64)
    ctx.restore()
    text(data.title, 94, 48, 24, 165, fg, 900)
    numeral(year, 343, 48, 21, 79, fg, true)
    const tag = data.sample == null ? data.host || '个人博客' : '示例年报 · ' + samples[data.sample].kind
    if (rank) {
      ctx.font = '850 14px Menlo, monospace'
      const w = Math.ceil(ctx.measureText(rank).width) + 22
      text(tag, 95, 74, 13, 236 - w, fg, 600)
      box(343 - w, 55, w, 25, fg, 12.5)
      text(rank, 343 - w + 11, 72.5, 14, w - 22, bg, 850, 'Menlo, monospace')
    } else {
      text(tag, 95, 74, 13, 248, fg, 600)
    }
  }
  function chart(x, base, width, h, fill) {
    months.forEach((n, i) => {
      const height = n ? Math.max(3, n / months[peak] * h) : 1
      ctx.globalAlpha = i === peak ? 1 : .35
      box(x + width / 12 * i, base - height, width / 12 * .82, height, fill, 1.8)
    })
    ctx.globalAlpha = 1
  }
  function heatmap(y) {
    const columns = Math.ceil(data.weeks.length / 3)
    const gap = 2.5
    const step = (326 + gap) / columns
    const greens = ['#202623', '#176239', '#269751', '#64d871', '#ceff65']
    data.weeks.forEach(({ count, intensity }, i) => {
      const level = count ? Math.max(1, Math.round(intensity * 4)) : 0
      if (bg !== black) ctx.globalAlpha = intensity
      box(17 + (i % columns) * step, y + Math.floor(i / columns) * step,
        step - gap, step - gap, bg === black ? greens[level] : fg, 2.4)
    })
    ctx.globalAlpha = 1
  }
  function topics(y) {
    if (!posterTopics.length) {
      const highlight = data.longest?.words ? data.longest : data.first
      text(data.longest?.words ? '年度最长一篇' : '收录首篇', 18, y, 12, 200)
      text(highlight.title, 18, y + 33, 20, 324)
      return
    }
    drawTopicSection(ctx, {
      items: posterTopics, series, fg, box, text,
      startX: 17, headerY: y, barY: y + 12, barW: 326, barH: 13, barR: 5,
      legendY: y + 44, dotSize: 8, termSize: 11.5, lineHeight: 18,
      headerSize: 12.5, topTermSize: 17,
    })
  }
  function bento() {
    box(16, 101, 151, 140, highlights[0], 14)
    box(176, 101, 168, 140, highlights[1], 14)
    text('发文篇数', 29, 128, 14, 110, black)
    numeral(format(count), 27, 184, 48, 125, black)
    chart(29, 226, 125, 25, black)
    text(metric, 189, 128, 14, 150, black)
    numeral(amount, 188, 184, 36, 144, black)
    if (comparison) text(comparison, 189, 222, 14, 142, black)
    marks.forEach(([label, value], i) => {
      const x = [16, 122, 228][i]
      const width = i === 2 ? 116 : 97
      const fill = highlights[2 + i]
      const ink = fill === blue ? paper : black
      box(x, 250, width, 99, fill, 13)
      text(label, x + 11, 274, 13, width - 22, ink)
      text(value, x + 10, 332, 25, width - 19, ink, 900, display)
    })
    topics(374)
    box(16, 454, 328, 48, fg, 12)
    box(17.5, 455.5, 325, 45, bg, 11)
    text('年度称号', 30, 483, 14, 85)
    text(data.badge.name, 330, 486, 22, 198, fg, 900, body, true)
  }
  function rhythm(y) {
    marks.forEach(([label, value], i) => {
      const x = 17 + i * 111
      if (i) box(x - 10, y, 1, 69, fg)
      text(label, x, y + 12, 13, 96, fg, 650)
      text(value, x, y + 65, 22, 98, fg, 900, display)
    })
  }
  function headline() {
    const total = format(count)
    ctx.font = '900 112px ' + display
    const width = Math.min(260, ctx.measureText(total).width)
    numeral(total, 12, 196, 112, width, accent)
    text('篇', width + 20, 194, 38, 50, accent, 900)
    numeral(amount, 16, 253, 37, 184)
    text(metric, 342, 249, 15, 120, fg, 800, body, true)
    box(17, 271, 326, 2, fg)
    rhythm(291)
    box(17, 381, 326, 46, fg, 23)
    text('年度称号', 35, 409, 14, 80, bg)
    text(data.badge.name, 326, 412, 21, 183, bg, 900, body, true)
    topics(447)
  }
  function print() {
    const fill = bg === black ? lime : black
    const ink = fill === lime ? black : paper
    box(17, 103, 326, 119, fill, 15)
    text('年度称号', 34, 137, 15, 250, ink, 700)
    text(data.badge.name, 31, 196, 50, 296, ink, 900)
    text('发文篇数', 17, 249, 13, 96)
    text(metric, 342, 249, 13, 120, fg, 750, body, true)
    numeral(format(count), 15, 302, 42, 125)
    numeral(amount, 344, 302, 36, 186, fg, true)
    box(17, 338, 326, 1.5, fg)
    rhythm(357)
    topics(447)
  }
  function notebook() {
    // A margin rule and printed index numbers keep the grid readable at thumbnail size.
    const mark = bg === blue ? lime : bg === black ? pink : bg === pink ? black : blue
    ctx.globalAlpha = .1
    for (let x = 0; x < 360; x += 15) box(x, 0, 1, 640, fg)
    for (let y = 0; y < 640; y += 15) box(0, y, 360, 1, fg)
    ctx.globalAlpha = 1
    identity()
    box(17, 103, 326, 1.6, fg)
    text('发文篇数', 18, 134, 13)
    text(metric, 163, 134, 13)
    numeral(format(count), 14, 188, 50, 117)
    numeral(amount, 160, 188, 37, 183)
    box(145, 121, 1, 80, fg)
    const rows = [...marks, posterTopics.length
      ? ['年度关键词', posterTopics[0].term]
      : [data.longest?.words ? '年度最长一篇' : '收录首篇', (data.longest?.words ? data.longest : data.first).title]]
    rows.forEach(([key, value], i) => {
      const y = 221 + i * 52
      box(17, y, 326, 1, fg)
      text('0' + (i + 1), 17, y + 32, 11, 25, mark, 800, display)
      text(key, 49, y + 32, 14, 89)
      text(value, 342, y + 34, 20, 187, fg, 850, display, true)
    })
    box(17, 429, 326, 1, fg)
    ctx.save()
    ctx.translate(180, 476)
    ctx.rotate(-.042)
    box(-156, -19, 320, 44, fg, 5)
    box(-160, -23, 320, 44, bg === lime ? pink : lime, 5)
    star(-140, -1, 11, black)
    text('年度称号', -118, 5, 14, 85, black)
    text(data.badge.name, 146, 7, 23, 176, black, 900, body, true)
    ctx.restore()
  }
  box(0, 0, 360, 640, bg)
  if (layout !== 3) identity()
  const render = [bento, headline, print, notebook][layout]
  render()
  heatmap(526)
  ctx.globalAlpha = .45
  box(17, 599, 326, 1, fg)
  ctx.globalAlpha = 1
  ctx.save()
  ctx.translate(24, 619)
  ctx.rotate(-.14)
  box(-7, -7, 14, 14, accent, 3)
  ctx.strokeStyle = bg
  ctx.lineWidth = 1.5
  ctx.lineCap = 'round'
  for (const radius of [4, 7.5]) {
    ctx.beginPath()
    ctx.arc(-3.5, 3.5, radius, -Math.PI / 2, 0)
    ctx.stroke()
  }
  box(-4.6, 2.4, 2.2, 2.2, bg, 1)
  ctx.rotate(.14)
  text(getServiceDomain(undefined, data.serviceDomain), 13, 4, 11.5, 196, fg, 700, 'Menlo, monospace')
  ctx.restore()
  ctx.globalAlpha = .72
  text(`WRAPPED ${year}`, 343, 623, 10.5, 104, fg, 700, 'Menlo, monospace', true)
  ctx.globalAlpha = 1
}

export function drawHorizontalPoster(canvas, data, palette = 0, layout = 0, scale = 2) {
  canvas.width = 840 * scale
  canvas.height = 440 * scale
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)
  const { year, count, months, peak, topics: allTopics, topicMix } = data
  const posterTopics = (allTopics?.length ? allTopics : topicMix).slice(0, 5)
  const bg = palettes[palette]
  const fg = bg === black || bg === blue ? paper : black
  const accent = fg === paper ? lime : black
  const highlights = [lime, pink, violet, orange, blue].map(c => c === bg ? paper : c)
  const series = bg === black ? [lime, pink, violet, orange, blue]
    : bg === blue ? [lime, paper, pink, orange, violet]
    : bg === pink ? [black, paper, lime, blue, violet]
    : [black, blue, '#d83079', orange, '#5b3cc4']
  const { rank, total: [metric, amount], comparison, marks } = posterFacts(data, 0)
  const greens = ['#202623', '#176239', '#269751', '#64d871', '#ceff65']
  const tag = data.sample == null ? data.host || '个人博客' : '示例年报 · ' + samples[data.sample].kind

  function box(x, y, w, h, fill, r = 0) {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
    ctx.fill()
  }
  function text(str, x, y, size, width, color = fg, weight = 750, family = body, right = false) {
    ctx.font = `${weight} ${size}px ${family}`
    ctx.fillStyle = color
    ctx.textAlign = right ? 'right' : 'left'
    const letters = Array.from(String(str))
    if (ctx.measureText(str).width > width) {
      size = Math.max(size * .68, size * width / ctx.measureText(str).width)
      ctx.font = `${weight} ${size}px ${family}`
      if (ctx.measureText(str).width > width) {
        while (letters.length && ctx.measureText(letters.join('') + '…').width > width) letters.pop()
        letters.push('…')
      }
    }
    const out = letters.join('')
    ctx.fillText(out, x, y, width)
    return Math.min(width, Math.ceil(ctx.measureText(out).width))
  }
  function numeral(str, x, y, size, w, color = fg, right = false) {
    ctx.font = '900 ' + size + 'px ' + display
    ctx.textAlign = right ? 'right' : 'left'
    ctx.fillStyle = color
    ctx.fillText(str, x, y, w)
  }
  function brandMark(cx, cy, maxWidth = 220) {
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(-.14)
    box(-10, -10, 20, 20, accent, 4.5)
    ctx.strokeStyle = bg
    ctx.lineWidth = 2
    ctx.lineCap = 'round'
    for (const radius of [5.5, 9.5]) {
      ctx.beginPath()
      ctx.arc(-4.5, 4.5, radius, -Math.PI / 2, 0)
      ctx.stroke()
    }
    box(-5.8, 3, 2.8, 2.8, bg, 1.4)
    ctx.rotate(.14)
    text(getServiceDomain(undefined, data.serviceDomain), 17, 4.5, 13, maxWidth, fg, 750, 'Menlo, monospace')
    ctx.restore()
  }

  // Background
  box(0, 0, 840, 440, bg, 24)

  if (layout === 1) {
    // Editorial Print Horizontal Layout (840 x 440)
    const heroFill = bg === black ? lime : black
    const heroInk = heroFill === lime ? black : paper

    ctx.save()
    box(26, 24, 58, 58, fg, 13)
    ctx.clip()
    ctx.drawImage(avatar(data), 26, 24, 58, 58)
    ctx.restore()

    text(data.title, 98, 51, 25, 460, fg, 900)
    ctx.globalAlpha = .72
    text(tag, 98, 75, 13, 460, fg, 600, 'Menlo, monospace')
    ctx.globalAlpha = 1
    numeral(String(year), 814, rank ? 50 : 62, 24, 110, fg, true)
    if (rank) {
      ctx.font = '850 12.5px Menlo, monospace'
      const rw = Math.max(74, Math.ceil(ctx.measureText(rank).width) + 22)
      box(814 - rw, 58, rw, 24, fg, 12)
      ctx.fillStyle = bg
      ctx.textAlign = 'center'
      ctx.fillText(rank, 814 - rw / 2, 74.5, rw - 10)
      ctx.textAlign = 'left'
    }

    // Hero badge block
    box(26, 106, 410, 130, heroFill, 18)
    ctx.globalAlpha = .78
    text('年度称号', 46, 136, 14, 120, heroInk, 700)
    ctx.globalAlpha = 1
    text(data.badge.name, 44, 192, 48, 370, heroInk, 900)
    ctx.globalAlpha = .72
    text(data.badge.reason, 46, 220, 13.5, 370, heroInk, 700)
    ctx.globalAlpha = 1

    // Big numbers (Posts & Words)
    ctx.globalAlpha = .72
    text('发文篇数', 462, 132, 13.5, 120, fg, 700)
    ctx.globalAlpha = 1
    numeral(format(count), 460, 188, 50, 152, fg)
    months.forEach((n, i) => {
      const h = n ? Math.max(3, n / months[peak] * 20) : 2
      ctx.globalAlpha = i === peak ? .95 : .3
      box(462 + (146 / 12) * i, 224 - h, (146 / 12) * .76, h, fg, 1.5)
    })
    ctx.globalAlpha = .28
    box(628, 116, 1, 110, fg)
    ctx.globalAlpha = .72
    text(metric, 648, 132, 13.5, 150, fg, 700)
    ctx.globalAlpha = 1
    numeral(amount, 646, 188, 44, 168, fg)
    if (comparison) {
      ctx.globalAlpha = .78
      text(comparison, 648, 220, 14, 168, fg, 700)
      ctx.globalAlpha = 1
    }

    // Mid divider
    ctx.globalAlpha = .32
    box(26, 256, 788, 1.5, fg)
    ctx.globalAlpha = 1

    // Left 3-column rhythm strip
    marks.forEach(([mLabel, mVal], i) => {
      const x = 26 + i * 140
      if (i) {
        ctx.globalAlpha = .28
        box(x - 14, 274, 1, 70, fg)
      }
      ctx.globalAlpha = .72
      text(mLabel, x, 290, 13, 120, fg, 700)
      ctx.globalAlpha = 1
      text(mVal, x, 338, 26, 122, fg, 900, display)
    })

    // Right keywords block
    if (posterTopics.length) {
      drawTopicSection(ctx, {
        items: posterTopics, series, fg, box, text,
        startX: 462, headerY: 284, barY: 296, barW: 352, barH: 12, barR: 5,
        legendY: 329, dotSize: 9, termSize: 12, lineHeight: 19,
        headerSize: 13, topTermSize: 16,
      })
    } else {
      const highlight = data.longest?.words ? data.longest : data.first
      ctx.globalAlpha = .72
      text(data.longest?.words ? '年度最长一篇' : '年度首篇', 462, 290, 13, 150, fg, 700)
      ctx.globalAlpha = 1
      text(highlight.title, 462, 332, 18, 352, fg, 800)
    }

    // Bottom 1-row heatmap ribbon + brand mark
    ctx.globalAlpha = .22
    box(26, 370, 788, 1, fg)
    ctx.globalAlpha = 1
    const ribbonGap = 2.4
    const ribbonStep = (545 + ribbonGap) / data.weeks.length
    const ribbonSize = Math.max(5, ribbonStep - ribbonGap)
    data.weeks.forEach(({ count: c, intensity }, i) => {
      const level = c ? Math.max(1, Math.round(intensity * 4)) : 0
      if (bg !== black) ctx.globalAlpha = intensity
      box(26 + i * ribbonStep, 393, ribbonSize, ribbonSize, bg === black ? greens[level] : fg, 2)
    })
    ctx.globalAlpha = 1
    brandMark(604, 398, 198)
    return
  }

  // Left identity column (Layout 0: Bento)
  ctx.save()
  box(26, 26, 60, 60, fg, 14)
  ctx.clip()
  ctx.drawImage(avatar(data), 26, 26, 60, 60)
  ctx.restore()

  if (rank) {
    ctx.font = '850 13.5px Menlo, monospace'
    const rw = Math.max(74, Math.ceil(ctx.measureText(rank).width) + 24)
    box(100, 42, rw, 28, fg, 14)
    ctx.fillStyle = bg
    ctx.textAlign = 'center'
    ctx.fillText(rank, 100 + rw / 2, 61, rw - 12)
    ctx.textAlign = 'left'
  }

  text(data.title, 26, 132, 32, 256, fg, 900)
  numeral(String(year), 24, 192, 52, 256, fg)
  ctx.globalAlpha = .72
  text(tag, 26, 220, 13.5, 256, fg, 600, 'Menlo, monospace')
  ctx.globalAlpha = 1

  // Annual badge pill in identity column (keeps right bottom dedicated to keywords)
  ctx.save()
  ctx.strokeStyle = fg
  ctx.globalAlpha = .34
  ctx.lineWidth = 1.4
  ctx.beginPath()
  ctx.roundRect(26, 240, 256, 34, 10)
  ctx.stroke()
  ctx.globalAlpha = .72
  text('年度称号', 38, 262, 12, 68, fg, 700)
  ctx.globalAlpha = 1
  text(data.badge.name, 270, 263, 16, 162, fg, 900, body, true)
  ctx.restore()

  // 52-week heatmap (left bottom)
  const cols = Math.ceil(data.weeks.length / 3)
  const gap = 3
  const step = (256 + gap) / cols
  data.weeks.forEach(({ count: c, intensity }, i) => {
    const level = c ? Math.max(1, Math.round(intensity * 4)) : 0
    if (bg !== black) ctx.globalAlpha = intensity
    box(26 + (i % cols) * step, 296 + Math.floor(i / cols) * step,
      step - gap, step - gap, bg === black ? greens[level] : fg, 2.5)
  })
  ctx.globalAlpha = 1

  // Left brand footer
  ctx.globalAlpha = .25
  box(26, 366, 256, 1, fg)
  ctx.globalAlpha = 1
  brandMark(36, 394)

  // Right Bento Top Row: Posts & Words
  box(312, 26, 246, 152, highlights[0], 16)
  text('发文篇数', 332, 54, 14, 120, black, 700)
  numeral(format(count), 330, 114, 52, 206, black)
  months.forEach((n, i) => {
    const h = n ? Math.max(4, n / months[peak] * 26) : 2
    ctx.globalAlpha = i === peak ? 1 : .32
    box(332 + (206 / 12) * i, 162 - h, (206 / 12) * .78, h, black, 2)
  })
  ctx.globalAlpha = 1

  box(570, 26, 246, 152, highlights[1], 16)
  text(metric, 590, 54, 14, 160, black, 700)
  numeral(amount, 588, 114, 46, 206, black)
  if (comparison) text(comparison, 590, 156, 15, 206, black, 700)

  // Right Bento Middle Row: 3 Small Cards
  marks.forEach(([mLabel, mVal], i) => {
    const x = 312 + i * 172
    const fill = highlights[2 + i]
    const ink = fill === blue ? paper : black
    box(x, 190, 160, 118, fill, 16)
    text(mLabel, x + 16, 220, 14, 128, ink, 700)
    text(mVal, x + 16, 284, 30, 128, ink, 900, display)
  })

  // Right Bottom: Topics Bar (dedicated to keywords / highlight article)
  if (posterTopics.length) {
    drawTopicSection(ctx, {
      items: posterTopics, series, fg, box, text,
      startX: 312, headerY: 338, barY: 350, barW: 504, barH: 14, barR: 6,
      legendY: 386, dotSize: 10, termSize: 13, lineHeight: 21,
      headerSize: 13, topTermSize: 18,
    })
  } else {
    const highlight = data.longest?.words ? data.longest : data.first
    ctx.globalAlpha = .72
    text(data.longest?.words ? '年度最长一篇' : '年度首篇', 312, 344, 13, 150, fg, 700)
    ctx.globalAlpha = 1
    text(highlight.title, 312, 384, 20, 504, fg, 800)
  }
}
