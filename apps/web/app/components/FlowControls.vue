<script setup lang="ts">
import { flowMonitoringLabels, type DataFlow, type DataFlowPatch } from '~/composables/useProcessMap'
import { catalogToolId } from '~/data/processTools'
import { engineInventorySchema, engineStatus } from '~/utils/service'

const props = defineProps<{ flow: DataFlow }>()
const emit = defineEmits<{ update: [patch: DataFlowPatch] }>()
const { tools } = useProcessMap()
const { policies: catalog, status, refresh, refreshIfStale } = useMapReviews()
onMounted(refreshIfStale)
const policies = computed(() => catalog.value?.valid ?? new Map<string, string>())
const invalid = computed(() => catalog.value?.invalid ?? new Map<string, string>())
const linked = computed(() => {
  const valid = new Map<string, string>()
  for (const id of props.flow.linkedPolicyIds) {
    const name = policies.value.get(id)
    if (name) valid.set(id, name)
  }
  return valid
})
const primary = ref('')
const secondary = ref('')
// Bei drei Zuordnungen erfordert der Vergleich auch dann eine bewusste
// Auswahl, wenn gerade nur zwei Regeln verfügbar sind.
const manualPair = computed(() => props.flow.linkedPolicyIds.length > 2)
watch(linked, options => {
  if (!manualPair.value) {
    primary.value = secondary.value = ''
    return
  }
  if (!catalog.value) return
  if (!options.has(primary.value)) primary.value = ''
  if (!options.has(secondary.value)) secondary.value = ''
})
const pair = computed(() => {
  const [policy, compare] = manualPair.value ? [primary.value, secondary.value] : [...linked.value.keys()]
  return policy && compare && policy !== compare && linked.value.has(policy) && linked.value.has(compare)
    ? { path: '/playground', query: { policy, compare } } : undefined
})

const services = ['pii', 'guardrails', 'moderation'].map(path => ({
  path: '/' + path,
  inventory: useServiceData('/api/' + path + '/v1/engines', engineInventorySchema)
}))
const unavailable = computed(() => services.filter(item => item.inventory.status.value === 'error'))
type Control = { name: string; status?: string; link?: { path: string; query: { engine: string } } }
const controls = computed(() => {
  const values = new Map<string, Control>()
  for (const tool of tools) {
    if (tool.category !== 'AI-Modell') values.set(tool.id, { name: tool.name })
  }
  for (const { path, inventory } of services) {
    if (inventory.status.value !== 'success') continue
    for (const item of inventory.data.value?.engines ?? []) {
      values.set(catalogToolId(item.name), {
        name: item.title, status: engineStatus(item.status), link: { path, query: { engine: item.name } }
      })
    }
  }
  return values
})
const assigned = computed(() => {
  const values = new Map<string, Control>()
  for (const id of props.flow.linkedGuardrailIds) {
    values.set(id, controls.value.get(catalogToolId(id)) ?? { name: id })
  }
  return values
})
const assignedTools = computed(() => new Set(props.flow.linkedGuardrailIds.map(catalogToolId)))
const custom = ref('')
// Bei einem direkten Wechsel zwischen Flüssen bleiben die Kataloge
// erhalten. Nur die nicht übernommenen Eingaben gehören zur alten Auswahl.
let requestedAt = Date.now()
const loading = computed(() => status.value === 'pending' || services.some(item => item.inventory.status.value === 'pending'))
function refreshCatalogues() {
  if (loading.value) return
  requestedAt = Date.now()
  void refresh()
  for (const { inventory } of services) void inventory.refresh()
}
watch(() => props.flow, () => {
  custom.value = primary.value = secondary.value = ''
  if (Date.now() - requestedAt >= 30_000) refreshCatalogues()
  else refreshIfStale()
})

type LinkField = 'linkedPolicyIds' | 'linkedGuardrailIds'

function toggle(field: LinkField, id: string) {
  const ids = props.flow[field]
  emit('update', { [field]: ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id] })
}

function addControl(event: Event) {
  const picker = event.target as HTMLSelectElement
  if (picker.value) toggle('linkedGuardrailIds', picker.value)
  picker.value = ''
}

function addCustom() {
  const known = new Set(assignedTools.value)
  const ids = [...props.flow.linkedGuardrailIds]
  for (const item of custom.value.split(',')) {
    const id = item.trim()
    if (!id || known.has(catalogToolId(id))) continue
    ids.push(id)
    known.add(catalogToolId(id))
  }
  if (ids.length > props.flow.linkedGuardrailIds.length) emit('update', { linkedGuardrailIds: ids })
  custom.value = ''
}
</script>

<template>
  <div :key="flow.id" class="flow-controls">
    <div>
      <ChoicePicker name="linkedPolicyIds" :choices="policies" :assigned="flow.linkedPolicyIds" :disabled="status !== 'success'"
        label="Policies zuordnen" filter-label="Policies zum Zuordnen filtern" empty-label="Policy auswählen …"
        @update:model-value="toggle('linkedPolicyIds', $event)" />
      <p v-if="status === 'error'" role="alert">Policy-Liste nicht verfügbar.
        <button type="button" class="button-secondary" @click="refresh()">Policies neu laden</button>
      </p>
      <div v-for="id in flow.linkedPolicyIds" :key="id" class="assignment">
        <NuxtLink v-if="linked.has(id)" :to="{ path: '/playground', query: { policy: id } }">{{ linked.get(id) }} testen</NuxtLink>
        <span v-else-if="invalid.has(id)">
          <NuxtLink :to="{ path: '/policies', query: { policy: id } }">{{ invalid.get(id) }} in Policies öffnen</NuxtLink>
          · ungültige Konfiguration
        </span>
        <span v-else>{{ id }}{{ status === 'success' ? ' · nicht gefunden' : '' }}</span>
        <button type="button" :aria-label="'Zuordnung ' + (policies.get(id) || invalid.get(id) || id) + ' entfernen'" @click="toggle('linkedPolicyIds', id)">×</button>
      </div>
      <NuxtLink v-if="!manualPair && pair" class="tool-link compare" :to="pair">Beide Policies vergleichen</NuxtLink>
      <details v-else-if="manualPair">
        <summary>Policies vergleichen</summary>
        <p v-if="!catalog" role="status">Für den Vergleich wird die aktuelle Policy-Liste benötigt.</p>
        <p v-else-if="linked.size < 2" role="status">Für den Vergleich brauchst du mindestens zwei verfügbare Policies.</p>
        <template v-else>
          <ChoicePicker v-model="primary" :choices="linked" label="Erste Policy" empty-label="Policy auswählen …"
            filter-label="Erste Policy filtern" @update:model-value="id => { if (id === secondary) secondary = '' }" />
          <ChoicePicker v-model="secondary" :choices="linked" :exclude="primary" label="Zweite Policy"
            empty-label="Policy auswählen …" filter-label="Zweite Policy filtern" />
          <NuxtLink v-if="pair" class="tool-link compare" :to="pair">Im Playground vergleichen</NuxtLink>
        </template>
      </details>
    </div>
    <div>
      <label>Prüfdienste zuordnen
        <select name="linkedGuardrailIds" @change="addControl">
          <option value="">Prüfdienst auswählen …</option>
          <option v-for="[id, item] in controls" :key="id" :value="id" :disabled="assignedTools.has(id)">
            {{ item.name }}{{ item.status ? ' · ' + item.status : '' }}
          </option>
        </select>
      </label>
      <p v-if="unavailable.length" role="alert">Status einzelner Prüfdienste nicht verfügbar.
        <button type="button" class="button-secondary" @click="unavailable.forEach(item => item.inventory.refresh())">Status neu laden</button>
      </p>
      <div v-for="[id, item] in assigned" :key="id" class="assignment">
        <span v-if="item.link"><NuxtLink :to="item.link">{{ item.name }}</NuxtLink> · {{ item.status }}</span>
        <span v-else>{{ item.name }}</span>
        <button type="button" :aria-label="'Zuordnung ' + item.name + ' entfernen'" @click="toggle('linkedGuardrailIds', id)">×</button>
      </div>
      <details>
        <summary>Weiteren Dienst eintragen</summary>
        <div class="assignment">
          <input v-model="custom" placeholder="Dienst-ID" aria-label="Weitere Dienst-ID" @keydown.enter.prevent="addCustom" />
          <button type="button" :disabled="!custom.trim()" aria-label="Dienst hinzufügen" @click="addCustom">+</button>
        </div>
      </details>
    </div>
    <label>Monitoring-Status (manuell)
      <select name="monitoringStatus" :value="flow.monitoringStatus" @change="emit('update', { monitoringStatus: ($event.target as HTMLSelectElement).value as DataFlow['monitoringStatus'] })">
        <option v-for="(label, value) in flowMonitoringLabels" :key="value" :value="value">{{ label }}</option>
      </select>
    </label>
    <div class="explanation">
      <p>Die Zuordnung dokumentiert die vorgesehene Kontrolle. Sie aktiviert keine automatische Prüfung des Datenflusses.</p>
      <button type="button" class="button-secondary" :disabled="loading" @click="refreshCatalogues">
        <PendingLabel :pending="loading" message="Kataloge laden …">Kataloge aktualisieren</PendingLabel>
      </button>
    </div>
  </div>
</template>

<style scoped>
.flow-controls { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr)); gap: 12px; }
.explanation { grid-column: 1 / -1; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.explanation p { flex: 1 1 230px; }
.explanation button { min-height: 36px; font-size: 12px; }
.flow-controls > div, .flow-controls > label { min-width: 0; align-self: start; }
.flow-controls label { display: grid; gap: 6px; color: var(--ink-soft); font-size: 12px; font-weight: 650; }
.flow-controls select, .flow-controls input { width: 100%; min-width: 0; padding: 8px; min-height: 38px; font-size: 13px; }
.assignment { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 6px; padding-left: 8px; background: var(--surface); color: var(--ink-soft); font-size: 12px; overflow-wrap: anywhere; }
.compare { margin-top: 10px; overflow-wrap: anywhere; }
.flow-controls details .picker { margin-top: 10px; }
.assignment a { color: #354dcc; font-weight: 700; }
.assignment button { flex-shrink: 0; padding: 0; min-height: 31px; min-width: 31px; background: transparent; color: var(--ink); border-color: transparent; font-size: 18px; }
.assignment button:hover { background: var(--acid); }
.flow-controls summary, .flow-controls p { font-size: 12px; line-height: 1.5; color: var(--ink-soft); }
.flow-controls summary { margin-top: 8px; cursor: pointer; }
.flow-controls p { grid-column: 1 / -1; margin: 0; }
</style>
