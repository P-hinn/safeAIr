<script setup lang="ts">
import type PolicyCases from '~/components/PolicyCases.vue'
import { codePointLength, MAX_MESSAGE_CHARS } from '~/utils/messageText'
import { activeSteps, traceReport, verdict, type Policy, type PreviewRun } from '~/utils/policy'
import { parsePipelineResult } from '~/utils/pipeline'
import { pendingCases, policyExamples, seriesReport, type ExampleResult, type PolicyExample } from '~/utils/policyExamples'

const props = withDefaults(defineProps<{
  primary?: Policy
  secondary?: Policy
  active?: boolean
  disabled?: boolean
  editableCases?: boolean
}>(), { active: true })
const running = defineModel<boolean>('running', { default: false })
const gateway = useGateway()
const message = ref<string>(policyExamples[0].message)
const reply = ref('')
const messageLength = computed(() => codePointLength(message.value))
const replyLength = computed(() => codePointLength(reply.value))
const validInput = computed(() => !!message.value.trim()
  && messageLength.value <= MAX_MESSAGE_CHARS && replyLength.value <= MAX_MESSAGE_CHARS)
const individual = shallowRef<PreviewRun[]>([])
const series = shallowRef<ExampleResult[]>([])
const library = useTemplateRef<InstanceType<typeof PolicyCases>>('library')
const total = ref(0)
const requested = shallowRef<readonly PolicyExample[]>([])
const custom = computed(() => requested.value.some(item => 'position' in item))
const subset = computed(() => requested.value.length < total.value ? requested.value.map(item => item.id) : undefined)
const selection = ref(0)
const progress = ref('')
const runs = computed(() => series.value[selection.value]?.runs ?? individual.value)
const runLabels = computed(() => choiceLabels(runs.value.map(run => run.policy), policy => policy.name))
const testedAt = ref('')
const cancelled = ref(false)
const failedRequest = computed(() => series.value.some(item => item.runs.some(run => !run.result)))
const outstanding = computed(() => pendingCases(requested.value, series.value))
const results = ref<HTMLElement>()
let controller: AbortController | undefined

function useExample(example: PolicyExample) {
  message.value = example.message
  reply.value = example.reply
}

function clearResults() {
  individual.value = []
  selection.value = 0
  series.value = []
  total.value = 0
  requested.value = []
  progress.value = ''
  cancelled.value = false
}

function invalidate() {
  controller?.abort()
  clearResults()
}
watch([() => props.primary, () => props.secondary], invalidate, { deep: true })
watch([message, reply], () => {
  // Testreihen verwenden eigene Texte. Der Entwurf für den nächsten
  // Einzeltest ändert weder ihre Eingaben noch den bisherigen Bericht.
  if (!requested.value.length) invalidate()
})
watch(() => props.active, active => {
  if (!active && running.value) cancel()
})
onBeforeUnmount(() => {
  controller?.abort()
  running.value = false
})

function cancel() {
  controller?.abort()
  cancelled.value = true
}

async function preview(policy: Policy, sample: { message: string; reply: string }, signal: AbortSignal): Promise<PreviewRun> {
  const input = { message: sample.message, sample_reply: sample.reply.trim() ? sample.reply : null }
  try {
    const response = await gateway<unknown>('/api/orchestrator/v1/policies/preview', {
      method: 'POST', signal, timeout: 180_000,
      body: policy.id
        ? { ...input, policy_id: policy.id, policy_revision: policy.revision }
        : { ...input, config: policy.config }
    })
    return { policy, result: parsePipelineResult(response, { mode: 'preview', config: policy.config, ...input }) }
  } catch (reason) {
    return { policy, error: serviceError(reason) }
  }
}

async function testPolicies(samples?: readonly PolicyExample[], available = samples?.length ?? 0) {
  const { primary, secondary } = props
  if (!props.active || props.disabled || running.value || (!samples && !validInput.value) || !primary) return
  const request = controller = new AbortController()
  running.value = true
  clearResults()
  const selected = secondary ? [primary, secondary] : [primary]
  const compare = (sample: { message: string; reply: string }) =>
    Promise.all(selected.map(policy => preview(policy, sample, request.signal)))
  testedAt.value = new Date().toISOString()
  try {
    if (samples) {
      total.value = available
      requested.value = samples
      // Maximal zwei Policies gleichzeitig. Nach Abbruch keine weitere Anfrage starten.
      for (const [index, example] of samples.entries()) {
        progress.value = (custom.value ? 'Fall ' : 'Beispiel ') + (index + 1) + ' von ' + samples.length + ' · ' + example.title
        const responses = await compare(example)
        if (request.signal.aborted) return
        series.value = [...series.value, { example, runs: responses }]
        // Ein abgelaufener Login oder Versionskonflikt gilt auch für die
        // folgenden Fälle. Den Fehler sofort zur Ansicht auswählen.
        if (responses.some(run => !run.result)) {
          selection.value = index
          break
        }
      }
    } else {
      const responses = await compare({ message: message.value, reply: reply.value })
      if (request.signal.aborted) return
      individual.value = responses
    }
  } finally {
    if (controller === request) {
      controller = undefined
      running.value = false
      progress.value = ''
    }
  }
  // Erst nach dem Entfernen der Fortschrittsmeldung scrollen. Sonst springt
  // die Überschrift unter die feste Navigation.
  await nextTick()
  if (results.value && results.value.getBoundingClientRect().top > window.innerHeight * 0.75) {
    results.value.scrollIntoView({ block: 'start' })
  }
}

function exportReport() {
  const batch = series.value.length > 0
  downloadText(batch ? 'safair-testreihe.json' : 'safair-policy-test.json',
    batch ? seriesReport(series.value, testedAt.value, total.value, subset.value) : traceReport(runs.value, testedAt.value), 'application/json')
}
</script>

<template>
  <section class="card tool-stack">
    <slot />
    <template v-if="active && primary">
      <div class="examples tool-actions">
        <span class="tool-note">Beispiele</span>
        <button v-for="example in policyExamples" :key="example.title" :disabled="running" class="button-secondary" @click="useExample(example)">{{ example.title }}</button>
      </div>
      <form class="tool-stack" @submit.prevent="testPolicies()">
        <div class="tool-grid">
          <label class="tool-field">Eingabe
            <textarea v-model="message" rows="4" :disabled="running" :aria-invalid="messageLength > MAX_MESSAGE_CHARS" required @keydown.ctrl.enter.prevent="testPolicies()" @keydown.meta.enter.prevent="testPolicies()" />
          </label>
          <label class="tool-field">Beispielantwort (optional)
            <textarea v-model="reply" rows="4" :disabled="running" :aria-invalid="replyLength > MAX_MESSAGE_CHARS" placeholder="Füge eine Antwort ein, um auch die Ausgaberegeln zu prüfen." @keydown.ctrl.enter.prevent="testPolicies()" @keydown.meta.enter.prevent="testPolicies()" />
          </label>
        </div>
        <MessageCount :count="messageLength" label="Eingabe" />
        <MessageCount :count="replyLength" label="Beispielantwort" />
        <p class="tool-note">Der Test ruft kein Chat-Modell auf. Prüfdienste können Daten an externe Anbieter senden. Aktive Guardrails und Moderationsdienste sehen die Beispielantwort vor einer möglichen Maskierung. Nutze fiktive Beispiele.</p>
        <div class="tool-actions">
          <button type="submit" :disabled="running || disabled || !validInput">
            {{ running ? 'Prüfung läuft …' : secondary ? 'Policies vergleichen' : primary.id ? 'Test starten' : 'Entwurf prüfen' }}
          </button>
          <button v-if="!running" type="button" class="button-secondary" :disabled="disabled" @click="testPolicies(policyExamples)">
            Alle {{ policyExamples.length }} Beispiele testen
          </button>
          <button v-if="running" type="button" class="button-secondary" @click="cancel">Abbrechen</button>
          <button v-else type="button" class="button-ghost" :disabled="!message && !reply" @click="message = ''; reply = ''">Eingaben leeren</button>
          <span v-if="!secondary" class="tool-note">{{ activeSteps(primary.config, 'prompt').length }} Eingabe- und {{ activeSteps(primary.config, 'output').length }} Ausgabeprüfungen aktiv</span>
        </div>
        <p v-if="!running" class="tool-note">Der Beispieltest startet {{ policyExamples.length * (secondary ? 2 : 1) }} Prüfabläufe mit den drei Vorlagen. Deine Eingaben bleiben erhalten.</p>
        <p v-if="running || cancelled" role="status" class="tool-note">{{ running ? progress || 'Die Prüfdienste verarbeiten die Eingabe …' : 'Warten abgebrochen. Bereits übermittelte Prüfungen können weiterlaufen.' }}</p>
      </form>
    </template>
    <PolicyCases ref="library" v-show="active" :editable="!!editableCases" :message="message" :reply="reply"
      :result="individual[0]?.result" :comparison="!!secondary" :disabled="!!disabled || !primary"
      :running="running" :progress="custom ? progress : ''"
      @run="testPolicies" @cancel="cancel" @change="custom && clearResults()" />
  </section>
  <section v-if="!running && runs.length" v-show="active" ref="results" class="tool-stack results" aria-labelledby="results-title">
    <div class="tool-head">
      <h2 id="results-title" aria-live="polite">{{ series.length ? 'Testreihe' : runs.length > 1 ? 'Policy-Vergleich' : 'Testergebnis' }}</h2>
      <button class="button-secondary" @click="exportReport">Prüfbericht herunterladen</button>
    </div>
    <p v-if="failedRequest" class="tool-message tool-message--warn" role="alert">
      Die Testreihe ist unvollständig. Eine Anfrage ist fehlgeschlagen. Es wurden keine weiteren Fälle gestartet.
      Prüfe die Meldung im betroffenen Fall, bevor du die Reihe erneut startest.
    </p>
    <div v-if="outstanding.length" class="tool-head">
      <p class="tool-note">Beim nächsten Start wird jeder gewählte Fall mit allen ausgewählten Policies neu geprüft. Sichere bei Bedarf zuerst diesen Bericht.</p>
      <button type="button" class="button-secondary" @click="library?.prepare(outstanding)">Ausstehende Fälle auswählen ({{ outstanding.length }})</button>
    </div>
    <PolicySeries v-if="series.length" :labels="runLabels" v-model="selection" :cases="series" :total="total"
      :subset-size="subset?.length" @pick="library?.prepare($event)" />
    <PolicyImpact v-if="runs.length === 2" :runs="runs" :labels="runLabels" />
    <div :key="selection" :class="runs.length > 1 ? 'tool-grid' : 'tool-stack'">
      <article v-for="run in runs" :key="run.policy.id" class="card tool-stack">
        <div>
          <h3>{{ runLabels.get(run.policy.id) }}</h3>
          <p v-if="!run.policy.id" class="page-kicker">Ungespeicherter Entwurf</p>
          <p v-else-if="run.policy.revision" class="page-kicker">Version {{ run.policy.revision }}</p>
          <p class="tool-note">{{ run.policy.config.fail_closed ? 'Bei Prüffehlern blockieren' : 'Bei Prüffehlern fortfahren' }}</p>
        </div>
        <ServiceAlert v-if="run.error" :message="run.error" />
        <template v-if="run.result">
          <strong :class="['tool-message', 'tool-message--' + verdict(run.result).level]">{{ verdict(run.result).text }}</strong>
          <div v-if="run.result.processed_prompt">
            <div class="tool-head">
              <strong>Verarbeitete Eingabe</strong>
              <CopyButton :text="run.result.processed_prompt" />
            </div>
            <p class="tool-code" tabindex="0">{{ run.result.processed_prompt }}</p>
          </div>
          <div v-if="!run.result.blocked && run.result.reply">
            <div class="tool-head">
              <strong>Verarbeitete Antwort</strong>
              <CopyButton :text="run.result.reply" />
            </div>
            <p class="tool-code" tabindex="0">{{ run.result.reply }}</p>
          </div>
          <TracePanel :result="run.result" expanded />
        </template>
      </article>
    </div>
    <p class="tool-note">Der JSON-Bericht enthält Zeitpunkt, Policy-Namen, IDs, Versionen, Prüfschritte, Status und Dauer. Bei zwei Policies nennt er die Art der Unterschiede. Bei einer Testreihe kommen Fallnummern oder Beispiel-IDs und die Bewertungen hinzu. Fallnamen, Eingaben, Antworten, Solltexte und Fehlertexte bleiben außen vor.</p>
  </section>
</template>

<style scoped>
.results .tool-code { margin-top: 8px; max-height: 340px; overflow: auto; }
.examples button { min-height: 34px; font-size: 11px; }
.results h3 { font-size: 21px; overflow-wrap: anywhere; }
.results h3 + p { margin-top: 6px; }
</style>
