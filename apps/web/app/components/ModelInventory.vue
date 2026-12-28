<script setup lang="ts">
const props = defineProps<{ provider: string; models: { id: string; name: string }[] }>()
const expanded = ref(false)
const query = ref('')
const page = ref(1)
const search = useTemplateRef<HTMLInputElement>('search')
const matches = computed(() => {
  const pattern = query.value.trim().toLowerCase()
  return pattern ? props.models.filter(model => model.name.toLowerCase().includes(pattern)) : props.models
})
const { pages, visible, goTo } = useListPage(matches, page, 'results', 10)
const previewSize = 5
watch(query, () => { page.value = 1 })
watch(() => props.models.length, total => {
  if (total <= previewSize) {
    expanded.value = false
    query.value = ''
    page.value = 1
  }
})

async function toggle() {
  expanded.value = !expanded.value
  if (expanded.value) {
    await nextTick()
    search.value?.focus()
  }
}
</script>

<template>
  <div v-if="models.length" class="inventory">
    <button v-if="models.length > previewSize" class="toggle button-secondary" type="button" :aria-expanded="expanded" @click="toggle">
      {{ expanded ? 'Liste einklappen' : 'Modelle durchsuchen' }} ({{ models.length }})
    </button>
    <label v-if="expanded" class="tool-field">
      Modell-ID bei {{ provider }}
      <input ref="search" v-model="query" type="search" autocomplete="off" placeholder="Nach Modell suchen" />
    </label>
    <p v-if="expanded" ref="results" class="tool-note" role="status" tabindex="-1">
      {{ matches.length ? matches.length + ' von ' + models.length + ' Modellen' : 'Keine Modelle gefunden.' }}
    </p>
    <template v-if="!expanded || matches.length">
      <small>Modell-ID zum Kopieren auswählen</small>
      <div class="model-list">
        <CopyButton v-for="model in expanded ? visible : models.slice(0, previewSize)" :key="model.id" class="model"
          :text="model.name" :label="model.name" title="Modell-ID kopieren" />
      </div>
    </template>
    <ListPager v-if="expanded" :page="page" :pages="pages" :label="'Modelle von ' + provider" @go="goTo" />
  </div>
  <small v-else>Keine Modelle gemeldet</small>
</template>

<style scoped>
.inventory { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.toggle { justify-self: start; }
.inventory button { max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
.inventory p { margin: 0; }
small { color: var(--muted); font-size: 12px; line-height: 1.45; }
.model-list { display: flex; flex-wrap: wrap; gap: 6px; }
.model { min-height: 32px; border-radius: 0; padding: 5px 8px; text-transform: none; letter-spacing: normal; font-size: 12px; font-weight: 500; line-height: 1.45; text-align: left; }
.model:not(:hover) { background: var(--surface-soft); color: var(--ink-soft); border-color: var(--border-strong); }
</style>
