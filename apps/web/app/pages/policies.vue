<script setup lang="ts">
import {
  activeSteps, modelNameSchema, policyCopyName, policyNameSchema, policySearchText, parsePolicyFile, policyConfig,
  policySteps, serializePolicy, policyInventorySchema, providerInventorySchema, storedPolicySchema, type Policy, type PolicyIdentity
} from '~/utils/policy'
import { compatibleEngine, engineInventorySchema, type EngineInfo } from '~/utils/service'
import { readUtf8 } from '~/utils/files'

const gateway = useGateway()
const { dataFlows, flowLabels, unlinkPolicy, storageProblem, storageLoaded } = useProcessMap()
const path = '/api/orchestrator/v1/policies'
const { data, status, refresh } = useServiceData(path, policyInventorySchema)
const { data: pii } = useServiceData('/api/pii/v1/engines', engineInventorySchema)
const { data: guardrails } = useServiceData('/api/guardrails/v1/engines', engineInventorySchema)
const { data: moderation } = useServiceData('/api/moderation/v1/engines', engineInventorySchema)
const { data: providerData } = useServiceData('/api/orchestrator/v1/providers', providerInventorySchema)
const localModel = computed(() => providerData.value?.providers.find(item => item.name === 'local')?.models[0])
const editing = ref<Policy>()
const sourcePolicy = shallowRef<Policy>()
const compareOriginal = ref(false)
const previewRunning = ref(false)
const preview = computed<Policy | undefined>(() => editing.value ? {
  id: '', name: editing.value.name.trim() || 'Neue Policy', builtin: false, config: editing.value.config
} : undefined)
const conflict = ref(false)
const policyFile = ref<HTMLInputElement>()
const importing = ref(false)
const original = ref('')
const dirty = computed(() => editing.value && JSON.stringify(editing.value) !== original.value)
const saving = ref(false)
// Nur für den offenen Entwurf. Nach einer verlorenen Bestätigung darf das
// nächste manuelle Speichern keine weitere Policy oder Revision erzeugen.
let writeKey = ''
function newWriteKey() {
  // randomUUID steht über HTTP außerhalb von localhost nicht überall bereit.
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
}

const nameField = ref<HTMLInputElement>()
const error = ref('')
const notice = ref('')
const lastSaved = ref('')
const feedback = useTemplateRef<HTMLElement>('feedback')
type PolicyScope = 'all' | 'builtin' | 'own' | 'linked' | 'invalid'
const { query, scope, page } = toRefs(useState('policy-filters', () => ({
  query: '', scope: 'all' as PolicyScope, page: 1
})).value)
const pageSize = 12
const route = useRoute()
const requestedId = computed(() => typeof route.query.policy === 'string' ? route.query.policy : '')
const repairing = computed(() => Boolean(editing.value?.id && !sourcePolicy.value))
const provider = computed(() => providerData.value?.providers.find(item => item.name === editing.value?.config.llm.provider))
const groups = [{ key: 'prompt', title: 'Eingabe' }, { key: 'output', title: 'Antwort' }] as const

const policyLinks = computed(() => {
  const links = new Map<string, typeof dataFlows.value>()
  for (const flow of dataFlows.value) {
    for (const id of new Set(flow.linkedPolicyIds)) {
      const entries = links.get(id) ?? []
      entries.push(flow)
      links.set(id, entries)
    }
  }
  return links
})

function referencedFlows(id: string) {
  return policyLinks.value.get(id) ?? []
}

const catalog = computed(() => data.value && [
  ...data.value.invalid_policies.map(policy => ({ policy, valid: false as const, text: (policy.name + ' ' + policy.id).toLowerCase() })),
  ...data.value.policies.map(policy => ({ policy, valid: true as const, text: policySearchText(policy) }))
])
const filtered = computed(() => {
  if (requestedId.value) return catalog.value?.filter(entry => entry.policy.id === requestedId.value)
  const term = query.value.trim().toLowerCase()
  const filter = scope.value
  return catalog.value?.filter(({ policy, valid, text }) => {
    if (filter === 'builtin' && !policy.builtin) return false
    if (filter === 'own' && policy.builtin) return false
    if (filter === 'invalid' && valid) return false
    if (filter === 'linked' && !referencedFlows(policy.id).length) return false
    return text.includes(term)
  })
})
// Ein Direktlink zeigt genau eine ID und lässt den bisherigen Listenstand unberührt.
const { pages, visible: current, goTo } = useListPage(filtered, page, 'listTitle', pageSize, computed(() => !requestedId.value))
watch([query, scope], () => { page.value = 1 })
watchEffect(() => { if (scope.value === 'linked' && storageProblem.value === 'invalid') scope.value = 'all' })
function clearFilters() {
  query.value = ''
  scope.value = 'all'
  page.value = 1
}

function engines(key: string) {
  const inventory = key.startsWith('pii') ? pii.value : key.startsWith('guardrails') ? guardrails.value : moderation.value
  return inventory?.engines ?? []
}

function compatible(engine: EngineInfo, scope: string) {
  return compatibleEngine(engine, editing.value?.config.language ?? 'de', scope)
}

const rules = computed(() => {
  const policy = editing.value
  if (!policy) return []
  return policySteps.map(step => {
    const setting = policy.config[step.key]
    const options = engines(step.key)
    const name = 'engine' in setting ? setting.engine : 'llama-guard'
    const selected = options.find(item => item.name === name)
    const invalid = !!selected && !compatible(selected, step.scope)
    const detail = invalid ? 'Für diese Sprache oder Richtung nicht unterstützt. Wähle einen passenden Dienst.'
      : !selected ? 'Dienst unbekannt oder momentan nicht erreichbar.' : selected.status === 'ready' ? '' : selected.detail
    return { ...step, setting, options, selected, invalid, detail }
  })
})
const validModel = computed(() => modelNameSchema.safeParse(editing.value?.config.llm.model).success)
const validName = computed(() => policyNameSchema.safeParse(editing.value?.name).success)
const canPreview = computed(() => validModel.value && !rules.value.some(rule => rule.setting.enabled && rule.invalid))
const valid = computed(() => validName.value && canPreview.value)

function canLeave() {
  return !saving.value && (!dirty.value || confirm('Ungespeicherte Änderungen an der Policy verwerfen?'))
}
onBeforeRouteLeave(canLeave)
onBeforeRouteUpdate((to, from) => to.query.policy === from.query.policy || canLeave())
watch(requestedId, () => {
  if (route.path !== '/policies' || !editing.value) return
  editing.value = undefined
  error.value = ''
})

function beforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = true
}
onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))

async function edit(source?: Policy | PolicyIdentity, duplicate = false) {
  if (saving.value) return
  writeKey = ''
  sourcePolicy.value = source?.id && 'config' in source ? source : undefined
  compareOriginal.value = false
  conflict.value = false
  const copy = source?.builtin || duplicate
  editing.value = source ? {
    id: copy ? '' : source.id, builtin: false,
    revision: copy ? undefined : source.revision,
    name: copy ? policyCopyName(source.name) : source.name,
    config: 'config' in source ? policyConfig(source.config) : { ...policyConfig(), fail_closed: true }
  } : { id: '', name: '', builtin: false, config: policyConfig() }
  if (!source && localModel.value) editing.value.config.llm = { provider: 'local', model: localModel.value }
  original.value = JSON.stringify(editing.value)
  notice.value = ''
  error.value = ''
  await nextTick()
  nameField.value?.focus()
}

function exportPolicy(policy: Policy) {
  try {
    const slug = policy.name.toLowerCase().replace(/[^a-z0-9äöüß]+/gi, '-').replace(/^-|-$/g, '')
    downloadText('safair-policy-' + (slug || 'entwurf') + '.json', serializePolicy(policy), 'application/json')
  } catch {
    error.value = 'Die Einstellungen sind unvollständig. Bitte prüfe Name, Modell und Regeln.'
  }
}

async function importPolicy(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || importing.value || editing.value) return
  importing.value = true
  notice.value = ''
  error.value = ''
  try {
    if (file.size > 64 * 1024) throw new Error('Wähle eine Policy-Vorlage mit höchstens 64 KB.')
    const policy = parsePolicyFile(await readUtf8(file))
    if (!editing.value) await edit(policy)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Die Datei konnte nicht gelesen werden.'
  } finally {
    importing.value = false
  }
}

function continueAsCopy() {
  if (!editing.value) return
  writeKey = ''
  editing.value.id = ''
  editing.value.revision = undefined
  editing.value.name = policyCopyName(editing.value.name)
  sourcePolicy.value = undefined
  compareOriginal.value = false
  conflict.value = false
  error.value = ''
  nameField.value?.focus()
}

function cancel() {
  if (!canLeave()) return
  editing.value = undefined
  error.value = ''
  if (conflict.value) void refresh()
}

async function save(test = false) {
  const draft = editing.value
  if (saving.value || previewRunning.value || conflict.value || !draft || !valid.value) return
  saving.value = true
  error.value = ''
  try {
    writeKey ||= newWriteKey()
    const saved = storedPolicySchema.parse(await gateway<unknown>(draft.id ? path + '/' + encodeURIComponent(draft.id) : path, {
      method: draft.id ? 'PUT' : 'POST',
      headers: { 'Idempotency-Key': writeKey },
      query: draft.revision ? { revision: draft.revision } : undefined,
      body: { name: draft.name.trim(), config: draft.config }
    }))
    editing.value = undefined
    notice.value = '„' + saved.name + '“ wurde gespeichert.'
    lastSaved.value = saved.id
    if (!requestedId.value) clearFilters()
    await refresh()
    if (!requestedId.value) {
      const position = filtered.value?.findIndex(entry => entry.policy.id === saved.id) ?? -1
      if (position >= 0) page.value = Math.floor(position / pageSize) + 1
    }
  } catch (reason) {
    const response = reason as { status?: number; data?: { detail?: { error?: { code?: string } } } }
    const code = response.data?.detail?.error?.code
    conflict.value = code === 'policy_write_conflict' || (!!draft.id && (response.status === 404 || code === 'policy_conflict'))
    error.value = serviceError(reason, 'Speichern fehlgeschlagen. Die Eingaben bleiben erhalten.')
    return
  } finally {
    saving.value = false
  }
  if (!test) {
    if (requestedId.value && requestedId.value !== lastSaved.value) {
      await navigateTo({ path: '/policies', query: { policy: lastSaved.value } }, { replace: true })
    }
    await nextTick()
    feedback.value?.focus()
    return
  }
  await navigateTo({ path: '/playground', query: { policy: lastSaved.value } })
}

async function remove(policy: PolicyIdentity) {
  if (policy.builtin || saving.value) return
  const links = referencedFlows(policy.id)
  const unlink = !storageProblem.value
  const detail = !links.length ? '' : unlink
    ? ' ' + links.length + ' lokale Verknüpfungen werden entfernt und die Datenflüsse zur Prüfung markiert.'
    : ' Der lokale Speicher ist nicht verfügbar. ' + links.length + ' Verknüpfungen bleiben in der Karte bestehen.'
  if (!confirm('„' + policy.name + '“ (ID ' + policy.id + ') für alle Nutzer dieser Installation löschen?' + detail)) return
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    let confirmed = false
    try {
      const result = await gateway<{ deleted?: string }>(path + '/' + encodeURIComponent(policy.id), {
        method: 'DELETE', query: policy.revision ? { revision: policy.revision } : undefined
      })
      confirmed = result?.deleted === policy.id
      if (!confirmed) error.value = 'Der Dienst hat die Löschung nicht bestätigt.'
    } catch (reason) {
      error.value = serviceError(reason, 'Löschen fehlgeschlagen.')
    }
    await refresh()
    // Bei einer verlorenen Bestätigung erst die gesamte Liste einschließlich
    // ungültiger Policies prüfen. Ein Ladefehler ist kein Löschbeleg.
    if (!confirmed && !(status.value === 'success' && catalog.value?.every(entry => entry.policy.id !== policy.id))) return
    const remaining = links.length && (!unlink || !unlinkPolicy(policy.id))
    error.value = ''
    notice.value = '„' + policy.name + (confirmed ? '“ wurde gelöscht.' : '“ ist nicht mehr in der Policy-Liste.')
      + (remaining ? ' Bitte prüfe die verbliebenen Verknüpfungen in der Prozesskarte.' : '')
    lastSaved.value = ''
  } finally {
    saving.value = false
  }
  if (requestedId.value === policy.id) await navigateTo('/policies', { replace: true })
  await nextTick()
  feedback.value?.focus()
}
</script>

<template>
  <div class="tool-page">
    <header class="page-head">
      <div>
        <p class="page-kicker">Regelwerke</p>
        <h1>Safety-Policies</h1>
        <p class="page-description">Lege fest, wann eine Anfrage maskiert, gemeldet oder blockiert wird. Gespeicherte Policies gelten für die gesamte Installation.</p>
      </div>
      <div v-if="!editing" class="tool-actions">
        <input ref="policyFile" type="file" accept=".json,application/json" hidden @change="importPolicy" />
        <button class="button-secondary" :disabled="saving || importing" @click="policyFile?.click()">JSON importieren</button>
        <button :disabled="saving || importing" @click="edit()">Neue Policy</button>
      </div>
    </header>

    <template v-if="!editing">
      <p v-if="notice" ref="feedback" role="status" tabindex="-1" class="tool-message tool-message--ok">
        {{ notice }} <NuxtLink v-if="lastSaved" class="tool-link" :to="{ path: '/playground', query: { policy: lastSaved } }">Jetzt testen</NuxtLink>
      </p>
      <ServiceAlert v-if="error" :message="error" />
      <div v-if="status === 'error'" class="tool-message tool-message--error" role="alert">
        Die Liste konnte nicht geladen werden. <button class="button-secondary" @click="refresh()">Neu laden</button>
      </div>
      <p v-else-if="!data" class="tool-message" role="status">Policies werden geladen …</p>
      <template v-else>
        <div class="tool-head">
          <h2 ref="listTitle" tabindex="-1" aria-live="polite">{{ filtered?.length }} von {{ catalog?.length }} Policies</h2>
          <NuxtLink v-if="requestedId" class="button button-secondary" to="/policies" replace>Zur Policy-Liste</NuxtLink>
          <div v-else class="tool-actions policy-filters">
            <input v-model="query" type="search" class="tool-input search" placeholder="Name, ID, Modell oder Prüfdienst" aria-label="Policies durchsuchen" />
            <select v-model="scope" class="tool-input" aria-label="Policy-Auswahl filtern">
              <option value="all">Alle Policies</option>
              <option value="builtin">Vorlagen</option>
              <option value="own">Eigene Policies</option>
              <option value="linked" :disabled="!storageLoaded || storageProblem === 'invalid'">Mit lokalen Datenflüssen</option>
              <option value="invalid">Gesperrte Policies</option>
            </select>
            <button v-if="query || scope !== 'all'" class="button-ghost" @click="clearFilters">Filter zurücksetzen</button>
          </div>
        </div>
        <article v-for="{ policy } in current" :key="policy.id" class="card tool-stack policy">
          <div class="tool-head">
            <div>
              <p class="page-kicker"><template v-if="!('config' in policy)">Gesperrt · </template>{{ policy.builtin ? 'Vorlage' : 'Eigene Policy' }} · {{ policy.id }}<template v-if="policy.revision"> · Version {{ policy.revision }}</template></p>
              <h3>{{ policy.name }}</h3>
            </div>
            <div v-if="!policy.builtin || 'config' in policy" class="tool-actions">
              <template v-if="'config' in policy">
                <NuxtLink class="button" :to="{ path: '/playground', query: { policy: policy.id } }">Testen</NuxtLink>
                <button class="button-secondary" :disabled="saving" @click="edit(policy)">{{ policy.builtin ? 'Als Kopie bearbeiten' : 'Bearbeiten' }}</button>
                <button v-if="!policy.builtin" class="button-secondary" :disabled="saving" @click="edit(policy, true)">Duplizieren</button>
                <button class="button-secondary" @click="exportPolicy(policy)">JSON exportieren</button>
              </template>
              <button v-else-if="!policy.builtin" :disabled="saving" @click="edit(policy)">Neu konfigurieren</button>
              <button v-if="!policy.builtin" class="button-ghost delete" :disabled="saving" @click="remove(policy)">Löschen</button>
            </div>
          </div>
          <div v-if="'config' in policy" class="policy-stats">
            <div v-for="group in groups" :key="group.key">
              <span>{{ group.title }}</span>
              <strong>{{ activeSteps(policy.config, group.key).map(item => item.label.replace('Personenbezogene Daten', 'PII')).join(' · ') || 'Keine Prüfung' }}</strong>
            </div>
            <div><span>Bei Prüffehlern</span><strong>{{ policy.config.fail_closed ? 'Blockieren' : 'Fortfahren' }}</strong></div>
            <div><span>Chat-Modell</span><strong>{{ policy.config.llm.provider }} / {{ policy.config.llm.model }}</strong></div>
          </div>
          <p v-else class="tool-message tool-message--warn">
            Die gespeicherten Regeln sind ungültig. Chat und Vorschau sind für diese Policy gesperrt.
            {{ policy.builtin ? 'Die Vorlage ist schreibgeschützt. Bitte die Administration informieren.' : 'Beim Neukonfigurieren bleiben die ID und bestehende Verknüpfungen erhalten.' }}
          </p>
          <details v-if="storageProblem !== 'invalid' && referencedFlows(policy.id).length">
            <summary>{{ referencedFlows(policy.id).length }} verknüpfte Datenflüsse in deiner Karte</summary>
            <FlowReferences :labels="flowLabels" :flows="referencedFlows(policy.id)" :reference="'policy:' + policy.id" />
          </details>
        </article>
        <p v-if="!filtered?.length" class="tool-empty card">
          {{ requestedId ? 'Die verlinkte Policy wurde nicht gefunden.' : 'Keine passende Policy gefunden.' }}
        </p>
        <ListPager :page="page" :pages="pages" label="Seiten der Policies" @go="goTo" />
      </template>
    </template>

    <template v-else>
      <form id="policy-editor" class="tool-stack" :inert="saving" @submit.prevent="save(false)">
        <section class="tool-stack card">
          <h2>{{ editing.id ? 'Policy bearbeiten' : 'Neue Policy' }}</h2>
          <p v-if="repairing" role="alert" class="tool-message tool-message--warn">
            Du beginnst mit neuen Standardwerten und aktivierter Blockierung bei Prüffehlern.
            Prüfe alle Einstellungen. Erst beim Speichern ersetzt du die ungültigen Regeln für alle Nutzer.
          </p>
          <p v-if="!editing.id && !sourcePolicy && editing.name && !dirty" class="tool-note">
            Die Vorlage wurde als neuer Entwurf geöffnet. Prüfe Anbieter und Regeln. Erst beim Speichern entsteht eine neue Policy für alle.
          </p>
          <div class="tool-fields">
            <label class="tool-field">Name
              <input ref="nameField" v-model="editing.name" :aria-invalid="!!editing.name && !validName" required placeholder="z. B. Kundenservice" />
            </label>
            <label class="tool-field">Sprache für PII
              <select v-model="editing.config.language">
                <option value="de">Deutsch</option><option value="en">Englisch</option><option value="es">Spanisch</option>
              </select>
            </label>
          </div>
          <div class="tool-fields">
            <label class="tool-field">Standardanbieter
              <select v-model="editing.config.llm.provider" @change="editing.config.llm.model = provider?.models[0] ?? ''">
                <option v-if="localModel || editing.config.llm.provider === 'local'" value="local" :disabled="!localModel">Auf diesem Gerät</option>
                <option value="ollama">Ollama</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option>
              </select>
            </label>
            <ModelInput v-model="editing.config.llm.model" list="policy-models" :models="provider?.models" required />
          </div>
          <p v-if="editing.name && !validName" class="tool-message tool-message--error" role="alert">Gib einen einzeiligen Policy-Namen mit 1 bis 120 Zeichen an.</p>
          <p v-if="editing.config.llm.model && !validModel" class="tool-message tool-message--error" role="alert">Gib eine einzeilige Modell-ID mit 1 bis 200 Zeichen an.</p>
          <p v-if="provider && provider.status !== 'ready'" class="tool-note">{{ provider.detail }} Policy-Tests funktionieren auch ohne Chat-Modell.</p>
          <label class="rule-label"><input v-model="editing.config.fail_closed" type="checkbox" /> Bei Fehlern eines Prüfdienstes blockieren</label>
          <p v-if="!editing.config.fail_closed" class="tool-message tool-message--warn">Fällt ein Dienst aus, läuft die Verarbeitung ohne diese Prüfung weiter. Das kann auch die Maskierung betreffen.</p>
        </section>

        <section v-for="group in groups" :key="group.key" class="card tool-stack">
          <h2>{{ group.title }}</h2>
          <div v-for="rule in rules.filter(item => item.scope === group.key)" :key="rule.key" class="rule">
            <label class="rule-label">
              <input v-model="rule.setting.enabled" type="checkbox" :aria-label="group.title + ' · ' + rule.label" />
              {{ rule.label }}
            </label>
            <template v-if="rule.setting.enabled">
              <label v-if="'engine' in rule.setting" class="tool-field">
                Prüfdienst
                <select v-model="rule.setting.engine" :aria-label="group.title + ' · ' + rule.label + ' · Prüfdienst'">
                  <option v-if="!rule.selected" :value="rule.setting.engine">{{ rule.setting.engine }}</option>
                  <option v-for="item in rule.options" :key="item.name" :value="item.name" :disabled="item.status !== 'ready' || !compatible(item, rule.scope)">
                    {{ item.title }}{{ item.status !== 'ready' ? ' · inaktiv' : !compatible(item, rule.scope) ? ' · nicht unterstützt' : '' }}
                  </option>
                </select>
              </label>
              <span v-else class="tool-note">Llama Guard über Ollama</span>
              <label class="tool-field">Bei Treffer
                <select v-if="'mode' in rule.setting" v-model="rule.setting.mode" :aria-label="group.title + ' · ' + rule.label + ' · Bei Treffer'">
                  <option value="anonymize">Maskieren</option><option value="block">Blockieren</option>
                </select>
                <select v-else v-model="rule.setting.action" :aria-label="group.title + ' · ' + rule.label + ' · Bei Treffer'">
                  <option value="warn">Warnen</option><option value="block">Blockieren</option>
                </select>
              </label>
              <p v-if="rule.detail" :class="['tool-message', rule.invalid ? 'tool-message--error' : 'tool-message--warn']">{{ rule.detail }}</p>
            </template>
          </div>
          <p v-if="!activeSteps(editing.config, group.key).length" class="tool-note">Für diese Richtung ist keine Prüfung aktiv.</p>
        </section>
      </form>
      <details class="draft-test">
        <summary>Entwurf vor dem Speichern testen</summary>
        <div class="tool-stack">
          <PolicyPreview v-model:running="previewRunning" :primary="preview" :secondary="compareOriginal ? sourcePolicy : undefined" :disabled="saving || !canPreview">
            <div class="tool-stack">
              <p class="tool-note">Der Test ändert keine gespeicherte Policy. Sobald du die Regeln bearbeitest, wird das bisherige Ergebnis ausgeblendet.</p>
              <label v-if="sourcePolicy" class="rule-label">
                <input v-model="compareOriginal" type="checkbox" :disabled="previewRunning" />
                Mit „{{ sourcePolicy.name }}“ vergleichen
              </label>
              <p v-if="!canPreview" class="tool-message tool-message--warn">Bitte prüfe Modell, Sprache und aktive Dienste.</p>
            </div>
          </PolicyPreview>
        </div>
      </details>
      <ServiceAlert v-if="error" :message="error" />
      <div v-if="conflict" class="tool-actions">
        <button @click="continueAsCopy">Als Kopie weiterbearbeiten</button>
        <button class="button-secondary" @click="cancel">Zur aktuellen Liste</button>
      </div>
      <div v-else class="tool-actions">
        <button type="submit" form="policy-editor" :disabled="saving || previewRunning || !valid">{{ saving ? 'Speichern …' : 'Speichern' }}</button>
        <button class="button-secondary" :disabled="saving || previewRunning || !valid" @click="save(true)">Speichern und testen</button>
        <button class="button-ghost" :disabled="saving" @click="cancel">Abbrechen</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.policy-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr)); gap: 12px; padding-top: 16px; border-top: 1px solid var(--border); }
.policy-stats div { display: grid; align-content: start; gap: 6px; font-size: 13px; overflow-wrap: anywhere; }
.policy-stats span { color: var(--muted); font-size: 12px; }
.policy h3 { font-size: 21px; }
.policy .page-kicker { overflow-wrap: anywhere; }
.policy-filters .search { width: 290px; }
.policy-filters select { width: auto; }
@media (max-width: 700px) {
  .policy-filters, .policy-filters .search, .policy-filters select { width: 100%; }
}
.rule { display: grid; grid-template-columns: minmax(145px, 1fr) minmax(0, 1fr) minmax(0, .85fr); gap: 12px; align-items: center; padding-top: 14px; border-top: 1px solid var(--border); }
.rule .tool-message { grid-column: 1 / -1; }
.rule-label { display: flex; align-items: center; gap: 10px; font-weight: 650; font-size: 14px; cursor: pointer; }
.rule-label input { flex-shrink: 0; }
.delete { color: var(--err); }
.draft-test { min-width: 0; }
.draft-test > summary { padding: 14px 18px; border: 1px solid var(--ink); background: var(--surface); font-weight: 700; font-size: 15px; }
.draft-test > summary:hover { background: var(--acid); }
.draft-test[open] > summary { margin-bottom: 12px; }
@media (max-width: 760px) {
  .rule { grid-template-columns: 1fr; }
  .search { max-width: none; }
}
</style>
