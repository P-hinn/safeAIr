<script setup lang="ts">
import type { BusinessProcess } from '~/composables/useProcessMap'
import { describeField, fieldLabels, type BpmnConflict, type BpmnField, type BpmnSource } from '~/utils/bpmnDifferences'
import { choiceLabels } from '~/utils/choiceLabels'

const props = defineProps<{
  processes: BusinessProcess[]
  conflicts: BpmnConflict[]
  choices: ReadonlyMap<BpmnField, BpmnSource>
  source?: BpmnSource
}>()
const emit = defineEmits<{ choose: [field: BpmnField, source?: BpmnSource]; clear: [] }>()
const expanded = ref(false)
const page = ref(1)
const query = ref('')
const individual = ref(false)
const standard = computed(() => props.source === 'map' ? 'Prozesskarte' : props.source === 'bpmn' ? 'BPMN-Dokument' : '')
const fields = computed(() => {
  const processes = choiceLabels(props.processes, process => process.name)
  return props.conflicts.flatMap(change => {
    const name = processes.get(change.processId) || change.processId
    return [...change.steps, ...change.connections].flatMap(item => {
      const kind = 'source' in item.map ? 'Verbindung' : 'Schritt'
      const element = kind + ' ' + item.map.id
      return item.fields.map(field => ({ name, element, field, processId: change.processId }))
    })
  })
})
const labels = computed(() => [...new Set(fields.value.map(({ field }) => fieldLabels[field.key]))].join(' · '))
const matches = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword && !individual.value) return fields.value
  return fields.value.filter(({ field, element, name, processId }) => {
    if (individual.value && !props.choices.has(field)) return false
    return !keyword || [name, processId, element, fieldLabels[field.key]].some(text => text.toLowerCase().includes(keyword))
  })
})
watch([query, individual], () => { page.value = 1 })
watch(() => props.choices.size, count => { if (!count) individual.value = false })
const { pages, visible, goTo } = useListPage(matches, page, 'heading', 5)
const rows = computed(() => visible.value.map(item => ({
  ...item, key: JSON.stringify([item.processId, item.element, item.field.key]),
  map: describeField(item.field, 'map'), bpmn: describeField(item.field, 'bpmn')
})))

function select(field: BpmnField, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('choose', field, value === 'map' || value === 'bpmn' ? value : undefined)
}
</script>

<template>
  <div class="comparison">
    <strong>Abweichende Felder · {{ fields.length }} in {{ conflicts.length }} {{ conflicts.length === 1 ? 'Prozess' : 'Prozessen' }}</strong>
    <p>{{ labels }}</p>
    <p>Der Vergleich kann vertrauliche Angaben enthalten. Alle Werte bleiben in diesem Browser.</p>
    <button type="button" class="button-secondary" :aria-expanded="expanded" @click="expanded = !expanded">
      {{ expanded ? 'Werte ausblenden' : 'Werte vergleichen' }}
    </button>
    <div v-if="choices.size" class="exceptions">
      <span role="status">Individuell gewählt · {{ choices.size }}. Diese Felder behalten ihre Quelle auch bei einem Wechsel der Standardquelle.</span>
      <button type="button" class="button-ghost" @click="emit('clear')">Einzelauswahl zurücksetzen</button>
    </div>
    <template v-if="expanded">
      <h3 ref="heading" tabindex="-1">Werte im Vergleich</h3>
      <template v-if="fields.length > 5">
        <label class="tool-field">
          <span>Abweichungen suchen</span>
          <input v-model="query" type="search" placeholder="Prozess, ID oder Feld" />
        </label>
        <label v-if="choices.size" class="selected">
          <input v-model="individual" type="checkbox" /> Nur einzeln gewählte Felder
        </label>
        <p role="status">{{ matches.length }} von {{ fields.length }} Feldern</p>
      </template>
      <section v-for="row in rows" :key="row.key">
        <p>{{ row.name }} · {{ row.element }}</p>
        <h4>{{ fieldLabels[row.field.key] }}</h4>
        <ComparisonValues left-name="Prozesskarte" right-name="BPMN-Dokument" :left="row.map" :right="row.bpmn" />
        <label class="tool-field">
          <span>Quelle für {{ fieldLabels[row.field.key] }}</span>
          <select :aria-label="'Quelle für ' + fieldLabels[row.field.key] + ' in ' + row.name + ', ' + row.element"
            :value="choices.get(row.field) ?? ''" @change="select(row.field, $event)">
            <option value="">{{ standard ? standard + ' (Standard)' : 'Standardquelle' }}</option>
            <option value="map">Prozesskarte</option>
            <option value="bpmn">BPMN-Dokument</option>
          </select>
        </label>
      </section>
      <ListPager :page="page" :pages="pages" label="Abweichende Felder" @go="goTo" />
    </template>
  </div>
</template>

<style scoped>
.comparison { margin: 12px 0 0; padding-top: 12px; border-top: 1px solid var(--border); font-size: 14px; line-height: 1.5; }
p { margin: 5px 0; }
strong, h4 { font-size: 14px; margin: 0; }
button { margin: 6px 0; }
.exceptions { margin: 8px 0; padding: 10px; background: var(--surface-muted); }
.exceptions button { display: block; }
h3 { margin: 14px 0 0; font-size: 16px; }
section { border-top: 1px solid var(--border); margin: 9px 0; padding: 10px 0; }
section p { color: var(--ink-soft); font-size: 13px; }
label { margin-top: 10px; }
.selected { display: flex; align-items: center; gap: 8px; min-height: 36px; cursor: pointer; }
.selected input { width: 18px; height: 18px; flex: none; }
select { max-width: 100%; }
</style>
