<script setup lang="ts">
import { flowMonitoringLabels, type DataFlowMonitoringStatus } from '~/composables/useProcessMap'

import {
  monitoringSchema, monitoringReport, type MonitorStatus, type CapabilityStatus, type MonitorCheck, type HistorySample, type MonitoringSnapshot
} from '~/utils/monitoring'

const gateway = useGateway()
const health = usePlatformHealth()
const snapshotRead = useSessionRead()
const needsLogin = ref(false)
const { dataFlows, flowLabels, demoPreset, processes, storageLoaded, storageProblem } = useProcessMap()
const data = shallowRef<MonitoringSnapshot>()
const error = ref('')
const loading = ref(false)
const activeService = ref('all')
const controller = new AbortController()

async function refresh(force = false) {
  if (loading.value) return
  loading.value = true
  snapshotRead.start()
  needsLogin.value = false
  try {
    const snapshot = await gateway<unknown>(force ? '/api/monitoring/refresh' : '/api/monitoring', {
      method: force ? 'POST' : 'GET', signal: controller.signal, timeout: 20_000
    })
    const current = monitoringSchema.parse(snapshot)
    if (!current.services.some(item => item.id === activeService.value)) activeService.value = 'all'
    data.value = current
    error.value = ''
    if (force) void health.refresh()
  } catch (reason) {
    if (controller.signal.aborted) return
    needsLogin.value = (reason as { status?: number } | null)?.status === 401
    error.value = serviceError(reason, 'Die aktuelle Messung konnte nicht geladen werden.')
  } finally {
    loading.value = false
  }
}

// Auch nach einer fehlgeschlagenen manuellen Prüfung nur den aktuellen
// Stand lesen. Eine neue Messung löst ausschließlich der Button aus.
snapshotRead.onRenewal(() => needsLogin.value, () => {
  if (!document.hidden) void refresh()
})
onMounted(() => refresh())
onBeforeUnmount(() => controller.abort())
useVisiblePolling(() => refresh())

const sortedChecks = computed(() => [...(data.value?.checks ?? [])]
  .filter((check) => activeService.value === 'all' || check.service === activeService.value)
  .sort((a, b) => {
    const priority = { down: 0, degraded: 1, up: 2 }
    return priority[a.status] - priority[b.status] || a.service.localeCompare(b.service)
  }))

function downloadMeasurements() {
  if (!data.value) return
  const report = monitoringReport(data.value, sortedChecks.value, Boolean(error.value))
  const date = localFileDate(new Date(data.value.checkedAt))
  downloadText('safair-monitoring-' + date + '.json', report, 'application/json')
}

const providers = computed(() => {
  const capabilities = data.value?.capabilities ?? []
  const models = Map.groupBy(capabilities, item => item.parentId)
  return capabilities.filter(item => item.category === 'AI Provider')
    .map(item => ({ ...item, models: models.get(item.id) ?? [] }))
})
const safetyCapabilities = computed(() => data.value?.capabilities.filter((item) => !['AI Provider', 'AI Model'].includes(item.category)) ?? [])
const configurationGaps = computed(() => data.value?.capabilities.filter(item => ['unconfigured', 'unavailable'].includes(item.status)) ?? [])
const capabilityIssues = computed(() => data.value?.capabilities.filter(item => item.status === 'issue') ?? [])
const endpointIssues = computed(() => data.value?.checks.filter((check) => check.status !== 'up') ?? [])

const issueCount = computed(() => endpointIssues.value.length + capabilityIssues.value.length)
const flowSelection = ref<DataFlowMonitoringStatus>()
const flowGroups = computed(() => (Object.keys(flowMonitoringLabels) as DataFlowMonitoringStatus[]).map(id => ({
  id, label: flowMonitoringLabels[id], flows: dataFlows.value.filter(flow => flow.monitoringStatus === id)
})))
const selectedGroup = computed(() => flowGroups.value.find(group => group.id === flowSelection.value))
const processNames = computed(() => choiceLabels(processes.value, process => process.name))
const endpoints = ref<HTMLElement>()

function selectService(id: string) {
  activeService.value = activeService.value === id ? 'all' : id
  endpoints.value?.focus({ preventScroll: true })
  endpoints.value?.scrollIntoView({ block: 'start' })
}
const lastUpdated = computed(() => data.value
  ? new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(data.value.checkedAt))
  : '–')

function paddedHistory(checkId: string) {
  const samples = data.value?.history[checkId] ?? []
  const padded: Array<HistorySample | null> = Array(Math.max(0, 30 - samples.length)).fill(null)
  return [...padded, ...samples.slice(-30)]
}

function healthCheckId(serviceId: string) {
  return data.value?.checks.find((check) => check.service === serviceId && check.kind === 'health')?.id ?? ''
}

// Balken und Prozentwert beziehen sich auf dieselben Health-Messungen.
const historyWindow = computed(() => {
  const traces = data.value?.checks.filter(check => check.kind === 'health').map(check => paddedHistory(check.id)) ?? []
  return Array.from({ length: 30 }, (_, index) => {
    const samples = traces.map(trace => trace[index]).filter((sample): sample is HistorySample => !!sample)
    if (!samples.length) return null
    const status: MonitorStatus = samples.some(sample => sample.status === 'down') ? 'down'
      : samples.some(sample => sample.status === 'degraded') ? 'degraded' : 'up'
    return { status, latencyMs: Math.round(samples.reduce((sum, sample) => sum + sample.latencyMs, 0) / samples.length) }
  })
})
const completed = computed(() => historyWindow.value.filter(Boolean))
const healthy = computed(() => completed.value.filter(sample => sample?.status === 'up').length)
const healthRate = computed(() => completed.value.length
  ? (healthy.value / completed.value.length).toLocaleString('de-DE', { style: 'percent', maximumFractionDigits: 1 }) : '–')

const statusLabel = (value: MonitorStatus) => value === 'up' ? 'Verfügbar' : value === 'degraded' ? 'Eingeschränkt' : 'Nicht erreichbar'
const capabilityLabels: Record<CapabilityStatus, string> = {
  available: 'Verfügbar', manual: 'Manuelle Modellwahl', unconfigured: 'Nicht konfiguriert',
  unavailable: 'Nicht installiert', issue: 'Problem'
}
const capabilityLabel = (value: CapabilityStatus) => capabilityLabels[value]
const kindLabel = (value: MonitorCheck['kind']) => value === 'health' ? 'Health' : value === 'inventory' ? 'Inventar' : 'API'
const serviceName = (id: string) => data.value?.services.find((service) => service.id === id)?.name ?? id
</script>

<template>
  <div class="monitoring-page">
    <header class="page-head monitoring-head">
      <div>
        <p class="page-kicker">Live Operations</p>
        <h1>Plattform-Monitoring</h1>
        <p class="page-description">Verfügbarkeit, Antwortzeiten und Konfigurationsstatus aller Services, Endpunkte und KI-Komponenten.</p>
      </div>
      <div class="monitor-actions">
        <span class="auto-refresh"><i /> Bei sichtbarem Tab alle 30 Sekunden</span>
        <button class="button-secondary" :disabled="loading" @click="refresh(true)">
          <svg :class="{ spinning: loading }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 11a8.1 8.1 0 1 0 2 5.3M20 4v7h-7"/></svg>
          {{ loading ? 'Prüfe …' : 'Jetzt prüfen' }}
        </button>
      </div>
    </header>

    <section v-if="storageLoaded && storageProblem !== 'invalid' && dataFlows.length" class="card flow-monitor" aria-labelledby="flow-heading">
      <div class="tool-head">
        <h2 id="flow-heading">Manuell dokumentierte Datenflüsse {{ demoPreset === 'custom' ? '' : '· Beispieldaten' }}</h2>
        <div class="tool-actions">
          <NuxtLink class="tool-link" to="/data-flows">Zum Datenflussregister →</NuxtLink>
          <NuxtLink class="tool-link" to="/process-map">Zur Prozesskarte →</NuxtLink>
        </div>
      </div>
      <div class="flow-groups">
        <button v-for="group in flowGroups" :key="group.id" class="button-secondary" :disabled="!group.flows.length"
          :aria-expanded="flowSelection === group.id" :class="{ deviation: group.id === 'deviation' && group.flows.length }"
          @click="flowSelection = flowSelection === group.id ? undefined : group.id">
          <strong>{{ group.flows.length }}</strong> {{ group.label }}
        </button>
      </div>
      <FlowReferences v-if="selectedGroup" :labels="flowLabels" :flows="selectedGroup.flows" :reference="'monitoring:' + selectedGroup.id">
        <template #prefix="{ flow }">{{ processNames.get(flow.sourceProcessId) }} · </template>
      </FlowReferences>
    </section>

    <div v-if="!error && !data" role="status" class="monitor-loading card">
      <span class="loader" />
      <strong>Plattform wird geprüft …</strong>
      <p>Health-Endpunkte, AI-Provider und Safety-Tools werden parallel abgefragt.</p>
    </div>

    <div v-else-if="error && !data" role="alert" class="gateway-outage card">
      <span class="outage-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
      </span>
      <div><strong>Monitoring nicht verfügbar</strong><p>{{ error }}</p></div>
      <button @click="refresh()">Erneut versuchen</button>
    </div>

    <template v-else-if="data">
      <p v-if="error" class="tool-message tool-message--warn" role="alert">Aktualisierung fehlgeschlagen. {{ error }} Die angezeigten Werte stammen vom {{ lastUpdated }} Uhr.</p>
      <section class="status-hero" :class="`status-hero--${error ? 'stale' : data.status}`">
        <div class="hero-status">
          <span class="hero-pulse"><i /></span>
          <div>
            <p>Plattformstatus</p>
            <h2 v-if="error">Letzte gültige Messung</h2>
            <h2 v-else>{{ data.status === 'up' ? 'Alle kritischen Systeme erreichbar' : data.status === 'degraded' ? 'Einzelne Komponenten eingeschränkt' : 'Kritische Services nicht erreichbar' }}</h2>
            <span>Letzte Prüfung {{ lastUpdated }} Uhr · abgeschlossen in {{ data.durationMs }} ms</span>
          </div>
        </div>
        <div class="uptime-window">
          <div class="timeline-label"><span>{{ completed.length }} {{ completed.length === 1 ? 'Messung' : 'Messungen' }} · alle Dienste</span><strong>{{ healthRate }} erreichbar</strong></div>
          <div class="uptime-bars">
            <i v-for="(sample, index) in historyWindow" :key="index" :class="sample ? `bar--${sample.status}` : 'bar--empty'" :title="sample ? `${statusLabel(sample.status)} · Ø ${sample.latencyMs} ms` : 'Noch keine Messung'" />
          </div>
        </div>
      </section>

      <section class="monitor-kpis">
        <article class="monitor-kpi">
          <span class="kpi-symbol symbol--green"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/></svg></span>
          <div><span>Services online</span><strong>{{ data.summary.servicesUp }}<small>/{{ data.summary.servicesTotal }}</small></strong><p>{{ data.summary.servicesUp === data.summary.servicesTotal ? 'Alle Services erreichbar' : `${data.summary.servicesTotal - data.summary.servicesUp} mit Problemen` }}</p></div>
        </article>
        <article class="monitor-kpi">
          <span class="kpi-symbol symbol--blue"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 12h16M12 4v16"/><circle cx="12" cy="12" r="9"/></svg></span>
          <div><span>Endpunkte verfügbar</span><strong>{{ data.summary.endpointsUp }}<small>/{{ data.summary.endpointsTotal }}</small></strong><p>{{ data.summary.endpointsTotal - data.summary.endpointsUp }} aktuell gestört</p></div>
        </article>
        <article class="monitor-kpi">
          <span class="kpi-symbol symbol--purple"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 9h.01M15 9h.01M9 15c2 1.4 4 1.4 6 0"/></svg></span>
          <div><span>AI & Safety verfügbar</span><strong>{{ data.summary.capabilitiesAvailable }}<small>/{{ data.summary.capabilitiesTotal }}</small></strong><p>{{ configurationGaps.length }} optional nicht eingerichtet</p></div>
        </article>
        <article class="monitor-kpi">
          <span class="kpi-symbol symbol--amber"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="9"/></svg></span>
          <div><span>Ø Antwortzeit</span><strong>{{ data.summary.averageLatencyMs }}<small>ms</small></strong><p>{{ data.summary.averageLatencyMs < 250 ? 'Sehr gute Performance' : data.summary.averageLatencyMs < 800 ? 'Im normalen Bereich' : 'Latenz prüfen' }}</p></div>
        </article>
      </section>

      <section class="monitor-grid">
        <article class="card services-card">
          <div class="section-head">
            <div><p class="section-kicker">Infrastruktur</p><h2>Services</h2></div>
            <span class="section-meta">{{ data.services.length }} überwacht</span>
          </div>
          <div class="service-list">
            <button
              v-for="service in data.services"
              :key="service.id"
              class="service-row"
              :class="{ 'service-row--active': activeService === service.id }"
              :aria-pressed="activeService === service.id"
              aria-controls="endpunkte" @click="selectService(service.id)"
            >
              <span class="service-status-icon" :class="`service-status-icon--${service.status}`"><i /></span>
              <span class="service-info"><strong>{{ service.name }}</strong><small>{{ service.endpointsUp }}/{{ service.endpointsTotal }} Endpunkte · {{ service.capabilityIssues }} Probleme</small></span>
              <span class="mini-history">
                <i v-for="(sample, index) in paddedHistory(healthCheckId(service.id))" :key="index" :class="sample ? `bar--${sample.status}` : 'bar--empty'" />
              </span>
              <span class="service-latency"><strong>{{ service.latencyMs }} ms</strong><small>{{ service.uptimePercent.toFixed(2) }}%</small></span>
              <span class="status-pill" :class="service.status === 'up' ? 'status-ok' : service.status === 'degraded' ? 'status-warn' : 'status-error'">{{ statusLabel(service.status) }}</span>
            </button>
          </div>
        </article>

        <aside class="card issues-card">
          <div class="section-head">
            <div><p class="section-kicker section-kicker--issues">Attention</p><h2>Aktive Probleme</h2></div>
            <span class="issue-counter">{{ issueCount }}</span>
          </div>
          <div v-if="!issueCount" class="all-clear">
            <span>✓</span><strong>{{ error ? 'Zuletzt keine Probleme erkannt' : 'Keine offenen Probleme' }}</strong><p>Keine Fehler bei den überwachten Endpunkten oder eingerichteten Komponenten.</p>
          </div>
          <div v-else class="issue-list">
            <div v-for="check in endpointIssues" :key="check.id" class="issue-row issue-row--critical">
              <span class="issue-dot" />
              <div><strong>{{ check.name }} · {{ statusLabel(check.status) }}</strong><p>{{ serviceName(check.service) }} · {{ check.error ?? `HTTP ${check.statusCode}` }}</p></div>
            </div>
            <div v-for="capability in capabilityIssues" :key="capability.id" class="issue-row">
              <span class="issue-dot" />
              <div><strong>{{ capability.name }}</strong><p>{{ capabilityLabel(capability.status) }} · {{ capability.detail }}</p></div>
            </div>
          </div>
          <p v-if="configurationGaps.length" class="tool-note optional">{{ configurationGaps.length }} optionale Komponenten sind nicht eingerichtet. <NuxtLink to="/tools" class="tool-link">Zum Katalog</NuxtLink></p>
        </aside>
      </section>

      <article ref="endpoints" id="endpunkte" class="card endpoints-card" tabindex="-1">
        <div class="section-head endpoint-head">
          <div><p class="section-kicker">Endpoint Monitoring</p><h2>Überwachte Endpunkte</h2></div>
          <div class="endpoint-filter" role="group" aria-label="Endpunkte nach Dienst filtern">
            <button :aria-pressed="activeService === 'all'" :class="{ active: activeService === 'all' }" @click="activeService = 'all'">Alle</button>
            <button v-for="service in data.services" :key="service.id" :aria-pressed="activeService === service.id" :class="{ active: activeService === service.id }" @click="activeService = service.id">{{ service.name }}</button>
          </div>
        </div>
        <table class="endpoint-table" aria-label="Messwerte der Endpunkte">
          <thead>
            <tr class="endpoint-row endpoint-row--head">
              <th scope="col">Endpunkt</th><th scope="col">Dienst</th><th scope="col">Typ</th>
              <th scope="col">Antwortzeit</th><th scope="col">HTTP</th><th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="check in sortedChecks" :key="check.id" class="endpoint-row">
              <th scope="row" class="endpoint-name"><strong>{{ check.name }}</strong><code>{{ check.path }}</code></th>
              <td>{{ serviceName(check.service) }}</td>
              <td class="type-badge">{{ kindLabel(check.kind) }}</td>
              <td class="latency-value" :class="check.latencyMs > 1000 ? 'latency-slow' : check.latencyMs > 400 ? 'latency-medium' : ''">{{ check.latencyMs }} ms</td>
              <td><span class="mobile-http" aria-hidden="true">HTTP </span>{{ check.statusCode ?? '–' }}</td>
              <td><span class="status-pill" :class="check.status === 'up' ? 'status-ok' : check.status === 'degraded' ? 'status-warn' : 'status-error'">{{ statusLabel(check.status) }}</span></td>
            </tr>
          </tbody>
        </table>
        <div class="tool-head report-actions">
          <p class="tool-note">JSON mit bis zu 60 Messungen je gefiltertem Endpunkt. Modellnamen und Fehlertexte bleiben außen vor.</p>
          <button class="button-secondary" :disabled="loading || !sortedChecks.length" @click="downloadMeasurements">
            Messwerte herunterladen ({{ sortedChecks.length }})
          </button>
        </div>
      </article>

      <article class="card ai-card">
        <div class="section-head">
          <div><p class="section-kicker">AI Landscape</p><h2>Provider & Modelle</h2></div>
          <span class="section-meta">Aus dem Orchestrator</span>
        </div>
        <div v-if="!providers.length" class="tool-empty"><p class="tool-note">Zurzeit sind keine Anbieterdaten verfügbar.</p></div>
        <div v-else class="provider-grid">
          <div v-for="provider in providers" :key="provider.id" class="provider-card" :class="`provider-card--${provider.status}`">
            <div class="provider-top">
              <span class="provider-logo" aria-hidden="true">{{ provider.name.slice(0, 2).toUpperCase() }}</span>
              <span class="provider-state" :class="`provider-state--${provider.status}`"><i /> {{ capabilityLabel(provider.status) }}</span>
            </div>
            <h3>{{ provider.name }}</h3>
            <p>{{ provider.detail }}</p>
            <ModelInventory :provider="provider.name" :models="provider.models" />
          </div>
        </div>
      </article>

      <article class="card capabilities-card">
        <div class="section-head">
          <div><p class="section-kicker">Capability Monitoring</p><h2>Safety-Engines & Tools</h2></div>
          <div class="capability-summary"><span class="cap-ready">{{ safetyCapabilities.filter((item) => item.status === 'available').length }} verfügbar</span><span>{{ safetyCapabilities.filter((item) => item.status !== 'available').length }} offen</span></div>
        </div>
        <div class="capability-grid">
          <div v-for="capability in safetyCapabilities" :key="capability.id" class="capability-item">
            <span class="capability-icon" :class="`capability-icon--${capability.status}`">{{ capability.category.slice(0, 2).toUpperCase() }}</span>
            <span class="capability-info"><strong>{{ capability.name }}</strong><small>{{ capability.category }} · {{ serviceName(capability.service) }}</small><p>{{ capability.detail }}</p></span>
            <span class="capability-status" :class="`capability-status--${capability.status}`"><i />{{ capabilityLabel(capability.status) }}</span>
          </div>
        </div>
      </article>
    </template>
  </div>
</template>

<style scoped>
.monitoring-head { align-items: center; }.monitor-actions { display: flex; align-items: center; gap: 13px; }.auto-refresh { display: flex; align-items: center; gap: 7px; color: var(--muted); font-size: 10px; }.auto-refresh i { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 4px var(--ok-soft); }.monitor-actions button svg { width: 14px; }.spinning { animation: spin .8s linear infinite; }@keyframes spin { to { transform: rotate(360deg); } }
.monitor-loading { min-height: 300px; display: flex; align-items: center; justify-content: center; flex-direction: column; }.loader { width: 31px; height: 31px; border: 3px solid var(--border); border-top-color: var(--accent); border-radius: 50%; animation: spin .8s linear infinite; }.monitor-loading strong { margin-top: 15px; font-size: 13px; }.monitor-loading p { color: var(--muted); font-size: 10px; }
.gateway-outage { padding: 25px; display: flex; align-items: center; gap: 15px; border-color: #f2caca; }.outage-icon { width: 42px; height: 42px; display: grid; place-items: center; border-radius: 10px; color: var(--err); background: var(--err-soft); }.outage-icon svg { width: 21px; }.gateway-outage div { flex: 1; }.gateway-outage strong { font-size: 13px; }.gateway-outage p { margin: 4px 0 0; color: var(--muted); font-size: 10px; }
.status-hero { min-height: 137px; margin-bottom: 18px; padding: 25px 27px; display: flex; align-items: center; justify-content: space-between; gap: 30px; border-radius: 15px; background: linear-gradient(110deg, #0d1e3b, #17345f); color: #fff; box-shadow: 0 12px 30px rgba(9,28,58,.15); }.status-hero--degraded { background: linear-gradient(110deg, #2d2130, #5e4325); }.status-hero--down { background: linear-gradient(110deg, #351b28, #6b2930); }
.hero-status { display: flex; align-items: center; gap: 16px; }.hero-pulse { width: 48px; height: 48px; display: grid; place-items: center; border-radius: 50%; background: rgba(53,219,151,.11); }.hero-pulse i { width: 14px; height: 14px; border: 3px solid rgba(255,255,255,.7); border-radius: 50%; background: #35db97; box-shadow: 0 0 0 7px rgba(53,219,151,.1); }.status-hero--degraded .hero-pulse i { background: #f0a43a; }.status-hero--down .hero-pulse i { background: #f06a6a; }
.hero-status p { margin: 0 0 4px; color: #7f93b1; font-size: 8.5px; font-weight: 800; letter-spacing: .9px; text-transform: uppercase; }.hero-status h2 { margin: 0; font-size: 18px; }.hero-status div > span { margin-top: 7px; display: block; color: #94a5bd; font-size: 9px; }
.uptime-window { width: min(440px, 40%); }.timeline-label { margin-bottom: 9px; display: flex; justify-content: space-between; color: #91a3be; font-size: 8.5px; }.timeline-label strong { color: #dfe8f5; }.uptime-bars, .mini-history { display: flex; gap: 3px; }.uptime-bars i { height: 29px; flex: 1; border-radius: 3px; }.bar--up { background: #35c98a; }.bar--degraded { background: #e9a23b; }.bar--down { background: #e65d63; }.bar--empty { background: rgba(148,163,184,.18); }
.monitor-kpis { margin-bottom: 18px; display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; }.monitor-kpi { min-height: 115px; padding: 19px; display: flex; align-items: flex-start; gap: 13px; border: 1px solid var(--border); border-radius: 13px; background: #fff; box-shadow: var(--shadow-sm); }.kpi-symbol { width: 38px; height: 38px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 10px; }.kpi-symbol svg { width: 18px; }.symbol--green { color: var(--ok); background: var(--ok-soft); }.symbol--blue { color: var(--accent); background: var(--accent-soft); }.symbol--purple { color: var(--purple); background: var(--purple-soft); }.symbol--amber { color: var(--warn); background: var(--warn-soft); }.monitor-kpi div { display: flex; flex-direction: column; }.monitor-kpi div > span { color: var(--muted); font-size: 9.5px; font-weight: 600; }.monitor-kpi strong { margin-top: 3px; font-family: 'Manrope', sans-serif; font-size: 24px; line-height: 1.1; }.monitor-kpi strong small { margin-left: 3px; color: var(--muted-light); font-size: 10px; }.monitor-kpi p { margin: 7px 0 0; color: var(--muted); font-size: 8px; }
.monitor-grid { margin-bottom: 18px; display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(310px, .7fr); gap: 18px; }.services-card, .issues-card, .endpoints-card, .ai-card, .capabilities-card { padding: 0; overflow: hidden; }.section-head { min-height: 67px; padding: 17px 20px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); }.section-head h2 { margin: 3px 0 0; font-size: 15px; }.section-kicker { margin: 0; color: var(--muted-light); font-size: 8px; font-weight: 800; letter-spacing: .9px; text-transform: uppercase; }.section-kicker--issues { color: var(--warn); }.section-meta { color: var(--muted); font-size: 8.5px; }.issue-counter { min-width: 25px; height: 25px; display: grid; place-items: center; border-radius: 50%; color: var(--warn); background: var(--warn-soft); font-size: 9px; font-weight: 800; }
.service-list { padding: 0 18px 10px; }.service-row { width: 100%; min-height: 67px; padding: 8px 4px; display: flex; align-items: center; gap: 11px; border: 0; border-top: 1px solid var(--border); border-radius: 0; background: #fff; color: var(--text); text-align: left; }.service-row:first-child { border-top: 0; }.service-row:hover, .service-row--active { margin: 0 -8px; padding: 8px 12px; width: calc(100% + 16px); border-radius: 8px; background: var(--surface-soft); color: var(--text); }.service-status-icon { width: 31px; height: 31px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 9px; background: var(--ok-soft); }.service-status-icon i { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 4px rgba(22,138,91,.1); }.service-status-icon--degraded { background: var(--warn-soft); }.service-status-icon--degraded i { background: var(--warn); }.service-status-icon--down { background: var(--err-soft); }.service-status-icon--down i { background: var(--err); }.service-info { min-width: 150px; display: flex; flex: 1; flex-direction: column; }.service-info strong { font-size: 10.5px; }.service-info small { margin-top: 3px; color: var(--muted); font-size: 7.5px; }.mini-history { width: 145px; gap: 2px; }.mini-history i { height: 14px; flex: 1; border-radius: 1px; }.mini-history .bar--empty { background: #e9edf3; }.service-latency { width: 58px; display: flex; flex-direction: column; align-items: flex-end; }.service-latency strong { font-size: 9px; }.service-latency small { margin-top: 2px; color: var(--muted); font-size: 7.5px; }.service-row .status-pill { min-width: 88px; justify-content: center; font-size: 7.5px; }
.issue-list { padding: 0 17px 11px; }.issue-row { min-height: 58px; display: flex; align-items: flex-start; gap: 9px; padding: 11px 2px; border-top: 1px solid var(--border); }.issue-row:first-child { border-top: 0; }.issue-dot { width: 7px; height: 7px; margin-top: 4px; flex: 0 0 auto; border-radius: 50%; background: var(--warn); }.issue-row--critical .issue-dot { background: var(--err); box-shadow: 0 0 0 4px var(--err-soft); }.issue-row strong { display: block; font-size: 9.5px; }.issue-row p { margin: 4px 0 0; display: -webkit-box; overflow: hidden; color: var(--muted); font-size: 7.8px; line-height: 1.4; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }.all-clear { min-height: 210px; display: flex; align-items: center; justify-content: center; flex-direction: column; text-align: center; }.all-clear > span { width: 38px; height: 38px; display: grid; place-items: center; border-radius: 50%; color: var(--ok); background: var(--ok-soft); font-size: 17px; }.all-clear strong { margin-top: 10px; font-size: 10px; }.all-clear p { max-width: 220px; margin: 5px 0; color: var(--muted); font-size: 8px; line-height: 1.5; }
.endpoints-card, .ai-card { margin-bottom: 18px; }.endpoint-head { gap: 20px; }.endpoint-filter { display: flex; gap: 4px; overflow-x: auto; }.endpoint-filter button { min-height: 26px; padding: 0 8px; flex: 0 0 auto; border-color: transparent; background: transparent; color: var(--muted); font-size: 7.5px; }.endpoint-filter button:hover { background: var(--surface-soft); color: var(--text); }.endpoint-filter button.active { border-color: #ccdaf5; background: var(--accent-soft); color: var(--accent); }
.endpoint-row { min-width: 0; min-height: 53px; padding: 8px 20px; display: grid; grid-template-columns: 1.5fr 1fr 70px 90px 55px 105px; align-items: center; gap: 12px; border-top: 1px solid var(--border); color: var(--muted); font-size: 8.5px; }.endpoint-row--head { min-height: 34px; border-top: 0; background: #fafbfd; color: var(--muted-light); font-size: 7px; font-weight: 800; letter-spacing: .5px; text-transform: uppercase; }.endpoint-name { min-width: 0; display: flex; flex-direction: column; }.endpoint-name strong { color: var(--text); font-size: 9px; }.endpoint-name code { width: fit-content; margin-top: 3px; padding: 0; overflow: hidden; background: transparent; color: var(--muted); font-size: 7.5px; text-overflow: ellipsis; white-space: nowrap; }.type-badge { width: fit-content; padding: 3px 6px; border-radius: 5px; background: #eef2f7; color: #5e6e83; font-size: 7px; font-weight: 700; }.latency-value { color: var(--ok); font-weight: 700; }.latency-medium { color: var(--warn); }.latency-slow { color: var(--err); }.endpoint-row .status-pill { justify-content: center; font-size: 7px; }
.provider-grid { padding: 18px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }.provider-card { min-height: 165px; padding: 15px; border: 1px solid var(--border); border-top: 3px solid var(--ok); border-radius: 10px; background: #fff; }.provider-card--unconfigured, .provider-card--unavailable { border-top-color: var(--warn); }.provider-card--issue { border-top-color: var(--err); }.provider-top { display: flex; align-items: center; justify-content: space-between; }.provider-logo { width: 31px; height: 31px; display: grid; place-items: center; border-radius: 8px; background: #132a4d; color: #fff; font-size: 8px; font-weight: 800; }.provider-state { display: flex; align-items: center; gap: 4px; color: var(--ok); font-size: 7px; font-weight: 700; }.provider-state i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }.provider-state--unconfigured, .provider-state--unavailable { color: var(--warn); }.provider-state--issue { color: var(--err); }.provider-card h3 { margin: 11px 0 0; font-size: 11px; }.provider-card > p { min-height: 25px; margin: 4px 0 10px; color: var(--muted); font-size: 7.5px; line-height: 1.5; }
.capability-summary { display: flex; gap: 9px; color: var(--muted); font-size: 8px; }.capability-summary .cap-ready { color: var(--ok); }.capability-grid { padding: 10px 18px 16px; display: grid; grid-template-columns: 1fr 1fr; column-gap: 20px; }.capability-item { min-height: 70px; padding: 10px 2px; display: flex; align-items: flex-start; gap: 9px; border-top: 1px solid var(--border); }.capability-item:nth-child(-n+2) { border-top: 0; }.capability-icon { width: 30px; height: 30px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 8px; color: var(--ok); background: var(--ok-soft); font-size: 7px; font-weight: 800; }.capability-icon--unconfigured, .capability-icon--unavailable { color: var(--warn); background: var(--warn-soft); }.capability-icon--issue { color: var(--err); background: var(--err-soft); }.capability-info { min-width: 0; display: flex; flex: 1; flex-direction: column; }.capability-info strong { font-size: 9px; }.capability-info small { margin-top: 2px; color: var(--muted-light); font-size: 7px; }.capability-info p { margin: 4px 0 0; display: -webkit-box; overflow: hidden; color: var(--muted); font-size: 7.5px; line-height: 1.4; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }.capability-status { padding: 4px 6px; display: flex; align-items: center; gap: 4px; border-radius: 99px; color: var(--ok); background: var(--ok-soft); font-size: 6.5px; font-weight: 700; white-space: nowrap; }.capability-status i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }.capability-status--unconfigured, .capability-status--unavailable { color: var(--warn); background: var(--warn-soft); }.capability-status--issue { color: var(--err); background: var(--err-soft); }
@media (max-width: 1180px) { .monitor-kpis { grid-template-columns: 1fr 1fr; }.monitor-grid { grid-template-columns: 1fr; }.provider-grid { grid-template-columns: 1fr 1fr; } }
@media (max-width: 760px) { .monitoring-head { align-items: flex-start; }.monitor-actions { width: 100%; align-items: stretch; flex-direction: column; }.auto-refresh { justify-content: center; }.status-hero { align-items: flex-start; flex-direction: column; }.uptime-window { width: 100%; }.monitor-kpis { grid-template-columns: 1fr; }.mini-history { display: none; }.service-info { min-width: 0; }.service-latency { display: none; }.provider-grid, .capability-grid { grid-template-columns: 1fr; }.capability-item:nth-child(2) { border-top: 1px solid var(--border); }.endpoint-head { align-items: flex-start; flex-direction: column; }.endpoint-filter { max-width: 100%; } }
@media (max-width: 480px) { .service-row .status-pill { min-width: 0; padding: 5px 7px; }.service-row .status-pill::before { display: none; }.hero-status { align-items: flex-start; }.hero-pulse { width: 38px; height: 38px; }.status-hero { padding: 21px; } }
.status-hero, .status-hero--degraded, .status-hero--down { border: 1px solid var(--ink); border-top: 3px solid var(--acid); border-radius: 0; background: var(--ink); box-shadow: none; }
.status-hero--degraded { border-top-color: var(--warn); }
.status-hero--down { border-top-color: var(--err); }
.hero-pulse { border: 1px solid rgba(241,239,232,.28); border-radius: 0; background: transparent; }
.monitor-kpis { gap: 0; border-top: 1px solid var(--border-strong); border-bottom: 1px solid var(--border-strong); }
.monitor-kpi { border: 0; border-left: 1px solid var(--border); border-radius: 0; background: transparent; box-shadow: none; }
.monitor-kpi:first-child { border-left: 0; }
.kpi-symbol, .service-status-icon, .outage-icon, .provider-logo, .capability-icon { border: 1px solid currentColor; border-radius: 0; background: transparent; }
.monitor-kpi strong { font-family: 'Space Grotesk Variable', sans-serif; }
.section-kicker { color: var(--accent); }
.service-row { background: transparent; }
.service-row:hover, .service-row--active { border-radius: 0; background: var(--surface-soft); }
.endpoint-row--head { background: var(--surface-soft); }
.endpoint-filter button, .endpoint-filter button.active, .type-badge { border-radius: 0; }
.endpoint-filter button.active { border-color: var(--ink); background: var(--ink); color: var(--paper); }
.provider-card { border-radius: 0; background: transparent; }

/* Readability and hierarchy: status, summaries and detail tables use distinct planes. */
.auto-refresh { font-size: 12px; }
.monitor-loading p, .gateway-outage p { font-size: 12px; }
.hero-status p { color: #c3cde0; font-size: 10.5px; }
.hero-status h2 { font-size: 21px; }
.hero-status div > span, .timeline-label { color: #c3cde0; font-size: 11px; }
.timeline-label strong { color: #fff; }
.monitor-kpis { border: 1px solid var(--border-strong); background: var(--surface); }
.monitor-kpi { min-height: 132px; padding: 22px; border-left-color: var(--border-strong); background: var(--surface); }
.monitor-kpi:nth-child(even) { background: var(--surface-muted); }
.monitor-kpi div > span { color: #4f4e48; font-size: 12.5px; font-weight: 650; }
.monitor-kpi strong { font-size: 29px; }
.monitor-kpi strong small { font-size: 12px; }
.monitor-kpi p { color: var(--muted); font-size: 11px; line-height: 1.45; }
.services-card, .issues-card, .endpoints-card, .ai-card, .capabilities-card { background: var(--surface); }
.section-head { min-height: 76px; padding: 18px 21px; border-bottom-color: var(--border-strong); background: var(--surface-soft); }
.section-head h2 { font-size: 18px; }
.section-kicker { color: #354dcc; font-size: 10.5px; }
.section-meta, .capability-summary { font-size: 11px; }
.issue-counter { min-width: 29px; height: 29px; font-size: 11px; }
.service-list, .issue-list { background: var(--surface); }
.service-row { min-height: 76px; }
.service-info strong { font-size: 12.5px; }
.service-info small { font-size: 10.5px; }
.service-latency strong { font-size: 11.5px; }
.service-latency small { font-size: 10px; }
.service-row .status-pill { font-size: 10px; }
.issue-row { min-height: 68px; padding-block: 14px; }
.issue-row strong { font-size: 12px; }
.issue-row p { font-size: 10.5px; line-height: 1.5; }
.all-clear strong { font-size: 12.5px; }
.all-clear p { font-size: 11px; }
.endpoint-filter button { min-height: 32px; padding-inline: 10px; font-size: 10px; }
.endpoint-row { min-height: 61px; color: #575750; font-size: 11px; }
.endpoint-row--head { min-height: 40px; background: #dcd9d0; color: #45443f; font-size: 9.5px; }
.endpoint-name strong { font-size: 11.5px; }
.endpoint-name code { font-size: 10px; }
.type-badge, .endpoint-row .status-pill { font-size: 9.5px; }
.provider-grid, .capability-grid { background: var(--surface-muted); }
.provider-card { min-width: 0; overflow-wrap: anywhere; min-height: 190px; padding: 18px; border-color: var(--border-strong); background: var(--surface-raised); }
.provider-state { font-size: 10px; }
.provider-state--manual { color: var(--warn); }
.provider-logo { color: var(--ink); background: var(--surface-muted); font-size: 11px; }
.provider-card h3 { font-size: 14px; }
.provider-card > p { font-size: 10.5px; line-height: 1.55; }
.capability-item { min-height: 88px; padding-block: 14px; border-top-color: var(--border-strong); }
.capability-info strong { font-size: 12px; }
.capability-info small { font-size: 10px; }
.capability-info p { font-size: 10.5px; line-height: 1.5; }
.capability-status { font-size: 9.5px; }

.monitoring-page .optional { margin: 0; padding: 14px 18px; border-top: 1px solid var(--border); }
.monitoring-page .issue-list { max-height: 430px; overflow-y: auto; }
.monitoring-page .issue-row div, .monitoring-page .capability-info { overflow-wrap: anywhere; min-width: 0; }
.monitoring-page .monitor-actions { flex-wrap: wrap; }
.monitoring-page .auto-refresh { white-space: normal; }
.monitoring-page .service-row { text-transform: none; letter-spacing: normal; }
.monitoring-page .timeline-label, .monitoring-page .hero-status p { color: #bdcbe0; font-size: 11px; }

.flow-monitor { padding: 18px 20px; margin-bottom: 18px; border-left: 4px solid var(--purple); }
.flow-monitor h2 { font-size: 15px; }
.flow-monitor .tool-link { font-size: 13px; overflow-wrap: anywhere; }
.flow-groups { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.flow-groups button { min-height: 36px; border-color: var(--border-strong); text-transform: none; font-size: 13px; letter-spacing: normal; font-weight: 500; }
.flow-groups button[aria-expanded=true] { background: var(--ink); color: var(--acid); }
.flow-groups button.deviation:not(:hover):not([aria-expanded=true]) { color: var(--err); background: var(--err-soft); }
.flow-groups button:disabled { opacity: 1; background: var(--surface-muted); color: var(--muted); border-color: transparent; }
.endpoints-card { container-type: inline-size; }
.endpoint-table { width: 100%; border-collapse: collapse; text-align: left; }
.endpoint-table thead, .endpoint-table tbody { display: block; }
.endpoint-table th, .endpoint-table td { min-width: 0; text-align: left; }
.endpoint-table code { max-width: 100%; white-space: normal; overflow-wrap: anywhere; font-weight: 450; }
.endpoint-filter { overflow: visible; flex-wrap: wrap; }
.mobile-http { display: none; }
@container (max-width: 950px) {
  .endpoint-head { align-items: flex-start; flex-direction: column; gap: 10px; }
}
@container (max-width: 800px) {
  .endpoint-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .endpoint-filter button { min-height: 37px; border-color: var(--border-strong); font-size: 10.5px; }
  .endpoint-row { grid-template-columns: minmax(0, 1fr) auto auto; padding: 15px 18px; font-size: 12px; gap: 8px; }
  .endpoint-name { grid-column: 1 / -1; }
  .endpoint-name strong { font-size: 14px; }
  .endpoint-name code { font-size: 12px; }
  .endpoint-row td:first-of-type { grid-column: 1 / 3; overflow-wrap: anywhere; }
  .endpoint-row td.type-badge { justify-self: end; }
  .mobile-http { display: inline; }
}
@media (max-width: 640px) {
  .flow-monitor { padding: 14px; }
  .flow-groups { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .flow-groups button { padding: 5px; font-size: 12px; }
  .monitoring-page .timeline-label { flex-wrap: wrap; gap: 6px; }
}
.report-actions { margin-top: 16px; }
.report-actions p { flex: 1 1 300px; }
.status-hero--stale { border-top-color: var(--warn); }
.status-hero--stale .hero-pulse i { background: #f0a43a; box-shadow: none; }
</style>
