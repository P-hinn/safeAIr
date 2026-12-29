<script setup lang="ts">
type Connections = { ollama: boolean; openai: boolean; anthropic: boolean; pending: boolean; unreadable: boolean }
const providers = [
  { id: 'openai', label: 'OpenAI', key: 'OPENAI_API_KEY' },
  { id: 'anthropic', label: 'Anthropic', key: 'ANTHROPIC_API_KEY' }
] as const
const endpoint = '/_desktop/settings'
const modal = useTemplateRef<HTMLDialogElement>('modal')
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const values = ref<Connections>()
const ollama = ref(false)
const keys = reactive({ openai: '', anthropic: '' })
const remove = reactive({ openai: false, anthropic: false })
const busy = ref(false)
const error = ref('')
const saved = ref(false)
const changed = computed(() => values.value && (ollama.value !== values.value.ollama ||
  providers.some(({ id }) => keys[id].trim() || remove[id])))

function clear() {
  for (const { id } of providers) {
    keys[id] = ''
    remove[id] = false
  }
}

async function update(save = false) {
  if (busy.value) return
  const body: Record<string, unknown> = { ollama: ollama.value }
  if (save && values.value?.unreadable) {
    if (!confirm('Bisherige Verbindungen verwerfen und neu einrichten?')) return
    body.reset = true
  }
  for (const { id, key } of providers) {
    if (remove[id]) body[key] = null
    else if (keys[id].trim()) body[key] = keys[id].trim()
  }
  busy.value = true
  saved.value = false
  error.value = ''
  try {
    const response = await fetch(endpoint, save ? {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    } : {})
    if (!response.ok) {
      error.value = response.status === 400 ? 'Prüfe die Schlüssel auf Leerzeichen oder ungültige Zeichen.'
        : 'Bitte prüfe, ob die App auf den geschützten Schlüsselspeicher und den Datenordner zugreifen kann.'
      return
    }
    const state: Connections = await response.json()
    values.value = state
    ollama.value = state.ollama
    clear()
    saved.value = save
  } catch {
    error.value = 'Die Einstellungen sind gerade nicht erreichbar. Bitte öffne sie erneut.'
  } finally {
    busy.value = false
  }
}

function open() {
  values.value = undefined
  modal.value?.showModal()
  void update()
}

function close() {
  if (busy.value || (changed.value && !confirm('Ungespeicherte Einstellungen verwerfen?'))) return
  clear()
  modal.value?.close()
  trigger.value?.focus({ preventScroll: true })
}
</script>

<template>
  <button type="button" ref="trigger" class="user-avatar" aria-label="Lokale Einstellungen"
    aria-haspopup="dialog" title="Lokale Einstellungen" @click="open">
    <svg viewBox="0 0 24 24" width="17" height="17" stroke="currentColor" fill="none" stroke-width="2" aria-hidden="true">
      <path d="M2 7h3m6 0h11M2 17h11m6 0h3"/><circle cx="8" cy="7" r="3"/><circle cx="16" cy="17" r="3"/>
    </svg>
    <span>Einstellungen</span>
  </button>
  <Teleport to="body">
    <dialog ref="modal" aria-labelledby="connections-title" @cancel.prevent="close">
      <form class="tool-stack" @submit.prevent="update(true)">
        <div class="tool-head">
          <h2 id="connections-title">Lokale Einstellungen</h2>
          <button type="button" class="button-secondary" :disabled="busy" @click="close">Schließen</button>
        </div>
        <p class="tool-note">Prozesskarte, Textprüfungen, BPMN-Entwürfe und Sprachnotizen funktionieren offline. Zum Chatten wählst du im Playground die Policy „Lokal“. Die App speichert deine Daten im aktuellen Benutzerkonto.</p>
        <template v-if="values">
          <p v-if="values.unreadable" role="alert" class="tool-message tool-message--warn">
            Gespeicherte Verbindungen konnten nicht gelesen werden. Du kannst sie neu einrichten.
          </p>
          <label class="tool-check"><input v-model="ollama" type="checkbox" :disabled="busy"> Ollama auf diesem Gerät verwenden</label>
          <p class="tool-note">Optional für weitere Chatmodelle und die Moderation mit Llama Guard 3. Erfordert eine laufende Ollama-Installation auf Port 11434.</p>
          <h3>Optionale Cloud-Dienste</h3>
          <p class="tool-note">Mit hinterlegtem Schlüssel ruft safAIr die Modellliste beim Anbieter ab. Bei der Nutzung übermittelt es die jeweilige Anfrage. Im Prozessassistenten kannst du für Entwürfe und Transkription ausdrücklich zu OpenAI wechseln.</p>
          <div v-for="{ id, label } in providers" :key="id" class="key-row">
            <label class="tool-field">{{ label }} API-Schlüssel
              <input v-model="keys[id]" type="password" maxlength="2048" autocomplete="new-password" spellcheck="false"
                :disabled="busy || remove[id]" :placeholder="values[id] ? 'Gespeichert · leer lassen zum Beibehalten' : 'Nicht eingerichtet'">
            </label>
            <label v-if="values[id]" class="tool-check"><input type="checkbox" v-model="remove[id]" :disabled="busy"> Entfernen</label>
          </div>
          <p class="tool-note">Schlüssel werden mit dem Schlüsselspeicher des Betriebssystems geschützt. Änderungen gelten ab dem nächsten App-Start.</p>
          <p v-if="values.pending || saved" role="status" class="tool-message">
            {{ values.pending ? 'Gespeichert. Beende safAIr vollständig und öffne die App erneut, um die Änderungen zu aktivieren.' : 'Einstellungen gespeichert.' }}
          </p>
        </template>
        <p v-if="error" class="tool-message tool-message--error" role="alert">{{ error }}</p>
        <div class="tool-actions">
          <button type="submit" :disabled="busy || (!changed && !values?.unreadable)">{{ busy ? 'Bitte warten …' : 'Verbindungen speichern' }}</button>
        </div>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
dialog { box-sizing: border-box; margin: auto; width: min(94vw, 600px); max-height: 92dvh; overflow: auto; padding: 26px; background: var(--paper); color: var(--ink); border: 1px solid var(--ink); }
dialog::backdrop { background: rgb(20 20 18 / .57); }
.tool-stack { gap: 16px; }
.tool-note { margin: 0; }
.tool-actions { padding-top: 6px; }
h2, h3 { margin: 0; }
.key-row { display: flex; align-items: end; flex-wrap: wrap; gap: 12px; }
.key-row .tool-field { flex: 1 1 250px; min-width: 0; }
.tool-check { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 650; }
.tool-check input { width: 18px; height: 18px; flex: none; accent-color: var(--blue); }
</style>
