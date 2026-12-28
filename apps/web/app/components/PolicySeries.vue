<script setup lang="ts">
import { assessExample, type ExampleResult } from '~/utils/policyExamples'
import { comparePreviews } from '~/utils/policyComparison'

const props = defineProps<{ cases: ExampleResult[]; total: number; subsetSize?: number; labels: Map<string, string> }>()
const emit = defineEmits<{ pick: [positions: number[]] }>()
const selected = defineModel<number>({ required: true })
const current = computed(() => props.cases[selected.value]?.example)
const custom = computed(() => !!current.value && 'expect' in current.value)
const assessmentLabels = { met: 'Erfüllt', missed: 'Abweichung', unknown: 'Offen' }
const rows = computed(() => props.cases.map(({ example, runs }, index) => ({
  example, index, comparison: comparePreviews(runs),
  reviews: runs.map(run => ({ policy: run.policy, ...assessExample(example, run.result) }))
})))
const totals = computed(() => [...props.labels].map(([id, name], index) => {
  const count = { met: 0, missed: 0, unknown: 0 }
  for (const { reviews } of rows.value) {
    const review = reviews[index]
    if (review) count[review.status]++
  }
  return { id, name, ...count }
}))

const pageSize = 5
const page = ref(Math.floor(selected.value / pageSize) + 1)
const comparing = computed(() => props.labels.size === 2)
const different = computed(() => rows.value.filter(row => row.comparison?.outcome === 'different'))
const checksOnly = computed(() => rows.value.filter(row =>
  row.comparison?.outcome === 'same' && row.comparison.checksDiffer))
const filter = ref<'all' | 'missed' | 'unknown' | 'different' | 'checks'>('all')
const filtered = computed(() => {
  if (filter.value === 'all') return rows.value
  if (filter.value === 'different') return different.value
  if (filter.value === 'checks') return checksOnly.value
  return rows.value.filter(row => row.reviews.some(review => review.status === filter.value))
})
const positions = computed(() => filtered.value.flatMap(({ example }) => 'position' in example ? [example.position] : []))
const { pages, visible, goTo } = useListPage(filtered, page, 'reviewHeading', pageSize)
watch(filter, () => {
  page.value = 1
  selected.value = filtered.value[0]?.index ?? 0
})
function showPage(next: number) {
  const item = filtered.value[(next - 1) * pageSize]
  if (item) selected.value = item.index
  void goTo(next)
}
const sample = useTemplateRef<HTMLElement>('sample')
async function choose(index: number) {
  selected.value = index
  await nextTick()
  if (custom.value && sample.value && sample.value.getBoundingClientRect().top > innerHeight * 0.8) {
    sample.value.focus({ preventScroll: true })
    sample.value.scrollIntoView({ block: 'start' })
  }
}
</script>

<template>
  <div class="card tool-stack">
    <div class="tool-head">
      <h3 v-if="subsetSize">Auswahl · {{ cases.length }} von {{ subsetSize }} ausgewertet</h3>
      <h3 v-else>{{ cases.length }} von {{ total }} {{ custom ? 'eigenen Fällen' : 'Beispielen' }} ausgewertet</h3>
      <span class="tool-note">Fall für den Prüfverlauf auswählen</span>
    </div>
    <p v-if="subsetSize" class="tool-note">Teillauf aus {{ total }} Fällen. Die Nummern entsprechen der vollständigen Testreihe.</p>
    <div v-if="custom" class="summary">
      <p v-for="item in totals" :key="item.id">
        <strong>{{ item.name }}</strong> · {{ item.met }} erfüllt · {{ item.missed }} {{ item.missed === 1 ? 'Abweichung' : 'Abweichungen' }} · {{ item.unknown }} offen
      </p>
    </div>
    <p v-if="comparing && cases.length > 1" class="tool-note">
      {{ different.length }} von {{ cases.length }} Fällen mit unterschiedlicher Wirkung.
      Der Vergleich berücksichtigt Sperren, Warnungen und die verarbeiteten Texte. Fälle mit Prüffehlern bleiben offen.
    </p>
    <div v-if="(custom || comparing) && cases.length > 1" class="tool-fields">
      <label class="tool-field">Ergebnisse filtern
        <select v-model="filter">
          <option value="all">Alle Fälle</option>
          <option v-if="comparing" value="different" :disabled="!different.length">Andere Wirkung ({{ different.length }})</option>
          <option v-if="comparing" value="checks" :disabled="!checksOnly.length">Nur andere Prüfschritte ({{ checksOnly.length }})</option>
          <option value="missed" :disabled="!totals.some(item => item.missed)">Mit Abweichung</option>
          <option value="unknown" :disabled="!totals.some(item => item.unknown)">Offene Fälle</option>
        </select>
      </label>
      <p ref="reviewHeading" class="tool-note review-count" tabindex="-1" role="status">
        {{ filtered.length }} von {{ cases.length }} Fällen
      </p>
      <button v-if="filter !== 'all' && positions.length" type="button" class="button-secondary" @click="emit('pick', positions)">
        {{ positions.length }} {{ positions.length === 1 ? 'Fall' : 'Fälle' }} für nächsten Lauf auswählen
      </button>
    </div>
    <div role="group" aria-label="Ergebnisse der Testreihe" class="series">
      <button v-for="{ example, reviews, index } in visible" :key="example.id" type="button"
        :aria-pressed="selected === index" @click="choose(index)">
        <strong>{{ 'position' in example ? example.position + '. ' : '' }}{{ example.title }}</strong>
        <span v-for="review in reviews" :key="review.policy.id">
          <small>{{ props.labels.get(review.policy.id) ?? review.policy.name }}</small>
          <b :class="review.status">{{ assessmentLabels[review.status] }}</b> · {{ review.label }}
          <small v-if="review.difference" class="difference">
            Erste Abweichung bei Zeichen {{ review.difference.position.toLocaleString('de-DE') }} · Soll <bdi>{{ review.difference.expected }}</bdi> · Ist <bdi>{{ review.difference.actual }}</bdi>
          </small>
        </span>
      </button>
    </div>
    <ListPager :page="page" :pages="pages" label="Seiten der Testergebnisse" @go="showPage" />
    <div v-if="current" ref="sample" class="sample" tabindex="-1">
      <p><strong>{{ current.title }}</strong> · {{ current.expectation }}</p>
      <div :key="current.id" class="sample-text" :tabindex="custom ? 0 : undefined">
        <p class="tool-note">Eingabe · {{ current.message }}</p>
        <p v-if="current.reply" class="tool-note">Beispielantwort · {{ current.reply }}</p>
        <p v-if="'expected' in current && current.expected" class="tool-note">Solltext · {{ current.expected }}</p>
      </div>
    </div>
    <p class="tool-note">Die Bewertung gilt nur für diese Beispiele. „Offen“ bedeutet, dass eine Prüfung fehlt, fehlgeschlagen ist oder kein eindeutiges Ergebnis vorliegt.</p>
  </div>
</template>

<style scoped>
.summary { display: grid; gap: 5px; font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
.series { display: grid; gap: 8px; }
.series button { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 14px; border-radius: 0; border-color: var(--border); text-transform: none; background: var(--surface-raised); color: var(--ink); text-align: left; letter-spacing: normal; font-size: 13px; font-weight: 450; line-height: 1.5; }
.series button:hover { border-color: var(--ink); }
.series button[aria-pressed=true] { border-color: var(--blue); background: var(--accent-soft); box-shadow: inset 3px 0 var(--blue); }
.series strong { flex: 0 1 155px; min-width: 0; overflow-wrap: anywhere; }
.series span { min-width: 0; overflow-wrap: anywhere; flex: 1 1 180px; }
.series small { display: block; font-size: 12px; margin-bottom: 3px; font-weight: 700; }
.series .difference { margin: 4px 0 0; font-weight: 500; }
.met { color: #086741; }
.missed { color: #982328; }
.unknown { color: #775009; }
.sample { display: grid; gap: 6px; line-height: 1.55; font-size: 14px; overflow-wrap: anywhere; }
.sample-text { display: grid; gap: 6px; white-space: pre-wrap; max-height: 300px; overflow: auto; }
.review-count { margin-bottom: 10px; }
@media (max-width: 640px) {
  .series button { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
}
</style>
