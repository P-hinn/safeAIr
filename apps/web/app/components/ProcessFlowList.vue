<script setup lang="ts">
import { aiToolCatalog, type DataFlow, type ProcessStep } from '~/composables/useProcessMap'
import { dataSensitivityLabel, dataFlowRoleLabel, dataFlowControlLabel } from '~/utils/flowRegister'

const props = defineProps<{
  flows: DataFlow[]
  selected?: DataFlow
  processId: string
  processLabels: Map<string, string>
  flowLabels: ReadonlyMap<string, string>
  activities: ProcessStep[]
}>()
const emit = defineEmits<{ open: [id: string] }>()
const { reviewFor, reviewHint, complete, pending } = useMapReviews()
const directory = useTemplateRef<HTMLElement>('directory')
const activityLabels = computed(() => choiceLabels(props.activities, step => step.title))
const toolLabels = new Map(aiToolCatalog.map(tool => [tool.id, tool.name]))
const search = ref('')
const step = ref('')
const onlyOpen = ref(false)
const filtered = computed(() => !!search.value || !!step.value || onlyOpen.value)
const page = ref(1)
const pageSize = 12

function groupOf(flow: DataFlow) {
  if (flow.direction === 'internal') return 'Interne Weitergabe'
  return flow.direction === 'inbound' || flow.aiRole === 'ai_input' || flow.aiRole === 'retrieval_context' ? 'Input' : 'Output'
}

const grouped = computed(() => {
  const terms = search.value.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = !filtered.value ? props.flows : props.flows.filter(flow => {
    if (step.value && (flow.sourceProcessId !== props.processId || flow.sourceStepId !== step.value)) return false
    if (onlyOpen.value && !reviewFor(flow).issues.length) return false
    if (!terms.length) return true
    const text = [
      props.flowLabels.get(flow.id), flow.sourceSystem, flow.targetSystem, flow.owner, flow.id,
      props.processLabels.get(flow.sourceProcessId), flow.targetProcessId && props.processLabels.get(flow.targetProcessId),
      flow.aiToolId && toolLabels.get(flow.aiToolId), ...flow.dataCategories
    ].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
  return Map.groupBy(matches, groupOf)
})
const ordered = computed(() => [
  ...(grouped.value.get('Input') ?? []),
  ...(grouped.value.get('Output') ?? []),
  ...(grouped.value.get('Interne Weitergabe') ?? [])
])
const { pages, currentPage, visible, goTo } = useListPage(ordered, page, 'flowListHeading', pageSize, complete)
const sections = computed(() => Map.groupBy(visible.value.map(flow => ({
  flow, review: reviewFor(flow), hint: reviewHint(flow)
})), item => groupOf(item.flow)))

watch([search, step, onlyOpen], () => { page.value = 1 }, { flush: 'sync' })
watch(activityLabels, labels => { if (!labels.has(step.value)) step.value = '' })

function filterByStep(id = '') {
  search.value = ''
  step.value = id
  onlyOpen.value = false
  return goTo(1)
}

// Eine Suche kann den aktuellen Datensatz während der Eingabe ausblenden.
// Erst bei einer bewussten Auswahl die Seite oder die Filter ändern.
function reveal(id: string) {
  let index = ordered.value.findIndex(flow => flow.id === id)
  if (index < 0 && filtered.value) {
    step.value = search.value = ''
    onlyOpen.value = false
    index = ordered.value.findIndex(flow => flow.id === id)
  }
  if (index >= 0) page.value = Math.floor(index / pageSize) + 1
}

async function returnToRow() {
  if (!props.selected) return
  reveal(props.selected.id)
  await nextTick()
  const row = directory.value?.querySelector<HTMLButtonElement>('.data-flow-row.active')
  row?.focus({ preventScroll: true })
  row?.scrollIntoView({ block: 'center', inline: 'nearest' })
}

defineExpose({ filterByStep, reveal, returnToRow })
</script>

<template>
  <div ref="directory" class="flow-directory">
    <div v-if="flows.length > 6 || filtered" class="flow-filters">
      <label class="tool-field">Datenflüsse durchsuchen
        <input v-model="search" type="search" placeholder="Name, System, Team …" />
      </label>
      <label class="tool-field">Quellaktivität in diesem Prozess
        <select v-model="step">
          <option value="">Alle Datenflüsse</option>
          <option v-for="[id, label] in activityLabels" :key="id" :value="id">{{ label }}</option>
        </select>
      </label>
      <label class="open-only"><input v-model="onlyOpen" type="checkbox" />Nur mit Prüfbedarf</label>
      <button v-if="filtered" type="button" class="button-ghost" @click="filterByStep()">Filter zurücksetzen</button>
    </div>
    <p v-if="flows.length > 6 || filtered" ref="flowListHeading" class="result-count tool-note" tabindex="-1" aria-live="polite">
      {{ ordered.length }} von {{ flows.length }} Datenflüssen
    </p>
    <section v-for="[label, items] in sections" :key="label" class="flow-register-group">
      <div class="flow-register-group__head"><strong>{{ label }}</strong><span>{{ grouped.get(label)?.length }}</span></div>
      <button v-for="{ flow, review, hint } in items" :key="flow.id" type="button" class="data-flow-row" :aria-pressed="selected?.id === flow.id" :class="{ active: selected?.id === flow.id }" @click="emit('open', flow.id)">
        <span class="flow-activity"><strong>{{ flowLabels.get(flow.id) }}</strong><small>{{ flow.owner || 'Owner fehlt' }}</small></span>
        <span class="flow-path">
          <span>{{ flow.sourceSystem || processLabels.get(flow.sourceProcessId) }}</span>
          <i>→ {{ flow.aiToolId ? toolLabels.get(flow.aiToolId) || flow.aiToolId : 'Kein KI-Tool zugeordnet' }} →</i>
          <span>{{ flow.targetSystem || (flow.targetProcessId && processLabels.get(flow.targetProcessId)) || 'Ziel offen' }}</span>
        </span>
        <span class="flow-metadata"><strong>{{ dataSensitivityLabel[flow.sensitivity] }}</strong><small>{{ flow.isExternal ? 'Extern' : 'Intern' }} · {{ dataFlowRoleLabel[flow.aiRole] }}</small></span>
        <span class="flow-guardrail">{{ flow.linkedGuardrailIds.join(', ') || 'Nicht verknüpft' }}</span>
        <span class="flow-review">
          <i class="flow-register-status" :class="{
            'is-gap': review.issues.length,
            'is-complete': !review.issues.length && !review.unchecked && flow.controlStatus === 'covered'
          }">
            <PendingLabel :pending="pending && review.unchecked" message="Abgleich …">
              {{ dataFlowControlLabel[flow.controlStatus] }}
            </PendingLabel>
          </i>
          <small v-if="hint && !(pending && review.unchecked)">{{ hint }}</small>
        </span>
      </button>
    </section>
    <ListPager :page="currentPage" :pages="pages" label="Seiten der Datenflüsse im Prozess" @go="goTo" />
    <p v-if="selected && !visible.includes(selected)" class="outside tool-note">Der geöffnete Datenfluss liegt außerhalb der aktuellen Trefferseite.</p>
  </div>
</template>

<style scoped>
.flow-filters { padding: 16px 18px 8px; display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; }
.flow-filters .tool-field { min-width: 0; flex: 1 1 225px; }
.open-only { display: flex; gap: 6px; align-items: center; min-height: 42px; color: var(--ink-soft); font-size: 13px; font-weight: 650; }
.open-only input { width: 18px; height: 18px; }
.result-count { margin: 0; padding: 4px 18px 12px; }
.flow-directory .pager, .outside { margin: 0; padding: 12px 18px; }
.flow-register-group__head { min-height: 36px; padding: 8px 20px; display: flex; align-items: center; gap: 7px; border-top: 1px solid var(--border-strong); background: #dcd9d0; }
.flow-register-group__head strong { font-size: 11px; letter-spacing: .5px; text-transform: uppercase; }
.flow-register-group__head span { min-width: 21px; padding: 2px 5px; background: var(--ink); color: var(--paper); font-size: 11px; text-align: center; }
.data-flow-row { width: 100%; min-height: 78px; padding: 10px 20px; display: grid; grid-template-columns: 1fr 2.2fr 1.05fr .8fr 124px; align-items: center; gap: 15px; border: 0; border-top: 1px solid var(--border); border-radius: 0; background: var(--surface); color: var(--muted); font-size: 12px; text-transform: none; letter-spacing: normal; line-height: 1.4; text-align: left; }
.data-flow-row:hover, .data-flow-row.active { border-color: var(--border); background: var(--surface-soft); color: var(--muted); }
.data-flow-row.active { box-shadow: inset 4px 0 0 var(--purple); }
.flow-activity, .flow-metadata { display: flex; flex-direction: column; }
.data-flow-row > span { min-width: 0; overflow-wrap: anywhere; white-space: normal; }
.flow-activity strong, .flow-metadata strong { color: var(--text); font-size: 12px; }
.flow-activity small, .flow-metadata small { margin-top: 4px; color: var(--muted); font-size: 11px; }
.flow-path { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, .85fr) minmax(0, 1fr); align-items: center; gap: 6px; }
.flow-path > span { padding: 7px; border: 1px solid var(--border); background: var(--surface); color: var(--text); }
.flow-path i { text-align: center; font-style: normal; font-size: 11px; font-weight: 700; color: #5235af; }
.flow-guardrail { font-weight: 700; color: var(--text); }
.flow-review { display: grid; justify-items: start; gap: 5px; }
.flow-review small { font-size: 12px; color: var(--ink-soft); }
.flow-register-status { max-width: 100%; padding: 5px 7px; display: inline-flex; font-style: normal; font-size: 11px; font-weight: 800; }
.flow-register-status.is-complete { background: var(--ok-soft); color: var(--ok); }
.flow-register-status.is-gap { background: var(--err-soft); color: var(--err); }
@container (max-width: 965px) {
  .data-flow-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; padding: 14px; }
  .flow-path { grid-column: 1 / -1; grid-row: 2; }
  .data-flow-row > span:last-child { justify-self: end; }
}
</style>
