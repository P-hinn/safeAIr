<script setup lang="ts">
import { caseGoals, MAX_POLICY_CASES, readCases, requiresMask, serializeCases, validateCases, type CaseGoal, type PolicyTestCase } from '~/utils/policyCases'
import { userExamples, type PolicyExample } from '~/utils/policyExamples'
import sampleSuite from '~/data/policySuite.json'
import { downloadText } from '~/utils/files'
import { codePointLength } from '~/utils/messageText'
import type { PipelineResult } from '~/utils/pipeline'

const props = defineProps<{
  editable: boolean; message: string; reply: string; result?: PipelineResult
  disabled: boolean; running: boolean; comparison: boolean; progress: string
}>()
const emit = defineEmits<{ run: [cases: PolicyExample[], available: number]; change: []; cancel: [] }>()
const goalLabels: Record<CaseGoal, string> = {
  allow: 'Freigeben', mask_input: 'Eingabe maskieren', mask_reply: 'Antwort maskieren',
  block_input: 'Eingabe blockieren', block_reply: 'Antwort blockieren'
}
const cases = shallowRef<PolicyTestCase[]>([])
// undefined steht für die ganze Reihe. Eine explizit leere Auswahl darf
// niemals dazu führen, dass alle Fälle gesendet werden.
const chosen = ref<number[]>()
const planned = computed(() => userExamples(cases.value, chosen.value))
const pageSize = 5
const page = ref(1)
const numbered = computed(() => cases.value.map((item, index) => ({ item, index })))
const { pages, visible, goTo } = useListPage(numbered, page, 'caseListHeading', pageSize)
const unsaved = ref(false)
const source = useTemplateRef<HTMLInputElement>('source')
const heading = useTemplateRef<HTMLElement>('heading')
const selection = useTemplateRef<HTMLInputElement>('selection')
const title = useTemplateRef<HTMLInputElement>('title')
const reading = ref(false)
const error = ref('')
const notice = ref('')
const open = ref<number>()
type CaseDraft = Omit<PolicyTestCase, 'expected'> & { masks: Partial<Record<CaseGoal, string>> }
const draft = ref<CaseDraft>()
let position = 0
let disposed = false
const pending = computed(() => unsaved.value || !!draft.value)
const busy = computed(() => reading.value || props.running)
const suggestion = computed(() => {
  const item = draft.value
  const result = props.result
  if (!item || !result || result.blocked || !requiresMask(item.expect)
    || item.message !== props.message || item.reply !== props.reply) return
  const input = item.expect === 'mask_input'
  const step = input ? 'pii_prompt' : 'pii_output'
  if (result.trace.some(entry => entry.step === step && entry.status === 'modified')) {
    return input ? result.processed_prompt : result.reply
  }
})

function warnOnClose(event: BeforeUnloadEvent) {
  event.preventDefault()
}
watch(pending, value => {
  if (value) window.addEventListener('beforeunload', warnOnClose)
  else window.removeEventListener('beforeunload', warnOnClose)
})
onBeforeRouteLeave(() => !pending.value || confirm('Eigene Testfälle sind noch nicht als Datei gesichert. Seite trotzdem verlassen?'))
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('beforeunload', warnOnClose)
})

function replace(next: PolicyTestCase[], changed: boolean) {
  cases.value = next
  unsaved.value = changed && next.length > 0
  open.value = undefined
  error.value = notice.value = ''
  emit('change')
}

async function load() {
  const file = source.value?.files?.[0]
  if (source.value) source.value.value = ''
  if (!file || busy.value || draft.value) return
  reading.value = true
  error.value = notice.value = ''
  try {
    const next = await readCases(file)
    if (disposed || props.running) return
    if (cases.value.length && !confirm('Die bisherige Testreihe durch diese Datei ersetzen? Nicht gesicherte Fälle gehen verloren.')) return
    replace(next, false)
    if (chosen.value) chosen.value = []
    page.value = 1
    notice.value = 'Testreihe eingelesen. Prüfe die Fälle und die ausgewählten Policies vor dem Start.'
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Die Datei konnte nicht gelesen werden.'
  } finally {
    reading.value = false
  }
}

function download(template = false) {
  try {
    if (template) {
      downloadText('safair-beispielreihe.json', JSON.stringify(sampleSuite, null, 2), 'application/json')
      return
    }
    downloadText('safair-testfaelle.json', serializeCases(cases.value), 'application/json')
    unsaved.value = false
    error.value = ''
    notice.value = 'Testdatei erstellt. Sie enthält alle Eingaben, Antworten und Solltexte. Bewahre sie vertraulich auf.'
  } catch {
    error.value = 'Die Datei konnte nicht erstellt werden.'
  }
}

async function edit(index = cases.value.length) {
  error.value = notice.value = ''
  position = index
  const { expected, ...item }: PolicyTestCase = cases.value[index] ?? {
    title: '', message: props.message, reply: props.reply, expect: 'allow'
  }
  // Ein Wechsel der Prüfrichtung darf keinen Solltext der anderen Seite übernehmen.
  draft.value = { ...item, masks: expected ? { [item.expect]: expected } : {} }
  await nextTick()
  title.value?.focus()
}

function closeEditor() {
  draft.value = undefined
  error.value = ''
  heading.value?.focus()
}

function save() {
  if (!draft.value) return
  const { masks, ...item } = draft.value
  const next = [...cases.value]
  next[position] = requiresMask(item.expect) ? { ...item, expected: masks[item.expect] } : item
  try {
    replace(validateCases(next), true)
    page.value = Math.floor(position / pageSize) + 1
    closeEditor()
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Prüfe die Angaben zum Testfall.'
  }
}

function remove(index: number) {
  if (!confirm('Diesen Fall aus der lokalen Testreihe entfernen?')) return
  chosen.value = chosen.value?.filter(n => n !== index + 1).map(n => n > index + 1 ? n - 1 : n)
  replace(cases.value.filter((_, position) => position !== index), true)
  heading.value?.focus()
}

async function prepare(positions: number[]) {
  const library = heading.value?.closest('details')
  if (!library || busy.value) return
  library.open = true
  if (draft.value) {
    error.value = 'Beende zuerst die Bearbeitung des Testfalls.'
    title.value?.focus()
    return
  }
  chosen.value = positions
  page.value = Math.floor(((positions[0] ?? 1) - 1) / pageSize) + 1
  error.value = notice.value = ''
  await nextTick()
  selection.value?.focus({ preventScroll: true })
  selection.value?.scrollIntoView({ block: 'start' })
}
defineExpose({ prepare })

function run() {
  if (busy.value || props.disabled || !planned.value.length || draft.value) return
  error.value = notice.value = ''
  emit('run', planned.value, cases.value.length)
}
</script>

<template>
  <details class="case-library">
    <summary ref="heading">Eigene Testreihe<span v-if="cases.length"> · {{ cases.length }} von {{ MAX_POLICY_CASES }} Fällen</span></summary>
    <div class="tool-stack">
      <p class="tool-note">
        <template v-if="editable">Übernimm die Eingabe oben als Ausgangspunkt oder öffne eine JSON-Testreihe. Die Fälle bleiben nur auf dieser Seite. </template>
        <template v-else>Öffne eine im Playground erstellte JSON-Testreihe, um den Entwurf vor dem Speichern zu prüfen. </template>
        Bis zu {{ MAX_POLICY_CASES }} Fälle und 4 MiB. Beim Einlesen wird nichts gesendet.
      </p>
      <input ref="source" type="file" accept=".json,application/json" hidden @change="load" />
      <div v-if="!draft" class="tool-actions">
        <button v-if="editable" type="button" class="button-secondary" :disabled="busy || cases.length >= MAX_POLICY_CASES" @click="edit()">Fall aus Eingabe anlegen</button>
        <button type="button" class="button-secondary" :disabled="busy" @click="source?.click()">{{ reading ? 'Wird gelesen …' : 'Testreihe öffnen' }}</button>
        <button v-if="editable && cases.length" type="button" class="button-secondary" :disabled="busy" @click="download()">Testfälle herunterladen</button>
        <button type="button" class="button-ghost" :disabled="busy" @click="download(true)">Vorlage herunterladen</button>
      </div>
      <form v-else class="tool-stack case-editor" @submit.prevent="save">
        <h2>{{ position < cases.length ? 'Testfall bearbeiten' : 'Neuer Testfall' }}</h2>
        <label class="tool-field">Name des Testfalls
          <input ref="title" v-model="draft.title" placeholder="z. B. Kontaktadresse im Auftrag" required />
        </label>
        <div class="tool-grid">
          <label class="tool-field">Eingabe im Testfall<textarea v-model="draft.message" rows="3" required /></label>
          <label class="tool-field">Beispielantwort im Testfall<textarea v-model="draft.reply" rows="3" /></label>
        </div>
        <MessageCount :count="codePointLength(draft.message)" label="Eingabe" />
        <MessageCount :count="codePointLength(draft.reply)" label="Beispielantwort" />
        <label class="tool-field">Erwartung
          <select v-model="draft.expect">
            <option v-for="(label, goal) in goalLabels" :key="goal" :value="goal">{{ label }}</option>
          </select>
        </label>
        <template v-if="requiresMask(draft.expect)">
          <label class="tool-field">Erwarteter maskierter Text<textarea v-model="draft.masks[draft.expect]" rows="3" required /></label>
          <p class="tool-note">Der Vergleich erfolgt lokal. Die Maskierung muss einschließlich aller Leerzeichen übereinstimmen. Für die gesamte Testdatei gelten höchstens 4 MiB.</p>
          <button v-if="suggestion" type="button" class="button-secondary" @click="draft.masks[draft.expect] = suggestion">Maskierung aus erstem Ergebnis übernehmen</button>
        </template>
        <p v-else-if="draft.expect === 'allow'" class="tool-note">Für jeden mitgegebenen Text muss eine Prüfung laufen. Änderungen und Warnungen gelten als Abweichung.</p>
        <div class="tool-actions">
          <button type="submit">Fall übernehmen</button>
          <button type="button" class="button-ghost" @click="closeEditor">Bearbeitung abbrechen</button>
        </div>
      </form>
      <p v-if="error" class="tool-message tool-message--error" role="alert">{{ error }}</p>
      <p v-else-if="notice" class="tool-note" role="status">{{ notice }}</p>
      <template v-if="cases.length && !draft">
        <div v-if="cases.length > 1 || chosen" class="tool-head">
          <label class="choose">
            <input ref="selection" type="checkbox" :checked="!!chosen" :disabled="busy" @change="chosen = chosen ? undefined : []" />
            Fälle einzeln auswählen
          </label>
          <p v-if="chosen" class="tool-note" role="status">
            {{ planned.length }} von {{ cases.length }} ausgewählt
            <template v-if="planned.length"> · Nr. {{ planned.map(item => item.position).join(', ') }}</template>
          </p>
        </div>
        <p v-if="pages > 1" ref="caseListHeading" class="tool-note" tabindex="-1">
          Fälle {{ (page - 1) * pageSize + 1 }}–{{ Math.min(page * pageSize, cases.length) }} von {{ cases.length }}
        </p>
        <ol aria-label="Eigene Testfälle">
          <li v-for="{ item, index } in visible" :key="index">
            <div class="tool-head">
              <label v-if="chosen" class="choose">
                <input v-model="chosen" type="checkbox" :value="index + 1" :disabled="busy" />
                <strong>{{ index + 1 }}. {{ item.title }}</strong>
              </label>
              <strong v-else>{{ index + 1 }}. {{ item.title }}</strong>
              <div class="tool-actions">
                <button type="button" class="button-ghost" :aria-expanded="open === index" :aria-label="'Inhalt von Fall ' + (index + 1)" @click="open = open === index ? undefined : index">Inhalt</button>
                <template v-if="editable">
                  <button type="button" class="button-ghost" :disabled="busy" :aria-label="'Fall ' + (index + 1) + ' bearbeiten'" @click="edit(index)">Bearbeiten</button>
                  <button type="button" class="button-ghost" :disabled="busy" :aria-label="'Fall ' + (index + 1) + ' entfernen'" @click="remove(index)">Entfernen</button>
                </template>
              </div>
            </div>
            <p class="tool-note">{{ caseGoals[item.expect] }}</p>
            <div v-if="open === index" class="case-content" tabindex="0">
              <p>Eingabe · {{ item.message }}</p>
              <p v-if="item.reply">Antwort · {{ item.reply }}</p>
              <p v-if="item.expected">Solltext · {{ item.expected }}</p>
            </div>
          </li>
        </ol>
        <ListPager :page="page" :pages="pages" label="Seiten der eigenen Testfälle" @go="goTo" />
        <p v-if="unsaved" class="tool-note">Lade die Testfälle vor dem Verlassen herunter. Die Datei enthält alle Texte.</p>
        <p v-if="chosen && editable" class="tool-note">Die Auswahl gilt für den nächsten Lauf. Die Testdatei enthält weiterhin alle Fälle.</p>
        <p v-if="planned.length" class="tool-note">Beim Start werden Eingaben und Beispielantworten in {{ planned.length * (comparison ? 2 : 1) }} {{ planned.length === 1 && !comparison ? 'Prüfablauf' : 'Prüfabläufen' }} verarbeitet. Prüfdienste können externe Anbieter nutzen. Verwende fiktive Daten.</p>
        <p v-else class="tool-note">Wähle mindestens einen Fall aus.</p>
        <div class="tool-actions">
          <button type="button" :disabled="busy || disabled || !planned.length" @click="run">{{ chosen ? 'Auswahl starten' : 'Eigene Testreihe starten' }}</button>
          <button v-if="progress" type="button" class="button-secondary" @click="emit('cancel')">Testreihe abbrechen</button>
          <span v-if="progress" role="status" class="tool-note">{{ progress }}</span>
        </div>
      </template>
    </div>
  </details>
</template>

<style scoped>
.case-library { min-width: 0; border-top: 1px solid var(--border); padding-top: 14px; overflow-wrap: anywhere; }
.case-library > summary { cursor: pointer; font-size: 15px; font-weight: 700; }
.case-library > .tool-stack { margin-top: 14px; }
.choose { display: flex; align-items: center; gap: 8px; min-height: 36px; font-size: 14px; cursor: pointer; }
.choose input { flex: 0 0 auto; }
.case-editor { background: var(--surface-muted); padding: 14px; }
.case-editor textarea { min-height: 84px; }
ol { margin: 0; padding: 0; list-style: none; }
li { padding: 10px 0; border-bottom: 1px solid var(--border); font-size: 14px; }
li .tool-actions { gap: 4px; }
li button { padding: 6px 9px; min-height: 36px; font-size: 12px; }
.case-content { display: grid; gap: 10px; white-space: pre-wrap; line-height: 1.6; margin-top: 10px; max-height: 320px; overflow: auto; }
</style>
