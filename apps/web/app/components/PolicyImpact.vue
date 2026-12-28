<script setup lang="ts">
import { firstTextDifference } from '~/utils/messageText'
import type { PreviewRun } from '~/utils/policy'
import { comparePreviews } from '~/utils/policyComparison'

const props = defineProps<{ runs: PreviewRun[]; labels: Map<string, string> }>()
const comparison = computed(() => comparePreviews(props.runs))
const details = computed(() => {
  const match = comparison.value
  const [first, second] = props.runs
  if (!first?.result || !second?.result || !match || match.outcome === 'unavailable') {
    return 'Mindestens eine Anfrage oder Prüfung liefert kein eindeutiges Ergebnis.'
  }
  const left = first.result
  const right = second.result
  const notes = match.differences.map(change => {
    if (change === 'decision') {
      const blocked = left.blocked ? first : second
      return 'Nur „' + props.labels.get(blocked.policy.id) + '“ blockiert.'
    }
    if (change === 'block_step') return 'Beide Policies blockieren, aber bei unterschiedlichen Prüfschritten.'
    if (change === 'warnings') return 'Die Warnungen unterscheiden sich.'
    const input = change === 'input'
    const key = input ? 'processed_prompt' : 'reply'
    const difference = firstTextDifference(left[key], right[key])!
    return (input ? 'Eingabe' : 'Antwort') + ' unterscheidet sich ab Zeichen ' + difference.position.toLocaleString('de-DE') + '.'
  })
  if (match.checksDiffer && match.outcome === 'same') notes.push('Es wurden unterschiedliche Prüfschritte ausgeführt.')
  return notes.join(' ')
})
</script>

<template>
  <p v-if="comparison" class="impact" role="status">
    <strong v-if="comparison.outcome === 'unavailable'">Vergleich offen</strong>
    <strong v-else-if="comparison.outcome === 'different'">Unterschiedliche Wirkung</strong>
    <strong v-else>Gleiche Wirkung für diesen Fall</strong>
    <span v-if="details">{{ details }}</span>
  </p>
</template>

<style scoped>
.impact { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 12px; row-gap: 4px; padding: 12px 16px; border-left: 3px solid var(--blue); background: var(--accent-soft); color: var(--ink); font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
</style>
