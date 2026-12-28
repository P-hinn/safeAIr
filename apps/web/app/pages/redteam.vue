<script setup lang="ts">
import { scanSchema, scanInventorySchema, toolInventorySchema, type ScanJob } from '~/utils/service'

const gateway = useGateway()
const base = '/api/redteam/v1/'
const tools = useServiceData(base + 'tools', toolInventorySchema)
const { data, status, refresh } = useServiceData(base + 'scans', scanInventorySchema)
const selectedId = ref('')
const job = shallowRef<ScanJob>()
const loading = ref(false)
const error = ref('')
const labels = { running: 'Läuft', completed: 'Abgeschlossen', failed: 'Fehlgeschlagen' }
const formatter = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
const fetching = computed(() => status.value === 'idle' || status.value === 'pending')
const running = computed(() => data.value?.scans.some(scan => scan.status === 'running'))
let controller: AbortController | undefined

function closeJob() {
  controller?.abort()
  selectedId.value = ''
  job.value = undefined
  error.value = ''
  loading.value = false
}

async function showJob(id: string) {
  if (selectedId.value !== id) closeJob()
  if (loading.value) return
  const request = controller = new AbortController()
  selectedId.value = id
  error.value = ''
  loading.value = true
  try {
    const current = scanSchema.parse(await gateway<unknown>(base + 'scans/' + encodeURIComponent(id), { signal: request.signal }))
    if (current.id !== id) throw new Error('Das Ergebnis gehört zu einem anderen Prüflauf.')
    if (!request.signal.aborted) job.value = current
  } catch (reason) {
    if (!request.signal.aborted) error.value = serviceError(reason, 'Details konnten nicht geladen werden.')
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}

async function reload() {
  if (fetching.value) return
  await refresh()
  if (selectedId.value) await showJob(selectedId.value)
}

useVisiblePolling(() => {
  if (running.value || job.value?.status === 'running') void reload()
}, 10_000)
onBeforeUnmount(closeJob)
</script>

<template>
  <div class="tool-page">
    <header class="page-head">
      <div>
        <p class="page-kicker">Qualitätssicherung</p>
        <h1>Red Teaming</h1>
        <p class="page-description">Sieh dir den Status vorhandener Prüfläufe und die letzten Protokollzeilen an. Laufende Prüfungen werden im sichtbaren Tab alle zehn Sekunden aktualisiert.</p>
      </div>
      <button class="button-secondary" :disabled="fetching || loading" @click="reload">Aktualisieren</button>
    </header>
    <section class="tool-stack card">
      <div class="tool-head">
        <h2>Prüfläufe</h2>
        <span class="tool-note" role="status">{{ fetching ? 'Lade Status …' : running ? 'Prüfung läuft' : '' }}</span>
      </div>
      <p v-if="status === 'error'" class="tool-message tool-message--error" role="alert">Die Prüfläufe konnten nicht geladen werden. Bitte aktualisieren.</p>
      <div v-else-if="data && !data.scans.length" class="tool-empty">
        <h3>Noch keine Prüfläufe</h3>
        <p class="tool-note">Hier erscheinen die in dieser Service-Instanz gestarteten Jobs. Nach einem Neustart ist die Liste leer.</p>
      </div>
      <div v-for="scan in data?.scans" :key="scan.id" class="scan">
        <button class="scan-row" :aria-expanded="selectedId === scan.id" @click="selectedId === scan.id ? closeJob() : showJob(scan.id)">
          <strong>{{ scan.tool }} · {{ scan.preset }}</strong>
          <time :datetime="scan.started_at">{{ formatter.format(new Date(scan.started_at)) }}</time>
          <span :class="scan.status">{{ labels[scan.status] }}</span>
          <span aria-hidden="true">{{ selectedId === scan.id ? '−' : '+' }}</span>
        </button>
        <div v-if="selectedId === scan.id">
          <p v-if="error" role="alert" class="tool-message tool-message--error">{{ error }}</p>
          <p v-else-if="loading && !job" role="status" class="tool-note">Details werden geladen …</p>
          <pre v-else-if="job?.log_tail" class="tool-code" tabindex="0">{{ job.log_tail }}</pre>
          <p v-else class="tool-note">Kein Protokoll vorhanden.</p>
        </div>
      </div>
    </section>
    <section class="tool-stack card">
      <div class="tool-head">
        <h2>Werkzeuge</h2><NuxtLink class="tool-link" to="/tools">Zum Katalog</NuxtLink>
      </div>
      <div v-if="tools.status.value === 'error'" class="tool-message tool-message--error" role="alert">
        Werkzeugliste nicht verfügbar. <button class="button-secondary" @click="tools.refresh()">Erneut versuchen</button>
      </div>
      <p v-else-if="!tools.data.value" class="tool-note">Werkzeuge werden geladen …</p>
      <div v-for="tool in tools.data.value?.tools" :key="tool.name" class="tool-head">
        <strong>{{ tool.title }}</strong><span class="tool-note">{{ engineStatus(tool.status) }}</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.scan { border-top: 1px solid var(--border); }
.scan-row { display: flex; padding: 14px 0; gap: 12px; align-items: center; flex-wrap: wrap; width: 100%; background: transparent; color: var(--ink); text-align: left; text-transform: none; font-size: 13px; letter-spacing: normal; border: 0; border-radius: 0; }
.scan-row:hover, .scan-row[aria-expanded=true] { background: var(--surface-muted); }
.scan-row strong { margin-right: auto; }
.completed { color: var(--ok); }
.failed { color: var(--err); }
pre { max-height: 340px; overflow-y: auto; }
</style>
