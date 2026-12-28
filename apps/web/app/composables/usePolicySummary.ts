import { flowPolicyIndex, policySummarySchema } from '../utils/policy'
import type { DataFlow } from './useProcessMap'

function usePolicySummary() {
  const { data, status, refresh } = useServiceData('/api/orchestrator/v1/policies?view=summary', policySummarySchema)
  const policies = computed(() => status.value === 'success' && data.value
    ? flowPolicyIndex(data.value.policies, data.value.invalid_policies) : undefined)
  return { policies, status, refresh }
}

export function usePolicyReview(flows: Readonly<Ref<DataFlow[]>>) {
  const { policies, status, refresh } = usePolicySummary()
  const hasLinks = computed(() => flows.value.some(flow => flow.linkedPolicyIds.length))
  const review = computed(() => !hasLinks.value ? 'unlinked' : policies.value ? 'checked' : 'unavailable')
  const complete = computed(() => review.value !== 'unavailable')
  const pending = computed(() => !complete.value && status.value !== 'error')
  return { policies, hasLinks, review, complete, pending, status, refresh }
}
