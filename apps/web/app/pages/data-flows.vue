<script setup lang="ts">
import { flowMonitoringLabels } from '~/composables/useProcessMap'
import {
  dataFlowControlLabel, dataFlowDirectionLabel, dataFlowRoleLabel, dataSensitivityLabel,
  filterRegister, flowRegister, registerCsv, registerFilters, referenceOptions
} from '~/utils/flowRegister'
import { downloadText } from '~/utils/files'

const { processes, dataFlows, demoPreset, storageLoaded, storageProblem } = useProcessMap()
const { policies, hasLinks, complete, pending, status, refresh } = usePolicyReview(dataFlows)
const { search, processId, role, partnerId, filter, reference, page, reset } = useRegisterFilters()
const references = computed(() => referenceOptions(dataFlows.value, policies.value))
const includeNotes = ref(false)
const processLabels = computed(() => choiceLabels(
  [...processes.value].sort((a, b) => a.name.localeCompare(b.name, 'de')), process => process.name
))
const rows = computed(() => flowRegister(processes.value, dataFlows.value, policies.value))
const filtered = computed(() => filterRegister(rows.value, {
  search: search.value, processId: processId.value, role: role.value, partnerId: partnerId.value,
  filter: filter.value, reference: reference.value
}))
const { pages, currentPage, visible, goTo } = useListPage(filtered, page, 'heading', 25, complete)
const uncertain = computed(() => !complete.value && !filtered.value.length
  && (Boolean(search.value.trim()) || ['open', 'urgent', 'unavailable'].includes(filter.value)))
const counts = computed(() => [
  { id: 'all', label: 'Gesamt', count: rows.value.length },
  { id: 'open', label: 'Handlungsbedarf', count: rows.value.filter(row => row.review.reasons.length).length },
  { id: 'urgent', label: 'Hohe Priorität', count: rows.value.filter(row => row.review.urgent).length },
  { id: 'external', label: 'Extern', count: rows.value.filter(row => row.flow.isExternal).length }
] as const)
const hasFilters = computed(() => Boolean(search.value || processId.value || filter.value !== 'all' || reference.value))

watch([search, processId, role, partnerId, filter, reference], () => { page.value = 1 })
watchEffect(() => {
  if (!storageLoaded.value) return
  if (processId.value && !processLabels.value.has(processId.value)) processId.value = ''
  if (!processId.value) role.value = 'either'
  if (partnerId.value && (!processId.value || partnerId.value === processId.value || !processLabels.value.has(partnerId.value))) {
    partnerId.value = ''
  }
  if (reference.value && !references.value.some(group => group.options.some(([key]) => key === reference.value))) reference.value = ''
})

function download() {
  const csv = registerCsv(filtered.value, includeNotes.value)
  downloadText('safair-datenfluesse-' + localFileDate() + '.csv', csv, 'text/csv')
}
</script>

<template>
  <div class="tool-page register-page">
    <header class="page-head">
      <div>
        <p class="page-kicker">Governance</p>
        <h1>Datenflussregister</h1>
        <p class="page-description">Verfolge, welche Systeme Daten austauschen, wer dafür verantwortlich ist und welche Kontrollen noch offen sind.</p>
      </div>
      <NuxtLink class="button button-secondary" to="/process-map">Zur Prozesskarte</NuxtLink>
    </header>

    <p v-if="!storageLoaded" class="tool-message" role="status">Die lokale Karte wird geladen …</p>
    <div v-else-if="storageProblem === 'invalid'" class="tool-message tool-message--error">
      Die lokale Karte lässt sich nicht lesen. <NuxtLink class="tool-link" to="/process-map">Zur Wiederherstellung</NuxtLink>
    </div>
    <section v-else-if="!rows.length" class="card tool-empty">
      <h2>Noch keine Datenflüsse</h2>
      <p class="tool-note">Wähle auf der Prozesskarte „Verbindung“ und dann „Datenfluss“. Alternativ kannst du im Workflow-Designer einen Datenfluss direkt an einer Aktivität anlegen.</p>
      <NuxtLink class="button" to="/process-map">Prozesskarte öffnen</NuxtLink>
    </section>
    <template v-else>
      <div class="tool-head">
        <p class="tool-note">
          <strong>{{ demoPreset === 'custom' ? 'Eigene Karte' : 'Beispieldaten' }}</strong> · Lokal gespeicherte Angaben.
          Zugeordnete Kontrollen und Monitoring-Status sind manuell dokumentiert.
        </p>
        <div v-if="hasLinks && status !== 'error'" class="review-action">
          <span class="tool-note" role="status" :class="{ concealed: !pending }">Policy-Verknüpfungen werden geprüft …</span>
          <button class="button-ghost" :class="{ concealed: pending }" :disabled="pending" @click="refresh()">Policies aktualisieren</button>
        </div>
      </div>
      <div v-if="hasLinks && status === 'error'" role="alert" class="tool-message tool-message--warn">
        Policy-Abgleich nicht verfügbar. Namen und fehlende Policies können in Suche, Zählung und CSV fehlen.
        <button class="button-secondary" @click="refresh()">Erneut versuchen</button>
      </div>
      <div class="counts" role="group" aria-label="Gesamtes Register nach Schwerpunkt filtern">
        <button v-for="item in counts" :key="item.id" :aria-pressed="filter === item.id"
          @click="filter = filter === item.id ? 'all' : item.id">
          <span>{{ item.label }}</span><strong>{{ item.count }}</strong>
        </button>
      </div>

      <section class="card tool-stack" aria-labelledby="register-title">
        <div class="tool-fields">
          <label class="tool-field search">Register durchsuchen
            <input v-model="search" type="search" placeholder="System, Kategorie, Person, Policy …" />
          </label>
          <ChoicePicker v-model="processId" :choices="processLabels" label="Beteiligter Prozess"
            empty-label="Alle Prozesse" filter-label="Im Register nach Prozessen suchen" />
          <template v-if="processId">
            <label class="tool-field">Rolle des Prozesses
              <select v-model="role">
                <option value="either">Quelle oder Ziel</option>
                <option value="source">Nur als Quelle</option>
                <option value="target">Nur als Ziel</option>
              </select>
            </label>
            <ChoicePicker v-model="partnerId" :choices="processLabels" :exclude="processId"
              label="Zweiter Prozess" empty-label="Beliebig" filter-label="Gegenstelle suchen" />
          </template>
          <label class="tool-field">Schwerpunkt
            <select v-model="filter">
              <option v-for="(label, value) in registerFilters" :key="value" :value="value"
                :disabled="value === 'unavailable' && status !== 'success'">{{ label }}</option>
            </select>
          </label>
          <label class="tool-field">Verknüpfung oder Status
            <select v-model="reference">
              <option value="">Alle Verknüpfungen</option>
              <optgroup v-for="group in references" :key="group.label" :label="group.label">
                <option v-for="[key, label] in group.options" :key="key" :value="key">{{ label }}</option>
              </optgroup>
            </select>
          </label>
          <button v-if="hasFilters" class="button-ghost" @click="reset">Filter zurücksetzen</button>
        </div>

        <div v-if="processId && partnerId" class="tool-head route">
          <p class="tool-note" role="status">
            <template v-if="role === 'either'">
              In beiden Richtungen zwischen <strong>{{ processLabels.get(processId) }}</strong>
              und <strong>{{ processLabels.get(partnerId) }}</strong>
            </template>
            <template v-else>
              Von <strong>{{ processLabels.get(role === 'source' ? processId : partnerId) }}</strong>
              an <strong>{{ processLabels.get(role === 'source' ? partnerId : processId) }}</strong>
            </template>
          </p>
          <button v-if="role !== 'either'" class="button-secondary" @click="role = role === 'source' ? 'target' : 'source'">
            Gegenrichtung anzeigen
          </button>
        </div>

        <div class="tool-head">
          <h2 id="register-title" ref="heading" tabindex="-1" aria-live="polite">
            <template v-if="uncertain">Policy-Abgleich ausstehend</template>
            <template v-else>{{ filtered.length }} von {{ rows.length }} Datenflüssen</template>
          </h2>
          <div class="tool-actions">
            <label class="tool-note"><input v-model="includeNotes" type="checkbox" /> Kontrollnotizen einschließen</label>
            <button :disabled="!filtered.length || pending" @click="download">
              CSV herunterladen<template v-if="!uncertain"> ({{ filtered.length }})</template>
            </button>
          </div>
        </div>
        <p class="tool-note">Die CSV enthält alle gefilterten Einträge, auch auf weiteren Seiten. Sie kann vertrauliche Angaben enthalten.</p>
        <p v-if="uncertain" class="tool-note">Für diese Auswahl können noch Treffer hinzukommen. Deine Filter bleiben erhalten.</p>
        <div v-else-if="!visible.length" class="tool-empty">
          <h3>Keine passenden Datenflüsse</h3>
          <p class="tool-note">Ändere die Suche oder setze die Filter zurück.</p>
        </div>
        <ul v-else class="entries">
          <li v-for="{ flow, title, source, step, target, tool, controls, linked, review } in visible" :key="flow.id">
            <div class="flow">
              <NuxtLink class="tool-link" :to="{ path: '/process-map', query: { process: flow.sourceProcessId, flow: flow.id } }">
                {{ title }} →
              </NuxtLink>
              <span>{{ source }}{{ step ? ' · ' + step : '' }}</span>
              <span v-if="target">Zielprozess · {{ target }}</span>
              <span>{{ flow.sourceSystem || 'Quellsystem offen' }} → {{ flow.targetSystem || target || 'Ziel offen' }}{{ flow.isExternal ? ' (extern)' : '' }}</span>
            </div>
            <div>
              <strong>{{ dataSensitivityLabel[flow.sensitivity] }}</strong>
              <span>{{ flow.dataCategories.join(', ') || 'Kategorien offen' }}</span>
              <span>{{ dataFlowDirectionLabel[flow.direction] }} · {{ dataFlowRoleLabel[flow.aiRole] }}</span>
              <span v-if="tool">{{ tool }}</span>
            </div>
            <div>
              <strong>{{ flow.owner || 'Verantwortung offen' }}</strong>
              <span>{{ dataFlowControlLabel[flow.controlStatus] }}</span>
              <span v-if="linked.length">Policies · {{ linked.join(', ') }}</span>
              <span v-if="controls.length">Prüfdienste · {{ controls.join(', ') }}</span>
              <span>Monitoring · {{ flowMonitoringLabels[flow.monitoringStatus] }}</span>
            </div>
            <div>
              <strong v-if="review.urgent" class="urgent">Hohe Priorität</strong>
              <strong v-else-if="review.reasons.length" class="open">Handlungsbedarf</strong>
              <strong v-else-if="linked.length && status !== 'success'">Policy-Abgleich offen</strong>
              <strong v-else>Keine offenen Punkte</strong>
              <span v-for="reason in review.reasons" :key="reason">{{ reason }}</span>
              <NuxtLink v-for="id in review.invalid" :key="id" class="tool-link" :to="{ path: '/policies', query: { policy: id } }">
                {{ policies?.invalid.get(id) }} in Policies öffnen
              </NuxtLink>
              <details v-if="flow.controlNote">
                <summary>Kontrollnotiz</summary>
                <span class="note">{{ flow.controlNote }}</span>
              </details>
            </div>
          </li>
        </ul>
        <ListPager :page="currentPage" :pages="pages" label="Seiten im Datenflussregister" @go="goTo" />
      </section>
    </template>
  </div>
</template>

<style scoped>
.register-page h1, .entries li { overflow-wrap: anywhere; }
.register-page .page-head > a { flex-shrink: 0; }
/* Beim Laden darf sich das Register unter dem Mauszeiger nicht verschieben. */
.review-action { display: grid; place-items: center end; }
.review-action > * { grid-area: 1 / 1; min-width: 0; }
.review-action .concealed { visibility: hidden; }
.counts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.counts button { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 18px; color: var(--ink); background: var(--surface-raised); border-color: var(--border); text-transform: none; font-size: 13px; letter-spacing: normal; text-align: left; }
.counts button:hover { border-color: var(--ink); }
.counts button[aria-pressed=true] { color: var(--paper); background: var(--ink); }
.counts strong { font-size: 26px; font-variant-numeric: tabular-nums; }
.counts button[aria-pressed=true] strong { color: var(--acid); }
.search { flex-grow: 1.6; }
.route { padding: 14px; background: var(--surface-muted); }
.route p { flex: 1 1 320px; margin: 0; min-width: 0; }
.route button { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
#register-title { font-size: 19px; }
.entries { margin: 0; padding: 0; list-style: none; }
/* Auch nach dem Auflösen der Policy-IDs sollen die üblichen Namen in die Spalte passen. */
.entries li { display: grid; grid-template-columns: 1.32fr 1fr minmax(17em, 1fr) 1fr; gap: 24px; padding: 20px 0; font-size: 13px; border-top: 1px solid var(--border); line-height: 1.5; }
.entries li:last-child { padding-bottom: 0; }
.entries li > div { display: flex; flex-direction: column; min-width: 0; gap: 4px; }
.flow a { font-size: 15px; }
.entries span { color: var(--muted); }
.entries .urgent { color: #a02731; }
.entries .open { color: #84530c; }
.note { white-space: pre-wrap; }
@media (max-width: 1160px) {
  .entries li, .counts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 620px) {
  .entries li { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .counts { gap: 8px; }
  .counts button { padding: 12px 14px; align-items: flex-start; flex-direction: column; border-radius: 0; gap: 4px; }
  .tool-fields { flex-direction: column; align-items: stretch; }
  .tool-field { flex-basis: auto; }
}
</style>
