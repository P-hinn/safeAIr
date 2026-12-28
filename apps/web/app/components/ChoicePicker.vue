<script setup lang="ts">
const props = defineProps<{
  choices: ReadonlyMap<string, string>
  modelValue?: string
  label: string
  name?: string
  filterLabel: string
  emptyLabel?: string
  disabled?: boolean
  exclude?: string
  assigned?: string[]
}>()
const emit = defineEmits<{ 'update:modelValue': [id: string] }>()
const id = useId()
const query = ref('')
const pageSize = 40
const limit = ref(pageSize)
const filterable = computed(() => props.choices.size > pageSize)
const matches = computed(() => {
  const filter = filterable.value ? query.value.trim().toLowerCase() : ''
  return [...props.choices].filter(([key, name]) => key !== props.exclude
    && (!filter || name.toLowerCase().includes(filter) || key.toLowerCase().includes(filter)))
})
const visible = computed(() => new Map(matches.value.slice(0, limit.value)))
// Auch ein gewählter Eintrag außerhalb der ersten Seite oder der aktuellen
// Suche muss im Feld stehen bleiben. Er zählt nicht noch einmal als Treffer.
const extra = computed(() => {
  const selected = props.modelValue
  return selected && !visible.value.has(selected) ? props.choices.get(selected) : undefined
})
const picker = useTemplateRef<HTMLSelectElement>('picker')

function searchKey(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'Enter') {
    // In einem Dialog würde Enter sonst das gesamte Formular absenden.
    event.preventDefault()
    if (matches.value.length) picker.value?.focus()
  } else if (event.key === 'Escape' && query.value) {
    event.preventDefault()
    event.stopPropagation()
    query.value = ''
  }
}

watch([query, () => props.choices, () => props.exclude], () => { limit.value = pageSize })
watch([filterable, () => props.disabled], ([enabled, disabled]) => {
  if (!enabled || disabled) query.value = ''
})
function select(event: Event) {
  const select = event.target as HTMLSelectElement
  const value = select.value
  if (props.assigned) select.value = ''
  if (value || !props.assigned) emit('update:modelValue', value)
  query.value = ''
  limit.value = pageSize
}
</script>

<template>
  <div class="tool-field picker">
    <label :for="id">{{ label }}</label>
    <input v-if="filterable" type="search" v-model="query" :aria-label="filterLabel"
      placeholder="Name oder ID filtern" :disabled="disabled" @keydown="searchKey" />
    <select ref="picker" :id="id" :name="name" :value="modelValue ?? ''" :disabled="disabled" @change="select">
      <option v-if="emptyLabel" value="">{{ emptyLabel }}</option>
      <option v-if="modelValue && !choices.has(modelValue)" :value="modelValue" disabled>Nicht mehr verfügbar</option>
      <option v-for="[key, title] in visible" :key="key" :value="key" :disabled="assigned?.includes(key)">{{ title }}</option>
      <optgroup v-if="modelValue && extra" label="Aktuelle Auswahl">
        <option :value="modelValue" :disabled="modelValue === exclude || assigned?.includes(modelValue)">{{ extra }}</option>
      </optgroup>
    </select>
    <div v-if="filterable" class="results">
      <span role="status">{{ visible.size }} von {{ matches.length }} Treffern</span>
      <button v-if="limit < matches.length" type="button" class="button-secondary"
        :disabled="disabled" :aria-label="label + ' · Weitere anzeigen'" @click="limit += pageSize">Weitere anzeigen</button>
    </div>
  </div>
</template>

<style scoped>
.picker { grid-template-columns: minmax(0, 1fr); }
.results { display: flex; flex-wrap: wrap; gap: 6px; justify-content: space-between; align-items: center; font-weight: 450; font-size: 12px; }
.results button { padding: 5px 8px; min-height: 34px; font-size: 12px; }
</style>
