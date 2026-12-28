<script setup lang="ts">
import { aiToolCatalog, isBpmnActivity, type BusinessProcess, type DataFlow, type DataFlowPatch } from '~/composables/useProcessMap'
import { dataFlowControlLabel, dataFlowDirectionLabel, dataFlowRoleLabel, dataSensitivityLabel } from '~/utils/flowRegister'

const props = defineProps<{ flow: DataFlow; processes: BusinessProcess[] }>()
const emit = defineEmits<{ update: [id: string, patch: DataFlowPatch] }>()
const source = computed(() => props.processes.find(process => process.id === props.flow.sourceProcessId))
const activities = computed(() => source.value?.steps.filter(step => isBpmnActivity(step) || step.id === props.flow.sourceStepId))
const activityLabels = computed(() => choiceLabels(activities.value ?? [], step => step.title))
const processLabels = computed(() => choiceLabels(props.processes, process => process.name))
// Bei importierten, widersprüchlichen Daten bleibt das bisherige Ziel
// sichtbar und lässt sich entfernen. Neue externe Ziele haben keinen Prozess.
const targets = computed(() => {
  if (!props.flow.isExternal) return processLabels.value
  const id = props.flow.targetProcessId
  return id ? new Map([[id, processLabels.value.get(id) ?? id]]) : new Map<string, string>()
})
const models = aiToolCatalog.filter(tool => tool.category === 'AI-Modell')
const editor = useTemplateRef<HTMLElement>('editor')
const { reviewFor } = useMapReviews()
const issues = computed(() => reviewFor(props.flow).issues)

function focusIssue(name: keyof DataFlowPatch) {
  const field = editor.value?.querySelector<HTMLElement>('[name="' + name + '"]')
  field?.focus({ preventScroll: true })
  field?.scrollIntoView({ block: 'center', inline: 'nearest' })
}

function toggleExternal(event: Event) {
  const control = event.target as HTMLInputElement
  const { id, targetProcessId, direction } = props.flow
  const patch: DataFlowPatch = { isExternal: control.checked }
  const changes = []
  if (control.checked && targetProcessId) {
    patch.targetProcessId = undefined
    changes.push('Verknüpfung zum Zielprozess „' + processLabels.value.get(targetProcessId) + '“ entfernen')
  }
  if (control.checked && direction === 'internal') {
    patch.direction = 'outbound'
    changes.push('Richtung auf „Ausgang“ setzen')
  }
  if (changes.length && !confirm('Als externen Datenfluss markieren?\n\n' + changes.map(text => '• ' + text).join('\n'))) {
    control.checked = false
    return
  }
  emit('update', id, patch)
}

function field<K extends keyof DataFlowPatch>(key: K) {
  return computed({
    get: () => props.flow[key],
    set: (value: DataFlow[K]) => emit('update', props.flow.id, { [key]: value })
  })
}
const label = field('label')
const sourceStepId = field('sourceStepId')
const sourceSystem = field('sourceSystem')
const targetProcessId = field('targetProcessId')
const targetSystem = field('targetSystem')
const aiToolId = field('aiToolId')
const sensitivity = field('sensitivity')
const aiRole = field('aiRole')
const direction = field('direction')
const owner = field('owner')
const controlStatus = field('controlStatus')
const controlNote = field('controlNote')

// Kommas, Leerzeichen und Cursorposition während der Eingabe erhalten.
// Im Datensatz liegt schon vor dem Verlassen des Feldes die bereinigte Liste.
const categoryDraft = ref<string>()
const categories = computed({
  get: () => categoryDraft.value ?? props.flow.dataCategories.join(', '),
  set(value: string) {
    categoryDraft.value = value
    emit('update', props.flow.id, { dataCategories: value.split(',') })
  }
})
watch(() => props.flow, () => { categoryDraft.value = undefined })
</script>

<template>
  <div ref="editor" class="flow-editor">
    <div v-if="issues.length" class="wide flow-issues" role="group" aria-label="Offene Punkte im Datenfluss">
      <strong>Direkt zum Feld</strong>
      <button v-for="{ message, field } in issues" :key="message" type="button" @click="focusIssue(field)">{{ message }}</button>
    </div>
    <label class="tool-field wide">Bezeichnung
      <input v-model="label" placeholder="Datenfluss" @blur="label = label.trim() || 'Datenfluss'" />
    </label>
    <label class="tool-field wide">Aktivität im Quellprozess · {{ source?.name }}
      <select v-model="sourceStepId">
        <option :value="undefined">Gesamter Prozess</option>
        <option v-for="step in activities" :key="step.id" :value="step.id">{{ activityLabels.get(step.id) }}</option>
      </select>
    </label>
    <label class="tool-field">Quellsystem<input v-model="sourceSystem" name="sourceSystem" /></label>
    <ChoicePicker :key="flow.id" :model-value="targetProcessId" :choices="targets" :exclude="flow.sourceProcessId"
      label="Zielprozess (optional)" name="targetProcessId" empty-label="Kein Zielprozess" filter-label="Ziel suchen"
      :disabled="flow.isExternal && !targetProcessId" @update:model-value="targetProcessId = $event || undefined" />
    <label class="tool-field">Zielsystem / Anbieter<input v-model="targetSystem" name="targetSystem" /></label>
    <label class="tool-field">KI-Tool
      <select v-model="aiToolId">
        <option :value="undefined">Nicht zugeordnet</option>
        <option v-if="aiToolId && !models.some(tool => tool.id === aiToolId)" :value="aiToolId">{{ aiToolId }}</option>
        <option v-for="tool in models" :key="tool.id" :value="tool.id">{{ tool.name }}</option>
      </select>
    </label>
    <label class="tool-field wide">Datenkategorien · kommagetrennt
      <input v-model="categories" name="dataCategories" placeholder="z. B. Anfrage, Kundendaten" @blur="categoryDraft = undefined" />
    </label>
    <label class="tool-field">Sensitivität
      <select v-model="sensitivity" name="sensitivity">
        <option v-for="(title, id) in dataSensitivityLabel" :key="id" :value="id">{{ title }}</option>
      </select>
    </label>
    <label class="tool-field">KI-Rolle
      <select v-model="aiRole">
        <option v-for="(title, id) in dataFlowRoleLabel" :key="id" :value="id">{{ title }}</option>
      </select>
    </label>
    <label class="tool-field">Richtung
      <select v-model="direction" name="direction">
        <option v-for="(title, id) in dataFlowDirectionLabel" :key="id" :value="id" :disabled="flow.isExternal && id === 'internal'">{{ title }}</option>
      </select>
    </label>
    <label class="tool-field">Verantwortung<input v-model="owner" name="owner" /></label>
    <label class="tool-field">Kontrollstatus
      <select v-model="controlStatus" name="controlStatus">
        <option v-for="(title, id) in dataFlowControlLabel" :key="id" :value="id">{{ title }}</option>
      </select>
    </label>
    <label class="external"><input :checked="flow.isExternal" name="isExternal" type="checkbox" @change="toggleExternal" />Externer Datenfluss</label>
    <FlowControls :flow="flow" @update="emit('update', flow.id, $event)" />
    <label class="tool-field wide">Kontrollnotiz{{ controlStatus === 'blocked' ? ' / Blockiergrund' : '' }}
      <textarea :key="flow.id" v-model="controlNote" name="controlNote" rows="3" />
    </label>
  </div>
</template>

<style scoped>
.flow-editor { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 185px), 1fr)); gap: 12px; margin-top: 16px; }
.wide { grid-column: 1 / -1; overflow-wrap: anywhere; }
.flow-issues { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; color: var(--ink-soft); font-size: 12px; }
.flow-issues button { max-width: 100%; overflow-wrap: anywhere; min-height: 34px; padding: 6px 9px; font-size: inherit; color: var(--err); border-color: transparent; background: var(--err-soft); text-align: left; }
.flow-issues button:hover { border-color: currentColor; }
.external { align-self: end; display: flex; align-items: center; gap: 8px; min-height: 43px; font-size: 13px; font-weight: 650; color: var(--ink-soft); }
.external input { width: 18px; height: 18px; flex-shrink: 0; }
</style>
