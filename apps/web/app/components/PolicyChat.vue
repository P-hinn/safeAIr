<script setup lang="ts">
import { activeSteps, chatHistory, providerUsable, verdict, type Policy, type ChatTurn, providerInventorySchema, type ProviderName, parsePipelineResult } from '~/utils/policy'

const props = defineProps<{ policy: Policy; active: boolean; initialProvider?: ProviderName }>()
const gateway = useGateway()
const { data, status, refresh } = useServiceData('/api/orchestrator/v1/providers', providerInventorySchema)
const provider = ref(props.initialProvider ?? props.policy.config.llm.provider)
const model = ref(provider.value === props.policy.config.llm.provider ? props.policy.config.llm.model : '')
const current = computed(() => data.value?.providers.find(p => p.name === provider.value))
const available = computed(() => providerUsable(current.value) && !!model.value.trim())
const message = ref('')
const error = ref('')
const notice = ref('')
const turns = shallowRef<ChatTurn[]>([])
const history = computed(() => chatHistory(turns.value))
const busy = ref(false)
const composer = ref<HTMLTextAreaElement>()
const feed = ref<HTMLElement>()
let controller: AbortController | undefined

// Bei einem Direkteinstieg über den Katalog erst die Modellliste abwarten.
if (props.initialProvider && !model.value) {
  if (data.value) changeProvider()
  else watch(data, () => { if (!model.value) changeProvider() }, { once: true })
}

function changeProvider() {
  model.value = provider.value === props.policy.config.llm.provider
    ? props.policy.config.llm.model : current.value?.models[0] ?? ''
}
function clearChat() {
  turns.value = []
  error.value = ''
  notice.value = ''
  message.value = ''
  composer.value?.focus()
}
function cancel() {
  controller?.abort()
  notice.value = 'Warten abgebrochen. Eine bereits übermittelte Anfrage kann beim Anbieter weiterlaufen.'
}

watch([provider, model], () => {
  if (turns.value.length) {
    turns.value = []
    notice.value = 'Beim Wechsel des Anbieters oder Modells beginnt ein neuer Verlauf.'
  }
  error.value = ''
})
watch(() => props.active, active => { if (!active && busy.value) cancel() })
onBeforeUnmount(() => controller?.abort())

async function send() {
  if (busy.value || !message.value.trim()) return
  if (!available.value) {
    error.value = status.value === 'pending'
      ? 'Anbieter werden noch geladen. Bitte sende die Nachricht anschließend erneut.'
      : 'Bitte einen verfügbaren Anbieter und ein Modell wählen.'
    return
  }
  const request = controller = new AbortController()
  busy.value = true
  error.value = ''
  notice.value = ''
  const input = message.value
  try {
    const response = await gateway<unknown>('/api/orchestrator/v1/chat', {
      method: 'POST', signal: request.signal, timeout: 180_000,
      body: {
        policy_id: props.policy.id, policy_revision: props.policy.revision,
        message: input, history: history.value,
        provider: provider.value, model: model.value.trim()
      }
    })
    if (request.signal.aborted) return
    const result = parsePipelineResult(response, 'chat')
    turns.value = [...turns.value, { message: input, result }]
    message.value = ''
    await nextTick()
    feed.value?.lastElementChild?.scrollIntoView({ block: 'nearest' })
  } catch (reason) {
    if (!request.signal.aborted) error.value = serviceError(reason)
  } finally {
    busy.value = false
    await nextTick()
    if (props.active) composer.value?.focus({ preventScroll: true })
  }
}
</script>

<template>
  <section class="tool-stack card" aria-label="Chat mit Policy">
    <div class="tool-head">
      <h2>Chat mit {{ policy.name }}</h2>
      <button class="button-secondary" :disabled="busy || (!turns.length && !message)" @click="clearChat">Chat leeren</button>
    </div>
    <div class="tool-fields">
      <label class="tool-field">Anbieter
        <select v-model="provider" :disabled="busy || !data" @change="changeProvider">
          <option v-for="item in data?.providers" :key="item.name" :value="item.name">
            {{ item.title }}{{ !providerUsable(item) ? ' · nicht verfügbar' : '' }}
          </option>
        </select>
      </label>
      <label class="tool-field">Modell
        <input v-model="model" list="chat-models" maxlength="200" placeholder="Modell-ID" :disabled="busy || !providerUsable(current)" />
        <datalist id="chat-models"><option v-for="item in current?.models" :key="item" :value="item" /></datalist>
      </label>
      <button class="button-ghost" :disabled="busy || status === 'pending'" @click="refresh()">Neu laden</button>
    </div>
    <p v-if="status === 'pending'" class="tool-note" role="status">Anbieter werden geprüft …</p>
    <p v-else-if="!current || !providerUsable(current)" class="tool-message tool-message--warn" role="status">
      {{ current?.detail || 'Anbieter konnten nicht geladen werden.' }} Wähle einen verfügbaren Anbieter oder nutze den Policy-Test.
    </p>
    <p v-else-if="current.status === 'manual' || !current.models.includes(model)" class="tool-note">
      {{ current.status === 'manual' ? current.detail : 'Das Modell steht nicht in der aktuellen Liste. Prüfe die Modell-ID oder wähle einen Vorschlag.' }}
    </p>
    <p v-if="!activeSteps(policy.config, 'prompt').length" class="tool-message tool-message--warn">
      Keine Eingabeprüfung aktiv. Die Nachricht wird unverändert an den Anbieter gesendet.
    </p>
    <p class="tool-note">Beim Senden erhalten die Prüfdienste und {{ current?.title || 'das Modell' }} die Nachricht und bis zu 25 freigegebene Nachrichtenpaare aus dem Verlauf (max. 100.000 Zeichen). Ein Wechsel der Policy, des Anbieters oder des Modells leert den Verlauf.</p>
    <div v-if="turns.length" ref="feed" class="chat-feed" role="log" aria-label="Chatverlauf">
      <article v-for="({ message: input, result }, index) in turns" :key="index" class="tool-stack">
        <div class="question"><strong>Du</strong><p>{{ input }}</p></div>
        <div class="tool-head">
          <strong :class="['tool-message', 'tool-message--' + verdict(result).level]">{{ verdict(result).text }}</strong>
          <CopyButton v-if="!result.blocked" :text="result.reply" label="Antwort kopieren" />
        </div>
        <p v-if="!result.blocked" class="reply">{{ result.reply }}</p>
        <details v-if="result.processed_prompt && result.processed_prompt !== input">
          <summary>Bearbeitete Eingabe ansehen</summary><p class="tool-code">{{ result.processed_prompt }}</p>
        </details>
        <TracePanel :result="result" :expanded="result.blocked" />
      </article>
    </div>
    <p v-if="notice" role="status" class="tool-note">{{ notice }}</p>
    <p v-if="error" role="alert" class="tool-message tool-message--error">{{ error }}</p>
    <form class="tool-stack" @submit.prevent="send">
      <label class="tool-field">Nachricht
        <textarea ref="composer" v-model="message" rows="3" maxlength="100000" :disabled="busy" placeholder="Schreibe eine Nachricht …" @keydown.ctrl.enter.prevent="send" @keydown.meta.enter.prevent="send" />
      </label>
      <div class="tool-actions">
        <button type="submit" :disabled="busy || !available || !message.trim()">{{ busy ? 'Antwort wird erstellt …' : 'Senden' }}</button>
        <button v-if="busy" type="button" class="button-secondary" @click="cancel">Abbrechen</button>
        <span v-else class="tool-note">Strg oder ⌘ + Eingabe · {{ history.length / 2 }} Paare im Kontext</span>
      </div>
    </form>
  </section>
</template>

<style scoped>
.chat-feed { display: grid; gap: 28px; max-height: 64vh; overflow-y: auto; padding: 6px; }
.chat-feed article { gap: 12px; }
.question { align-self: flex-end; max-width: 90%; background: var(--surface-soft); padding: 14px; }
.question strong { font-size: 12px; }
.question p, .reply { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; }
.chat-feed .tool-message { padding: 6px 12px; font-size: 13px; }
</style>
