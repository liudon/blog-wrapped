// Shared follow-up batch completion & completeness tracker used identically by:
// - Browser frontend (`public/app.js`) via POST `/api/articles`
// - Node CLI (`scripts/analyze-blog.mjs`) via `fetchArticleBatch`
// - Cohort ranking scanner (`scripts/crawl-cohort.mjs`) via `fetchArticleBatch`

import { mergeWrappedBatch } from './stats.js'

export function buildBatchJobs(pending, defaultBatchSize = 20) {
  if (!pending) return []
  if (Array.isArray(pending.batches) && pending.batches.length) {
    return pending.batches.map(b => ({
      mode: b.mode,
      items: Array.isArray(b.items) ? b.items : [],
      exp: b.exp,
      sig: b.sig,
    })).filter(b => b.items.length > 0)
  }
  const chunkSize = Math.max(1, Number(pending.batchSize) || defaultBatchSize)
  const rawBackfill = Array.isArray(pending.backfill) ? pending.backfill : []
  const normalBackfill = rawBackfill.filter(it => !(typeof it === 'object' && it && it.timestamp == null))
  const spikeBackfill = rawBackfill.filter(it => typeof it === 'object' && it && it.timestamp == null)
  const jobs = []
  for (const [mode, list] of [
    ['backfill', normalBackfill],
    ['backfill', spikeBackfill],
    ['hydrate', pending.hydrate || []],
  ]) {
    for (let i = 0; i < list.length; i += chunkSize) {
      const items = list.slice(i, i + chunkSize)
      if (items.length) jobs.push({ mode, items })
    }
  }
  return jobs
}

function isAbortError(err, signal) {
  return Boolean(signal?.aborted || err?.name === 'AbortError')
}

/**
 * Drains `feed.pending` through `executeBatch`, retries failed batches/items once,
 * merges results via `mergeWrappedBatch`, and computes accurate final completeness.
 */
export async function completeWrappedFeed(feed, { executeBatch, targetYear, signal, onProgress } = {}) {
  if (!feed) return feed
  const pending = feed.pending
  const year = pending?.year || Number(targetYear) || 2026

  if (!pending) {
    feed.completeness = feed.completeness || {
      complete: !feed.incomplete,
      truncated: Boolean(feed.incomplete),
      failedBackfill: 0,
      failedHydrate: 0,
      failedBatches: 0,
    }
    return feed
  }

  const jobs = buildBatchJobs(pending)
  const allowSpikeEarlyStop = pending.allowSpikeEarlyStop !== false
  let failedBackfill = Number(pending.phase1BlockedBackfill) || 0
  let failedHydrate = Number(pending.phase1BlockedHydrate) || 0
  let failedBatches = 0
  let skippedBackfill = 0

  const spikeInit = pending.spike || {}
  const spikeDetected = Boolean(spikeInit.spikeDetected)
  const spikeCandidates = Number(spikeInit.spikeCandidates) || 0
  let spikeChecked = Number(spikeInit.spikeChecked) || 0
  let spikeMatched = Number(spikeInit.spikeMatched) || 0
  let spikeExcluded = Number(spikeInit.spikeExcluded) || 0
  let spikeUnverified = Number(spikeInit.spikeUnverified) || 0

  let stopSpikeProbes = false
  if (jobs.length && typeof executeBatch === 'function') {
    for (let i = 0; i < jobs.length; i += 1) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const job = jobs[i]
      const spikeCountInJob = job.mode === 'backfill'
        ? job.items.filter(it => typeof it === 'object' && it && it.timestamp == null).length
        : 0
      const isSpikeOnlyBackfill = job.mode === 'backfill' && job.items.length > 0 && spikeCountInJob === job.items.length
      if (allowSpikeEarlyStop && stopSpikeProbes && isSpikeOnlyBackfill) {
        spikeUnverified += job.items.length
        continue
      }
      const percent = 66 + Math.round(((i + 0.5) / jobs.length) * 28)
      onProgress?.(
        percent,
        job.mode === 'backfill' ? '正在收齐这一年的文章…' : '正在逐篇细读你的文章…',
        { batchIndex: i + 1, batchCount: jobs.length, mode: job.mode },
      )

      const runPayload = payload => executeBatch({
        siteOrigin: pending.origin,
        year,
        mode: payload.mode,
        items: payload.items,
        ...(payload.exp != null ? { exp: payload.exp } : {}),
        ...(payload.sig != null ? { sig: payload.sig } : {}),
      })

      let result = null
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          result = await runPayload(job)
          break
        } catch (err) {
          if (isAbortError(err, signal)) throw err
        }
      }

      if (!result) {
        failedBatches += 1
        if (job.mode === 'backfill') failedBackfill += job.items.length
        else failedHydrate += job.items.length
        if (spikeCountInJob > 0) spikeUnverified += spikeCountInJob
        continue
      }

      mergeWrappedBatch(feed, result)
      if (job.mode === 'backfill') skippedBackfill += Number(result.skipped) || 0

      if (isSpikeOnlyBackfill) {
        const checkedNow = (Number(result.parsed) || 0) + (Number(result.skipped) || 0)
        const matchedNow = Array.isArray(result.posts) ? result.posts.length : 0
        spikeChecked += checkedNow
        spikeMatched += matchedNow
        spikeExcluded += Math.max(0, checkedNow - matchedNow)
        // Early-stop ONLY when allowed (live mode) AND batch succeeded cleanly with >=10 parsed/excluded items and 0 matches
        if (allowSpikeEarlyStop && result.complete && checkedNow >= 10 && matchedNow === 0) {
          stopSpikeProbes = true
        }
      }

      const nonRetryableCount = (Number(result.blocked) || 0) + (Number(result.unparseable) || 0)
      const retryableCount = result.retryableFailed != null
        ? Number(result.retryableFailed) || 0
        : Math.max(0, (Number(result.failed) || 0) - nonRetryableCount)

      if (nonRetryableCount > 0) {
        if (job.mode === 'backfill') failedBackfill += nonRetryableCount
        else failedHydrate += nonRetryableCount
        if (isSpikeOnlyBackfill) spikeUnverified += nonRetryableCount
      }

      // Retry any transiently failed items once using the server-signed retryBatch (or raw failedItems locally)
      if (retryableCount > 0) {
        const retrySpec = result.retryBatch
          || (Array.isArray(result.failedItems) && result.failedItems.length
            ? { mode: job.mode, items: result.failedItems }
            : null)

        let remainingFailed = retryableCount
        if (retrySpec && retrySpec.items?.length) {
          try {
            const retryResult = await runPayload(retrySpec)
            if (retryResult) {
              mergeWrappedBatch(feed, retryResult)
              if (job.mode === 'backfill') skippedBackfill += Number(retryResult.skipped) || 0
              if (isSpikeOnlyBackfill) {
                const rc = (Number(retryResult.parsed) || 0) + (Number(retryResult.skipped) || 0)
                const rm = Array.isArray(retryResult.posts) ? retryResult.posts.length : 0
                spikeChecked += rc
                spikeMatched += rm
                spikeExcluded += Math.max(0, rc - rm)
              }
              remainingFailed = Number(retryResult.failed) || 0
            }
          } catch (err) {
            if (isAbortError(err, signal)) throw err
          }
        }
        if (remainingFailed > 0) {
          if (job.mode === 'backfill') failedBackfill += remainingFailed
          else failedHydrate += remainingFailed
          if (isSpikeOnlyBackfill) spikeUnverified += remainingFailed
        }
      }
    }
  }

  const missingPosts = Boolean(pending.baseIncomplete || pending.truncated || failedBackfill > 0 || failedBatches > 0)
  const complete = !missingPosts && failedHydrate === 0
  const confidence = !complete
    ? 'low'
    : spikeUnverified > 0
      ? 'medium'
      : 'high'
  feed.incomplete = missingPosts
  feed.completeness = {
    complete,
    confidence,
    truncated: Boolean(pending.truncated),
    rssUnbackfilled: Boolean(pending.baseIncomplete),
    failedBackfill,
    failedHydrate,
    failedBatches,
    skippedBackfill,
    spikeDetected,
    spikeCandidates,
    spikeChecked,
    spikeMatched,
    spikeExcluded,
    spikeUnverified,
  }
  delete feed.pending

  if (jobs.length) {
    onProgress?.(98, `正在装订你的 ${year} 年度报告…`)
  }
  return feed
}
