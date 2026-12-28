<script setup lang="ts">
import type { MergeChoices, MergeConflict, MergeSide } from '~/utils/processMerge'

const props = defineProps<{ conflicts: MergeConflict[]; choices: MergeChoices; busy: boolean; checked: boolean }>()
const emit = defineEmits<{ choose: [key: string, side?: MergeSide]; check: [] }>()
const page = ref(1)
const expanded = ref('')
const query = ref('')
const matches = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return props.conflicts
  return props.conflicts.filter(item => [item.kind, item.name, item.id].some(value => value.toLowerCase().includes(keyword)))
})
const { pages, visible, goTo } = useListPage(matches, page, 'heading', 5)
const differences = computed(() => visible.value.find(item => item.key === expanded.value)?.differences())
watch(query, () => { page.value = 1 })
watch([query, page], () => { expanded.value = '' })
function select(key: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('choose', key, value === 'local' || value === 'saved' ? value : undefined)
}
</script>

<template>
  <section class="merge-choices">
    <h3 ref="heading" tabindex="-1">Fassungen auswählen</h3>
    <p v-if="conflicts.length === 1">Beide Tabs haben denselben Eintrag unterschiedlich bearbeitet oder gelöscht.</p>
    <p v-else>Beide Tabs haben {{ conflicts.length }} Einträge unterschiedlich bearbeitet oder gelöscht.</p>
    <p>Wähle für jeden Eintrag eine vollständige Fassung. Unabhängige Änderungen aus beiden Tabs bleiben erhalten.
      Die Unterschiede können vertrauliche Angaben enthalten.</p>
    <label v-if="conflicts.length > 5" class="tool-field">
      <span>Konflikte durchsuchen</span>
      <input v-model="query" type="search" placeholder="Bezeichnung, Typ oder ID" />
    </label>
    <p v-if="!matches.length" role="status">Keine passenden Einträge gefunden.</p>
    <section v-for="item in visible" :key="item.key" class="merge-entry">
      <h4>{{ item.kind }} · {{ item.name }}</h4>
      <code v-if="item.id !== item.name">{{ item.id }}</code>
      <p v-if="item.localDeleted || item.savedDeleted" class="tool-message tool-message--warn">
        {{ item.localDeleted ? 'In diesem Tab' : 'Im anderen Tab' }} wurde der Eintrag gelöscht.
      </p>
      <button type="button" class="button-secondary" :aria-expanded="expanded === item.key"
        @click="expanded = expanded === item.key ? '' : item.key">
        {{ expanded === item.key ? 'Unterschiede ausblenden' : 'Unterschiede anzeigen' }}
      </button>
      <template v-if="expanded === item.key">
        <div v-for="change in differences" :key="change.field">
          <strong>{{ change.field }}</strong>
          <ComparisonValues left-name="Dieser Tab" right-name="Anderer Tab" :left="change.local" :right="change.saved" />
        </div>
      </template>
      <label class="tool-field">
        <span>Fassung für {{ item.kind }}</span>
        <select :aria-label="'Fassung für ' + item.kind + ' ' + item.name + ' · ' + item.id"
          :value="choices.get(item.key) ?? ''" :disabled="busy" @change="select(item.key, $event)">
          <option value="">Bitte auswählen</option>
          <option value="local">Dieser Tab · {{ item.localDeleted ? 'Eintrag löschen' : 'Eintrag behalten' }}</option>
          <option value="saved">Anderer Tab · {{ item.savedDeleted ? 'Eintrag löschen' : 'Eintrag behalten' }}</option>
        </select>
      </label>
    </section>
    <ListPager :page="page" :pages="pages" label="Seiten der Tab-Konflikte" @go="goTo" />
    <p role="status">Fassung gewählt · {{ choices.size }} von {{ conflicts.length }}</p>
    <button type="button" class="button-secondary" :disabled="busy || checked || choices.size !== conflicts.length" @click="emit('check')">
      Auswahl prüfen
    </button>
  </section>
</template>

<style scoped>
.merge-choices { font-size: 14px; line-height: 1.5; }
h3 { margin: 0; font-size: 16px; }
h4 { margin: 0; font-size: 14px; }
.merge-entry { border-top: 1px solid var(--border); padding: 14px 0; }
code { display: block; font-size: 12px; color: var(--ink-soft); white-space: normal; }
.merge-entry button { margin: 8px 0; }
label { margin-top: 10px; }
</style>
