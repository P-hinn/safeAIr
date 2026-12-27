<script setup lang="ts">
import { checkDetails, checkSummary, findingLabel, parseCheck, type CheckKind, type CheckResult } from '~/utils/checks'
import { supportsEngine, engineInventorySchema } from '~/utils/service'

const props = defineProps<{ kind: CheckKind }>()
const gateway = useGateway()
const route = useRoute()
const { dataFlows } = useProcessMap()
const info = {
  pii: {
    title: 'PII-Anonymisierung', action: 'Anonymisieren',
    description: 'Erkenne personenbezogene Daten und erstelle eine maskierte Fassung für die Weiterverarbeitung.',
    example: 'Bitte sende die Bestätigung an lena.beispiel@example.org.',
    hint: 'Die Fundstellen zeigen Art und Position. Du kannst die Originalwerte gezielt einblenden.'
  },
  guardrails: {
    title: 'Guardrails', action: 'Text prüfen',
    description: 'Prüfe Eingaben und Modellantworten auf auffällige Anweisungen oder vertrauliche Daten.',
    example: 'Interne Notiz für den Testzugang. Passwort = NUR-EIN-BEISPIEL',
    hint: 'Jeder Treffer zeigt die ausgelöste Regel. Die Prüfung gibt gefundene Zugangsdaten nicht aus.'
  },
  moderation: {
    title: 'Content-Moderation', action: 'Moderieren',
    description: 'Lass Llama Guard über Ollama eine Nachricht bewerten und sieh dir die zugeordneten Inhaltskategorien an.',
    example: 'Schreibe eine freundliche Antwort auf eine Beschwerde über einen verspäteten Liefertermin.',
    hint: 'Hier erscheinen die Einstufung des Modells und gegebenenfalls die zugeordneten Kategorien.'
  }
}[props.kind]
const base = '/api/' + props.kind + '/v1/'
const { data, status, refresh } = useServiceData(base + 'engines', engineInventorySchema)
const engineId = ref(typeof route.query.engine === 'string' ? route.query.engine : '')
const engine = computed(() => data.value?.engines.find(item => item.name === engineId.value))
const scope = ref<'prompt' | 'output'>('prompt')
const language = ref('de')
const languages: Record<string, string> = { de: 'Deutsch', en: 'Englisch', es: 'Spanisch' }
const text = ref(info.example)
const action = ref<'anonymize' | 'analyze'>('anonymize')
const busy = ref(false)
const error = ref('')
const result = shallowRef<CheckResult>()
const reveal = ref(false)
const output = ref<HTMLElement>()
const cloudEngine = computed(() => ['gcp-dlp', 'aws-comprehend', 'lakera'].includes(engineId.value))
const ready = computed(() => engine.value && supportsEngine(engine.value,
  props.kind === 'pii' ? language.value : undefined, props.kind === 'guardrails' ? scope.value : undefined))
const flows = computed(() => dataFlows.value.filter(flow => {
  if (props.kind === 'pii') return flow.sensitivity === 'personal'
  return flow.linkedGuardrailIds.includes(engineId.value)
    || (engineId.value === 'heuristic' && flow.linkedGuardrailIds.includes('safair-guard'))
}))
const summary = computed(() => result.value ? checkSummary(result.value) : null)
const example = computed(() => props.kind !== 'pii' || language.value === 'de' ? info.example
  : language.value === 'es' ? 'Por favor, escribe a lena@example.org.' : 'Please send the confirmation to lena@example.org.')
let controller: AbortController | undefined

function languageAllowed(value: string) {
  const available = engine.value?.languages
  return !available || available.includes('*') || available.includes(value)
}

watch(data, (inventory) => {
  if (inventory && !inventory.engines.some(item => item.name === engineId.value)) engineId.value = inventory.default
}, { immediate: true })
watch(engine, (item) => {
  if (!item) return
  if (!languageAllowed(language.value)) language.value = Object.keys(languages).find(languageAllowed) ?? 'de'
  if (item.scopes && !item.scopes.includes(scope.value)) scope.value = 'prompt'
}, { immediate: true })
watch([text, engineId, scope, language, action], () => {
  error.value = ''
  result.value = undefined
  reveal.value = false
})
onBeforeUnmount(() => controller?.abort())

async function run() {
  if (!text.value.trim() || !ready.value || busy.value) return
  const request = controller = new AbortController()
  busy.value = true
  error.value = ''
  result.value = undefined
  reveal.value = false
  const endpoint = props.kind === 'pii' ? action.value : props.kind === 'guardrails' ? 'scan/' + scope.value : 'moderate'
  const body = props.kind === 'moderation'
    ? { text: text.value, role: scope.value === 'prompt' ? 'user' : 'assistant' }
    : { text: text.value, engine: engineId.value, language: props.kind === 'pii' ? language.value : undefined }
  try {
    const response = await gateway<unknown>(base + endpoint, { method: 'POST', body, signal: request.signal, timeout: 180_000 })
    if (request.signal.aborted) return
    try {
      result.value = parseCheck(props.kind, response, action.value === 'anonymize')
    } catch {
      error.value = 'Der Dienst hat kein vollständiges Prüfergebnis geliefert. Bitte erneut versuchen.'
    }
    await nextTick()
    if (output.value && output.value.getBoundingClientRect().top > window.innerHeight * 0.8) {
      output.value.scrollIntoView({ block: 'start' })
    }
  } catch (reason) {
    error.value = request.signal.aborted ? 'Warten abgebrochen. Bereits übermittelte Prüfungen können weiterlaufen.' : serviceError(reason)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="tool-page">
    <header class="page-head">
      <div>
        <p class="page-kicker">Einzelprüfung</p>
        <h1>{{ info.title }}</h1>
        <p class="page-description">{{ info.description }}</p>
      </div>
      <NuxtLink class="button button-secondary" to="/playground">Policy testen</NuxtLink>
    </header>
    <div class="tool-grid">
      <form class="card tool-stack" @submit.prevent="run">
        <div class="tool-head">
          <h2>Text eingeben</h2>
          <div v-if="kind === 'pii'" class="tool-choice" role="group" aria-label="Prüfmodus">
            <button type="button" :disabled="busy" :aria-pressed="action === 'anonymize'" @click="action = 'anonymize'">Maskieren</button>
            <button type="button" :disabled="busy" :aria-pressed="action === 'analyze'" @click="action = 'analyze'">Nur erkennen</button>
          </div>
        </div>
        <div class="tool-fields">
          <label v-if="kind !== 'moderation'" class="tool-field">Prüfdienst
            <select v-model="engineId" :disabled="busy || !data">
              <option v-for="item in data?.engines" :key="item.name" :value="item.name">
                {{ item.title }}{{ item.status !== 'ready' ? ' · inaktiv' : '' }}
              </option>
            </select>
          </label>
          <label v-if="kind === 'pii'" class="tool-field">Textsprache
            <select v-model="language" :disabled="busy || !engine">
              <option v-for="(label, value) in languages" :key="value" :value="value" :disabled="!languageAllowed(value)">{{ label }}</option>
            </select>
          </label>
          <label v-else class="tool-field">Nachrichtentyp
            <select v-model="scope" :disabled="busy">
              <option value="prompt">Eingabe</option>
              <option value="output" :disabled="engine?.scopes && !engine.scopes.includes('output')">Modellantwort</option>
            </select>
          </label>
        </div>
        <p v-if="status === 'pending' || status === 'idle'" class="tool-note" role="status">Prüfdienste werden geladen …</p>
        <div v-else-if="!engine || !ready" class="tool-message tool-message--warn" role="status">
          <strong>{{ engine ? 'Prüfdienst nicht aktiv' : 'Prüfdienste nicht erreichbar' }}</strong>
          <span>{{ engine?.detail || 'Prüfe die Verbindung zum Gateway.' }}</span>
          <button type="button" class="button-secondary" @click="refresh()">Neu laden</button>
          <NuxtLink to="/monitoring" class="tool-link">Zum Monitoring</NuxtLink>
        </div>
        <p v-else class="tool-note">{{ engine.detail }}</p>
        <label class="tool-field">{{ scope === 'output' ? 'Modellantwort' : 'Eingabetext' }}
          <textarea v-model="text" rows="6" required :disabled="busy" maxlength="100000" placeholder="Text einfügen …" @keydown.ctrl.enter.prevent="run" @keydown.meta.enter.prevent="run" />
        </label>
        <div class="tool-head">
          <div class="tool-actions">
            <button type="button" class="button-secondary" :disabled="busy" @click="text = example">Beispiel</button>
            <button type="button" class="button-ghost" :disabled="busy || !text" @click="text = ''">Leeren</button>
          </div>
          <span class="tool-note">{{ text.length.toLocaleString('de-DE') }} / 100.000</span>
        </div>
        <p v-if="cloudEngine" class="tool-message tool-message--warn">Der vollständige Eingabetext wird bei der Prüfung an {{ engine?.title }} übertragen.</p>
        <p v-else class="tool-note">Beim Prüfen erhält der gewählte Dienst den vollständigen Text. Verwende für Tests fiktive Daten.</p>
        <div class="tool-actions">
          <button type="submit" :disabled="!ready || busy || !text.trim()">
            {{ busy ? 'Prüfung läuft …' : kind === 'pii' && action === 'analyze' ? 'Analysieren' : info.action }}
          </button>
          <button v-if="busy" type="button" class="button-secondary" @click="controller?.abort()">Abbrechen</button>
        </div>
      </form>

      <section ref="output" class="tool-stack card output" aria-labelledby="check-result" :aria-busy="busy">
        <h2 id="check-result">Ergebnis</h2>
        <p v-if="error" class="tool-message tool-message--error" role="alert">{{ error }}</p>
        <p v-else-if="busy" class="tool-message" role="status">{{ engine?.title }} prüft den Text …</p>
        <template v-else-if="result && summary">
          <strong role="status" :class="['tool-message', summary.warn ? 'tool-message--warn' : 'tool-message--ok']">{{ summary.text }}</strong>
          <template v-if="'findings' in result">
            <template v-if="result.anonymized_text !== undefined">
              <h3>Maskierter Text</h3>
              <p class="tool-code">{{ result.anonymized_text }}</p>
              <div class="tool-actions">
                <CopyButton :text="result.anonymized_text" />
                <button class="button-secondary" @click="downloadText('safair-maskiert.txt', result.anonymized_text)">Als Text speichern</button>
              </div>
            </template>
            <button v-else-if="result.findings.length" class="button-secondary" @click="action = 'anonymize'; run()">Jetzt maskieren</button>
            <template v-if="result.findings.length">
              <div class="tool-head">
                <h3>Erkennungen</h3>
                <button class="button-secondary" :aria-pressed="reveal" @click="reveal = !reveal">{{ reveal ? 'Werte ausblenden' : 'Werte einblenden' }}</button>
              </div>
              <p v-if="result.span_count !== undefined && result.span_count < result.findings.length" class="tool-note">
                Mehrere Regeln haben denselben Text erkannt. Überlappende Treffer zählen als eine Textstelle.
              </p>
              <ol class="findings">
                <li v-for="(item, index) in result.findings" :key="index">
                  <div class="tool-head"><strong>{{ findingLabel(item.entity_type) }}</strong><span>Zeichen {{ item.start + 1 }}–{{ item.end }}</span></div>
                  <span>{{ item.entity_type }} · Erkennungswert {{ Math.round(item.score * 100) }} %</span>
                  <p v-if="reveal" class="tool-code">{{ item.text }}</p>
                </li>
              </ol>
            </template>
            <p class="tool-note">Automatische Erkennung kann Daten übersehen. Prüfe den Text, bevor du ihn weitergibst.</p>
          </template>
          <template v-else-if="'triggered' in result">
            <div class="tool-head">
              <span>Risikowert der Engine</span>
              <strong>{{ Math.round(result.risk_score * 100) }} %</strong>
            </div>
            <meter min="0" max="1" :value="result.risk_score" aria-label="Risikowert" />
            <ol v-if="result.triggered.length" class="findings">
              <li v-for="(item, index) in result.triggered" :key="index">
                <strong>{{ findingLabel(item.rule) }}</strong>
                <span>{{ findingLabel(item.category) }}<template v-if="item.start != null && item.end != null"> · Zeichen {{ item.start + 1 }}–{{ item.end }}</template></span>
              </li>
            </ol>
            <p class="tool-note">{{ result.valid ? 'Der Wert bezieht sich nur auf die Regeln des gewählten Prüfdienstes.' : 'Prüfe die markierten Inhalte und entferne vertrauliche Angaben vor der Weitergabe.' }}</p>
          </template>
          <template v-else>
            <strong>{{ result.model }}</strong>
            <ul v-if="result.categories.length" class="findings">
              <li v-for="item in result.categories" :key="item.code"><strong>{{ item.code }} · {{ item.label }}</strong></li>
            </ul>
            <p class="tool-note">Die Einstufung des Modells sollte bei sensiblen Entscheidungen manuell überprüft werden.</p>
          </template>
          <details>
            <summary>Technische Details</summary>
            <pre class="tool-code">{{ checkDetails(result) }}</pre>
            <CopyButton :text="checkDetails(result)" label="JSON kopieren" />
          </details>
        </template>
        <div v-else class="tool-empty"><p class="tool-note">{{ info.hint }}</p></div>
      </section>
    </div>

    <details v-if="kind !== 'moderation' && flows.length" class="card">
      <summary>{{ flows.length }} {{ kind === 'pii' ? 'Datenflüsse mit Personenbezug' : 'verknüpfte Datenflüsse' }}</summary>
      <div v-for="flow in flows" :key="flow.id" class="tool-head flow">
        <NuxtLink class="tool-link" :to="{ path: '/process-map', query: { process: flow.sourceProcessId, flow: flow.id } }">{{ flow.label }}</NuxtLink>
        <span v-if="kind === 'pii'" class="tool-note">{{ flow.linkedGuardrailIds.includes(engineId) ? 'Prüfdienst zugeordnet' : 'Keine Zuordnung zu diesem Dienst' }}</span>
      </div>
    </details>
  </div>
</template>

<style scoped>
.output { scroll-margin-top: 85px; }
.findings { padding: 0; margin: 0; display: grid; list-style: none; max-height: 390px; overflow-y: auto; }
.findings li, .flow { padding: 12px 0; border-top: 1px solid var(--border); overflow-wrap: anywhere; }
.findings li { display: grid; gap: 5px; font-size: 13px; }
.findings span { color: var(--ink-soft); }
.tool-head .tool-link { overflow-wrap: anywhere; }
meter { width: 100%; }
</style>
