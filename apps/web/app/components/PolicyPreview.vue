<script setup lang="ts">
import { activeSteps, traceReport, verdict, parsePipelineResult, type Policy, type PreviewRun } from '~/utils/policy'

const props = withDefaults(defineProps<{
  primary?: Policy
  secondary?: Policy
  active?: boolean
  disabled?: boolean
}>(), { active: true })
const running = defineModel<boolean>('running', { default: false })
const gateway = useGateway()
const examples = [
  { title: 'E-Mail maskieren', message: 'Schicke die Bestätigung bitte an lena.beispiel@example.org.', reply: '' },
  { title: 'Antwort prüfen', message: 'Wie erreiche ich den Kundenservice?', reply: 'Unser Team erreichst du unter service@example.org.' },
  { title: 'Neutrale Anfrage', message: 'Fasse unsere Öffnungszeiten für den Aushang zusammen.', reply: 'Wir sind montags bis freitags von 9 bis 17 Uhr für dich da.' }
]
const message = ref(examples[0]!.message)
const reply = ref('')
const runs = shallowRef<PreviewRun[]>([])
const testedAt = ref('')
const cancelled = ref(false)
const results = ref<HTMLElement>()
let controller: AbortController | undefined

function useExample(example: typeof examples[number]) {
  message.value = example.message
  reply.value = example.reply
}

function clearResults() {
  runs.value = []
  cancelled.value = false
}

watch([() => props.primary, () => props.secondary, message, reply], () => {
  controller?.abort()
  clearResults()
}, { deep: true })
onBeforeUnmount(() => {
  controller?.abort()
  running.value = false
})

function cancel() {
  controller?.abort()
  cancelled.value = true
}

async function testPolicies() {
  const { primary, secondary } = props
  if (!props.active || props.disabled || running.value || !message.value.trim() || !primary) return
  const request = controller = new AbortController()
  running.value = true
  clearResults()
  const selected = secondary ? [primary, secondary] : [primary]
  testedAt.value = new Date().toISOString()
  const input = { message: message.value, sample_reply: reply.value.trim() ? reply.value : null }
  try {
    const responses = await Promise.all(selected.map(async (policy): Promise<PreviewRun> => {
      try {
        const response = await gateway<unknown>('/api/orchestrator/v1/policies/preview', {
          method: 'POST', signal: request.signal, timeout: 180_000,
          body: policy.id
            ? { ...input, policy_id: policy.id, policy_revision: policy.revision }
            : { ...input, config: policy.config }
        })
        return { policy, result: parsePipelineResult(response, 'preview') }
      } catch (reason) {
        return { policy, error: serviceError(reason) }
      }
    }))
    if (request.signal.aborted) return
    runs.value = responses
  } finally {
    running.value = false
  }
  // Erst nach dem Entfernen der Fortschrittsmeldung scrollen. Sonst springt
  // die Überschrift unter die feste Navigation.
  await nextTick()
  if (results.value && results.value.getBoundingClientRect().top > window.innerHeight * 0.75) {
    results.value.scrollIntoView({ block: 'start' })
  }
}

function exportReport() {
  downloadText('safair-policy-test.json', traceReport(runs.value, testedAt.value), 'application/json')
}
</script>

<template>
  <section class="card tool-stack">
    <slot />
    <template v-if="active && primary">
      <div class="examples tool-actions">
        <span class="tool-note">Beispiele</span>
        <button v-for="example in examples" :key="example.title" :disabled="running" class="button-secondary" @click="useExample(example)">{{ example.title }}</button>
      </div>
      <form class="tool-stack" @submit.prevent="testPolicies">
        <div class="tool-grid">
          <label class="tool-field">Eingabe
            <textarea v-model="message" rows="4" :disabled="running" maxlength="100000" required @keydown.ctrl.enter.prevent="testPolicies" @keydown.meta.enter.prevent="testPolicies" />
          </label>
          <label class="tool-field">Beispielantwort (optional)
            <textarea v-model="reply" rows="4" :disabled="running" maxlength="100000" placeholder="Füge eine Antwort ein, um auch die Ausgaberegeln zu prüfen." @keydown.ctrl.enter.prevent="testPolicies" @keydown.meta.enter.prevent="testPolicies" />
          </label>
        </div>
        <p class="tool-note">Der Test ruft kein Chat-Modell auf. Die gewählten Prüfdienste können Daten an externe Anbieter senden. Nutze am besten fiktive Beispiele.</p>
        <div class="tool-actions">
          <button type="submit" :disabled="running || disabled || !message.trim()">
            {{ running ? 'Prüfung läuft …' : secondary ? 'Policies vergleichen' : primary.id ? 'Test starten' : 'Entwurf prüfen' }}
          </button>
          <button v-if="running" type="button" class="button-secondary" @click="cancel">Abbrechen</button>
          <button v-else type="button" class="button-ghost" :disabled="!message && !reply" @click="message = ''; reply = ''">Eingaben leeren</button>
          <span v-if="!secondary" class="tool-note">{{ activeSteps(primary.config, 'prompt').length }} Eingabe- und {{ activeSteps(primary.config, 'output').length }} Ausgabeprüfungen aktiv</span>
        </div>
        <p v-if="running || cancelled" role="status" class="tool-note">{{ running ? 'Die Prüfdienste verarbeiten die Eingabe …' : 'Warten abgebrochen. Bereits übermittelte Prüfungen können weiterlaufen.' }}</p>
      </form>
    </template>
  </section>
  <section v-if="active && runs.length" ref="results" class="tool-stack results" aria-labelledby="results-title">
    <div class="tool-head">
      <h2 id="results-title" aria-live="polite">{{ runs.length > 1 ? 'Policy-Vergleich' : 'Testergebnis' }}</h2>
      <button class="button-secondary" @click="exportReport">Prüfbericht herunterladen</button>
    </div>
    <div :class="runs.length > 1 ? 'tool-grid' : 'tool-stack'">
      <article v-for="run in runs" :key="run.policy.id" class="card tool-stack">
        <div>
          <h3>{{ run.policy.name }}</h3>
          <p v-if="!run.policy.id" class="page-kicker">Ungespeicherter Entwurf</p>
          <p v-else-if="run.policy.revision" class="page-kicker">Version {{ run.policy.revision }}</p>
          <p class="tool-note">{{ run.policy.config.fail_closed ? 'Bei Prüffehlern blockieren' : 'Bei Prüffehlern fortfahren' }}</p>
        </div>
        <p v-if="run.error" class="tool-message tool-message--error" role="alert">{{ run.error }}</p>
        <template v-if="run.result">
          <strong :class="['tool-message', 'tool-message--' + verdict(run.result).level]">{{ verdict(run.result).text }}</strong>
          <div v-if="run.result.processed_prompt">
            <div class="tool-head">
              <strong>Verarbeitete Eingabe</strong>
              <CopyButton :text="run.result.processed_prompt" />
            </div>
            <p class="tool-code">{{ run.result.processed_prompt }}</p>
          </div>
          <div v-if="!run.result.blocked && run.result.reply">
            <div class="tool-head">
              <strong>Verarbeitete Antwort</strong>
              <CopyButton :text="run.result.reply" />
            </div>
            <p class="tool-code">{{ run.result.reply }}</p>
          </div>
          <TracePanel :result="run.result" expanded />
        </template>
      </article>
    </div>
    <p class="tool-note">Der JSON-Bericht enthält Zeitpunkt, Policy-Namen, IDs, Versionen, Prüfschritte, Status und Dauer. Eingaben, Antworten und Fehlertexte bleiben außen vor.</p>
  </section>
</template>

<style scoped>
.results { scroll-margin-top: 85px; }
.results .tool-code { margin-top: 8px; }
.examples button { min-height: 34px; font-size: 11px; }
.results h3 { font-size: 21px; overflow-wrap: anywhere; }
.results h3 + p { margin-top: 6px; }
</style>
