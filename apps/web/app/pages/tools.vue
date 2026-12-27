<script setup lang="ts">
import { type EngineInfo, engineInventorySchema, toolInventorySchema } from '~/utils/service'
import { providerInventorySchema } from '~/utils/policy'

const { dataFlows, tools } = useProcessMap()
const pii = useServiceData('/api/pii/v1/engines', engineInventorySchema)
const guardrails = useServiceData('/api/guardrails/v1/engines', engineInventorySchema)
const moderation = useServiceData('/api/moderation/v1/engines', engineInventorySchema)
const redteam = useServiceData('/api/redteam/v1/tools', toolInventorySchema)
const providers = useServiceData('/api/orchestrator/v1/providers', providerInventorySchema)
const search = ref('')
const readyOnly = ref(false)

const roadmap = [
  { title: 'Microsoft Purview', detail: 'Enterprise Data Governance – Roadmap', docs_url: 'https://www.microsoft.com/en-us/security/business/microsoft-purview' },
  { title: 'John Snow Labs Healthcare NLP', detail: 'Medizinische PII/PHI – Roadmap (Lizenz erforderlich)', docs_url: 'https://www.johnsnowlabs.com/' },
  { title: 'Protecto', detail: 'Managed PII-Schutz – Roadmap (API-Zugang erforderlich)', docs_url: 'https://www.protecto.ai/' },
  { title: 'pii-anon', detail: 'Kandidat für zusätzliche PII-Engine – evaluieren', docs_url: 'https://github.com/subhash-holla/pii-anon' }
]

const groups = computed(() => [
  { title: 'Personenbezogene Daten', path: '/pii', source: pii, items: pii.data.value?.engines },
  { title: 'Guardrails', path: '/guardrails', source: guardrails, items: guardrails.data.value?.engines },
  { title: 'Moderation', path: '/moderation', source: moderation, items: moderation.data.value?.engines },
  { title: 'Chat-Anbieter', path: '/playground', source: providers, items: providers.data.value?.providers },
  { title: 'Prüfläufe', path: '/redteam', source: redteam, items: redteam.data.value?.tools }
].map(group => ({
  ...group,
  items: (group.items ?? []).filter(item => matches(group.title, item.name, item.title, item.detail)
    && (!readyOnly.value || ['ready', 'manual'].includes(item.status))) as EngineInfo[]
})))
const busy = computed(() => groups.value.some(group => ['idle', 'pending'].includes(group.source.status.value)))
const count = computed(() => groups.value.reduce((sum, group) => sum + group.items.length, 0))
const references = computed(() => tools.filter(item => matches(item.name, item.vendor, item.category)))
const candidates = computed(() => roadmap.filter(item => matches(item.title, item.detail)))
const riskLabels = { high: 'hoch', medium: 'mittel', low: 'niedrig' }

function matches(...fields: string[]) {
  return fields.some(field => field?.toLowerCase().includes(search.value.trim().toLowerCase()))
}
function referencedFlows(id: string) {
  return dataFlows.value.filter(flow => flow.aiToolId === id || flow.linkedGuardrailIds.includes(id)
    || (id === 'heuristic' && flow.linkedGuardrailIds.includes('safair-guard')))
}
async function reload() {
  await Promise.all(groups.value.map(group => group.source.refresh()))
}
</script>

<template>
  <div class="tool-page">
    <header class="page-head">
      <div>
        <p class="page-kicker">Dienste und Modelle</p>
        <h1>Tool-Katalog</h1>
        <p class="page-description">Sieh nach, welche Prüfdienste eingerichtet sind und wo du sie ausprobieren kannst.</p>
      </div>
      <button class="button-secondary" :disabled="busy" @click="reload">{{ busy ? 'Lade Status …' : 'Status aktualisieren' }}</button>
    </header>

    <div class="tool-head">
      <input v-model="search" class="tool-input" type="search" aria-label="Tool-Katalog durchsuchen" placeholder="Dienst, Anbieter oder Kategorie suchen" />
      <label class="filter"><input v-model="readyOnly" type="checkbox" /> Nur einsatzbereite Dienste</label>
      <strong class="tool-note" role="status">{{ count }} Dienste gefunden</strong>
    </div>
    <div v-if="!busy && !count" class="card tool-empty">
      <p>Keine passenden Dienste gefunden.</p>
      <button class="button-secondary" @click="search = ''; readyOnly = false">Filter zurücksetzen</button>
    </div>
    <template v-for="group in groups" :key="group.path">
      <section v-if="group.items.length || group.source.status.value !== 'success'" class="card tool-stack">
        <h2>{{ group.title }}</h2>
        <div v-if="group.source.status.value === 'error'" class="tool-message tool-message--error" role="alert">
          Dienst nicht erreichbar. <button class="button-secondary" @click="group.source.refresh()">Neu laden</button>
        </div>
        <p v-else-if="group.source.status.value !== 'success'" class="tool-note">Status wird geladen …</p>
        <article v-for="item in group.items" :key="item.name" class="catalog-row">
          <div class="item-info">
            <div class="tool-head">
              <h3>{{ item.title }}</h3>
              <span class="state" :class="{ ready: ['ready', 'manual'].includes(item.status) }">{{ engineStatus(item.status) }}</span>
            </div>
            <p class="tool-note">{{ item.detail }}</p>
            <div class="tool-actions">
              <NuxtLink v-if="group.path !== '/redteam' && group.path !== '/playground'" class="tool-link" :to="{ path: group.path, query: { engine: item.name } }">
                {{ item.status === 'ready' ? 'Prüfung öffnen' : 'Einrichtung ansehen' }}
              </NuxtLink>
              <NuxtLink v-else-if="group.path === '/playground'" class="tool-link" :to="{ path: '/playground', query: { provider: item.name } }">
                {{ ['ready', 'manual'].includes(item.status) ? 'Chat öffnen' : 'Einrichtung ansehen' }}
              </NuxtLink>
              <NuxtLink v-else class="tool-link" to="/redteam">Prüfläufe ansehen</NuxtLink>
              <a v-if="item.docs_url && item.docs_url.startsWith('https://')" :href="item.docs_url" class="tool-link" target="_blank" rel="noopener noreferrer">Dokumentation ↗</a>
              <details v-if="referencedFlows(item.name).length">
                <summary>{{ referencedFlows(item.name).length }} Datenflüsse</summary>
                <NuxtLink v-for="flow in referencedFlows(item.name)" :key="flow.id" class="tool-link" :to="{ path: '/process-map', query: { process: flow.sourceProcessId, flow: flow.id } }">{{ flow.label }}</NuxtLink>
              </details>
            </div>
          </div>
        </article>
      </section>
    </template>

    <details v-if="references.length && !readyOnly" class="card" :open="!!search">
      <summary>Werkzeuge der Prozesslandkarte ({{ references.length }})</summary>
      <p class="tool-note">Die hinterlegten Freigaben und Risikostufen sind Beispielwerte für die Prozessplanung. Den aktuellen Betriebsstatus findest du oben.</p>
      <div v-for="item in references" :key="item.id" class="catalog-row tool-head">
        <div>
          <strong>{{ item.name }}</strong>
          <p class="tool-note">{{ item.vendor }} · {{ item.category }} · Risiko {{ riskLabels[item.risk] }}</p>
          <NuxtLink v-for="flow in referencedFlows(item.id)" :key="flow.id" class="tool-link" :to="{ path: '/process-map', query: { process: flow.sourceProcessId, flow: flow.id } }">{{ flow.label }}</NuxtLink>
        </div>
        <span class="state">{{ engineStatus(item.status) }}</span>
      </div>
    </details>
    <details v-if="candidates.length && !readyOnly" class="card" :open="!!search">
      <summary>Zur Evaluierung vorgemerkt ({{ candidates.length }})</summary>
      <div v-for="item in candidates" :key="item.title" class="catalog-row">
        <a :href="item.docs_url" class="tool-link" target="_blank" rel="noopener noreferrer">{{ item.title }} ↗</a>
        <p class="tool-note">{{ item.detail }}</p>
      </div>
    </details>
  </div>
</template>

<style scoped>
.tool-input { flex: 1 1 270px; max-width: 470px; }
.filter { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 650; cursor: pointer; }
.catalog-row { border-top: 1px solid var(--border); padding-top: 16px; }
details .catalog-row { margin-top: 16px; }
.item-info { display: grid; gap: 7px; }
.item-info h3 { font-size: 16px; }
.state { padding: 5px 9px; font-size: 12px; font-weight: 700; background: var(--surface-muted); color: var(--ink-soft); }
.state.ready { background: var(--ok-soft); color: var(--ok); }
.tool-actions { gap: 12px; }
.tool-link { display: inline-block; margin-right: 6px; overflow-wrap: anywhere; }
</style>
