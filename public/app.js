import { summarize, shareableBlogParam } from './stats.js'
import { completeWrappedFeed } from './batch-runner.js'
import { openStory, prologue } from './story.js'
import { drawPoster, layoutNames } from './poster.js'
import { openVsPage } from './vs.js'
import { buildVsPath, parseVsParams } from './vs-core.js'

const REPORT_YEAR = 2026
const DEFAULT_WORTH_URL = 'https://blog-worth.liudon.xyz'
const $ = id => document.getElementById(id)
const url = $('url')
const form = $('generate')
const error = $('error')
const help = $('help')
const vsDialog = $('vs-dialog')
const vsDialogForm = $('vs-dialog-form')
const vsDlgA = $('vs-dlg-a')
const vsDlgB = $('vs-dlg-b')
const vsDlgErr = $('vs-dialog-error')
const vsForm = $('vs-form')
const vsInputA = $('vs-a')
const vsInputB = $('vs-b')
const vsErr = $('vs-error')
const navVs = $('nav-vs')
const navWorth = $('nav-worth')
const examplesSection = $('examples-section')
const openedStat = $('opened-stat')
const shuffleBtn = $('examples-shuffle')
const gallery = $('examples')

$('copyright').textContent = REPORT_YEAR
$('headline-year').textContent = $('cover-date').textContent = REPORT_YEAR
$('submit').querySelector('span').textContent = '翻开 ' + REPORT_YEAR

$('privacy').onclick = () => help.showModal()
help.querySelectorAll('button').forEach(btn => btn.onclick = () => help.close())
help.onclick = event => {
  if (event.target === help && !help.matches(':hover')) help.close()
}

if (vsDialog) {
  vsDialog.querySelector('.dismiss')?.addEventListener('click', () => vsDialog.close())
  vsDialog.onclick = event => {
    if (event.target === vsDialog && !vsDialog.matches(':hover')) vsDialog.close()
  }
}

let source = ''
let lastFeed = null
let controller
let closeStory
let closeVs
let examplesLoaded = false
let showcaseNeedsRefresh = false
let shufflingExamples = false
let renderedExampleListKey = ''
let currentShownBlogs = []
let cardObserver = null
const pendingLazySlots = new Map()

const MAX_SHOWCASE_DISPLAY = 9
const EXAMPLE_CACHE_TTL_MS = 30 * 60 * 1000
const EXAMPLES_LIST_KEY = `bw:examples:list:v2:${REPORT_YEAR}`
const EXAMPLE_STYLES = [
  { layout: 0, palette: 0 }, // 暗黑拼贴
  { layout: 1, palette: 1 }, // 荧光绿大字
  { layout: 2, palette: 2 }, // 高亮粉画报
  { layout: 3, palette: 4 }, // 纸白格纸
  { layout: 0, palette: 3 }, // 电光蓝拼贴
  { layout: 2, palette: 0 }, // 暗黑画报
  { layout: 1, palette: 2 }, // 高亮粉大字
  { layout: 3, palette: 1 }, // 荧光绿格纸
  { layout: 0, palette: 4 }, // 纸白拼贴
]
const exampleFeeds = new Map()
const renderedExampleCards = []

function syncWorthLink(url) {
  if (!navWorth) return
  const clean = typeof url === 'string' ? url.trim() : ''
  navWorth.href = clean || DEFAULT_WORTH_URL
  navWorth.hidden = false
}

function readCachedExampleSnapshot() {
  try {
    const raw = localStorage.getItem(EXAMPLES_LIST_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const items = Array.isArray(parsed.items) ? parsed.items : []
    const worthUrl = typeof parsed.worthUrl === 'string' ? parsed.worthUrl.trim() : ''
    if (!items.length && !worthUrl) return null
    return {
      items,
      totalShowcase: Number.isInteger(parsed.totalShowcase) ? parsed.totalShowcase : items.length,
      openedCount: Number.isInteger(parsed.openedCount) ? parsed.openedCount : null,
      worthUrl,
    }
  } catch {
    return null
  }
}

function writeCachedExampleSnapshot(items, { totalShowcase = 0, openedCount = null, worthUrl = '' } = {}) {
  try {
    const slim = (Array.isArray(items) ? items : [])
      .filter((it) => it && typeof it.blog === 'string' && it.blog.trim())
      .map((it) => ({
        blog: it.blog.trim(),
        host: (typeof it.host === 'string' && it.host.trim()) || it.blog.trim(),
        label: typeof it.label === 'string' ? it.label.trim() : '',
      }))
    const cleanWorthUrl = typeof worthUrl === 'string' ? worthUrl.trim() : ''
    if (!slim.length && !cleanWorthUrl) localStorage.removeItem(EXAMPLES_LIST_KEY)
    else {
      localStorage.setItem(
        EXAMPLES_LIST_KEY,
        JSON.stringify({
          items: slim,
          totalShowcase: Number.isInteger(totalShowcase) ? totalShowcase : slim.length,
          openedCount: Number.isInteger(openedCount) ? openedCount : null,
          worthUrl: cleanWorthUrl,
        }),
      )
    }
  } catch {}
}

function updateShowcaseMeta({ totalShowcase = 0, openedCount = null } = {}) {
  if (openedStat) {
    if (Number.isInteger(openedCount) && openedCount > 0) {
      const dot = document.createElement('span')
      dot.className = 'stat-dot'
      dot.setAttribute('aria-hidden', 'true')
      const strong = document.createElement('strong')
      strong.textContent = openedCount.toLocaleString('en-US')
      openedStat.replaceChildren(dot, '已有 ', strong, ` 位博主翻开了 ${REPORT_YEAR}`)
      openedStat.classList.add('is-ready')
    } else {
      openedStat.replaceChildren()
      openedStat.classList.remove('is-ready')
    }
  }
  if (shuffleBtn) {
    shuffleBtn.hidden = !(Number(totalShowcase) > MAX_SHOWCASE_DISPLAY)
  }
}

function exampleCacheKey(blog) {
  return `bw:example:v1:${REPORT_YEAR}:${blog.toLowerCase()}`
}

function readCachedExampleFeed(blog) {
  try {
    const raw = localStorage.getItem(exampleCacheKey(blog))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || !parsed.feed || parsed.expiresAt <= Date.now()) {
      localStorage.removeItem(exampleCacheKey(blog))
      return null
    }
    return parsed.feed
  } catch {
    return null
  }
}

function writeCachedExampleFeed(blog, feed) {
  try {
    localStorage.setItem(
      exampleCacheKey(blog),
      JSON.stringify({ expiresAt: Date.now() + EXAMPLE_CACHE_TTL_MS, feed }),
    )
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function preloadAvatar(data) {
  if (!data?.avatar) return Promise.resolve()
  if (data._avatarImg?.complete && data._avatarImg.naturalWidth > 0) return Promise.resolve()
  return new Promise((resolve) => {
    const img = new Image()
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }
    const timer = setTimeout(done, 2500)
    img.onload = () => { clearTimeout(timer); done() }
    img.onerror = () => { clearTimeout(timer); done() }
    img.src = data.avatar
    data._avatarImg = img
    if (img.complete) { clearTimeout(timer); done() }
  })
}

async function fetchExampleFeed(blog) {
  const cached = readCachedExampleFeed(blog)
  if (cached) return cached
  const endpoint = `/api/report?url=${encodeURIComponent(blog)}&year=${encodeURIComponent(REPORT_YEAR)}`
  const response = await fetch(endpoint, { headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = await response.json()
  const rawFeed = payload?.report?.wrappedFeed
  if (!rawFeed) throw new Error('Empty wrappedFeed')
  const feed = await completePendingBatches(rawFeed, REPORT_YEAR)
  if (!feed.incomplete) writeCachedExampleFeed(blog, feed)
  return feed
}

document.fonts?.ready?.then(() => {
  for (const entry of renderedExampleCards) {
    if (entry.canvas.isConnected) {
      drawPoster(entry.canvas, entry.data, entry.layout, entry.palette, 2)
    }
  }
})

function wireExampleCardClick(card, blog) {
  card.onclick = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    const readyFeed = exampleFeeds.get(blog)
    if (readyFeed) {
      show(readyFeed, `${blog}@${REPORT_YEAR}`, { push: true, fromShareLink: true, rawInput: blog })
      return
    }
    submit({ push: true, fromShareLink: true, rawTarget: blog })
  }
}

function buildExampleCard(item, index, bootCard = null) {
  const blog = item.blog.trim()
  const host = (typeof item.host === 'string' && item.host.trim()) || blog
  const label = typeof item.label === 'string' ? item.label.trim() : ''
  const style = EXAMPLE_STYLES[index % EXAMPLE_STYLES.length]
  const href = `${location.pathname}?blog=${encodeURIComponent(blog)}&year=${encodeURIComponent(REPORT_YEAR)}`
  const ariaLabel = `播放 ${label || host} 的 ${REPORT_YEAR} 年报`

  if (bootCard) {
    const canvas = bootCard.querySelector('canvas')
    const skelTip = bootCard.querySelector('.sample-skel-tip')
    const skelName = bootCard.querySelector('.skel-name')
    const skelHost = bootCard.querySelector('.skel-host')
    if (canvas && skelTip) {
      bootCard.removeAttribute('aria-hidden')
      bootCard.removeAttribute('tabindex')
      bootCard.href = href
      bootCard.setAttribute('aria-label', ariaLabel)
      bootCard.style.setProperty('--order', index)
      if (skelName) skelName.textContent = label || host
      if (skelHost) skelHost.textContent = host
      wireExampleCardClick(bootCard, blog)
      return {
        card: bootCard,
        canvas,
        skelTip,
        blog,
        host,
        label,
        style,
        embeddedFeed: item.feed && typeof item.feed === 'object' ? item.feed : null,
      }
    }
  }

  const card = document.createElement('a')
  card.className = 'sample is-loading'
  card.style.setProperty('--order', index)
  card.href = href
  card.setAttribute('aria-label', ariaLabel)

  const frame = document.createElement('div')
  frame.className = 'sample-frame'

  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  frame.appendChild(canvas)

  const placeholder = document.createElement('div')
  placeholder.className = 'sample-placeholder'
  placeholder.setAttribute('aria-hidden', 'true')
  const skelHead = document.createElement('div')
  skelHead.className = 'sample-skel-head'
  const skelAvatar = document.createElement('span')
  skelAvatar.className = 'skel-avatar'
  const skelLines = document.createElement('span')
  skelLines.className = 'skel-lines'
  const skelName = document.createElement('span')
  skelName.className = 'skel-name'
  skelName.textContent = label || host
  const skelHost = document.createElement('span')
  skelHost.className = 'skel-host'
  skelHost.textContent = host
  skelLines.append(skelName, skelHost)
  skelHead.append(skelAvatar, skelLines)

  const skelBlocks = document.createElement('div')
  skelBlocks.className = 'sample-skel-blocks'
  skelBlocks.innerHTML = `<span class="skel-box lime"></span><span class="skel-box pink"></span>`
  const skelRow = document.createElement('div')
  skelRow.className = 'sample-skel-row'
  skelRow.innerHTML = `<span class="skel-mini"></span><span class="skel-mini"></span><span class="skel-mini"></span>`
  const skelTip = document.createElement('span')
  skelTip.className = 'sample-skel-tip'
  skelTip.textContent = `正在读取 ${REPORT_YEAR} 年报…`

  placeholder.append(skelHead, skelBlocks, skelRow, skelTip)
  frame.appendChild(placeholder)
  card.appendChild(frame)
  wireExampleCardClick(card, blog)

  return {
    card,
    canvas,
    skelTip,
    blog,
    host,
    label,
    style,
    embeddedFeed: item.feed && typeof item.feed === 'object' ? item.feed : null,
  }
}

async function hydrateExampleCard(slot) {
  try {
    let feed = slot.embeddedFeed
    if (feed) {
      if (feed.pending) feed = await completePendingBatches(feed, REPORT_YEAR)
      if (!feed.incomplete) writeCachedExampleFeed(slot.blog, feed)
    } else {
      feed = await fetchExampleFeed(slot.blog)
    }
    const data = summarize(feed, REPORT_YEAR)
    if (!data) throw new Error('No posts in target year')
    exampleFeeds.set(slot.blog, feed)
    // Paint immediately after inline avatar decodes (~2ms); font-ready listener redraws crisply if still loading
    await preloadAvatar(data)
    drawPoster(slot.canvas, data, slot.style.layout, slot.style.palette, 2)
    renderedExampleCards.push({
      canvas: slot.canvas,
      data,
      layout: slot.style.layout,
      palette: slot.style.palette,
    })
    const displayName = slot.label || data.title || slot.host
    slot.card.setAttribute(
      'aria-label',
      `播放 ${displayName} 的 ${data.year} 年报，${layoutNames[slot.style.layout]}版，年度称号${data.badge.name}`,
    )
    slot.card.classList.remove('is-loading', 'is-error')
  } catch {
    slot.card.classList.remove('is-loading')
    slot.card.classList.add('is-error')
    slot.skelTip.textContent = `点击查看 ${REPORT_YEAR} 年报`
  }
}

function renderExamples(items, { fromLocalSnapshot = false, forceReplace = false } = {}) {
  if (!examplesSection || !gallery) return
  const valid = Array.isArray(items)
    ? items.filter((it) => it && typeof it.blog === 'string' && it.blog.trim()).slice(0, MAX_SHOWCASE_DISPLAY)
    : []
  const nextListKey = valid.map((it) => `${it.blog.trim().toLowerCase()}|${it.label || ''}`).join(',')
  if (!valid.length) {
    cardObserver?.disconnect()
    cardObserver = null
    pendingLazySlots.clear()
    gallery.replaceChildren()
    renderedExampleCards.length = 0
    renderedExampleListKey = ''
    currentShownBlogs = []
    examplesSection.hidden = true
    return
  }
  // If we already painted the exact same ordered list from localStorage on frame 1 and all visible cards succeeded,
  // silently refresh in-memory/localStorage feeds without tearing down the DOM or causing visual flicker.
  if (
    !forceReplace &&
    !fromLocalSnapshot &&
    renderedExampleListKey &&
    renderedExampleListKey === nextListKey &&
    gallery.children.length === valid.length &&
    !gallery.querySelector('.sample.is-loading:not([data-lazy="1"]), .sample.is-error')
  ) {
    for (const item of valid) {
      if (item.feed && typeof item.feed === 'object') {
        const blog = item.blog.trim()
        const pendingSlot = pendingLazySlots.get(blog.toLowerCase())
        if (pendingSlot) pendingSlot.embeddedFeed = item.feed
        if (!item.feed.pending && !item.feed.incomplete) {
          exampleFeeds.set(blog, item.feed)
          writeCachedExampleFeed(blog, item.feed)
        }
      }
    }
    return
  }

  cardObserver?.disconnect()
  cardObserver = null
  pendingLazySlots.clear()

  // Reuse initial boot skeleton cards in-place to guarantee zero CLS and zero animation flicker
  const bootCards = !forceReplace && !renderedExampleListKey
    ? Array.from(gallery.children).filter((el) => el.classList.contains('is-boot'))
    : []

  renderedExampleCards.length = 0
  renderedExampleListKey = nextListKey
  currentShownBlogs = valid.map((it) => it.blog.trim())
  gallery.dataset.count = String(valid.length)

  let slots
  if (bootCards.length > 0 && bootCards.length === gallery.children.length) {
    slots = valid.map((item, i) => buildExampleCard(item, i, bootCards[i] || null))
    // Remove excess boot skeletons if live list is smaller than default placeholder count
    for (let i = valid.length; i < bootCards.length; i += 1) {
      bootCards[i].remove()
    }
    // Append additional cards beyond initial boot skeleton count
    if (slots.length > bootCards.length) {
      const frag = document.createDocumentFragment()
      for (let i = bootCards.length; i < slots.length; i += 1) frag.appendChild(slots[i].card)
      gallery.appendChild(frag)
    }
  } else {
    gallery.replaceChildren()
    slots = valid.map((item, i) => buildExampleCard(item, i))
    const frag = document.createDocumentFragment()
    for (const slot of slots) frag.appendChild(slot.card)
    gallery.appendChild(frag)
  }
  examplesSection.hidden = false

  // Eagerly hydrate top 6 cards (2 full desktop rows / 3 mobile rows); lazy-draw remaining cards below the fold
  if (typeof IntersectionObserver !== 'undefined' && slots.length > 6) {
    const slotByCard = new Map()
    cardObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const slot = slotByCard.get(entry.target)
          if (!slot) continue
          slotByCard.delete(entry.target)
          pendingLazySlots.delete(slot.blog.toLowerCase())
          delete slot.card.dataset.lazy
          cardObserver?.unobserve(entry.target)
          hydrateExampleCard(slot)
        }
      },
      { rootMargin: '280px 0px' },
    )
    for (let i = 0; i < slots.length; i += 1) {
      if (i < 6) {
        hydrateExampleCard(slots[i])
      } else {
        slots[i].card.dataset.lazy = '1'
        slotByCard.set(slots[i].card, slots[i])
        pendingLazySlots.set(slots[i].blog.toLowerCase(), slots[i])
        cardObserver.observe(slots[i].card)
      }
    }
  } else {
    for (const slot of slots) hydrateExampleCard(slot)
  }
}

async function shuffleExamples() {
  if (!shuffleBtn || shufflingExamples) return
  shufflingExamples = true
  shuffleBtn.disabled = true
  shuffleBtn.setAttribute('aria-busy', 'true')
  try {
    const params = new URLSearchParams({ mode: 'random' })
    if (currentShownBlogs.length) params.set('exclude', currentShownBlogs.join(','))
    const res = await fetch(`/api/config?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (!res.ok) return
    const payload = await res.json()
    updateShowcaseMeta({
      totalShowcase: payload?.totalShowcase,
      openedCount: payload?.openedCount,
    })
    if (Array.isArray(payload?.examples) && payload.examples.length) {
      renderExamples(payload.examples, { forceReplace: true })
    }
  } catch {
    // Keep existing cards visible if shuffle request fails
  } finally {
    shufflingExamples = false
    shuffleBtn.disabled = false
    shuffleBtn.removeAttribute('aria-busy')
  }
}

if (shuffleBtn) {
  shuffleBtn.onclick = () => shuffleExamples()
}

async function loadExamples({ force = false } = {}) {
  if ((!force && examplesLoaded) || !examplesSection || !gallery) return
  examplesLoaded = true
  showcaseNeedsRefresh = false

  // Instant 0ms first-frame paint on repeat visits using cached snapshot while /api/config refreshes in parallel
  if (!force) {
    const snapshot = readCachedExampleSnapshot()
    if (snapshot) {
      syncWorthLink(snapshot.worthUrl)
    }
    if (snapshot?.items?.length) {
      const hydratedLocal = snapshot.items.map((it) => {
        const feed = readCachedExampleFeed(it.blog)
        return feed ? { ...it, feed } : it
      })
      if (hydratedLocal.some((it) => it.feed)) {
        updateShowcaseMeta(snapshot)
        renderExamples(hydratedLocal, { fromLocalSnapshot: true })
      }
    }
  }

  try {
    let payload = null
    if (!force && window.__wrappedConfigPromise) {
      const p = window.__wrappedConfigPromise
      window.__wrappedConfigPromise = null
      payload = await p
    }
    if (!payload) {
      const res = await fetch('/api/config', {
        headers: { Accept: 'application/json' },
        ...(force ? { cache: 'no-store' } : {}),
      })
      if (!res.ok) {
        if (!renderedExampleListKey) renderExamples([])
        return
      }
      payload = await res.json()
    }
    const worthUrl = typeof payload?.worthUrl === 'string' ? payload.worthUrl.trim() : ''
    const meta = {
      totalShowcase: Number.isInteger(payload?.totalShowcase)
        ? payload.totalShowcase
        : Array.isArray(payload?.examples)
          ? payload.examples.length
          : 0,
      openedCount: Number.isInteger(payload?.openedCount) ? payload.openedCount : null,
      worthUrl,
    }
    syncWorthLink(worthUrl)
    updateShowcaseMeta(meta)
    writeCachedExampleSnapshot(payload?.examples, meta)
    renderExamples(payload?.examples, { forceReplace: force })
  } catch {
    if (!renderedExampleListKey) renderExamples([])
  }
}
function showError(message) {
  error.textContent = message
  error.hidden = false
}
function reportUrl(result, rawInput = '') {
  const blog = shareableBlogParam(rawInput)
  if (!blog) return location.pathname + '#report'
  return `${location.pathname}?blog=${encodeURIComponent(blog)}&year=${encodeURIComponent(result.year)}`
}

function show(feed, key, { push = true, replace = false, fromShareLink = false, rawInput = '' } = {}) {
  source = key
  lastFeed = feed
  const result = summarize(feed, REPORT_YEAR)
  if (!result) {
    showError(`暂未找到 ${REPORT_YEAR} 年的公开文章，请确认博客今年有更新或检查地址是否正确。`)
    return
  }
  error.hidden = true
  present(result, { push, replace, fromShareLink, rawInput: rawInput || url.value.trim() })
}

function present(result, { push = true, replace = false, fromShareLink = false, rawInput = '' } = {}) {
  const targetUrl = reportUrl(result, rawInput)
  if (push) history.pushState({ story: true }, '', targetUrl)
  else if (replace) history.replaceState(null, '', targetUrl)
  const blogSlug = shareableBlogParam(rawInput)
  const shareUrl = blogSlug ? new URL(targetUrl, location.origin).href : ''
  $('landing').inert = true
  closeStory = openStory(result, ({ clearInput = false, focusInput = false } = {}) => {
    const afterExit = () => {
      if (clearInput) {
        url.value = ''
        source = ''
        error.hidden = true
      }
      if (focusInput) url.focus()
    }
    if (history.state?.story) {
      if (clearInput || focusInput) window.addEventListener('popstate', afterExit, { once: true })
      history.back()
    } else {
      history.replaceState(null, '', location.pathname)
      syncRoute()
      afterExit()
    }
  }, {
    shareUrl,
    blogSlug,
    fromShareLink,
    onShowcaseChange(showcased) {
      if (lastFeed) lastFeed.showcased = Boolean(showcased)
      try { localStorage.removeItem(EXAMPLES_LIST_KEY) } catch {}
      examplesLoaded = false
      showcaseNeedsRefresh = true
      renderedExampleListKey = ''
    },
    onChallenge(slug) {
      if (!vsDialog || !vsDlgA || !vsDlgB) return
      vsDlgA.value = slug || ''
      vsDlgB.value = ''
      if (vsDlgErr) {
        vsDlgErr.textContent = ''
        vsDlgErr.hidden = true
      }
      vsDialog.showModal()
      requestAnimationFrame(() => vsDlgB.focus())
    },
  })
}

async function fetchFeedForVs(rawTarget, { signal, onProgress } = {}) {
  const slug = shareableBlogParam(rawTarget) || rawTarget.trim()
  const key = slug.toLowerCase()
  const cachedMem =
    exampleFeeds.get(slug) ||
    exampleFeeds.get(key) ||
    (source === `${rawTarget}@${REPORT_YEAR}` || source === `${slug}@${REPORT_YEAR}` ? lastFeed : null)
  if (cachedMem && !cachedMem.pending) {
    onProgress?.(95, '已命中缓存…')
    return cachedMem
  }
  const feed = await fetchReportViaBackend(rawTarget, REPORT_YEAR, signal, onProgress, { refresh: false })
  if (slug) exampleFeeds.set(slug, feed)
  return feed
}

function startVs(rawA, rawB, { push = true } = {}) {
  const a = String(rawA || '').trim()
  const b = String(rawB || '').trim()
  if (!a || !b) return
  const slugA = shareableBlogParam(a) || a
  const slugB = shareableBlogParam(b) || b
  controller?.abort()
  closeStory?.()
  closeStory = null
  closeVs?.()
  closeVs = null
  if (vsDialog?.open) vsDialog.close()

  const targetPath = buildVsPath(location.pathname, slugA, slugB)
  if (push) history.pushState({ vs: true }, '', targetPath)

  closeVs = openVsPage(
    { leftInput: a, rightInput: b },
    {
      fetchFeed: fetchFeedForVs,
      onHome() {
        history.pushState(null, '', location.pathname)
        syncRoute()
      },
      onCompare(nextA, nextB) {
        startVs(nextA, nextB, { push: true })
      },
      onOpenBlog(slug) {
        const cached = exampleFeeds.get(slug)
        if (cached) {
          closeVs?.()
          closeVs = null
          show(cached, `${slug}@${REPORT_YEAR}`, { push: true, fromShareLink: true, rawInput: slug })
          return
        }
        const target = `${location.pathname}?blog=${encodeURIComponent(slug)}&year=${REPORT_YEAR}`
        history.pushState({ story: true }, '', target)
        syncRoute()
      },
    },
  )
}

function wireVsEntryForm(formEl, inputA, inputB, errEl, { onBeforeStart = null } = {}) {
  if (!formEl || !inputA || !inputB) return
  const clearErr = () => {
    if (errEl) {
      errEl.textContent = ''
      errEl.hidden = true
    }
  }
  inputA.addEventListener('input', clearErr)
  inputB.addEventListener('input', clearErr)
  formEl.onsubmit = (event) => {
    event.preventDefault()
    const a = inputA.value.trim()
    const b = inputB.value.trim()
    if (!a || !b) {
      if (errEl) {
        errEl.textContent = '请输入两个博客地址后再开始对战。'
        errEl.hidden = false
      }
      if (!a) inputA.focus()
      else inputB.focus()
      return
    }
    const normA = (shareableBlogParam(a) || a).toLowerCase()
    const normB = (shareableBlogParam(b) || b).toLowerCase()
    if (normA === normB) {
      if (errEl) {
        errEl.textContent = '请输入两个不同的博客地址。'
        errEl.hidden = false
      }
      inputB.focus()
      return
    }
    onBeforeStart?.()
    startVs(a, b, { push: true })
  }
}

wireVsEntryForm(vsForm, vsInputA, vsInputB, vsErr)
wireVsEntryForm(vsDialogForm, vsDlgA, vsDlgB, vsDlgErr, {
  onBeforeStart: () => vsDialog?.close(),
})

if (navVs) {
  navVs.onclick = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    $('vs-entry')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setTimeout(() => vsInputA?.focus({ preventScroll: true }), 320)
  }
}

function syncRoute() {
  controller?.abort()
  closeStory?.()
  closeStory = null
  closeVs?.()
  closeVs = null
  if (vsDialog?.open) vsDialog.close()
  $('landing').inert = false
  const vsPair = parseVsParams(location.search)
  if (vsPair) {
    startVs(vsPair.left, vsPair.right, { push: false })
    return
  }
  const params = new URLSearchParams(location.search)
  const blogParam = (params.get('blog') || params.get('url') || '').trim()
  const wantRefresh = params.get('refresh') === '1'
  if (blogParam) {
    url.value = blogParam
    const cacheKey = `${blogParam}@${REPORT_YEAR}`
    if (!wantRefresh && cacheKey === source && lastFeed) {
      const data = summarize(lastFeed, REPORT_YEAR)
      if (data) present(data, { push: false, fromShareLink: true, rawInput: blogParam })
    } else if (!wantRefresh && exampleFeeds.has(blogParam)) {
      show(exampleFeeds.get(blogParam), cacheKey, { push: false, fromShareLink: true, rawInput: blogParam })
    } else {
      submit({ push: false, replace: wantRefresh, fromShareLink: true, refresh: wantRefresh })
    }
    return
  }
  if (location.hash === '#report') {
    const data = lastFeed && summarize(lastFeed, REPORT_YEAR)
    if (data) present(data, { push: false })
    else history.replaceState(null, '', location.pathname)
  } else if (location.hash.startsWith('#demo')) {
    history.replaceState(null, '', location.pathname)
  }
  loadExamples({ force: showcaseNeedsRefresh })
}
window.addEventListener('popstate', syncRoute)

function busy(isBusy) {
  form.setAttribute('aria-busy', String(isBusy))
  $('submit').querySelector('span').textContent = isBusy ? '取消' : '翻开 ' + REPORT_YEAR
  url.readOnly = isBusy
}
async function completePendingBatches(feed, targetYear, signal, onProgress, { refresh = false } = {}) {
  return completeWrappedFeed(feed, {
    targetYear,
    signal,
    onProgress,
    executeBatch: async (payload) => {
      const res = await fetch('/api/articles', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(refresh ? { ...payload, refresh: true } : payload),
      })
      if (!res.ok) throw new Error(`Batch HTTP ${res.status}`)
      return res.json()
    },
  })
}

async function fetchReportViaBackend(targetUrl, targetYear, signal, onProgress, { refresh = false } = {}) {
  const endpoint = `/api/report?url=${encodeURIComponent(targetUrl)}&year=${encodeURIComponent(targetYear)}&stream=1${refresh ? '&refresh=1' : ''}`
  const response = await fetch(endpoint, {
    method: 'GET',
    signal,
    headers: { Accept: 'text/event-stream, application/json' }
  })
  const contentType = response.headers.get('content-type') || ''
  if (!response.ok || contentType.includes('application/json')) {
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload.error || '暂时无法读取博客，请检查地址后重试。')
    if (payload.report?.wrappedFeed) {
      return completePendingBatches(payload.report.wrappedFeed, targetYear, signal, onProgress, { refresh })
    }
    throw new Error('后端返回数据不完整，请重试。')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finalFeed = null
  let streamError = null

  function handleBlock(block) {
    let eventName = 'message'
    const dataLines = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (!dataLines.length) return
    let payload
    try { payload = JSON.parse(dataLines.join('\n')) } catch { return }
    if (eventName === 'progress') {
      onProgress?.(payload.percent, payload.message)
    } else if (eventName === 'complete') {
      finalFeed = payload.report?.wrappedFeed || null
    } else if (eventName === 'error') {
      streamError = payload.error || '无法分析该博客网址'
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split(/\r?\n\r?\n/)
    buffer = parts.pop() || ''
    for (const part of parts) handleBlock(part)
  }
  if (buffer.trim()) handleBlock(buffer)
  if (streamError) throw new Error(streamError)
  if (!finalFeed) throw new Error('读取中断了，请稍后再试。')
  return completePendingBatches(finalFeed, targetYear, signal, onProgress, { refresh })
}

async function submit({ push = true, replace = false, fromShareLink = false, rawTarget = '', refresh = false } = {}) {
  if (controller) return controller.abort()
  const key = (rawTarget || url.value).trim()
  if (!key) {
    showError('请先输入博客地址。')
    return url.focus()
  }
  const cacheKey = `${key}@${REPORT_YEAR}`
  if (!refresh && cacheKey === source && lastFeed) {
    return show(lastFeed, cacheKey, { push, replace, fromShareLink, rawInput: key })
  }
  error.hidden = true
  controller = new AbortController()
  busy(true)
  const loader = prologue(REPORT_YEAR, () => controller.abort(), controller.signal)
  $('landing').inert = true
  try {
    const result = await fetchReportViaBackend(key, REPORT_YEAR, controller.signal, (pct, msg) => {
      loader.setProgress?.(pct, msg)
    }, { refresh })
    await loader.finish()
    if (controller.signal.aborted) return
    if (refresh && !result.incomplete) {
      const slug = shareableBlogParam(key)
      if (slug) {
        if (exampleFeeds.has(slug)) exampleFeeds.set(slug, result)
        writeCachedExampleFeed(slug, result)
      }
    }
    show(result, cacheKey, { push, replace, fromShareLink, rawInput: key })
  } catch (e) {
    if (e.name !== 'AbortError') showError(e.message || '读取失败，请检查网络连接后重试。')
  } finally {
    loader.dispose()
    if (!closeStory) $('landing').inert = false
    controller = null
    busy(false)
  }
}
form.onsubmit = event => {
  event.preventDefault()
  submit({ refresh: true })
}
url.oninput = () => {
  error.hidden = true
  source = ''
}
syncRoute()
