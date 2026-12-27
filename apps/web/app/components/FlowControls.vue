<script setup lang="ts">
import { flowMonitoringLabels, type DataFlow } from '~/composables/useProcessMap'
import { policyInventorySchema } from '~/utils/policy'
import { engineInventorySchema } from '~/utils/service'

const props = defineProps<{ flow: DataFlow }>()
const emit = defineEmits<{ update: [patch: Partial<DataFlow>] }>()
const { tools } = useProcessMap()
const { data, status, refresh } = useServiceData('/api/orchestrator/v1/policies', policyInventorySchema)
const { data: pii } = useServiceData('/api/pii/v1/engines', engineInventorySchema)
const { data: safety } = useServiceData('/api/guardrails/v1/engines', engineInventorySchema)
const policies = computed(() => new Map(data.value?.policies.map(p => [p.id, p.name])))
const controls = computed(() => {
  const values = new Map(tools.filter(tool => tool.category !== 'AI-Modell').map(tool => [tool.id, tool.name]))
  for (const item of [...(pii.value?.engines ?? []), ...(safety.value?.engines ?? [])]) {
    if (item.name !== 'heuristic') values.set(item.name, item.title)
  }
  return values
})
const custom = ref('')
type LinkField = 'linkedPolicyIds' | 'linkedGuardrailIds'

function toggle(field: LinkField, id: string) {
  const ids = props.flow[field]
  emit('update', { [field]: ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id] })
}

function addSelection(field: LinkField, event: Event) {
  const picker = event.target as HTMLSelectElement
  if (picker.value) toggle(field, picker.value)
  picker.value = ''
}

function addCustom() {
  const ids = custom.value.split(',').map(value => value.trim()).filter(Boolean)
  emit('update', { linkedGuardrailIds: [...new Set([...props.flow.linkedGuardrailIds, ...ids])] })
  custom.value = ''
}
</script>

<template>
  <div class="flow-controls">
    <div>
      <label>Policies zuordnen
        <select :disabled="!data" @change="addSelection('linkedPolicyIds', $event)">
          <option value="">Policy auswählen …</option>
          <option v-for="[id, name] in policies" :key="id" :value="id" :disabled="flow.linkedPolicyIds.includes(id)">{{ name }}</option>
        </select>
      </label>
      <button v-if="status === 'error'" type="button" class="button-secondary" @click="refresh()">Policies neu laden</button>
      <div v-for="id in flow.linkedPolicyIds" :key="id" class="assignment">
        <NuxtLink v-if="policies.has(id)" :to="{ path: '/playground', query: { policy: id } }">{{ policies.get(id) }} testen</NuxtLink>
        <span v-else>{{ id }}{{ data ? ' · nicht gefunden' : '' }}</span>
        <button type="button" :aria-label="'Zuordnung ' + (policies.get(id) || id) + ' entfernen'" @click="toggle('linkedPolicyIds', id)">×</button>
      </div>
    </div>
    <div>
      <label>Prüfdienste zuordnen
        <select @change="addSelection('linkedGuardrailIds', $event)">
          <option value="">Prüfdienst auswählen …</option>
          <option v-for="[id, name] in controls" :key="id" :value="id" :disabled="flow.linkedGuardrailIds.includes(id)">{{ name }}</option>
        </select>
      </label>
      <div v-for="id in flow.linkedGuardrailIds" :key="id" class="assignment">
        <span>{{ controls.get(id) ?? id }}</span>
        <button type="button" :aria-label="'Zuordnung ' + (controls.get(id) || id) + ' entfernen'" @click="toggle('linkedGuardrailIds', id)">×</button>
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
      <select :value="flow.monitoringStatus" @change="emit('update', { monitoringStatus: ($event.target as HTMLSelectElement).value as DataFlow['monitoringStatus'] })">
        <option v-for="(label, value) in flowMonitoringLabels" :key="value" :value="value">{{ label }}</option>
      </select>
    </label>
    <p>Die Zuordnung dokumentiert die vorgesehene Kontrolle. Sie aktiviert keine automatische Prüfung des Datenflusses.</p>
  </div>
</template>

<style scoped>
.flow-controls { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr)); gap: 12px; }
.flow-controls > div, .flow-controls > label { min-width: 0; align-self: start; }
.flow-controls label { display: grid; gap: 6px; color: var(--ink-soft); font-size: 12px; font-weight: 650; }
.flow-controls select, .flow-controls input { width: 100%; min-width: 0; padding: 8px; min-height: 38px; font-size: 13px; }
.assignment { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 6px; padding-left: 8px; background: var(--surface); color: var(--ink-soft); font-size: 12px; overflow-wrap: anywhere; }
.assignment a { color: #354dcc; font-weight: 700; }
.assignment button { flex-shrink: 0; padding: 0; min-height: 31px; min-width: 31px; background: transparent; color: var(--ink); border-color: transparent; font-size: 18px; }
.assignment button:hover { background: var(--acid); }
.flow-controls summary, .flow-controls p { font-size: 12px; line-height: 1.5; color: var(--ink-soft); }
.flow-controls summary { margin-top: 8px; cursor: pointer; }
.flow-controls p { grid-column: 1 / -1; margin: 0; }
@media (max-width: 700px) {
  .flow-controls select, .flow-controls input { font-size: 16px; }
}
</style>
