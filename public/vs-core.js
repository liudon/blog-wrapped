/**
 * Pure, DOM-free comparison & URL helpers for Blog Wrapped Head-to-Head (`/?vs=a,b`).
 * Shared by the browser VS page (`vs.js`), Canvas VS poster (`vs-poster.js`), and Node unit tests.
 */

export function formatNumber(n) {
  return Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US')
}

export function compactWordsText(words) {
  const n = Math.max(0, Math.round(Number(words) || 0))
  if (n < 10000) return formatNumber(n)
  const wan = n / 10000
  return (wan >= 100 ? Math.round(wan) : +wan.toFixed(1)) + '万'
}

export function averageWords(summary) {
  const count = Number(summary?.count || 0)
  const words = Number(summary?.words || 0)
  return count > 0 ? Math.round(words / count) : 0
}

function proportionLeft(leftVal, rightVal) {
  const a = Math.max(0, Number(leftVal) || 0)
  const b = Math.max(0, Number(rightVal) || 0)
  const total = a + b
  if (total <= 0) return 0.5
  if (a === 0) return 0
  if (b === 0) return 1
  return Math.min(0.95, Math.max(0.05, a / total))
}

function topKeyword(summary) {
  const list = summary?.topics?.length ? summary.topics : summary?.topicMix
  return list?.[0]?.term || '—'
}

function peakMonthLabel(summary) {
  if (summary?.monthSummary?.poster?.[1]) return summary.monthSummary.poster[1]
  if (Number.isInteger(summary?.peak)) return `${summary.peak + 1} 月`
  return '—'
}

/**
 * Compares two `summarize()` blog objects across 4 scored metrics + 2 bonus contrasts.
 */
export function compareBlogs(left, right) {
  const leftAvg = averageWords(left)
  const rightAvg = averageWords(right)

  const rawRows = [
    {
      key: 'posts',
      label: '发文篇数',
      enLabel: 'POSTS',
      leftVal: Number(left?.count || 0),
      rightVal: Number(right?.count || 0),
      leftDisplay: `${formatNumber(left?.count || 0)} 篇`,
      rightDisplay: `${formatNumber(right?.count || 0)} 篇`,
      leftPoster: formatNumber(left?.count || 0),
      rightPoster: formatNumber(right?.count || 0),
    },
    {
      key: 'words',
      label: '年度总字数',
      enLabel: 'TOTAL WORDS',
      leftVal: Number(left?.words || 0),
      rightVal: Number(right?.words || 0),
      leftDisplay: compactWordsText(left?.words || 0),
      rightDisplay: compactWordsText(right?.words || 0),
      leftPoster: compactWordsText(left?.words || 0),
      rightPoster: compactWordsText(right?.words || 0),
    },
    {
      key: 'weeks',
      label: '活跃周数',
      enLabel: 'ACTIVE WEEKS',
      leftVal: Number(left?.activeWeeks || 0),
      rightVal: Number(right?.activeWeeks || 0),
      leftDisplay: `${formatNumber(left?.activeWeeks || 0)} 周`,
      rightDisplay: `${formatNumber(right?.activeWeeks || 0)} 周`,
      leftPoster: `${formatNumber(left?.activeWeeks || 0)}周`,
      rightPoster: `${formatNumber(right?.activeWeeks || 0)}周`,
    },
    {
      key: 'avgWords',
      label: '篇均字数',
      enLabel: 'AVG WORDS',
      leftVal: leftAvg,
      rightVal: rightAvg,
      leftDisplay: `${formatNumber(leftAvg)} 字`,
      rightDisplay: `${formatNumber(rightAvg)} 字`,
      leftPoster: formatNumber(leftAvg),
      rightPoster: formatNumber(rightAvg),
    },
  ]

  const rows = rawRows.map((row) => {
    const winner =
      row.leftVal > row.rightVal ? 'left' : row.rightVal > row.leftVal ? 'right' : 'tie'
    return {
      ...row,
      winner,
      leftRatio: proportionLeft(row.leftVal, row.rightVal),
    }
  })

  const leftScore = rows.filter((r) => r.winner === 'left').length
  const rightScore = rows.filter((r) => r.winner === 'right').length
  const overallWinner =
    leftScore > rightScore ? 'left' : rightScore > leftScore ? 'right' : 'tie'

  const winnerBlog = overallWinner === 'left' ? left : overallWinner === 'right' ? right : null
  const highScore = Math.max(leftScore, rightScore)
  const lowScore = Math.min(leftScore, rightScore)
  const scoreDisplay = `${highScore}–${lowScore}`

  const headline =
    overallWinner === 'tie'
      ? '势均力敌，打成平手'
      : `${winnerBlog.title} 拿下这一局`
  const scorePill =
    overallWinner === 'tie'
      ? `${scoreDisplay} · 四项核心指标平分秋色`
      : `${scoreDisplay} · 四项核心指标胜出`

  const bonus = [
    {
      key: 'month',
      label: '高产月份',
      leftDisplay: peakMonthLabel(left),
      rightDisplay: peakMonthLabel(right),
    },
    {
      key: 'topic',
      label: '年度关键词',
      leftDisplay: topKeyword(left),
      rightDisplay: topKeyword(right),
    },
  ]

  const hasPartialWords = Boolean(
    left?.partial || right?.partial || left?.incomplete || right?.incomplete,
  )

  return {
    year: left?.year || right?.year || 2026,
    left,
    right,
    rows,
    bonus,
    leftScore,
    rightScore,
    highScore,
    lowScore,
    scoreDisplay,
    overallWinner,
    winnerBlog,
    headline,
    scorePill,
    hasPartialWords,
  }
}

/**
 * Parses `/?vs=a,b` (or `/?vs=a&b=...`) from `location.search`.
 * Returns `{ left, right }` when two non-empty entries exist, else `null`.
 */
export function parseVsParams(search) {
  const params = new URLSearchParams(search || '')
  const rawVs = (params.get('vs') || '').trim()
  if (!rawVs) return null
  const commaIdx = rawVs.indexOf(',')
  if (commaIdx > 0) {
    const left = rawVs.slice(0, commaIdx).trim()
    const right = rawVs.slice(commaIdx + 1).trim()
    if (left && right) return { left, right }
  }
  const altRight = (params.get('b') || params.get('vs2') || '').trim()
  if (rawVs && altRight) return { left: rawVs, right: altRight }
  return null
}

/**
 * Builds a clean shareable VS URL path like `/?vs=liudon.com,yufm.com`.
 */
export function buildVsPath(pathname, slugA, slugB) {
  const base = pathname || '/'
  const a = String(slugA || '').trim()
  const b = String(slugB || '').trim()
  if (!a || !b) return base
  const safe = (s) => (/^[a-z0-9.-]+$/i.test(s) ? s : encodeURIComponent(s))
  return `${base}?vs=${safe(a)},${safe(b)}`
}
