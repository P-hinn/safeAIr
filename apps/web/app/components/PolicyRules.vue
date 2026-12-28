<script setup lang="ts">
import { policySettings, type Policy } from '~/utils/policy'

const props = defineProps<{ primary: Policy; comparison?: Policy }>()
const rows = computed(() => policySettings(props.primary.config, props.comparison?.config))
const differences = computed(() => rows.value.filter(row => row.different).length)
const prior = computed(() => props.comparison?.id === props.primary.id)
const open = ref(false)

function title(policy: Policy) {
  const duplicate = !prior.value && props.comparison?.name === props.primary.name
  const version = policy.revision ? ' · Version ' + policy.revision : ''
  return policy.name + (duplicate ? ' · ' + policy.id : '') + version
}
function toggle(event: Event) {
  open.value = (event.currentTarget as HTMLDetailsElement).open
}
</script>

<template>
  <details class="rules" @toggle="toggle">
    <summary v-if="comparison">{{ prior ? 'Versionen vergleichen' : 'Regeln vergleichen' }} · {{ differences }} {{ differences === 1 ? 'Unterschied' : 'Unterschiede' }}</summary>
    <summary v-else>Regeln ansehen{{ primary.revision ? ' · Version ' + primary.revision : '' }}</summary>
    <div v-if="open" class="tool-stack">
      <div class="names">
        <p><strong>{{ prior ? 'Aktuell' : 'Auswahl' }}</strong> · {{ title(primary) }}</p>
        <p v-if="comparison"><strong>{{ prior ? 'Bisher' : 'Vergleich' }}</strong> · {{ title(comparison) }}</p>
      </div>
      <dl :class="{ comparing: comparison }">
        <div v-for="row in rows" :key="row.label" :class="{ different: row.different }">
          <dt>{{ row.label }}<small v-if="row.different">Unterschied</small></dt>
          <dd><span v-if="comparison">{{ prior ? 'Aktuell' : 'Auswahl' }}</span>{{ row.current }}</dd>
          <dd v-if="comparison"><span>{{ prior ? 'Bisher' : 'Vergleich' }}</span>{{ row.other }}</dd>
        </div>
      </dl>
      <p class="tool-note">
        Die aktiven Prüfungen laufen in dieser Reihenfolge. Guardrails und Moderation erhalten die Antwort vor der PII-Prüfung.
        Die Modellvorgabe gilt nur für den Chat und lässt sich dort ändern.
      </p>
    </div>
  </details>
</template>

<style scoped>
.rules { font-size: 13px; overflow-wrap: anywhere; }
.names { display: grid; gap: 4px; }
dl, dd { margin: 0; }
dl > div { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 10px; align-items: center; border-top: 1px solid var(--border); }
dl.comparing > div { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.different { background: var(--surface-soft); }
dt { font-weight: 650; }
small, dd span { display: block; font-size: 11px; color: var(--ink-soft); }
@media (max-width: 720px) {
  dl > div, dl.comparing > div { grid-template-columns: minmax(0, 1fr); }
  .comparing dd { display: grid; grid-template-columns: 62px minmax(0, 1fr); gap: 8px; }
}
</style>
