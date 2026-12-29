<script setup lang="ts">
import { codePointLength, MAX_MESSAGE_CHARS } from '~/utils/messageText'
import { activeSteps, chatContext, chatReport, modelNameSchema, providerUsable, type Policy, type ChatTarget, type ChatTurn, providerInventorySchema, type ProviderName } from '~/utils/policy'
import { parsePipelineResult } from '~/utils/pipeline'

const props = defineProps<{ policy: Policy; active: boolean; disabled: boolean }>()
const gateway = useGateway()
const { data, status, refresh } = useServiceData('/api/orchestrator/v1/providers', providerInventorySchema)
const target = defineModel<ChatTarget>('target')
const defaults = computed(() => props.policy.config.llm)
const provider = computed<ProviderName>({
  get: () => target.value?.provider ?? defaults.value.provider,
  set: value => { target.value = { provider: value } }
})
const current = computed(() => data.value?.providers.find(p => p.name === provider.value))
const model = computed({
  get: () => target.value?.model ?? (provider.value === defaults.value.provider ? defaults.value.model : ''),
  set: (value: string) => { target.value = { provider: provider.value, model: value } }
})
const customTarget = computed(() => provider.value !== defaults.value.provider || model.value.trim() !== defaults.value.model)
const validModel = computed(() => modelNameSchema.safeParse(model.value).success)
const available = computed(() => status.value === 'success' && providerUsable(current.value) && validModel.value)
const message = defineModel<string>('draft', { required: true })
const length = computed(() => codePointLength(message.value))
const validMessage = computed(() => length.value <= MAX_MESSAGE_CHARS && !!message.value.trim())
const error = ref('')
const notice = ref('')
const turns = shallowRef<ChatTurn[]>([])
const includeHistory = defineModel<boolean>('includeHistory', { required: true })
const context = computed(() => chatContext(includeHistory.value ? turns.value : []))
const blockedByHistory = computed(() => turns.value.at(-1)?.result.blocked_step?.endsWith('_history'))
const busy = defineModel<boolean>('running', { default: false })
const composer = ref<HTMLTextAreaElement>()
let controller: AbortController | undefined

// Vorschlag beim Einstieg aus dem Katalog oder beim Anbieterwechsel einmal
// übernehmen. Spätere Änderungen der Modellliste setzen die Auswahl nicht zurück.
watch([current, target, status], ([item, selection, state]) => {
  if (state !== 'success' || !item || !selection || selection.model !== undefined) return
  model.value = item.name === defaults.value.provider ? defaults.value.model : item.models[0] ?? ''
}, { immediate: true })

function toggleContext(number: number) {
  if (busy.value) return
  const next = turns.value.slice()
  const turn = next[number - 1]
  if (!turn) return
  next[number - 1] = { ...turn, omitted: !turn.omitted }
  turns.value = next
}

function clearChat() {
  turns.value = []
  error.value = ''
  notice.value = ''
  message.value = ''
  composer.value?.focus()
}
function exportChat() {
  const report = chatReport(props.policy, provider.value, turns.value, new Date().toISOString())
  downloadText('safair-chatbericht.json', report, 'application/json')
}
function cancel() {
  controller?.abort()
  notice.value = 'Warten abgebrochen. Eine bereits übermittelte Anfrage kann beim Anbieter weiterlaufen.'
}

watch([provider, () => model.value.trim()], () => {
  if (turns.value.length) {
    turns.value = []
    notice.value = 'Beim Wechsel des Anbieters oder Modells beginnt ein neuer Verlauf.'
  }
  error.value = ''
})
watch(() => props.active, active => { if (!active && busy.value) cancel() })
onBeforeUnmount(() => {
  controller?.abort()
  busy.value = false
})

async function send() {
  if (!props.active || props.disabled || busy.value || status.value !== 'success' || !validMessage.value) return
  if (!available.value) {
    error.value = 'Bitte einen verfügbaren Anbieter und ein Modell wählen.'
    return
  }
  const request = controller = new AbortController()
  busy.value = true
  error.value = ''
  notice.value = ''
  const input = message.value
  const isolated = !includeHistory.value
  const { messages: history, numbers: historyTurns } = context.value
  const config = props.policy.config
  try {
    const response = await gateway<unknown>('/api/orchestrator/v1/chat', {
      method: 'POST', signal: request.signal, timeout: 180_000,
      body: {
        policy_id: props.policy.id, policy_revision: props.policy.revision,
        message: input, history,
        provider: provider.value, model: model.value.trim()
      }
    })
    if (request.signal.aborted) return
    const result = parsePipelineResult(response, { mode: 'chat', config, message: input, historyLength: history.length })
    turns.value = [...turns.value, { message: input, result, isolated, historyTurns }]
    // Bei einer Sperre im Verlauf wurde die aktuelle Frage noch nicht geprüft.
    if (!blockedByHistory.value) message.value = ''
  } catch (reason) {
    if (!request.signal.aborted) error.value = serviceError(reason)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="tool-stack card chat" aria-label="Chat mit Policy">
    <div class="tool-head">
      <h2>Chat · Policy „{{ policy.name }}“</h2>
      <div class="tool-actions">
        <button v-if="turns.length" class="button-secondary" :disabled="busy" aria-describedby="chat-report-info" @click="exportChat">
          Chatbericht herunterladen
        </button>
        <button class="button-secondary" :disabled="busy || (!turns.length && !message)" @click="clearChat">Chat leeren</button>
      </div>
    </div>
    <div class="tool-fields">
      <label class="tool-field">Anbieter
        <select v-model="provider" :disabled="busy || status !== 'success'">
          <option v-if="!current" :value="provider" disabled>{{ provider }} · nicht verfügbar</option>
          <option v-for="item in data?.providers" :key="item.name" :value="item.name">
            {{ item.title }}{{ !providerUsable(item) ? ' · nicht verfügbar' : '' }}
          </option>
        </select>
      </label>
      <ModelInput v-model="model" list="chat-models" :models="current?.models"
        :disabled="busy || status !== 'success' || !providerUsable(current) || (provider === 'local' && current?.models.includes(model))" />
      <button class="button-ghost" :disabled="busy || status === 'pending'" @click="refresh()">Anbieter neu laden</button>
    </div>
    <div v-if="customTarget" class="tool-message tool-message--warn">
      <span>Abweichende Auswahl. Die Policy gibt {{ defaults.provider }} / {{ defaults.model }} vor.</span>
      <button type="button" class="button-secondary" :disabled="busy || status !== 'success'" @click="target = undefined">
        Policy-Vorgabe übernehmen
      </button>
    </div>
    <p v-if="status === 'pending'" class="tool-note" role="status">Anbieter werden geprüft …</p>
    <p v-else-if="status === 'error'" class="tool-message tool-message--error" role="alert">
      Die Anbieterliste konnte nicht geladen werden. Lade die Anbieter vor dem Senden erneut.
    </p>
    <p v-else-if="!current || !providerUsable(current)" class="tool-message tool-message--warn" role="status">
      {{ current?.detail || 'Anbieter konnten nicht geladen werden.' }} Wähle einen verfügbaren Anbieter oder nutze den Policy-Test.
    </p>
    <p v-else-if="model && !validModel" class="tool-message tool-message--error" role="alert">Gib eine einzeilige Modell-ID mit 1 bis 200 Zeichen an.</p>
    <p v-else-if="current.status === 'manual' || !current.models.includes(model.trim())" class="tool-note">
      {{ current.status === 'manual' ? current.detail : 'Das Modell steht nicht in der aktuellen Liste. Prüfe die Modell-ID oder wähle einen Vorschlag.' }}
    </p>
    <p v-else-if="provider === 'local'" class="tool-note">
      Das kleine Modell läuft auf deinem Gerät. Nutze es für kurze Fragen und prüfe seine Antworten. Beim ersten Senden wird es in den Arbeitsspeicher geladen.
    </p>
    <p v-if="!activeSteps(policy.config, 'prompt').length" class="tool-message tool-message--warn">
      Keine Eingabeprüfung aktiv. Die Nachricht wird unverändert an den Anbieter gesendet.
    </p>
    <p class="tool-note">Beim Senden verarbeiten die aktiven Prüfdienste und {{ provider === 'local' ? 'das lokale Modell' : current?.title || 'das Modell' }} die Nachricht. Aktive Guardrails und Moderationsdienste sehen die Antwort vor einer möglichen Maskierung. Ein Wechsel der Policy, des Anbieters oder des Modells leert den Verlauf.</p>
    <ChatLog v-if="turns.length" :turns="turns" />
    <p v-if="turns.length" id="chat-report-info" class="tool-note">
      Der Chatbericht enthält die Prüfungen aller Beiträge ohne Nachrichtentexte, Modell-ID und Fehlerdetails.
    </p>
    <p v-if="notice" role="status" class="tool-note">{{ notice }}</p>
    <ServiceAlert v-if="error" :message="error" />
    <form class="tool-stack" @submit.prevent="send">
      <p v-if="blockedByHistory && includeHistory" class="tool-message tool-message--warn" role="status">
        Die Prüfung des Verlaufs hat deine Frage gestoppt. Lasse einzelne Beiträge unter „Kontext auswählen“
        aus oder deaktiviere „Chatverlauf mitsenden“. Sende deine Frage anschließend erneut.
      </p>
      <div>
        <label class="history-choice">
          <input v-model="includeHistory" type="checkbox" :disabled="busy" aria-describedby="history-hint" /> Chatverlauf mitsenden
        </label>
        <p id="history-hint" class="tool-note">
          {{ includeHistory
            ? 'Bis zu 25 freigegebene Nachrichtenpaare werden erneut geprüft und mitgesendet (max. 100.000 Zeichen).'
            : 'Diese Nachricht wird ohne Verlauf geprüft. Sie und die Antwort bleiben auch später vom Kontext ausgeschlossen.' }}
        </p>
        <ChatContextSelection v-if="includeHistory" :key="turns.length" :context="context" :busy="busy" @toggle="toggleContext" />
      </div>
      <label class="tool-field">Nachricht
        <textarea ref="composer" v-model="message" rows="3" :aria-invalid="length > MAX_MESSAGE_CHARS" :readonly="busy" :aria-busy="busy" placeholder="Schreibe eine Nachricht …" @keydown.ctrl.enter.prevent="send" @keydown.meta.enter.prevent="send" />
      </label>
      <MessageCount :count="length" label="Nachricht" />
      <div class="tool-actions">
        <button type="submit" :disabled="disabled || busy || !available || !validMessage">{{ busy ? 'Antwort wird erstellt …' : 'Senden' }}</button>
        <button v-if="busy" type="button" class="button-secondary" @click="cancel">Abbrechen</button>
        <span v-else class="tool-note">Strg oder ⌘ + Eingabe · {{ context.numbers.length }} {{ context.numbers.length === 1 ? 'Paar' : 'Paare' }} im Kontext</span>
      </div>
    </form>
  </section>
</template>

<style scoped>
/* ChatLog positioniert neue Antworten. Der Browser soll Änderungen der
   Nachrichtenzahl oder der Bedienelemente nicht zusätzlich ausgleichen. */
.chat { overflow-anchor: none; }
.history-choice { display: flex; align-items: center; gap: 8px; width: fit-content; min-height: 36px; cursor: pointer; font-size: 14px; font-weight: 650; }
.history-choice input { width: 18px; height: 18px; margin: 0; }
</style>
