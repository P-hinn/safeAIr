<script setup lang="ts">
import { localMask, localMarker, type TextSelection } from '~/utils/localMask'
import { selectTextRange } from '~/utils/messageText'

const props = defineProps<{ masked: string }>()
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const field = useTemplateRef<HTMLTextAreaElement>('field')
const draft = ref<string>()
const saved = ref('')
const start = ref(0)
const end = ref(0)
const previous = shallowRef<TextSelection>()
const notice = ref('')
const current = computed(() => ({ text: draft.value ?? '', start: start.value, end: end.value }))
const mask = computed(() => localMask(current.value))
const pending = computed(() => draft.value !== undefined && draft.value !== saved.value)
const exportable = computed(() => !!draft.value?.trim() && draft.value.isWellFormed())

async function open() {
  draft.value = saved.value = props.masked
  await nextTick()
  dialog.value?.showModal()
  field.value?.focus()
}

function updateSelection() {
  if (!field.value) return
  start.value = field.value.selectionStart
  end.value = field.value.selectionEnd
}

function edited() {
  previous.value = undefined
  notice.value = ''
  updateSelection()
}

async function apply(selection: TextSelection) {
  draft.value = selection.text
  await nextTick()
  if (field.value) selectTextRange(field.value, selection.start, selection.end, 'nearest')
  updateSelection()
}

function replace(all: boolean) {
  updateSelection()
  const plan = mask.value
  if (!plan) return
  previous.value = current.value
  notice.value = all ? plan.count + ' Stellen maskiert.' : 'Eine Stelle maskiert.'
  void apply(plan.replace(all))
}

function undo() {
  if (!previous.value) return
  void apply(previous.value)
  previous.value = undefined
  notice.value = 'Letzte Maskierung zurückgenommen.'
}

function exported() {
  saved.value = draft.value ?? ''
}

function download() {
  if (!exportable.value || !draft.value) return
  downloadText('safair-bearbeitet.txt', draft.value)
  exported()
}

function canClose() {
  return !pending.value || confirm('Die bearbeitete Fassung wurde noch nicht kopiert oder heruntergeladen. Änderungen verwerfen?')
}

function close() {
  if (!canClose()) return
  dialog.value?.close()
  trigger.value?.focus({ preventScroll: true })
  draft.value = undefined
  previous.value = undefined
  start.value = end.value = 0
  saved.value = notice.value = ''
}

function warn(event: BeforeUnloadEvent) {
  event.preventDefault()
}
watch(pending, active => {
  if (active) window.addEventListener('beforeunload', warn)
  else window.removeEventListener('beforeunload', warn)
})
onBeforeRouteLeave(canClose)
onBeforeRouteUpdate((to, from) => to.query.engine === from.query.engine || canClose())
onBeforeUnmount(() => window.removeEventListener('beforeunload', warn))
</script>

<template>
  <button ref="trigger" type="button" class="button-secondary" aria-haspopup="dialog" @click="open">Lokal nachbearbeiten</button>
  <dialog ref="dialog" aria-labelledby="mask-title" aria-describedby="mask-note" @cancel.prevent="close">
    <div v-if="draft !== undefined" class="tool-stack">
      <div class="editor-head">
        <h2 id="mask-title">Maskierung nachbearbeiten</h2>
        <button type="button" class="button-secondary close" aria-label="Schließen" title="Schließen" @click="close"><span aria-hidden="true">×</span></button>
      </div>
      <p id="mask-note" class="tool-note">
        Bearbeite die Kopie direkt oder markiere weitere Stellen für {{ localMarker }}.
        Die Änderungen bleiben in diesem Fenster. Das Prüfergebnis bleibt unverändert.
      </p>
      <label class="tool-field">Lokale Fassung
        <textarea ref="field" v-model="draft" rows="8" autocomplete="off" autocapitalize="off" spellcheck="false"
          @input="edited" @select="updateSelection" @selectionchange="updateSelection" @keyup="updateSelection" @pointerup="updateSelection" />
      </label>
      <div class="tool-actions">
        <button type="button" class="button-secondary" :disabled="!mask" @click="replace(false)">Auswahl maskieren</button>
        <button type="button" class="button-secondary" :disabled="!mask || mask.count < 2" @click="replace(true)">
          Alle Vorkommen maskieren<span v-if="mask && mask.count > 1"> ({{ mask.count }})</span>
        </button>
        <button type="button" class="button-ghost" :disabled="!previous" @click="undo">Letzte Maskierung zurücknehmen</button>
      </div>
      <p class="tool-note" role="status">{{ notice || '„Alle Vorkommen“ erfasst auch Wortteile mit derselben Groß- und Kleinschreibung.' }}</p>
      <div class="tool-actions">
        <CopyButton :text="exportable ? draft : ''" label="Fassung kopieren" @copied="exported" />
        <button type="button" :disabled="!exportable" @click="download">Fassung herunterladen</button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
dialog { box-sizing: border-box; margin: auto; width: min(840px, 94vw); max-height: 92dvh; overflow: auto; padding: clamp(16px, 3vw, 32px); background: var(--paper); color: var(--ink); border: 1px solid var(--ink); overflow-wrap: anywhere; }
dialog::backdrop { background: rgb(20 20 18 / .57); }
.editor-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.editor-head .close { flex: 0 0 40px; height: 40px; padding: 0; font-size: 24px; }
dialog textarea { font-size: 16px; max-height: 42dvh; }
@media (max-width: 640px) {
  dialog .tool-stack { gap: 12px; }
  dialog textarea { height: clamp(150px, 26dvh, 220px); }
}
</style>
