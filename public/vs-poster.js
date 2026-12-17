/**
 * Canvas renderer for Blog Wrapped 2026 Head-to-Head share cards.
 * Supports 5 palettes and 3 export sizes:
 *  - story  (9:16 · 1080×1920)
 *  - square (1:1  · 1080×1080)
 *  - wide   (4:3  · 1440×1080)
 */

import { avatar, colors, getServiceDomain } from './poster.js'

const { black, lime, pink, blue, orange, paper } = colors
const display = 'Unbounded, "PingFang SC", "Microsoft YaHei", Arial, sans-serif'
const body = 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif'
const mono = '"SFMono-Regular", Consolas, Menlo, monospace'

export const vsPalettes = [
  {
    id: 'ink-lime',
    name: '暗黑荧光绿',
    swatch: lime,
    bg: black,
    fg: paper,
    accent: lime,
    accentInk: black,
    muted: '#7d7d76',
    rule: '#26262a',
    loserBorder: '#323236',
    frameBg: '#0b0b0c',
    frameShadow: lime,
    watermarkStroke: 'rgba(220,255,84,0.42)',
    cardStroke: 'rgba(255,255,255,0.18)',
  },
  {
    id: 'pink-ink',
    name: '高亮粉',
    swatch: pink,
    bg: pink,
    fg: black,
    accent: black,
    accentInk: pink,
    muted: '#692145',
    rule: 'rgba(14,14,15,0.2)',
    loserBorder: 'rgba(14,14,15,0.38)',
    frameBg: '#0b0b0c',
    frameShadow: pink,
    watermarkStroke: 'rgba(246,102,176,0.42)',
    cardStroke: 'rgba(14,14,15,0.28)',
  },
  {
    id: 'blue-lime',
    name: '电光蓝',
    swatch: blue,
    bg: blue,
    fg: paper,
    accent: lime,
    accentInk: black,
    muted: '#9ea2ff',
    rule: 'rgba(248,246,240,0.22)',
    loserBorder: 'rgba(248,246,240,0.34)',
    frameBg: '#0b0b0c',
    frameShadow: lime,
    watermarkStroke: 'rgba(220,255,84,0.42)',
    cardStroke: 'rgba(255,255,255,0.22)',
  },
  {
    id: 'orange-ink',
    name: '活力橙',
    swatch: orange,
    bg: orange,
    fg: black,
    accent: black,
    accentInk: orange,
    muted: '#6e3211',
    rule: 'rgba(14,14,15,0.2)',
    loserBorder: 'rgba(14,14,15,0.38)',
    frameBg: '#0b0b0c',
    frameShadow: orange,
    watermarkStroke: 'rgba(255,128,57,0.42)',
    cardStroke: 'rgba(14,14,15,0.28)',
  },
  {
    id: 'paper-blue',
    name: '纸白电光蓝',
    swatch: paper,
    bg: paper,
    fg: black,
    accent: blue,
    accentInk: paper,
    muted: '#87877d',
    rule: '#dbd8cf',
    loserBorder: '#c9c6bc',
    frameBg: '#0b0b0c',
    frameShadow: blue,
    watermarkStroke: 'rgba(52,57,245,0.52)',
    cardStroke: 'rgba(14,14,15,0.22)',
  },
]

export const vsSizes = [
  { id: 'story', label: '竖版', sub: '9:16 · 1080×1920', w: 1080, h: 1920 },
  { id: 'square', label: '方图', sub: '1:1 · 1080×1080', w: 1080, h: 1080 },
  { id: 'wide', label: '横版', sub: '4:3 · 1440×1080', w: 1440, h: 1080 },
]

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

function fitText(ctx, text, maxW, startSize, minSize, fontFamily, weight = 900) {
  let size = startSize
  while (size > minSize) {
    ctx.font = `${weight} ${size}px ${fontFamily}`
    if (ctx.measureText(text).width <= maxW) break
    size -= 1
  }
  return size
}

function truncateText(ctx, text, maxW) {
  const s = String(text || '')
  if (ctx.measureText(s).width <= maxW) return s
  const chars = Array.from(s)
  let out = ''
  for (const ch of chars) {
    if (ctx.measureText(out + ch + '…').width > maxW) break
    out += ch
  }
  return out + '…'
}

function drawRssBrand(ctx, x, y, size, bg, fg) {
  ctx.save()
  ctx.translate(x + size / 2, y + size / 2)
  ctx.rotate(-0.14)
  ctx.fillStyle = bg
  roundedRect(ctx, -size / 2, -size / 2, size, size, size * 0.25)
  ctx.fill()
  ctx.strokeStyle = fg
  ctx.fillStyle = fg
  ctx.lineWidth = Math.max(1.8, size * 0.12)
  ctx.lineCap = 'round'
  const o = -size * 0.27
  const b = size * 0.27
  ctx.beginPath()
  ctx.arc(o, b, size * 0.52, -Math.PI / 2, 0)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(o, b, size * 0.29, -Math.PI / 2, 0)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(o + size * 0.04, b - size * 0.04, size * 0.075, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function drawAvatarTile(ctx, blog, x, y, size, isWinner, p) {
  const radius = size * 0.2
  ctx.save()
  roundedRect(ctx, x, y, size, size, radius)
  ctx.clip()
  ctx.drawImage(avatar(blog), x, y, size, size)
  ctx.restore()

  ctx.save()
  roundedRect(ctx, x, y, size, size, radius)
  ctx.lineWidth = isWinner ? 4.5 : 2.5
  ctx.strokeStyle = isWinner ? p.accent : p.loserBorder
  ctx.stroke()
  ctx.restore()

  if (isWinner) {
    const pw = 104
    const ph = 28
    const px = x + (size - pw) / 2
    const py = y - ph / 2
    ctx.save()
    roundedRect(ctx, px, py, pw, ph, ph / 2)
    ctx.fillStyle = p.accent
    ctx.fill()
    ctx.lineWidth = 2.2
    ctx.strokeStyle = p.bg
    ctx.stroke()
    ctx.fillStyle = p.accentInk
    ctx.font = `800 12px ${mono}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('WINNER', px + pw / 2, py + ph / 2 + 0.5)
    ctx.restore()
  }
}

/**
 * Draws the core 540×960 vertical VS card inside the current transform coordinate space.
 */
function drawVsInnerCard(ctx, vs, paletteIndex = 0) {
  const p = vsPalettes[paletteIndex] || vsPalettes[0]
  const W = 540
  const H = 960
  const pad = 34

  ctx.fillStyle = p.bg
  ctx.fillRect(0, 0, W, H)

  // Top eyebrow bar
  ctx.fillStyle = p.fg
  ctx.font = `700 15px ${mono}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillText('HEAD TO HEAD', pad, 48)
  ctx.textAlign = 'right'
  ctx.fillText(String(vs.year), W - pad, 48)

  // Avatar duel
  const avSize = 160
  const avY = 92
  const leftX = 48
  const rightX = W - 48 - avSize
  drawAvatarTile(ctx, vs.left, leftX, avY, avSize, vs.overallWinner === 'left', p)
  drawAvatarTile(ctx, vs.right, rightX, avY, avSize, vs.overallWinner === 'right', p)

  // Center VS badge
  const vsR = 32
  const vsCx = W / 2
  const vsCy = avY + avSize / 2
  ctx.save()
  ctx.beginPath()
  ctx.arc(vsCx, vsCy, vsR, 0, Math.PI * 2)
  ctx.fillStyle = p.accent
  ctx.fill()
  ctx.fillStyle = p.accentInk
  ctx.font = `900 21px ${display}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('VS', vsCx, vsCy + 1)
  ctx.restore()

  // Names & domains under avatars
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  for (const [blog, cx] of [
    [vs.left, leftX + avSize / 2],
    [vs.right, rightX + avSize / 2],
  ]) {
    ctx.fillStyle = p.fg
    ctx.font = `800 18px ${body}`
    ctx.fillText(truncateText(ctx, blog.title, 206), cx, avY + avSize + 30)
    ctx.fillStyle = p.muted
    ctx.font = `600 12.5px ${mono}`
    ctx.fillText(truncateText(ctx, blog.host, 206), cx, avY + avSize + 51)
  }

  // Winner headline
  const headY = 368
  ctx.textAlign = 'left'
  if (vs.overallWinner === 'tie') {
    ctx.fillStyle = p.accent
    const sz = fitText(ctx, '势均力敌', W - pad * 2, 46, 32, body, 900)
    ctx.font = `900 ${sz}px ${body}`
    ctx.fillText('势均力敌', pad, headY)
    ctx.fillStyle = p.fg
    ctx.font = `800 22px ${body}`
    ctx.fillText(`${vs.year} 博客对决打成平手`, pad, headY + 36)
  } else {
    const winTitle = vs.winnerBlog.title
    ctx.fillStyle = p.accent
    const sz = fitText(ctx, winTitle, W - pad * 2, 46, 26, body, 900)
    ctx.font = `900 ${sz}px ${body}`
    ctx.fillText(truncateText(ctx, winTitle, W - pad * 2), pad, headY)
    ctx.fillStyle = p.fg
    ctx.font = `800 22px ${body}`
    ctx.fillText(`拿下 ${vs.year} 博客对决`, pad, headY + 36)
  }

  // Giant score + label
  const scoreY = 532
  ctx.fillStyle = p.accent
  ctx.font = `900 116px ${display}`
  ctx.textAlign = 'left'
  ctx.fillText(vs.scoreDisplay, pad - 4, scoreY)
  const scoreW = ctx.measureText(vs.scoreDisplay).width

  const noteX = Math.min(W - pad - 120, pad + scoreW + 18)
  ctx.fillStyle = p.fg
  ctx.font = `700 14px ${body}`
  ctx.fillText('四项核心指标', noteX, scoreY - 26)
  ctx.fillStyle = p.muted
  ctx.font = `700 12px ${mono}`
  ctx.fillText(vs.overallWinner === 'tie' ? 'EVEN MATCH' : 'HEAD TO HEAD', noteX, scoreY - 6)

  // 4 scoreboard rows
  const rowStart = 594
  const rowStep = 56
  for (let i = 0; i < vs.rows.length; i += 1) {
    const row = vs.rows[i]
    const y = rowStart + i * rowStep

    ctx.strokeStyle = p.rule
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(pad, y - 34)
    ctx.lineTo(W - pad, y - 34)
    ctx.stroke()

    const leftWin = row.winner === 'left'
    const rightWin = row.winner === 'right'
    const bothTie = row.winner === 'tie'

    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    ctx.fillStyle = leftWin || bothTie ? p.accent : p.muted
    const lSize = fitText(ctx, row.leftPoster, 172, 26, 17, display, 900)
    ctx.font = `900 ${lSize}px ${display}`
    ctx.fillText(row.leftPoster, pad, y)

    ctx.textAlign = 'center'
    ctx.fillStyle = p.fg
    ctx.globalAlpha = 0.72
    ctx.font = `700 13px ${body}`
    ctx.fillText(row.label, W / 2, y - 4)
    ctx.globalAlpha = 1

    ctx.textAlign = 'right'
    ctx.fillStyle = rightWin || bothTie ? p.accent : p.muted
    const rSize = fitText(ctx, row.rightPoster, 172, 26, 17, display, 900)
    ctx.font = `900 ${rSize}px ${display}`
    ctx.fillText(row.rightPoster, W - pad, y)
  }

  // Closing divider
  const endLineY = rowStart + vs.rows.length * rowStep - 34
  ctx.strokeStyle = p.rule
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(pad, endLineY)
  ctx.lineTo(W - pad, endLineY)
  ctx.stroke()

  // Bottom hook
  ctx.fillStyle = p.fg
  ctx.textAlign = 'left'
  ctx.font = `800 20px ${body}`
  ctx.fillText('你觉得你能赢吗？', pad, 876)

  // Domain footer
  const domain = getServiceDomain(
    undefined,
    vs.left?.serviceDomain || vs.right?.serviceDomain || '',
  )
  drawRssBrand(ctx, pad, 906, 22, p.accent, p.accentInk)
  ctx.fillStyle = p.fg
  ctx.font = `700 14px ${mono}`
  ctx.textAlign = 'left'
  ctx.fillText(truncateText(ctx, domain, 260), pad + 31, 922)
  ctx.fillStyle = p.muted
  ctx.textAlign = 'right'
  ctx.font = `700 12px ${mono}`
  ctx.fillText(`WRAPPED ${vs.year}`, W - pad, 922)
}

/**
 * Draws the VS share poster into `canvas` in the requested `sizeId` ('story' | 'square' | 'wide').
 */
export function drawVsPoster(canvas, vs, paletteIndex = 0, sizeId = 'story') {
  const size = vsSizes.find((s) => s.id === sizeId) || vsSizes[0]
  const p = vsPalettes[paletteIndex] || vsPalettes[0]
  canvas.width = size.w
  canvas.height = size.h
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, size.w, size.h)

  if (size.id === 'story') {
    ctx.save()
    ctx.scale(size.w / 540, size.h / 960)
    drawVsInnerCard(ctx, vs, paletteIndex)
    ctx.restore()
    return canvas
  }

  // Framed Square (1:1) & Wide (4:3) layout: matte dark canvas + giant neon-outlined year + hard offset accent shadow
  ctx.fillStyle = p.frameBg
  ctx.fillRect(0, 0, size.w, size.h)

  // Giant outlined year watermark spanning left & right wings behind the centered card.
  // Draw double-width stroke followed by solid frameBg fill to erase variable-font inner overlaps cleanly!
  const yearStr = String(vs.year)
  ctx.save()
  ctx.strokeStyle = p.watermarkStroke
  ctx.fillStyle = p.frameBg
  ctx.lineWidth = 7
  ctx.lineJoin = 'round'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  if (size.id === 'square') {
    const topTwo = yearStr.slice(0, 2)
    const botTwo = yearStr.slice(2)
    ctx.font = `900 455px ${display}`
    ctx.strokeText(topTwo, size.w / 2, size.h * 0.285, size.w * 0.92)
    ctx.fillText(topTwo, size.w / 2, size.h * 0.285, size.w * 0.92)
    ctx.strokeText(botTwo, size.w / 2, size.h * 0.685, size.w * 0.92)
    ctx.fillText(botTwo, size.w / 2, size.h * 0.685, size.w * 0.92)
  } else {
    ctx.font = `900 420px ${display}`
    ctx.strokeText(yearStr, size.w / 2, size.h * 0.485)
    ctx.fillText(yearStr, size.w / 2, size.h * 0.485)
  }
  ctx.restore()

  // Centered rounded inner 9:16 card with crisp neo-brutalist solid accent offset shadow
  const topPad = 42
  const bottomReserve = 96
  const innerH = size.h - topPad - bottomReserve
  const innerW = innerH * (540 / 960)
  const ix = Math.round((size.w - innerW) / 2)
  const iy = topPad
  const radius = 30
  const shadowOffset = 18

  // Solid accent offset shadow block
  ctx.save()
  roundedRect(ctx, ix + shadowOffset, iy + shadowOffset, innerW, innerH, radius)
  ctx.fillStyle = p.frameShadow
  ctx.fill()
  ctx.restore()

  // Inner card clip & render
  ctx.save()
  roundedRect(ctx, ix, iy, innerW, innerH, radius)
  ctx.fillStyle = p.bg
  ctx.fill()
  ctx.clip()
  ctx.translate(ix, iy)
  ctx.scale(innerW / 540, innerH / 960)
  drawVsInnerCard(ctx, vs, paletteIndex)
  ctx.restore()

  // Crisp card outline
  ctx.save()
  roundedRect(ctx, ix, iy, innerW, innerH, radius)
  ctx.lineWidth = 2
  ctx.strokeStyle = p.cardStroke
  ctx.stroke()
  ctx.restore()

  // Crisp bright bottom footer bar (brand icon + domain on left, matchup on right)
  const domain = getServiceDomain(
    undefined,
    vs.left?.serviceDomain || vs.right?.serviceDomain || '',
  )
  const footY = size.h - 34
  const padX = 42
  drawRssBrand(ctx, padX, footY - 21, 24, paper, black)
  ctx.fillStyle = paper
  ctx.font = `700 22px ${mono}`
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillText(truncateText(ctx, domain, size.w * 0.45), padX + 36, footY)
  ctx.textAlign = 'right'
  ctx.fillText(
    truncateText(ctx, `${vs.left.host} vs ${vs.right.host}`, size.w * 0.45),
    size.w - padX,
    footY,
  )

  return canvas
}
