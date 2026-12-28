<script setup lang="ts">
import { gapLabels, type DataFlowGap } from '~/utils/flowReview'

const props = defineProps<{ processLabels: ReadonlyMap<string, string> }>()
const emit = defineEmits<{ open: [gap: DataFlowGap, origin: HTMLButtonElement] }>()
const { gapTypeFilter, gapSearch, gapPage } = useProcessFilters()
const { portfolioGaps, complete, pending } = useMapReviews()
const preference = 'safair:process-map-kpis'
const expanded = ref(false)
const filtered = computed(() => gapTypeFilter.value !== 'all' || !!gapSearch.value.trim())
const index = computed(() => portfolioGaps.value.map(gap => [
  gap.title, gapLabels[gap.type], gap.detail, props.processLabels.get(gap.processId), gap.processId, gap.dataFlowId, gap.relationId
].join(' ').toLowerCase()))
const results = computed(() => {
  if (!filtered.value) return portfolioGaps.value
  const terms = gapSearch.value.toLowerCase().split(/\s+/).filter(Boolean)
  const texts = terms.length ? index.value : []
  return portfolioGaps.value.filter((gap, i) => (gapTypeFilter.value === 'all' || gap.type === gapTypeFilter.value)
    && terms.every(term => texts[i]!.includes(term)))
})
const listComplete = computed(() => complete.value || !['all', 'policy_unavailable'].includes(gapTypeFilter.value))
const { pages, currentPage, visible, goTo, resetPage } = useListPage(results, gapPage, 'gapHeading', 25, listComplete)

watch([gapTypeFilter, gapSearch], resetPage)
function clearFilters() {
  gapTypeFilter.value = 'all'
  gapSearch.value = ''
}

onMounted(() => {
  try { expanded.value = localStorage.getItem(preference) === 'true' } catch { /* optionale Anzeigeeinstellung */ }
})
function toggle() {
  expanded.value = !expanded.value
  try { localStorage.setItem(preference, String(expanded.value)) } catch { /* optionale Anzeigeeinstellung */ }
}
</script>

<template>
  <section class="kpi-disclosure">
    <button type="button" class="kpi-disclosure-toggle" data-process-tour="portfolio-kpis" :aria-expanded="expanded" :aria-controls="expanded ? 'portfolio-kpis' : undefined" @click="toggle">
      <span class="kpi-disclosure-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
      </span>
      <span>
        <strong>Governance-Lücken</strong>
        <small v-if="complete || pending">
          <PendingLabel :pending="pending" message="Policy-Abgleich läuft …">{{ portfolioGaps.length }} {{ portfolioGaps.length === 1 ? 'Hinweis' : 'Hinweise' }} zu Datenflüssen · {{ portfolioGaps.filter(gap => gap.priority === 'high').length }} mit hoher Priorität</PendingLabel>
        </small>
        <small v-else>Policy-Abgleich offen</small>
      </span>
      <svg class="kpi-disclosure-chevron" :class="{ open: expanded }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m7 10 5 5 5-5"/></svg>
    </button>
    <MapReviewNotice v-if="!complete && !pending" />
    <Transition name="kpi-panel">
      <div v-if="expanded" id="portfolio-kpis" class="portfolio-gap-panel">
        <header>
          <div class="explanation">
            <strong>Offene Kontrollen</strong>
            <span>Öffne einen Hinweis, um den Datenfluss oder Prozess zu bearbeiten.</span>
          </div>
          <input v-model="gapSearch" type="search" aria-label="Offene Kontrollen durchsuchen" placeholder="Prozess, Hinweis, ID …" />
          <select v-model="gapTypeFilter" aria-label="Lückentyp filtern">
            <option value="all">Alle Lückentypen</option>
            <option v-for="(label, type) in gapLabels" :key="type" :value="type">{{ label }}</option>
          </select>
          <div v-if="filtered" class="tool-head results">
            <span role="status">{{ listComplete ? '' : 'Bisher ' }}{{ results.length }} von {{ portfolioGaps.length }} Hinweisen</span>
            <button type="button" class="button-secondary" @click="clearFilters">Hinweisfilter zurücksetzen</button>
          </div>
        </header>
        <div v-if="visible.length" ref="gapHeading" tabindex="-1" class="portfolio-gap-list">
          <button v-for="gap in visible" :key="gap.id" type="button" @click="emit('open', gap, $event.currentTarget as HTMLButtonElement)">
            <i :class="`priority-${gap.priority}`">{{ gap.priority === 'high' ? 'Hoch' : 'Mittel' }}</i>
            <span>
              <small>{{ processLabels.get(gap.processId) }}</small>
              <strong>{{ gap.title }}</strong>
              <em>{{ gap.detail }}</em>
            </span>
            <b>Öffnen →</b>
          </button>
        </div>
        <div v-else class="portfolio-gap-empty">
          {{ listComplete ? 'Keine passenden Hinweise gefunden.' : 'Die Zuordnungen zu Policies sind noch nicht geprüft.' }}
        </div>
        <ListPager :page="currentPage" :pages="pages" label="Seiten mit offenen Kontrollen" @go="goTo" />
      </div>
    </Transition>
  </section>
</template>

<style scoped>
.kpi-disclosure { min-width: 0; border: 1px solid var(--border-strong); background: var(--surface); }
.kpi-disclosure-toggle { width: 100%; min-height: 52px; padding: 8px 14px; display: flex; align-items: center; gap: 11px; border: 0; border-radius: 0; background: var(--surface-soft); color: var(--text); text-align: left; }
.kpi-disclosure-toggle:hover { background: #e3e0d7; color: var(--text); }
.kpi-disclosure-toggle > span:nth-child(2) { min-width: 0; display: flex; flex: 1; flex-direction: column; }
.kpi-disclosure-toggle strong { font-size: 12px; }
.kpi-disclosure-toggle small { margin-top: 2px; color: var(--ink-soft); font-size: 12px; font-weight: 500; text-transform: none; letter-spacing: normal; }
.kpi-disclosure-icon { width: 31px; height: 31px; flex: 0 0 auto; display: grid; place-items: center; border: 1px solid var(--ink); background: var(--acid); }
.kpi-disclosure-icon svg { width: 17px; }
.kpi-disclosure-chevron { width: 16px; transition: transform 160ms; }
.kpi-disclosure-chevron.open { transform: rotate(180deg); }
.kpi-panel-enter-active, .kpi-panel-leave-active { overflow: hidden; transition: opacity 160ms, transform 160ms; }
.kpi-panel-enter-from, .kpi-panel-leave-to { opacity: 0; transform: translateY(-5px); }
.review-notice { padding-inline: 14px; }
.portfolio-gap-panel { border-top: 1px solid var(--border-strong); }
header { padding: 12px 14px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; background: var(--surface-soft); }
.explanation { display: grid; gap: 3px; flex: 1 1 270px; font-size: 14px; }
header span, .portfolio-gap-empty { color: var(--ink-soft); font-size: 13px; line-height: 1.5; }
header input, header select { min-width: 0; max-width: 100%; min-height: 42px; flex: 1 1 210px; padding: 8px; background: var(--surface); font-size: 14px; }
.results { flex-basis: 100%; }
.portfolio-gap-list { max-height: min(460px, 60vh); overflow-y: auto; }
.portfolio-gap-list button { width: 100%; padding: 12px 14px; display: grid; grid-template-columns: 58px minmax(0, 1fr) auto; gap: 8px 16px; border: 0; border-radius: 0; border-top: 1px solid var(--border); background: var(--surface); color: var(--text); text-align: left; text-transform: none; letter-spacing: normal; line-height: 1.45; }
.portfolio-gap-list button:hover { border-color: var(--border); background: var(--surface-soft); }
.portfolio-gap-list button:focus-visible { outline-offset: -3px; }
.portfolio-gap-list button > i { padding: 4px 8px; font-size: 12px; font-style: normal; font-weight: 750; text-align: center; }
.priority-high { background: var(--err-soft); color: var(--err); }
.priority-medium { background: var(--warn-soft); color: var(--warn); }
.portfolio-gap-list button > span { min-width: 0; display: grid; gap: 2px; overflow-wrap: anywhere; }
.portfolio-gap-list small { color: var(--ink-soft); font-size: 12px; font-weight: 650; }
.portfolio-gap-list strong { font-size: 14px; }
.portfolio-gap-list em { color: var(--ink-soft); font-size: 13px; font-style: normal; font-weight: 450; }
.portfolio-gap-list b { color: var(--ink); font-size: 13px; }
.portfolio-gap-empty { padding: 20px; text-align: center; }
.pager { padding: 12px 14px; border-top: 1px solid var(--border); }
@container (max-width: 520px) {
  header input, header select { flex-basis: 100%; }
  .portfolio-gap-list button { grid-template-columns: auto 1fr; }
  .portfolio-gap-list button > span { grid-area: 2 / 1 / 3 / -1; }
  .portfolio-gap-list b { grid-area: 1 / 2; justify-self: end; }
}
</style>
