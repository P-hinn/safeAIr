<script setup lang="ts" generic="T extends { id: string }">
const props = defineProps<{
  processId: string
  processName: string
  label: string
  items: T[]
  searchText: (item: T) => string
}>()
const { sections } = useProcessFilters()
const key = computed(() => JSON.stringify([props.processId, props.label]))
const state = computed(() => sections.value.get(key.value))
const page = computed({
  get: () => state.value?.page ?? 1,
  set: value => { if (state.value) state.value.page = value }
})
const size = 12
const indexed = computed(() => props.items.map(item => props.searchText(item).toLowerCase()))
const filtered = computed(() => {
  if (!state.value) return
  const search = state.value.search.trim().toLowerCase()
  if (!search) return props.items
  const terms = search.split(/\s+/)
  const texts = indexed.value
  return props.items.filter((_, index) => terms.every(term => texts[index]!.includes(term)))
})
const { pages, visible, goTo } = useListPage(filtered, page, 'heading', size)
watch(() => state.value?.search, () => { page.value = 1 })

function toggle(event: Event) {
  const panel = event.currentTarget as HTMLDetailsElement
  if (!panel.isConnected) return
  if (!panel.open) sections.value.delete(key.value)
  else if (!state.value) sections.value.set(key.value, { search: '', page: 1 })
}
</script>

<template>
  <details :open="!!state" @toggle="toggle">
    <summary :aria-label="label + ' (' + items.length + ') · ' + processName">{{ label }} ({{ items.length }})</summary>
    <div v-if="state" class="entries">
      <label v-if="items.length > size || state.search" class="tool-field">
        {{ label }} durchsuchen
        <input v-model="state.search" type="search" />
      </label>
      <p v-if="items.length > size || state.search" ref="heading" class="tool-note" role="status" tabindex="-1">
        {{ filtered?.length }} von {{ items.length }} Treffern
      </p>
      <ul v-if="visible.length">
        <li v-for="item in visible" :key="item.id"><slot :item="item" /></li>
      </ul>
      <button v-else type="button" class="button-secondary" @click="state.search = ''">Suche löschen</button>
      <ListPager :page="page" :pages="pages" :label="'Seiten · ' + label + ' · ' + processName" @go="goTo" />
    </div>
  </details>
</template>

<style scoped>
details { min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
details[open] { flex-basis: 100%; }
summary { font-weight: 650; color: var(--ink-soft); cursor: pointer; padding: 8px 0; }
.entries { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
ul { margin: 0; padding: 0; list-style: none; }
li { padding: 9px 0; border-top: 1px solid var(--border); line-height: 1.5; }
.entries > button { justify-self: start; }
</style>
