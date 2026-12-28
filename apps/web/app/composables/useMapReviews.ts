import type { InjectionKey } from 'vue'
import { indexDataFlowTransfers, type BusinessProcess, type DataFlow } from './useProcessMap'
import { usePolicyReview } from './usePolicySummary'
import { analyzeDataFlowGaps, flowReview } from '../utils/flowReview'

const mapReviews: InjectionKey<ReturnType<typeof provideMapReviews>> = Symbol('map-reviews')

export function provideMapReviews(
  processes: Readonly<Ref<BusinessProcess[]>>, flows: Readonly<Ref<DataFlow[]>>,
  labels: Readonly<Ref<ReadonlyMap<string, string>>>
) {
  // Karte, Designer und Detailformular verwenden denselben aktuellen Katalog.
  const summary = usePolicyReview(flows)
  const transferIndex = computed(() => indexDataFlowTransfers(flows.value))
  const reviews = new WeakMap<DataFlow, ComputedRef<ReturnType<typeof flowReview>>>()
  function reviewFor(flow: DataFlow) {
    // Änderungen im Formular betreffen im Normalfall nur einen Datensatz.
    let entry = reviews.get(flow)
    if (!entry) {
      entry = computed(() => flowReview(flow, summary.policies.value))
      reviews.set(flow, entry)
    }
    return entry.value
  }
  function reviewHint(flow: DataFlow) {
    const review = reviewFor(flow)
    if (review.unavailable) return 'Policy nicht verfügbar'
    if (review.unchecked) return 'Policy-Abgleich offen'
    return review.issues.length && flow.controlStatus !== 'review_required' ? 'Prüfbedarf' : ''
  }
  const portfolioGaps = computed(() => analyzeDataFlowGaps(processes.value, flows.value, {
    transfers: transferIndex.value, review: reviewFor, labels: labels.value
  }))
  let requestedAt = Date.now()
  watch(summary.status, status => {
    if (status === 'pending') requestedAt = Date.now()
  }, { flush: 'sync' })
  function refreshIfStale() {
    if (summary.status.value !== 'pending' && Date.now() - requestedAt >= 30_000) void summary.refresh()
  }
  const context = { ...summary, transferIndex, portfolioGaps, reviewFor, reviewHint, refreshIfStale }
  provide(mapReviews, context)
  return context
}

export function useMapReviews() {
  return inject(mapReviews)!
}
