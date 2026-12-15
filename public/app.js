import { summarize, shareableBlogParam } from './stats.js'
import { completeWrappedFeed } from './batch-runner.js'
import { openStory, prologue } from './story.js'

const REPORT_YEAR = 2026
const $ = id => document.getElementById(id)
const url = $('url')
const form = $('generate')
const error = $('error')
const help = $('help')

$('copyright').textContent = REPORT_YEAR
$('headline-year').textContent = $('cover-date').textContent = REPORT_YEAR
$('submit').querySelector('span').textContent = '翻开 ' + REPORT_YEAR

$('privacy').onclick = () => help.showModal()
help.querySelectorAll('button').forEach(btn => btn.onclick = () => help.close())
help.onclick = event => {
  if (event.target === help && !help.matches(':hover')) help.close()
}

let source = ''
let lastFeed = null
let controller
let closeStory
function showError(message) {
  error.textContent = message
  error.hidden = false
}
function reportUrl(result, rawInput = '') {
  const blog = shareableBlogParam(rawInput)
  if (!blog) return location.pathname + '#report'
  return `${location.pathname}?blog=${encodeURIComponent(blog)}&year=${encodeURIComponent(result.year)}`
}

function show(feed, key, { push = true, fromShareLink = false, rawInput = '' } = {}) {
  source = key
  lastFeed = feed
  const result = summarize(feed, REPORT_YEAR)
  if (!result) {
    showError(`暂未找到 ${REPORT_YEAR} 年的公开文章，请确认博客今年有更新或检查地址是否正确。`)
    return
  }
  error.hidden = true
  present(result, { push, fromShareLink, rawInput: rawInput || url.value.trim() })
}

function present(result, { push = true, fromShareLink = false, rawInput = '' } = {}) {
  const targetUrl = reportUrl(result, rawInput)
  if (push) history.pushState({ story: true }, '', targetUrl)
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
  }, { shareUrl, blogSlug, fromShareLink })
}

function syncRoute() {
  controller?.abort()
  closeStory?.()
  closeStory = null
  $('landing').inert = false
  const params = new URLSearchParams(location.search)
  const blogParam = (params.get('blog') || params.get('url') || '').trim()
  if (blogParam) {
    url.value = blogParam
    const cacheKey = `${blogParam}@${REPORT_YEAR}`
    if (cacheKey === source && lastFeed) {
      const data = summarize(lastFeed, REPORT_YEAR)
      if (data) present(data, { push: false, fromShareLink: true, rawInput: blogParam })
    } else {
      submit({ push: false, fromShareLink: true })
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
}
window.addEventListener('popstate', syncRoute)

function busy(isBusy) {
  form.setAttribute('aria-busy', String(isBusy))
  $('submit').querySelector('span').textContent = isBusy ? '取消' : '翻开 ' + REPORT_YEAR
  url.readOnly = isBusy
}
async function completePendingBatches(feed, targetYear, signal, onProgress) {
  return completeWrappedFeed(feed, {
    targetYear,
    signal,
    onProgress,
    executeBatch: async (payload) => {
      const res = await fetch('/api/articles', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) throw new Error(`Batch HTTP ${res.status}`)
      return res.json()
    },
  })
}

async function fetchReportViaBackend(targetUrl, targetYear, signal, onProgress) {
  const endpoint = `/api/report?url=${encodeURIComponent(targetUrl)}&year=${encodeURIComponent(targetYear)}&stream=1`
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
      return completePendingBatches(payload.report.wrappedFeed, targetYear, signal, onProgress)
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
  return completePendingBatches(finalFeed, targetYear, signal, onProgress)
}

async function submit({ push = true, fromShareLink = false } = {}) {
  if (controller) return controller.abort()
  const key = url.value.trim()
  if (!key) {
    showError('请先输入博客地址。')
    return url.focus()
  }
  const cacheKey = `${key}@${REPORT_YEAR}`
  if (cacheKey === source && lastFeed) return show(lastFeed, cacheKey, { push, fromShareLink, rawInput: key })
  error.hidden = true
  controller = new AbortController()
  busy(true)
  const loader = prologue(REPORT_YEAR, () => controller.abort(), controller.signal)
  $('landing').inert = true
  try {
    const result = await fetchReportViaBackend(key, REPORT_YEAR, controller.signal, (pct, msg) => {
      loader.setProgress?.(pct, msg)
    })
    await loader.finish()
    if (controller.signal.aborted) return
    show(result, cacheKey, { push, fromShareLink, rawInput: key })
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
  submit()
}
url.oninput = () => {
  error.hidden = true
  source = ''
}
syncRoute()
