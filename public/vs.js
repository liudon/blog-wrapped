/**
 * Blog Wrapped 2026 Head-to-Head (`/?vs=a,b`) interactive page controller.
 * Reuses the single-blog report pipeline and renders a clean, Git-Wrapped-inspired
 * single-scroll comparison page with 5-palette × 3-size shareable VS poster export.
 */

import { avatar } from './poster.js'
import { shareableBlogParam, summarize } from './stats.js'
import { buildVsPath, compareBlogs } from './vs-core.js'
import { drawVsPoster, vsPalettes, vsSizes } from './vs-poster.js'

const REPORT_YEAR = 2026

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function attachAvatar(summary, onReady) {
  if (!summary?.avatar) return
  if (summary._avatarImg?.complete && summary._avatarImg.naturalWidth > 0) return
  const img = new Image()
  img.decoding = 'async'
  img.addEventListener('load', () => onReady?.(), { once: true })
  img.src = summary.avatar
  summary._avatarImg = img
  if (img.complete && img.naturalWidth > 0) onReady?.()
}

function mountAvatarBox(slot, summary) {
  if (!slot) return
  if (summary.avatar) {
    const img = document.createElement('img')
    img.alt = ''
    img.src = summary.avatar
    img.onerror = () => img.replaceWith(avatar(summary))
    slot.replaceChildren(img)
  } else {
    slot.replaceChildren(avatar(summary))
  }
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return true
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
  document.body.append(ta)
  ta.select()
  const ok = document.execCommand?.('copy')
  ta.remove()
  return Boolean(ok)
}

function safeFileSlug(host) {
  return String(host || 'blog')
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'blog'
}

export function openVsPage(
  { leftInput, rightInput },
  { fetchFeed, onHome, onCompare, onOpenBlog },
) {
  const container = document.getElementById('vs')
  const landing = document.getElementById('landing')
  if (!container) return () => {}

  const priorTitle = document.title
  const controller = new AbortController()
  let disposed = false
  let downloadTimer = null
  let copyTimer = null

  if (landing) {
    landing.hidden = true
    landing.inert = true
  }
  container.hidden = false
  window.scrollTo({ top: 0, behavior: 'instant' })

  const slugA = shareableBlogParam(leftInput) || leftInput.trim()
  const slugB = shareableBlogParam(rightInput) || rightInput.trim()
  document.title = `${slugA} vs ${slugB} · 2026 博客对战`

  function wireNavAndFooter() {
    container.querySelectorAll('[data-vs-home]').forEach((el) => {
      el.onclick = (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
        e.preventDefault()
        onHome?.()
      }
    })
  }

  function wirePairForm(formEl) {
    if (!formEl) return
    const inputA = formEl.querySelector('input[name="a"]')
    const inputB = formEl.querySelector('input[name="b"]')
    const errEl = formEl.querySelector('.vs-form-error')
    const clearErr = () => {
      if (errEl) {
        errEl.textContent = ''
        errEl.hidden = true
      }
    }
    inputA?.addEventListener('input', clearErr)
    inputB?.addEventListener('input', clearErr)
    formEl.onsubmit = (e) => {
      e.preventDefault()
      const a = (inputA?.value || '').trim()
      const b = (inputB?.value || '').trim()
      if (!a || !b) {
        if (errEl) {
          errEl.textContent = '请输入两个博客地址后再开始对战。'
          errEl.hidden = false
        }
        if (!a) inputA?.focus()
        else inputB?.focus()
        return
      }
      const normA = (shareableBlogParam(a) || a).toLowerCase()
      const normB = (shareableBlogParam(b) || b).toLowerCase()
      if (normA === normB) {
        if (errEl) {
          errEl.textContent = '请输入两个不同的博客地址。'
          errEl.hidden = false
        }
        inputB?.focus()
        return
      }
      onCompare?.(a, b)
    }
  }

  function renderNav() {
    return `
      <header class="vs-nav">
        <a href="./" class="vs-brand" data-vs-home aria-label="Blog Wrapped 首页">
          <img src="./logo.svg" alt=""><span>Blog Wrapped</span>
        </a>
        <a href="./" class="vs-nav-cta" data-vs-home>生成我的年报 →</a>
      </header>
    `
  }

  function renderFooter() {
    return `
      <footer class="vs-foot">
        <span>© ${REPORT_YEAR} BLOG WRAPPED</span>
        <div class="vs-foot-links">
          <a href="./" data-vs-home>首页</a>
          <a href="https://liudon.com" target="_blank" rel="noopener noreferrer">流动</a>
          <a href="https://github.com/liudon/blog-wrapped" target="_blank" rel="noopener noreferrer">GitHub</a>
        </div>
      </footer>
    `
  }

  function renderPairFormHtml(valA = '', valB = '') {
    return `
      <section class="vs-again" aria-labelledby="vs-again-title">
        <p class="vs-eyebrow" id="vs-again-title">再比一组 · TRY ANOTHER PAIR</p>
        <form class="vs-pair-form" novalidate>
          <div class="vs-pair-inputs">
            <input name="a" type="url" value="${esc(valA)}" placeholder="输入你的博客" aria-label="第一个博客地址" autocapitalize="off" spellcheck="false" autocomplete="url" maxlength="2048" required>
            <span class="vs-pair-sep" aria-hidden="true">vs</span>
            <input name="b" type="url" value="${esc(valB)}" placeholder="朋友的博客" aria-label="第二个博客地址" autocapitalize="off" spellcheck="false" autocomplete="url" maxlength="2048" required>
          </div>
          <button type="submit" class="vs-compare-btn">开始对战 →</button>
          <p class="vs-form-error" role="alert" hidden></p>
        </form>
      </section>
    `
  }

  // 1. Render lightweight dual-loading state
  container.innerHTML = `
    <div class="vs-shell">
      ${renderNav()}
      <main class="vs-loading-stage">
        <p class="vs-eyebrow">HEAD TO HEAD · ${REPORT_YEAR}</p>
        <div class="vs-loading-card">
          <div class="vs-loading-pair">
            <div class="vs-loading-side" data-side="left">
              <strong>${esc(slugA)}</strong>
              <span class="vs-loading-status">正在读取年报…</span>
              <div class="vs-loading-bar"><i></i></div>
            </div>
            <span class="vs-badge-circle small" aria-hidden="true">VS</span>
            <div class="vs-loading-side" data-side="right">
              <strong>${esc(slugB)}</strong>
              <span class="vs-loading-status">正在读取年报…</span>
              <div class="vs-loading-bar"><i></i></div>
            </div>
          </div>
          <button type="button" class="vs-cancel-btn" data-vs-home>取消返回</button>
        </div>
      </main>
      ${renderFooter()}
    </div>
  `
  wireNavAndFooter()

  const setSideStatus = (side, text, pct) => {
    const el = container.querySelector(`.vs-loading-side[data-side="${side}"]`)
    if (!el) return
    const status = el.querySelector('.vs-loading-status')
    const bar = el.querySelector('.vs-loading-bar i')
    if (status && text) status.textContent = text
    if (bar && Number.isFinite(pct)) {
      bar.style.width = `${Math.max(8, Math.min(100, Math.round(pct)))}%`
    }
  }

  function renderError(message) {
    if (disposed) return
    container.innerHTML = `
      <div class="vs-shell">
        ${renderNav()}
        <main class="vs-error-stage">
          <p class="vs-eyebrow">HEAD TO HEAD · ${REPORT_YEAR}</p>
          <div class="vs-error-card" role="alert">
            <h1>暂时无法生成这场对决</h1>
            <p>${esc(message)}</p>
          </div>
          ${renderPairFormHtml(slugA, slugB)}
        </main>
        ${renderFooter()}
      </div>
    `
    wireNavAndFooter()
    wirePairForm(container.querySelector('.vs-pair-form'))
  }

  function renderResult(vs, resolvedSlugA, resolvedSlugB) {
    if (disposed) return
    document.title = `${vs.left.title} vs ${vs.right.title} · 2026 博客对战`
    const sharePath = buildVsPath(location.pathname, resolvedSlugA, resolvedSlugB)
    const shareUrl = new URL(sharePath, location.origin).href
    const leftStoryHref = `${location.pathname}?blog=${encodeURIComponent(resolvedSlugA)}&year=${REPORT_YEAR}`
    const rightStoryHref = `${location.pathname}?blog=${encodeURIComponent(resolvedSlugB)}&year=${REPORT_YEAR}`

    const rowsHtml = vs.rows
      .map((row) => {
        const leftPct = (row.leftRatio * 100).toFixed(2)
        const rightPct = ((1 - row.leftRatio) * 100).toFixed(2)
        const leftCls = row.winner === 'left' ? 'is-win' : row.winner === 'right' ? 'is-lose' : 'is-tie'
        const rightCls = row.winner === 'right' ? 'is-win' : row.winner === 'left' ? 'is-lose' : 'is-tie'
        const leftSegCls = row.winner === 'left' ? 'seg-win' : row.winner === 'tie' ? 'seg-tie' : 'seg-lose'
        const rightSegCls = row.winner === 'right' ? 'seg-win' : row.winner === 'tie' ? 'seg-tie' : 'seg-lose'
        const hasSplit = row.leftRatio > 0 && row.leftRatio < 1
        return `
          <div class="vs-row">
            <div class="vs-row-vals">
              <span class="vs-val left ${leftCls}">${esc(row.leftDisplay)}</span>
              <span class="vs-metric-label">${esc(row.label)}</span>
              <span class="vs-val right ${rightCls}">${esc(row.rightDisplay)}</span>
            </div>
            <div class="vs-track${hasSplit ? ' has-split' : ''}" aria-hidden="true">
              ${row.leftRatio > 0 ? `<span class="vs-seg ${leftSegCls}" style="width:${leftPct}%"></span>` : ''}
              ${row.leftRatio < 1 ? `<span class="vs-seg ${rightSegCls}" style="width:${rightPct}%"></span>` : ''}
            </div>
          </div>
        `
      })
      .join('')

    const bonusHtml = vs.bonus
      .map(
        (b) => `
        <div class="vs-bonus-row">
          <span class="vs-bonus-val left">${esc(b.leftDisplay)}</span>
          <span class="vs-metric-label">${esc(b.label)}</span>
          <span class="vs-bonus-val right">${esc(b.rightDisplay)}</span>
        </div>
      `,
      )
      .join('')

    const swatchesHtml = vsPalettes
      .map(
        (p, idx) => `
        <button type="button" class="vs-swatch" data-palette="${idx}" aria-label="${esc(p.name)}" aria-pressed="${idx === 0 ? 'true' : 'false'}" style="--swatch:${p.swatch}"></button>
      `,
      )
      .join('')

    const sizesHtml = vsSizes
      .map(
        (s, idx) => `
        <button type="button" class="vs-size-btn" data-size="${s.id}" aria-pressed="${idx === 0 ? 'true' : 'false'}">
          <strong>${esc(s.label)}</strong>
          <span>${esc(s.sub)}</span>
        </button>
      `,
      )
      .join('')

    const footnote = vs.hasPartialWords
      ? '带进度条的四项计入胜负比分。部分博客仅公开摘要或未完整抓取，字数按可见内容估算。'
      : '带进度条的四项计入胜负比分。'

    container.innerHTML = `
      <div class="vs-shell">
        ${renderNav()}
        <main class="vs-main">
          <section class="vs-hero">
            <p class="vs-eyebrow">HEAD TO HEAD · ${vs.year}</p>
            <div class="vs-duel">
              <div class="vs-fighter${vs.overallWinner === 'left' ? ' is-winner' : ''}">
                <div class="vs-avatar-wrap">
                  ${vs.overallWinner === 'left' ? '<span class="vs-winner-pill">WINNER</span>' : ''}
                  <div class="vs-avatar-box" data-avatar="left"></div>
                </div>
                <a href="${esc(leftStoryHref)}" class="vs-fighter-link" data-open-side="left" title="查看 ${esc(vs.left.title)} 的完整年报">
                  <strong>${esc(vs.left.title)}</strong>
                  <span>${esc(vs.left.host)}</span>
                </a>
              </div>

              <span class="vs-badge-circle" aria-hidden="true">VS</span>

              <div class="vs-fighter${vs.overallWinner === 'right' ? ' is-winner' : ''}">
                <div class="vs-avatar-wrap">
                  ${vs.overallWinner === 'right' ? '<span class="vs-winner-pill">WINNER</span>' : ''}
                  <div class="vs-avatar-box" data-avatar="right"></div>
                </div>
                <a href="${esc(rightStoryHref)}" class="vs-fighter-link" data-open-side="right" title="查看 ${esc(vs.right.title)} 的完整年报">
                  <strong>${esc(vs.right.title)}</strong>
                  <span>${esc(vs.right.host)}</span>
                </a>
              </div>
            </div>

            <h1 class="vs-headline">${esc(vs.headline)}</h1>
            <div class="vs-score-pill">${esc(vs.scorePill)}</div>
          </section>

          <hr class="vs-divider">

          <section class="vs-scoreboard" aria-labelledby="vs-score-title">
            <p class="vs-eyebrow" id="vs-score-title">THE SCOREBOARD · 计分板</p>
            <div class="vs-rows">${rowsHtml}</div>
            <div class="vs-bonus">${bonusHtml}</div>
            <p class="vs-footnote">${esc(footnote)}</p>
          </section>

          <hr class="vs-divider">

          <section class="vs-share" aria-labelledby="vs-share-title">
            <p class="vs-eyebrow" id="vs-share-title">SHARE THE CARD · 分享战报</p>
            <p class="vs-share-lead">挑一款喜欢的配色和尺寸，保存图片或复制对战链接发给朋友。</p>

            <div class="vs-share-card">
              <div class="vs-preview-stage is-story">
                <img class="vs-preview-img" alt="${esc(vs.left.title)} vs ${esc(vs.right.title)} ${vs.year} 博客对战海报">
              </div>

              <div class="vs-swatches" role="group" aria-label="选择卡片配色">
                ${swatchesHtml}
              </div>

              <div class="vs-sizes" role="group" aria-label="选择导出尺寸">
                ${sizesHtml}
              </div>

              <div class="vs-share-actions">
                <button type="button" class="vs-btn-download">保存竖版图片</button>
                <button type="button" class="vs-btn-copy">复制对战链接</button>
              </div>
            </div>
          </section>

          <hr class="vs-divider">

          ${renderPairFormHtml('', '')}
        </main>
        ${renderFooter()}
      </div>
    `

    wireNavAndFooter()
    wirePairForm(container.querySelector('.vs-pair-form'))

    // Mount hero avatars
    mountAvatarBox(container.querySelector('[data-avatar="left"]'), vs.left)
    mountAvatarBox(container.querySelector('[data-avatar="right"]'), vs.right)

    // Clicking either blogger's name opens their full single Wrapped report
    container.querySelector('[data-open-side="left"]')?.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
      e.preventDefault()
      onOpenBlog?.(resolvedSlugA)
    })
    container.querySelector('[data-open-side="right"]')?.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
      e.preventDefault()
      onOpenBlog?.(resolvedSlugB)
    })

    // Interactive VS share poster preview & export
    let paletteIndex = 0
    let sizeId = 'story'
    const workCanvas = document.createElement('canvas')
    const previewStage = container.querySelector('.vs-preview-stage')
    const previewImg = container.querySelector('.vs-preview-img')
    const downloadBtn = container.querySelector('.vs-btn-download')
    const copyBtn = container.querySelector('.vs-btn-copy')
    const swatchBtns = [...container.querySelectorAll('.vs-swatch')]
    const sizeBtns = [...container.querySelectorAll('.vs-size-btn')]

    const paintPoster = () => {
      if (disposed || !previewImg) return
      drawVsPoster(workCanvas, vs, paletteIndex, sizeId)
      previewImg.src = workCanvas.toDataURL('image/png')
      previewStage.className = `vs-preview-stage is-${sizeId}`
      const sizeObj = vsSizes.find((s) => s.id === sizeId) || vsSizes[0]
      if (downloadBtn && !downloadTimer) {
        downloadBtn.textContent = `保存${sizeObj.label}图片`
      }
    }

    attachAvatar(vs.left, paintPoster)
    attachAvatar(vs.right, paintPoster)
    paintPoster()
    document.fonts?.ready?.then(() => {
      if (!disposed) paintPoster()
    })

    swatchBtns.forEach((btn, idx) => {
      btn.onclick = () => {
        paletteIndex = idx
        swatchBtns.forEach((b, j) => b.setAttribute('aria-pressed', String(j === idx)))
        paintPoster()
      }
    })

    sizeBtns.forEach((btn) => {
      btn.onclick = () => {
        sizeId = btn.dataset.size || 'story'
        sizeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.size === sizeId)))
        paintPoster()
      }
    })

    if (downloadBtn) {
      downloadBtn.onclick = () => {
        drawVsPoster(workCanvas, vs, paletteIndex, sizeId)
        const fileName = `blog-wrapped-vs-${safeFileSlug(vs.left.host)}-${safeFileSlug(vs.right.host)}-${vs.year}-${sizeId}.png`
        const a = document.createElement('a')
        a.download = fileName
        a.href = workCanvas.toDataURL('image/png')
        document.body.append(a)
        a.click()
        a.remove()
        const sizeObj = vsSizes.find((s) => s.id === sizeId) || vsSizes[0]
        downloadBtn.textContent = `${sizeObj.label}图片已保存 ✓`
        clearTimeout(downloadTimer)
        downloadTimer = setTimeout(() => {
          downloadTimer = null
          if (!disposed) {
            const cur = vsSizes.find((s) => s.id === sizeId) || vsSizes[0]
            downloadBtn.textContent = `保存${cur.label}图片`
          }
        }, 2000)
      }
    }

    if (copyBtn) {
      copyBtn.onclick = async () => {
        try {
          await copyText(shareUrl)
          copyBtn.textContent = '已复制对战链接 ✓'
          clearTimeout(copyTimer)
          copyTimer = setTimeout(() => {
            copyTimer = null
            if (!disposed) copyBtn.textContent = '复制对战链接'
          }, 2000)
        } catch {
          copyBtn.textContent = '请手动复制地址栏链接'
        }
      }
    }
  }

  // Fetch both blogs in parallel
  ;(async () => {
    const loadOne = async (raw, side) => {
      const feed = await fetchFeed(raw, {
        signal: controller.signal,
        onProgress: (pct, msg) => setSideStatus(side, msg, pct),
      })
      const summary = summarize(feed, REPORT_YEAR)
      if (!summary) {
        throw new Error(`「${raw}」暂未找到 ${REPORT_YEAR} 年的公开文章`)
      }
      setSideStatus(side, `已就绪 · ${summary.count} 篇`, 100)
      return { feed, summary, slug: shareableBlogParam(raw) || raw.trim() }
    }

    try {
      const [leftRes, rightRes] = await Promise.all([
        loadOne(leftInput, 'left'),
        loadOne(rightInput, 'right'),
      ])
      if (disposed || controller.signal.aborted) return
      const vs = compareBlogs(leftRes.summary, rightRes.summary)
      renderResult(vs, leftRes.slug, rightRes.slug)
    } catch (err) {
      if (disposed || err?.name === 'AbortError') return
      renderError(err?.message || '读取博客数据时出错，请检查地址后重试。')
    }
  })()

  return () => {
    disposed = true
    controller.abort()
    clearTimeout(downloadTimer)
    clearTimeout(copyTimer)
    container.hidden = true
    container.replaceChildren()
    if (landing) {
      landing.hidden = false
      landing.inert = false
    }
    document.title = priorTitle
  }
}
