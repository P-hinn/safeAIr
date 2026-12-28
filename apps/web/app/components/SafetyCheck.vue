<script setup lang="ts">
import { toolReference } from '~/utils/flowRegister'
import { codePointLength, MAX_MESSAGE_CHARS, readCheckFile, selectionRange, selectTextRange } from '~/utils/messageText'
import { checkDetails, checkSummary, parseCheck, type CheckKind, type CheckResult } from '~/utils/checks'
import { supportsEngine, engineInventorySchema } from '~/utils/service'

const props = defineProps<{ kind: CheckKind }>()
const gateway = useGateway()
const route = useRoute()
const { dataFlows, flowLabels, storageProblem, storageLoaded } = useProcessMap()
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
const requestedEngine = computed(() => props.kind !== 'moderation' && typeof route.query.engine === 'string'
  ? route.query.engine : '')
const engineId = ref(requestedEngine.value)
const engine = computed(() => data.value?.engines.find(item => item.name === engineId.value))
const scope = ref<'prompt' | 'output'>('prompt')
const language = ref('de')
const languages: Record<string, string> = { de: 'Deutsch', en: 'Englisch', es: 'Spanisch' }
const text = ref(info.example)
const showingExample = ref(true)
const input = useTemplateRef<HTMLTextAreaElement>('input')
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const reading = ref(false)
const fileMessage = ref('')
const fileError = ref('')
const textLength = computed(() => codePointLength(text.value))
const validText = computed(() => textLength.value <= MAX_MESSAGE_CHARS && !!text.value.trim())
const action = ref<'anonymize' | 'analyze'>('anonymize')
const busy = ref(false)
const error = ref('')
const result = shallowRef<CheckResult>()
const detailsOpen = ref(false)
const details = computed(() => result.value && detailsOpen.value ? checkDetails(result.value) : '')
watch(result, () => { detailsOpen.value = false })
const output = ref<HTMLElement>()
const cloudEngine = computed(() => ['gcp-dlp', 'aws-comprehend', 'lakera', 'nemo-guardrails'].includes(engineId.value))
const ready = computed(() => engine.value && supportsEngine(engine.value,
  props.kind === 'pii' ? language.value : undefined, props.kind === 'guardrails' ? scope.value : undefined))
const flows = computed(() => dataFlows.value.filter(flow => {
  if (props.kind === 'pii') return flow.sensitivity === 'personal'
  return flow.linkedGuardrailIds.some(id => toolReference(id) === toolReference(engineId.value))
    || (!!flow.aiToolId && toolReference(flow.aiToolId) === toolReference(engineId.value))
}))
const summary = computed(() => result.value ? checkSummary(result.value) : null)
const example = computed(() => props.kind !== 'pii' || language.value === 'de' ? info.example
  : language.value === 'es' ? 'Por favor, escribe a lena@example.org.' : 'Please send the confirmation to lena@example.org.')
let controller: AbortController | undefined

function mark(start: number, end: number) {
  const field = input.value
  if (!field) return
  selectTextRange(field, ...selectionRange(field.value, start, end))
}

async function loadFile() {
  const picker = fileInput.value
  const file = picker?.files?.[0]
  if (!picker || !file || busy.value || reading.value) return
  picker.value = ''
  reading.value = true
  fileError.value = ''
  fileMessage.value = ''
  try {
    const value = await readCheckFile(file)
    if (!input.value) return
    if (text.value.trim() && !showingExample.value && value !== text.value &&
      !confirm('Die bisherige Eingabe durch den Text aus der Datei ersetzen?')) return
    showingExample.value = false
    text.value = value
    fileMessage.value = 'Datei lokal eingelesen. Erst beim Prüfen wird der Text übermittelt.'
  } catch (reason) {
    fileError.value = reason instanceof Error && !(reason instanceof DOMException)
      ? reason.message : 'Die Datei konnte nicht gelesen werden.'
  } finally {
    reading.value = false
  }
}

function languageAllowed(value: string) {
  const available = engine.value?.languages
  return !available || available.includes('*') || available.includes(value)
}

watch(requestedEngine, id => { engineId.value = id || data.value?.default || '' })
watch(data, inventory => {
  // Bei einem alten Link oder fehlenden Prüfdienst niemals unbemerkt den Anbieter wechseln.
  if (inventory && !engineId.value) engineId.value = inventory.default
}, { immediate: true })
function showExample() {
  showingExample.value = true
  text.value = example.value
  fileMessage.value = ''
  fileError.value = ''
}

watch(example, () => {
  // Der Katalog kann eintreffen, während jemand bereits Text markiert
  // oder einfügt. Das Setzen von textarea.value würde die Auswahl aufheben.
  if (showingExample.value && !input.value?.matches(':focus')) showExample()
})
watch(engine, (item) => {
  if (!item) return
  if (!languageAllowed(language.value)) language.value = Object.keys(languages).find(languageAllowed) ?? 'de'
  if (item.scopes && !item.scopes.includes(scope.value)) scope.value = 'prompt'
}, { immediate: true })
watch([text, engineId, scope, language, action], () => {
  if (busy.value) controller?.abort()
  error.value = ''
  result.value = undefined
  fileMessage.value = ''
  fileError.value = ''
}, { flush: 'sync' })
onBeforeUnmount(() => controller?.abort())

async function run() {
  if (!validText.value || !ready.value || busy.value || reading.value) return
  const request = controller = new AbortController()
  busy.value = true
  fileMessage.value = ''
  fileError.value = ''
  error.value = ''
  result.value = undefined
  const endpoint = props.kind === 'pii' ? action.value : props.kind === 'guardrails' ? 'scan/' + scope.value : 'moderate'
  const body = props.kind === 'moderation'
    ? { text: text.value, role: scope.value === 'prompt' ? 'user' : 'assistant' }
    : {
        text: text.value, engine: engineId.value,
        language: props.kind === 'pii' ? language.value : undefined,
        all_matches: props.kind === 'guardrails' && engineId.value === 'heuristic' ? true : undefined
      }
  try {
    const response = await gateway<unknown>(base + endpoint, { method: 'POST', body, signal: request.signal, timeout: 180_000 })
    if (request.signal.aborted) return
    try {
      result.value = parseCheck(props.kind, response, action.value === 'anonymize', body)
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
    controller = undefined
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
              <option v-if="data && !engine" :value="engineId" disabled>Nicht verfügbar</option>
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
          <template v-if="data && !engine">
            <strong>Gewählter Prüfdienst nicht verfügbar</strong>
            <span>Bitte wähle einen anderen Prüfdienst aus.</span>
          </template>
          <template v-else>
            <strong>{{ engine ? 'Prüfdienst nicht aktiv' : 'Prüfdienste nicht erreichbar' }}</strong>
            <span>{{ engine?.detail || 'Prüfe die Verbindung zum Gateway.' }}</span>
          </template>
          <button type="button" class="button-secondary" @click="refresh()">Neu laden</button>
          <NuxtLink to="/monitoring" class="tool-link" target="_blank" rel="noopener">Monitoring in neuem Tab öffnen ↗</NuxtLink>
        </div>
        <p v-else class="tool-note">{{ engine.detail }}</p>
        <label class="tool-field">{{ scope === 'output' ? 'Modellantwort' : 'Eingabetext' }}
          <textarea
            ref="input"
            v-model="text"
            rows="6"
            required
            :disabled="busy || reading"
            :aria-invalid="textLength > MAX_MESSAGE_CHARS"
            placeholder="Text einfügen …"
            @input="showingExample = false"
            @keydown.ctrl.enter.prevent="run"
            @keydown.meta.enter.prevent="run"
          />
        </label>
        <div class="tool-head">
          <div class="tool-actions">
            <input ref="fileInput" type="file" accept=".txt,.md" hidden aria-label="Textdatei auswählen" @change="loadFile" />
            <button type="button" class="button-secondary" :disabled="busy || reading" @click="fileInput?.click()">Textdatei öffnen</button>
            <button type="button" class="button-secondary" :disabled="busy || reading" @click="showExample">Beispiel</button>
            <button type="button" class="button-ghost" :disabled="busy || reading || !text" @click="showingExample = false; text = ''">Leeren</button>
          </div>
          <MessageCount :count="textLength" label="Text" always />
        </div>
        <p v-if="fileError" class="tool-message tool-message--error" role="alert">{{ fileError }}</p>
        <p v-if="fileMessage" class="tool-note" role="status">{{ fileMessage }}</p>
        <p v-if="cloudEngine" class="tool-message tool-message--warn">Der vollständige Eingabetext wird bei der Prüfung an {{ engine?.title }} übertragen.</p>
        <p v-else class="tool-note">Beim Prüfen erhält der gewählte Dienst den vollständigen Text. Verwende für Tests fiktive Daten.</p>
        <div class="tool-actions">
          <button type="submit" :disabled="!ready || busy || reading || !validText">
            {{ busy ? 'Prüfung läuft …' : kind === 'pii' && action === 'analyze' ? 'Analysieren' : info.action }}
          </button>
          <button v-if="busy" type="button" class="button-secondary" @click="controller?.abort()">Abbrechen</button>
        </div>
      </form>

      <section ref="output" class="tool-stack card output" aria-labelledby="check-result" :aria-busy="busy">
        <h2 id="check-result">Ergebnis</h2>
        <ServiceAlert v-if="error" :message="error" />
        <p v-else-if="busy" class="tool-message" role="status">{{ engine?.title }} prüft den Text …</p>
        <template v-else-if="result && summary">
          <strong role="status" :class="['tool-message', summary.warn ? 'tool-message--warn' : 'tool-message--ok']">{{ summary.text }}</strong>
          <template v-if="'findings' in result">
            <template v-if="result.anonymized_text !== undefined">
              <h3>Maskierter Text</h3>
              <p class="tool-code" tabindex="0">{{ result.anonymized_text }}</p>
              <div class="tool-actions">
                <CopyButton :text="result.anonymized_text" />
                <button class="button-secondary" @click="downloadText('safair-maskiert.txt', result.anonymized_text)">Als Text speichern</button>
                <MaskEditor :masked="result.anonymized_text" />
              </div>
            </template>
            <button v-else-if="result.findings.length" class="button-secondary" @click="action = 'anonymize'; run()">Jetzt maskieren</button>
            <CheckFindings v-if="result.findings.length" :result="result" @mark="mark" />
            <p class="tool-note">Automatische Erkennung kann Daten übersehen. Prüfe den Text, bevor du ihn weitergibst.</p>
          </template>
          <template v-else-if="'triggered' in result">
            <div class="tool-head">
              <span>Risikowert der Engine</span>
              <strong>{{ Math.round(result.risk_score * 100) }} %</strong>
            </div>
            <meter min="0" max="1" :value="result.risk_score" aria-label="Risikowert" />
            <CheckFindings v-if="result.triggered.length" :result="result" @mark="mark" />
            <p class="tool-note">{{ result.valid ? 'Der Wert bezieht sich nur auf die Regeln des gewählten Prüfdienstes.' : 'Prüfe die markierten Inhalte und entferne vertrauliche Angaben vor der Weitergabe.' }}</p>
          </template>
          <template v-else>
            <strong>{{ result.model }}</strong>
            <ul v-if="result.categories.length" class="findings">
              <li v-for="item in result.categories" :key="item.code"><strong>{{ item.code }} · {{ item.label }}</strong></li>
            </ul>
            <p class="tool-note">Die Einstufung des Modells sollte bei sensiblen Entscheidungen manuell überprüft werden.</p>
          </template>
          <details @toggle="detailsOpen = ($event.target as HTMLDetailsElement).open">
            <summary>Technische Details</summary>
            <template v-if="detailsOpen">
              <pre class="tool-code" tabindex="0">{{ details }}</pre>
              <div class="tool-actions">
                <CopyButton :text="details" label="JSON kopieren" />
                <button class="button-secondary" @click="downloadText('safair-' + kind + '.json', details, 'application/json')">JSON speichern</button>
              </div>
            </template>
          </details>
        </template>
        <div v-else class="tool-empty"><p class="tool-note">{{ info.hint }}</p></div>
      </section>
    </div>

    <details v-if="storageLoaded && storageProblem !== 'invalid' && kind !== 'moderation' && flows.length" class="card">
      <summary>{{ flows.length }} {{ kind === 'pii' ? 'Datenflüsse mit Personenbezug' : 'verknüpfte Datenflüsse' }}</summary>
      <FlowReferences :labels="flowLabels" :flows="flows" :reference="kind === 'pii' ? '' : toolReference(engineId)" :filter="kind === 'pii' ? 'personal' : 'all'">
        <template v-if="kind === 'pii'" #default="{ flow }">
          <span class="tool-note">{{ flow.linkedGuardrailIds.includes(engineId) ? 'Prüfdienst zugeordnet' : 'Keine Zuordnung zu diesem Dienst' }}</span>
        </template>
      </FlowReferences>
    </details>
  </div>
</template>

<style scoped>
.output :deep(.findings) { padding: 0; margin: 0; display: grid; list-style: none; max-height: 390px; overflow-y: auto; }
.output :deep(.findings li) { padding: 12px 0; border-top: 1px solid var(--border); overflow-wrap: anywhere; display: grid; gap: 5px; font-size: 13px; }
.output :deep(.tool-code) { max-height: 340px; overflow: auto; }
meter { width: 100%; }
</style>
