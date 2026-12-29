<script setup lang="ts">
import { calculateProcessMetrics, metricPercent } from '~/composables/useProcessMap'

import { actionsCsv, governanceActions } from '~/utils/actions'

const desktop = useRuntimeConfig().public.desktop
const { processes, metrics, dataFlows, demoPreset, storageProblem, storageLoaded } = useProcessMap()
const { data, state, refresh, status } = usePlatformHealth()
const coverage = computed(() => {
  const { activities, automatedActivities, aiActivities } = metrics.value
  const angle = 360 / (activities || 1)
  return {
    rules: automatedActivities - aiActivities,
    style: { '--ai': aiActivities * angle + 'deg', '--automated': automatedActivities * angle + 'deg' }
  }
})
const onlineServices = computed(() => Object.values(data.value?.services ?? {}).filter(service => service.status === 'ok').length)
const totalServices = computed(() => Object.keys(data.value?.services ?? {}).length)
const { search, processPage, expanded, urgentOnly, taskSearch, taskType, taskPage } = useDashboardFilters()
const activeProcesses = computed(() => processes.value.filter(process => process.status === 'active').length)
const processLabels = computed(() => choiceLabels(processes.value, process => process.name))
const matchingProcesses = computed(() => {
  const term = search.value.trim().toLowerCase()
  if (!term) return processes.value
  const names = processLabels.value
  return processes.value.filter(process => [names.get(process.id)!, process.id, process.domain, process.owner]
    .some(field => field.toLowerCase().includes(term)))
})
const { pages: processPages, visible: currentProcesses, goTo: goToProcesses } = useListPage(matchingProcesses, processPage, 'portfolio', 12)
const visibleProcesses = computed(() => currentProcesses.value.map(process => ({
  ...process, name: processLabels.value.get(process.id)!, metrics: calculateProcessMetrics([process])
})))
watch(search, () => { processPage.value = 1 })
const { policies, review, complete, pending, refresh: refreshPolicies } = usePolicyReview(dataFlows)
const attentionItems = computed(() => governanceActions(processes.value, dataFlows.value, policies.value))
const urgent = computed(() => attentionItems.value.filter(item => item.level === 'high'))
const hasTaskFilter = computed(() => Boolean(urgentOnly.value || taskSearch.value.trim() || taskType.value !== 'all'))
const filteredItems = computed(() => {
  const items = urgentOnly.value ? urgent.value : attentionItems.value
  const term = taskSearch.value.trim().toLowerCase()
  if (!term && taskType.value === 'all') return items
  const type = taskType.value
  return items.filter(item => (type === 'score' ? item.affectsScore : type === 'all' || item.type === type)
    && (!term || [item.title, item.type, item.owner, item.processName, item.detail, ...Object.values(item.query)]
      .some(field => field?.toLowerCase().includes(term))))
})
const { pages: taskPages, currentPage: visiblePage, visible: currentItems, goTo: goToTasks } =
  useListPage(filteredItems, taskPage, 'priorities', 12, complete)
const visibleItems = computed(() => expanded.value ? currentItems.value : filteredItems.value.slice(0, 4))
const knownCount = computed(() => !complete.value && !attentionItems.value.length ? '–' : attentionItems.value.length)
watch([taskSearch, urgentOnly, taskType], () => { taskPage.value = 1 })
function resetTasks() {
  taskSearch.value = ''
  urgentOnly.value = false
  taskType.value = 'all'
}
function showScoreGaps() {
  resetTasks()
  taskType.value = 'score'
  expanded.value = true
  return goToTasks(1)
}
function toggleTasks() {
  expanded.value = !expanded.value
  if (!expanded.value) goToTasks(1)
}

function dashboardDate(day: Date) {
  return day.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })
}
const today = useState('dashboard-date', () => dashboardDate(new Date()))
let dayTimer: ReturnType<typeof setTimeout> | undefined
function refreshDate() {
  clearTimeout(dayTimer)
  const now = new Date()
  today.value = dashboardDate(now)
  // Bei der Zeitumstellung kann der nächste Tag schon nach 23 Stunden
  // oder erst nach 25 Stunden beginnen.
  const next = new Date(now)
  next.setHours(24, 0, 0, 0)
  if (!document.hidden) dayTimer = setTimeout(refreshDate, next.getTime() - now.getTime())
}
onMounted(() => {
  refreshDate()
  document.addEventListener('visibilitychange', refreshDate)
  window.addEventListener('focus', refreshDate)
})
onBeforeUnmount(() => {
  clearTimeout(dayTimer)
  document.removeEventListener('visibilitychange', refreshDate)
  window.removeEventListener('focus', refreshDate)
})

function exportActions() {
  const date = localFileDate()
  downloadText(`safair-aufgaben-${date}.csv`, actionsCsv(filteredItems.value, review.value), 'text/csv')
}

const statusLabel = (status: string) => status === 'active' ? 'Produktiv' : status === 'pilot' ? 'Pilot' : 'Geplant'
</script>

<template>
  <div class="dashboard-page">
    <header class="page-head dashboard-head">
      <div>
        <p class="page-kicker">Governance-Übersicht</p>
        <h1>KI-Governance auf einen Blick</h1>
        <p class="page-description">Sieh, wo KI im Einsatz ist und welche Kontrollen noch fehlen.</p>
      </div>
      <div class="head-actions">
        <span class="report-date">{{ today }}</span>
        <a v-if="storageLoaded && storageProblem !== 'invalid' && attentionItems.length" class="button button-secondary tasks-jump" href="#aufgaben">Offene Punkte ({{ attentionItems.length }}) ↓</a>
        <NuxtLink to="/process-map" class="button">
          Zur Prozesskarte
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6" /></svg>
        </NuxtLink>
      </div>
    </header>

    <div class="workspace-bar">
      <span v-if="!storageLoaded" role="status">Prozesskarte wird geladen …</span>
      <span v-else-if="storageProblem">{{ storageProblem === 'invalid' ? 'Keine auswertbare Karte' : desktop ? 'Angaben aus diesem Fenster' : 'Angaben aus diesem Tab' }}</span>
      <span v-else-if="demoPreset !== 'custom'"><strong>Beispieldaten</strong> · <NuxtLink to="/process-map">Eigene Karte anlegen oder importieren</NuxtLink></span>
      <span v-else><strong>Eigene Karte</strong> · {{ desktop ? 'Auf diesem Gerät gespeichert' : 'Nur in diesem Browser gespeichert' }}</span>
      <NuxtLink to="/playground" class="tool-link">Policies testen und vergleichen →</NuxtLink>
    </div>

    <section v-if="storageProblem === 'invalid'" class="card tool-empty">
      <h2>Deine Karte lässt sich nicht lesen</h2>
      <p class="tool-note">Kennzahlen und offene Punkte sind bis zur Wiederherstellung nicht verfügbar.</p>
      <NuxtLink class="button" to="/process-map">Zur Wiederherstellung</NuxtLink>
    </section>
    <section v-else-if="storageLoaded && !processes.length" class="card tool-empty">
      <h2>Noch keine Prozesse erfasst</h2>
      <p class="tool-note">Erstelle einen Prozess oder importiere deine BPMN-Datei. Hier erscheinen dann Kennzahlen und offene Kontrollen.</p>
      <NuxtLink class="button" to="/process-map">Zur Prozesslandkarte</NuxtLink>
    </section>
    <template v-else-if="storageLoaded">
    <section class="kpi-grid" aria-label="Management-Kennzahlen">
      <article class="kpi-card">
        <div class="kpi-icon kpi-icon--blue">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/></svg>
        </div>
        <div class="kpi-content">
          <span>Erfasste Prozesse</span>
          <strong>{{ processes.length }}</strong>
          <small><b>{{ activeProcesses }}</b> produktiv im Einsatz</small>
        </div>
      </article>

      <article class="kpi-card">
        <div class="kpi-icon kpi-icon--purple">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14.5 6.5a4 4 0 0 0-5-5l2 2-3 3-2-2a4 4 0 0 0 5 5L19 17l-2 2-7.5-7.5"/></svg>
        </div>
        <div class="kpi-content">
          <span>Automatisierungs&shy;grad</span>
          <strong>{{ metricPercent(metrics.automationRate, metrics.activities) }}</strong>
          <small><b>{{ metrics.automatedActivities }}</b> von {{ metrics.activities }} Aktivitäten</small>
        </div>
      </article>

      <article class="kpi-card">
        <div class="kpi-icon kpi-icon--purple">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3v3M5.6 5.6l2.1 2.1M3 12h3M18 12h3M16.3 7.7l2.1-2.1"/><rect x="7" y="8" width="10" height="11" rx="3"/><path d="M10 13h.01M14 13h.01M10 16h4"/></svg>
        </div>
        <div class="kpi-content">
          <span>KI-Anteil</span>
          <strong>{{ metricPercent(metrics.aiShare, metrics.activities) }}</strong>
          <small v-if="metrics.aiActivities">
            <b>{{ metrics.aiActivities }}</b> {{ metrics.aiActivities === 1 ? 'Aktivität' : 'Aktivitäten' }}
            <template v-if="metrics.aiAutonomousActivities">
              mit KI, davon {{ metrics.aiAutonomousActivities }} autonom ({{ metricPercent(metrics.aiAutonomy, metrics.aiActivities, '\u00a0%') }})
            </template>
            <template v-else>mit KI-Assistenz</template>
          </small>
          <small v-else>Keine Aktivitäten mit KI erfasst</small>
        </div>
      </article>

      <article class="kpi-card">
        <div class="kpi-icon kpi-icon--blue">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 17 10 11l4 4 6-8"/><path d="M14 7h6v6"/></svg>
        </div>
        <div class="kpi-content">
          <span>Automatisierungs&shy;potenzial</span>
          <strong>{{ metricPercent(metrics.automationPotential, metrics.manualActivities) }}</strong>
          <small v-if="metrics.manualActivities"><b>{{ metrics.potentialActivities }}</b> von {{ metrics.manualActivities }} manuellen Aktivitäten automatisierbar</small>
          <small v-else>Keine manuellen Aktivitäten erfasst</small>
        </div>
      </article>

      <article class="kpi-card">
        <div class="kpi-icon kpi-icon--green">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2 4 5v6c0 5.2 3.3 9 8 11 4.7-2 8-5.8 8-11V5z"/><path d="m9 12 2 2 4-4"/></svg>
        </div>
        <div class="kpi-content">
          <span>
            <button v-if="metrics.governedActivities < metrics.activities" type="button" class="kpi-tasks"
              aria-label="Lücken im Governance Score anzeigen" @click="showScoreGaps">Governance Score ↓</button>
            <template v-else>Governance Score</template>
          </span>
          <strong>{{ metricPercent(metrics.governanceScore, metrics.activities, '') }}<em>/100</em></strong>
          <small v-if="metrics.activities">
            <b>{{ metrics.governedActivities }}</b> von {{ metrics.activities }} {{ metrics.activities === 1 ? 'Aktivität' : 'Aktivitäten' }}
            mit Verantwortung, Kontrolle und ggf. Freigabe
          </small>
          <small v-else>Keine Aktivitäten erfasst</small>
        </div>
      </article>

      <article class="kpi-card">
        <div class="kpi-icon" :class="urgent.length || !complete ? 'kpi-icon--amber' : 'kpi-icon--green'">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
        </div>
        <div class="kpi-content">
          <span><a class="kpi-tasks" href="#aufgaben">Offene Punkte ↓</a></span>
          <strong>{{ knownCount }}</strong>
          <small v-if="!complete">Policy-Prüfung ausstehend</small>
          <small v-else-if="attentionItems.length">{{ urgent.length }} davon mit hoher Priorität</small>
          <small v-else>Keine offenen Kontrollen gefunden</small>
        </div>
      </article>
    </section>

    <section class="dashboard-grid">
      <article class="card portfolio-card">
        <div class="section-head">
          <div>
            <p class="section-kicker">Portfolio</p>
            <h2 ref="portfolio" tabindex="-1">Prozessabdeckung</h2>
          </div>
          <NuxtLink to="/process-map">Alle Prozesse <span>→</span></NuxtLink>
        </div>

        <div class="coverage-summary">
          <div class="score-ring" :style="coverage.style">
            <div><strong>{{ metrics.activities }}</strong><span>{{ metrics.activities === 1 ? 'Aktivität' : 'Aktivitäten' }}</span></div>
          </div>
          <div class="coverage-copy">
            <h3>Wie werden die Aktivitäten ausgeführt?</h3>
            <p v-if="metrics.activities">{{ metricPercent(metrics.automationRate, metrics.activities, '\u00a0%') }} der Aktivitäten laufen ganz oder teilweise automatisiert.
              Bei {{ metricPercent(metrics.aiShare, metrics.activities, '\u00a0%') }} kommt KI zum Einsatz.</p>
            <p v-else>Bisher sind keine Aktivitäten erfasst.</p>
            <div class="coverage-legend">
              <span><i class="legend-dot legend-dot--purple" /> Mit KI {{ metrics.aiActivities }}</span>
              <span><i class="legend-dot legend-dot--rules" /> Regelbasiert {{ coverage.rules }}</span>
              <span><i class="legend-dot" /> Manuell {{ metrics.manualActivities }}</span>
            </div>
          </div>
        </div>

        <div class="process-list">
          <input v-model="search" class="tool-input" type="search" placeholder="Name, ID, Bereich oder Verantwortung" aria-label="Prozesse durchsuchen" />
          <p v-if="search.trim() && visibleProcesses.length" class="tool-note task-count" role="status">{{ matchingProcesses.length }} von {{ processes.length }} Prozessen</p>
          <p v-if="!visibleProcesses.length" class="tool-note" role="status">Keine passenden Prozesse gefunden.</p>
          <NuxtLink
            v-for="process in visibleProcesses"
            :key="process.id"
            :to="{ path: '/process-map', query: { process: process.id } }"
            class="process-row"
          >
            <div class="process-avatar" aria-hidden="true">{{ labelPrefix(process.name) }}</div>
            <div class="process-main">
              <div class="process-title-line">
                <strong>{{ process.name }}</strong>
                <span class="status-pill" :class="process.status === 'active' ? 'status-ok' : process.status === 'pilot' ? 'status-warn' : 'status-neutral'">{{ statusLabel(process.status) }}</span>
              </div>
              <div class="progress-line"><span :style="{ width: `${process.metrics.automationRate}%` }" /></div>
            </div>
            <div class="process-stat"><strong>{{ metricPercent(process.metrics.automationRate, process.metrics.activities) }}</strong><span>Autom.</span></div>
            <div class="process-stat"><strong>{{ metricPercent(process.metrics.aiShare, process.metrics.activities) }}</strong><span>KI</span></div>
            <svg class="row-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>
          </NuxtLink>
          <ListPager :page="processPage" :pages="processPages" label="Seiten der Prozessabdeckung" @go="goToProcesses" />
        </div>
      </article>

      <aside class="right-column">
        <article id="aufgaben" ref="priorities" tabindex="-1" class="card attention-card">
          <div class="section-head">
            <div>
              <p class="section-kicker section-kicker--attention">Prioritäten</p>
              <h2>Offene Punkte</h2>
            </div>
            <span class="attention-count" role="status" :aria-label="pending ? 'Policy-Verknüpfungen werden geprüft' : undefined">
              {{ pending ? '…' : knownCount }}
            </span>
          </div>

          <div v-if="attentionItems.length" class="actions-bar">
            <label><input v-model="urgentOnly" type="checkbox" /> Nur hohe Priorität</label>
            <button class="button-secondary" :disabled="!filteredItems.length || pending" @click="exportActions">
              CSV<template v-if="complete || filteredItems.length"> ({{ filteredItems.length }})</template>
            </button>
          </div>
          <div class="attention-list">
            <div v-if="!complete && !pending" class="tool-note task-count" role="status">
              Policy-Verknüpfungen konnten nicht geprüft werden. Liste und CSV können unvollständig sein.
              <button class="button-ghost" @click="refreshPolicies()">Erneut prüfen</button>
            </div>
            <select v-if="attentionItems.length" v-model="taskType" class="tool-input task-search" aria-label="Art des offenen Punkts">
              <option value="all">Alle Arten</option>
              <option value="score">Lücken im Governance Score</option>
              <option value="Aktivität">Aktivitäten</option>
              <option value="Datenfluss">Datenflüsse</option>
              <option value="Prozess">Prozesse</option>
            </select>
            <input v-if="attentionItems.length" v-model="taskSearch" type="search" class="tool-input task-search" aria-label="Offene Punkte durchsuchen" placeholder="Aufgabe, ID, Prozess oder Zuständigkeit" />
            <div v-if="attentionItems.length && hasTaskFilter" class="task-filter-summary">
              <span v-if="complete || filteredItems.length" class="tool-note" role="status">{{ filteredItems.length }} von {{ attentionItems.length }} Punkten gefunden</span>
              <button class="button-ghost" @click="resetTasks">Filter zurücksetzen</button>
            </div>
            <p v-else-if="!attentionItems.length && complete" class="tool-note" role="status">Keine offenen Kontrollen in der Karte.</p>
            <NuxtLink
              v-for="item in visibleItems"
              :key="item.id"
              :to="{ path: '/process-map', query: item.query }"
              class="attention-item"
            >
              <span class="attention-marker" :class="`attention-marker--${item.level}`">
                <span aria-hidden="true">{{ item.level === 'high' ? '!' : '·' }}</span>
              </span>
              <span><strong>{{ item.title }}</strong><small>{{ item.level === 'high' ? 'Hohe Priorität · ' : '' }}{{ item.processName }}{{ item.owner ? ' · ' + item.owner : '' }}</small><small>{{ item.detail }}</small></span>
              <span class="attention-arrow" aria-hidden="true">→</span>
            </NuxtLink>
            <ListPager v-if="expanded" :page="visiblePage" :pages="taskPages" label="Seiten der offenen Punkte" @go="goToTasks" />
            <button v-if="filteredItems.length > 4" class="button-secondary more" :aria-expanded="expanded" @click="toggleTasks">
              {{ expanded ? 'Weniger anzeigen' : taskPages > 1 ? 'Mehr anzeigen (' + filteredItems.length + ' Punkte)' : 'Alle ' + filteredItems.length + ' Punkte anzeigen' }}
            </button>
          </div>
        </article>

        <article class="card system-card">
          <div class="system-head">
            <div>
              <p class="section-kicker">Plattformstatus</p>
              <h2>Safety Services</h2>
            </div>
            <button class="refresh-button" :disabled="status === 'pending'" aria-label="Status aktualisieren" @click="refresh()">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 11a8.1 8.1 0 1 0 2 5.3M20 4v7h-7"/></svg>
            </button>
          </div>
          <div v-if="state === 'error'" class="system-state system-state--error"><span /> Gateway nicht erreichbar</div>
          <div v-else-if="state === 'pending'" class="system-state"><span class="pulse" /> Status wird geladen …</div>
          <div v-else class="system-state" :class="state === 'ok' ? 'system-state--ok' : 'system-state--warn'"><span /> {{ onlineServices }} von {{ totalServices }} Diensten erreichbar</div>
          <p><NuxtLink class="tool-link" to="/monitoring">Status und Antwortzeiten ansehen →</NuxtLink></p>
        </article>
      </aside>
    </section>
    </template>
  </div>
</template>

<style scoped>
.workspace-bar, .actions-bar { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 12px; }
.workspace-bar { margin: -6px 0 22px; color: var(--ink-soft); font-size: 13px; }
.workspace-bar a { color: #354dcc; font-weight: 650; }
.actions-bar { padding: 14px 20px; font-size: 13px; }
.actions-bar label { display: flex; gap: 8px; align-items: center; cursor: pointer; }
.actions-bar input { width: 17px; height: 17px; margin: 0; accent-color: var(--ink); }
.actions-bar button { min-height: 34px; font-size: 11px; }
.task-filter-summary { margin-bottom: 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.process-list :deep(.pager), .attention-list :deep(.pager) { padding-top: 12px; margin-bottom: 0; }
.attention-list .more { margin-block: 12px; width: 100%; }
.attention-list .attention-item { padding-block: 12px; overflow-wrap: anywhere; }
.attention-item:hover strong { text-decoration: underline; }
.attention-marker { font-weight: 800; font-size: 19px; }
.process-list input { margin-block: 12px; }
.system-state--warn { color: var(--warn); background: var(--warn-soft); }
.system-state--warn > span { background: var(--warn); }

.dashboard-head { align-items: center; }
.head-actions { display: flex; flex-direction: column-reverse; flex-shrink: 0; align-items: flex-end; gap: 12px; }
.report-date { color: var(--muted); font-size: 13px; text-transform: capitalize; }
.button svg { width: 15px; }

.kpi-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0; margin-bottom: 28px; border: 1px solid var(--border-strong); background: var(--surface); }
.kpi-card { min-width: 0; min-height: 150px; padding: 24px; display: flex; align-items: flex-start; gap: 16px; background: var(--surface); border: 0; border-left: 1px solid var(--border-strong); border-radius: 0; box-shadow: none; }
.kpi-card:first-child { border-left: 0; }
.kpi-card:nth-child(even) { background: var(--surface-muted); }
.kpi-icon { width: 42px; height: 42px; flex: 0 0 auto; display: grid; place-items: center; border: 1px solid currentColor; border-radius: 0; }
.kpi-icon svg { width: 21px; }
.kpi-icon--blue { color: var(--accent); background: transparent; }
.kpi-icon--purple { color: var(--purple); background: var(--purple-soft); }
.kpi-icon--green { color: var(--ok); background: var(--ok-soft); }
.kpi-icon--amber { color: var(--warn); background: var(--warn-soft); }
.kpi-content { min-width: 0; display: flex; flex: 1; flex-direction: column; }
.kpi-content > span { margin-bottom: 6px; color: #4f4e48; font-size: 13px; font-weight: 650; }
.kpi-content > strong { color: var(--text); font-family: 'Space Grotesk Variable', sans-serif; font-size: 32px; line-height: 1.05; letter-spacing: -1.6px; }
.kpi-content > strong em { margin-left: 2px; color: var(--muted-light); font-size: 12px; font-style: normal; letter-spacing: 0; }
.kpi-content small { max-width: 30ch; margin-top: 8px; color: var(--muted); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; white-space: normal; }
.kpi-content small b { color: var(--ok); font-weight: 700; }

.dashboard-grid { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(330px, .8fr); gap: 24px; align-items: start; }
.portfolio-card { padding: 0; overflow: hidden; }
.section-head { padding: 21px 22px 18px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border-strong); background: var(--surface-soft); }
.section-head h2, .system-head h2 { margin: 3px 0 0; font-size: 19px; }
.section-head > a { color: #354dcc; font-size: 12.5px; font-weight: 750; text-decoration: none; }
.section-head > a span { margin-left: 4px; }
.section-kicker { margin: 0; color: #354dcc; font-size: 10.5px; font-weight: 800; letter-spacing: 1.05px; text-transform: uppercase; }
.section-kicker--attention { color: var(--warn); }

.coverage-summary { min-height: 174px; margin: 22px 22px 8px; padding: 22px 24px; display: flex; align-items: center; gap: 26px; border: 1px solid var(--ink); border-radius: 0; background: var(--acid); }
.score-ring { width: 112px; height: 112px; flex: 0 0 auto; padding: 9px; border-radius: 50%; background: conic-gradient(var(--purple) var(--ai), var(--ink) var(--ai) var(--automated), #ecebe3 var(--automated)); }
.score-ring > div { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: 50%; background: var(--acid); box-shadow: inset 0 0 0 1px var(--ink); }
.score-ring strong { font-family: 'Space Grotesk Variable', sans-serif; font-size: 23px; letter-spacing: -1px; }
.score-ring span { margin-top: 2px; color: #4f4e48; font-size: 11px; font-weight: 750; }
.coverage-copy h3 { margin: 0 0 8px; font-size: 17px; letter-spacing: -0.2px; }
.coverage-copy p { max-width: 520px; margin: 0; color: #4f4e48; font-size: 13px; line-height: 1.6; }
.coverage-legend { margin-top: 16px; display: flex; flex-wrap: wrap; gap: 8px 18px; color: #4f4e48; font-size: 11.5px; font-weight: 650; }
.legend-dot { width: 9px; height: 9px; display: inline-block; margin-right: 5px; border-radius: 50%; background: #ecebe3; border: 1px solid rgba(23,23,20,.4); }
.legend-dot--rules { background: var(--ink); }
.legend-dot--purple { background: var(--purple); }

.process-list { padding: 7px 22px 13px; }
.process-row { padding-block: 10px; min-height: 76px; display: flex; align-items: center; gap: 13px; border-top: 1px solid var(--border); text-decoration: none; transition: background 150ms; }
.process-row:hover { margin: 0 -10px; padding-inline: 10px; border-radius: 0; background: var(--surface-soft); }
.process-avatar { width: 35px; height: 35px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 0; background: var(--ink); color: var(--acid); font-size: 9px; font-weight: 800; }
.process-main { min-width: 0; flex: 1; }
.process-title-line { display: flex; align-items: center; gap: 5px 8px; flex-wrap: wrap; }
.process-title-line > strong { font-size: 13px; overflow-wrap: anywhere; min-width: 0; }
.process-title-line .status-pill { padding: 4px 7px; font-size: 10px; }
.process-title-line .status-pill::before { width: 4px; height: 4px; }
.progress-line { height: 4px; margin-top: 8px; overflow: hidden; border-radius: 2px; background: #e9edf3; }
.progress-line span { height: 100%; display: block; border-radius: inherit; background: var(--accent); }
.process-stat { width: 58px; display: flex; flex-direction: column; align-items: flex-end; }
.process-stat strong { font-size: 12.5px; }
.process-stat span { margin-top: 2px; color: var(--muted); font-size: 10px; }
.row-arrow { width: 15px; color: #9ca8b8; }

.right-column { display: grid; gap: 20px; }
.attention-card { padding: 0; overflow: hidden; }
.tasks-jump { display: none; }
.kpi-tasks { color: #354dcc; text-underline-offset: 3px; }
button.kpi-tasks {
  display: inline;
  min-height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  letter-spacing: normal;
  text-transform: none;
  text-align: left;
  text-decoration: underline;
}
button.kpi-tasks:hover { color: var(--ink); }
.task-search { margin-bottom: 12px; }
.task-count { margin-bottom: 10px; }
.attention-count { min-width: 25px; height: 25px; display: grid; place-items: center; border: 1px solid var(--ink); border-radius: 50%; background: var(--acid); color: var(--ink); font-size: 10px; font-weight: 800; }
.attention-list { padding: 0 20px 12px; }
.attention-item { min-height: 72px; display: flex; align-items: center; gap: 11px; border-top: 1px solid var(--border); text-decoration: none; }
.attention-item > span:nth-child(2) { min-width: 0; flex: 1; }
.attention-item strong { display: block; font-size: 12.5px; line-height: 1.4; }
.attention-item small { margin-top: 4px; display: block; color: var(--muted); font-size: 11px; line-height: 1.45; }
.attention-marker { width: 28px; height: 28px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 0; }
.attention-marker svg { width: 15px; }
.attention-marker--high { color: var(--err); background: var(--err-soft); }
.attention-marker--medium { color: var(--warn); background: var(--warn-soft); }
.attention-marker--info { color: var(--ok); background: var(--ok-soft); }
.attention-arrow { color: #a9b2c0; font-size: 14px; }

.system-card { padding: 22px; background: var(--surface-muted); }
.system-head { display: flex; align-items: center; justify-content: space-between; }
.refresh-button { width: 32px; min-height: 32px; padding: 0; border-color: var(--border); background: var(--surface); color: var(--muted); }
.refresh-button:hover { border-color: var(--border-strong); background: var(--surface-soft); color: var(--text); }
.refresh-button svg { width: 14px; }
.system-state { margin-top: 17px; padding: 12px 13px; display: flex; align-items: center; gap: 8px; border: 1px solid var(--border-strong); border-radius: 0; background: var(--surface); color: var(--muted); font-size: 12px; font-weight: 700; }
.system-state > span { width: 7px; height: 7px; border-radius: 50%; background: var(--muted-light); }
.system-state--ok { color: var(--ok); background: var(--ok-soft); }
.system-state--ok > span { background: var(--ok); }
.system-state--error { color: var(--err); background: var(--err-soft); }
.system-state--error > span { background: var(--err); }
.system-card > p { margin: 13px 2px 0; color: var(--muted); font-size: 11.5px; line-height: 1.6; }

@media (max-width: 1220px) {
  .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .tasks-jump { display: inline-flex; }
  .dashboard-grid { grid-template-columns: 1fr; }
  .right-column { grid-template-columns: 1fr 1fr; }
}

@media (max-width: 720px) {
  .dashboard-head { align-items: flex-start; flex-direction: column; gap: 16px; padding-block: 14px; margin-bottom: 22px; }
  .head-actions { width: 100%; align-items: stretch; flex-direction: row; gap: 8px; }
  .head-actions .button { flex: 1; padding-inline: 5px; font-size: 10px; text-align: center; }
  .report-date, .kpi-icon { display: none; }
  .kpi-card { min-height: 116px; padding: 14px; }
  .kpi-card:nth-child(odd) { border-left: none; }
  .kpi-card:nth-child(n+3) { border-top: 1px solid var(--border); }
  .kpi-content > span { font-size: 12px; line-height: 1.3; overflow-wrap: anywhere; }
  .kpi-content > strong { font-size: 26px; }
  .kpi-content small { margin-top: 6px; font-size: 11.5px; }
  .workspace-bar { margin-bottom: 16px; }
  .attention-item strong { font-size: 14px; }
  .attention-item small { font-size: 12px; }
  .right-column { grid-template-columns: 1fr; }
  .coverage-summary { padding: 18px; align-items: flex-start; flex-direction: column; }
  .score-ring { align-self: center; }
  .process-stat { display: none; }
}
</style>
