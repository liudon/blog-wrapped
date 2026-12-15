// 2026 annual indie-blog ranking cohort calibrated from 749 high-confidence public blogs
// (623 active in 2026 + 126 confirmed silent; excluding 1 confirmed bulk-migration outlier)
// scanned with analyzer v6.
// Formula v1: count * 2 + Math.min(80, (words || 0) / 1500) + activeWeeks * 1.5
export const cohort2026 = {
  year: 2026,
  sampledAt: '2026-12-15',
  source: 'indie-blogs',
  analyzerVersion: 6,
  total: 749,
  active: 623,
  silent: 126,
  excludedOutlierCount: 1,
  formulaVersion: 1,
  tiers: [
    { minScore: 850, label: 'Top 0.5%', beatPercent: 99.5 },
    { minScore: 750, label: 'Top 1%', beatPercent: 99 },
    { minScore: 295, label: 'Top 3%', beatPercent: 97 },
    { minScore: 235, label: 'Top 5%', beatPercent: 95 },
    { minScore: 170, label: 'Top 10%', beatPercent: 90 },
    { minScore: 95, label: 'Top 20%', beatPercent: 80 },
    { minScore: 60, label: 'Top 30%', beatPercent: 70 },
  ],
}
