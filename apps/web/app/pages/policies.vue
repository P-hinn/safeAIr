<script setup lang="ts">
import { activeSteps, parsePolicyFile, policyConfig, policySteps, serializePolicy, policyInventorySchema, providerInventorySchema, storedPolicySchema, type Policy } from '~/utils/policy'
import { compatibleEngine, engineInventorySchema, type EngineInfo } from '~/utils/service'

const gateway = useGateway()
const { dataFlows, updateDataFlow, storageProblem } = useProcessMap()
const path = '/api/orchestrator/v1/policies'
const { data, status, refresh } = useServiceData(path, policyInventorySchema)
const { data: pii } = useServiceData('/api/pii/v1/engines', engineInventorySchema)
const { data: guardrails } = useServiceData('/api/guardrails/v1/engines', engineInventorySchema)
const { data: moderation } = useServiceData('/api/moderation/v1/engines', engineInventorySchema)
const { data: providerData } = useServiceData('/api/orchestrator/v1/providers', providerInventorySchema)
const policies = computed(() => data.value?.policies ?? [])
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
const nameField = ref<HTMLInputElement>()
const error = ref('')
const notice = ref('')
const lastSaved = ref('')
const query = ref('')
const visible = computed(() => policies.value.filter(policy => [policy.name, policy.id, policy.config.llm.model, policy.config.llm.provider]
  .some(field => field?.toLowerCase().includes(query.value.trim().toLowerCase()))))
const provider = computed(() => providerData.value?.providers.find(item => item.name === editing.value?.config.llm.provider))
const groups = [{ key: 'prompt', title: 'Eingabe' }, { key: 'output', title: 'Antwort' }] as const

function referencedFlows(id: string) {
  return dataFlows.value.filter(flow => flow.linkedPolicyIds.includes(id))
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
const canPreview = computed(() => !!editing.value?.config.llm.model.trim()
  && !rules.value.some(rule => rule.setting.enabled && rule.invalid))
const valid = computed(() => !!editing.value?.name.trim() && canPreview.value)

function canLeave() {
  return !saving.value && (!dirty.value || confirm('Ungespeicherte Änderungen an der Policy verwerfen?'))
}
onBeforeRouteLeave(canLeave)

function beforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = true
}
onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))

async function edit(source?: Policy, duplicate = false) {
  if (saving.value) return
  sourcePolicy.value = source?.id ? source : undefined
  compareOriginal.value = false
  conflict.value = false
  const copy = source?.builtin || duplicate
  editing.value = source ? {
    id: copy ? '' : source.id, builtin: false,
    revision: copy ? undefined : source.revision,
    name: copy ? source.name.slice(0, 112) + ' (Kopie)' : source.name,
    config: policyConfig(source.config)
  } : { id: '', name: '', builtin: false, config: policyConfig() }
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
  try {
    if (file.size > 64 * 1024) throw new Error()
    const policy = parsePolicyFile(await file.text())
    if (!editing.value) await edit(policy)
  } catch {
    error.value = 'Die Datei enthält keine gültige safAIr-Policy. Bitte wähle eine exportierte JSON-Vorlage bis 64 KB.'
  } finally {
    importing.value = false
  }
}

function continueAsCopy() {
  if (!editing.value) return
  editing.value.id = ''
  editing.value.revision = undefined
  editing.value.name = editing.value.name.slice(0, 112) + ' (Kopie)'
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
    const saved = storedPolicySchema.parse(await gateway<unknown>(draft.id ? path + '/' + encodeURIComponent(draft.id) : path, {
      method: draft.id ? 'PUT' : 'POST',
      query: draft.revision ? { revision: draft.revision } : undefined,
      body: { name: draft.name.trim(), config: draft.config }
    }))
    editing.value = undefined
    notice.value = '„' + saved.name + '“ wurde gespeichert.'
    lastSaved.value = saved.id
    query.value = ''
    await refresh()
  } catch (reason) {
    const response = reason as { status?: number; data?: { detail?: { error?: { code?: string } } } }
    conflict.value = !!draft.id && (response.status === 404 || response.data?.detail?.error?.code === 'policy_conflict')
    error.value = serviceError(reason, 'Speichern fehlgeschlagen. Die Eingaben bleiben erhalten.')
    return
  } finally {
    saving.value = false
  }
  if (test) await navigateTo({ path: '/playground', query: { policy: lastSaved.value } })
}

async function remove(policy: Policy) {
  if (policy.builtin || saving.value) return
  const links = referencedFlows(policy.id)
  const unlink = !storageProblem.value
  const detail = !links.length ? '' : unlink
    ? ' ' + links.length + ' lokale Verknüpfungen werden entfernt und die Datenflüsse zur Prüfung markiert.'
    : ' Der lokale Speicher ist nicht verfügbar. ' + links.length + ' Verknüpfungen bleiben in der Karte bestehen.'
  if (!confirm('„' + policy.name + '“ für alle Nutzer dieser Installation löschen?' + detail)) return
  saving.value = true
  error.value = ''
  try {
    await gateway(path + '/' + encodeURIComponent(policy.id), {
      method: 'DELETE', query: policy.revision ? { revision: policy.revision } : undefined
    })
    if (unlink) {
      for (const flow of links) {
        updateDataFlow(flow.id, {
          linkedPolicyIds: flow.linkedPolicyIds.filter(id => id !== policy.id),
          controlStatus: flow.controlStatus === 'covered' ? 'review_required' : flow.controlStatus
        })
      }
    }
    await refresh()
    notice.value = '„' + policy.name + '“ wurde gelöscht.'
    lastSaved.value = ''
  } catch (reason) {
    error.value = serviceError(reason, 'Löschen fehlgeschlagen.')
    await refresh()
  } finally {
    saving.value = false
  }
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
      <p v-if="notice" role="status" class="tool-message tool-message--ok">
        {{ notice }} <NuxtLink v-if="lastSaved" class="tool-link" :to="{ path: '/playground', query: { policy: lastSaved } }">Jetzt testen</NuxtLink>
      </p>
      <p v-if="error" class="tool-message tool-message--error" role="alert">{{ error }}</p>
      <div v-if="status === 'error'" class="tool-message tool-message--error" role="alert">
        Die Liste konnte nicht geladen werden. <button class="button-secondary" @click="refresh()">Neu laden</button>
      </div>
      <p v-else-if="!data" class="tool-message" role="status">Policies werden geladen …</p>
      <template v-else>
        <div class="tool-head">
          <h2>Policies ({{ visible.length }})</h2>
          <input v-model="query" type="search" class="tool-input search" placeholder="Name, ID, Anbieter oder Modell" aria-label="Policies durchsuchen" />
        </div>
        <article v-for="policy in visible" :key="policy.id" class="card tool-stack policy">
          <div class="tool-head">
            <div>
              <p class="page-kicker">{{ policy.builtin ? 'Vorlage' : 'Eigene Policy' }} · {{ policy.id }}<template v-if="policy.revision"> · Version {{ policy.revision }}</template></p>
              <h3>{{ policy.name }}</h3>
            </div>
            <div class="tool-actions">
              <NuxtLink class="button" :to="{ path: '/playground', query: { policy: policy.id } }">Testen</NuxtLink>
              <button class="button-secondary" :disabled="saving" @click="edit(policy)">{{ policy.builtin ? 'Als Kopie bearbeiten' : 'Bearbeiten' }}</button>
              <button v-if="!policy.builtin" class="button-secondary" :disabled="saving" @click="edit(policy, true)">Duplizieren</button>
              <button class="button-secondary" @click="exportPolicy(policy)">JSON exportieren</button>
              <button v-if="!policy.builtin" class="button-ghost delete" :disabled="saving" @click="remove(policy)">Löschen</button>
            </div>
          </div>
          <div class="policy-stats">
            <div v-for="group in groups" :key="group.key">
              <span>{{ group.title }}</span>
              <strong>{{ activeSteps(policy.config, group.key).map(item => item.label.replace('Personenbezogene Daten', 'PII')).join(' · ') || 'Keine Prüfung' }}</strong>
            </div>
            <div><span>Bei Prüffehlern</span><strong>{{ policy.config.fail_closed ? 'Blockieren' : 'Fortfahren' }}</strong></div>
            <div><span>Chat-Modell</span><strong>{{ policy.config.llm.provider }} / {{ policy.config.llm.model }}</strong></div>
          </div>
          <details v-if="referencedFlows(policy.id).length">
            <summary>{{ referencedFlows(policy.id).length }} verknüpfte Datenflüsse in deiner Karte</summary>
            <div class="tool-actions">
              <NuxtLink v-for="flow in referencedFlows(policy.id)" :key="flow.id" class="tool-link" :to="{ path: '/process-map', query: { process: flow.sourceProcessId, flow: flow.id } }">{{ flow.label }}</NuxtLink>
            </div>
          </details>
        </article>
        <div v-if="!visible.length" class="tool-empty card">
          <p>Keine passende Policy gefunden.</p><button v-if="query" class="button-secondary" @click="query = ''">Suche löschen</button>
        </div>
      </template>
    </template>

    <template v-else>
      <form id="policy-editor" class="tool-stack" :inert="saving" @submit.prevent="save(false)">
        <section class="tool-stack card">
          <h2>{{ editing.id ? 'Policy bearbeiten' : 'Neue Policy' }}</h2>
          <p v-if="!editing.id && !sourcePolicy && editing.name && !dirty" class="tool-note">
            Die Vorlage wurde als neuer Entwurf geöffnet. Prüfe Anbieter und Regeln. Erst beim Speichern entsteht eine neue Policy für alle.
          </p>
          <div class="tool-fields">
            <label class="tool-field">Name
              <input ref="nameField" v-model="editing.name" maxlength="120" required placeholder="z. B. Kundenservice" />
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
                <option value="ollama">Ollama</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option>
              </select>
            </label>
            <label class="tool-field">Modell
              <input v-model="editing.config.llm.model" list="policy-models" maxlength="200" required placeholder="Modell-ID" />
              <datalist id="policy-models"><option v-for="item in provider?.models" :key="item" :value="item" /></datalist>
            </label>
          </div>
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
      <p v-if="error" class="tool-message tool-message--error" role="alert">{{ error }}</p>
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
.search { max-width: 325px; }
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
