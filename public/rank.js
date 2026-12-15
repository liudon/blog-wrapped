// Standalone ranking & cohort percentile module.
// Each year's calibrated thresholds live under `./cohorts/<year>.js` so historical
// years stay frozen when future cohorts are added.
// Shared by story climax reveal, share posters, and future blog-vs-blog comparisons.

import { cohort2026 } from './cohorts/2026.js'

export const COHORTS = {
  2026: cohort2026,
}

export const COHORT_TIERS = cohort2026.tiers

export function computeBlogScore(data) {
  return data.count * 2 + Math.min(80, (data.words || 0) / 1500) + data.activeWeeks * 1.5
}

export function rankInfo(data) {
  const cohort = COHORTS[data?.year]
  if (!cohort) return { label: '', beatPercent: null, isTop: false, cohort: null }
  const materiallyIncomplete = Boolean(
    data?.incomplete ||
    (data?.partial && (data?.completeness?.failedHydrate || 0) > 0),
  )
  if (materiallyIncomplete) return { label: '', beatPercent: null, isTop: false, cohort }
  const score = computeBlogScore(data)
  const hit = cohort.tiers.find(tier => score >= tier.minScore)
  if (hit) return { label: hit.label, beatPercent: hit.beatPercent, isTop: true, cohort }
  return { label: '', beatPercent: null, isTop: false, cohort }
}

export function rankBadge(data) {
  return rankInfo(data).label
}
