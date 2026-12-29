<script setup lang="ts">
import type { BpmnConflict, BpmnSource, BpmnField } from '~/utils/bpmnDifferences'
import type { MergeConflict, MergedMap, MergeSide } from '~/utils/processMerge'
import { compareSnapshots, parseBackup, reconcileBackup, serializeBackup, type ProcessSnapshot } from '~/utils/processBackup'
import { processStorageControls, rawSnapshot, type MapComparison } from '~/utils/processStorage'
import { readUtf8 } from '~/utils/files'

const props = defineProps<{ flushChanges: () => Promise<void>; designerError: boolean; editingLabel: boolean }>()
const emit = defineEmits<{ reset: [] }>()
const { snapshot, restoreSnapshot, demoPreset, storageProblem, storageLoaded, savePending, unreadableMap } = useProcessMap()
const desktop = useRuntimeConfig().public.desktop
const place = desktop ? 'Fenster' : 'Tab'
const saveHint = computed(() => {
  if (!storageLoaded.value) return 'Wird geladen …'
  if (storageProblem.value) return 'Nicht gespeichert'
  if (props.designerError) return 'BPMN-Änderung nicht gespeichert'
  if (props.editingLabel) return 'Beschriftung mit Enter übernehmen'
  if (desktop) return savePending.value ? 'Speichert lokal …' : 'Auf diesem Gerät gespeichert'
  return savePending.value ? 'Speichert im Browser …' : 'Nur in diesem Browser gespeichert'
})
const storage = inject(processStorageControls)!
const fileInput = ref<HTMLInputElement>()
const review = useTemplateRef<HTMLDialogElement>('review')
const preview = shallowRef<{
  filename?: string
  originalFields?: string[]
  raw?: string
  combine?: MapComparison['combine']
  next: ProcessSnapshot
  conflicts: BpmnConflict[]
}>()
const combined = shallowRef<MergedMap>()
const overlaps = shallowRef<MergeConflict[]>([])
const versions = shallowReactive(new Map<string, MergeSide>())
const choosing = computed(() => overlaps.value.length > 0 && !combined.value)
const combineMessage = ref('')
const resolution = ref<BpmnSource>()
const choices = shallowReactive(new Map<BpmnField, BpmnSource>())
function chooseField(field: BpmnField, source?: BpmnSource) {
  if (source) choices.set(field, source)
  else choices.delete(field)
}

function resetCombination() {
  combined.value = undefined
  combineMessage.value = ''
  overlaps.value = []
  versions.clear()
}

function closeReview() {
  // Das asynchrone close kann noch von der vorigen Vorschau stammen.
  if (review.value?.open) return
  preview.value = undefined
  resetCombination()
  resolution.value = undefined
  choices.clear()
}

function chooseVersion(key: string, version?: MergeSide) {
  if (version) versions.set(key, version)
  else versions.delete(key)
  combined.value = undefined
  combineMessage.value = notice.value = error.value = ''
}

function toggleCombination() {
  if (combined.value || overlaps.value.length) {
    resetCombination()
    notice.value = error.value = ''
  } else checkCombination()
}

function checkCombination() {
  const source = preview.value
  if (!source?.combine || source.conflicts.length) return
  combined.value = undefined
  combineMessage.value = notice.value = error.value = ''
  try {
    const result = source.combine(versions)
    if ('conflicts' in result) overlaps.value = result.conflicts
    else if (result.kept || overlaps.value.length) combined.value = result
    else combineMessage.value = `Im anderen Stand fehlen keine Änderungen aus diesem ${place}. Du kannst ihn direkt übernehmen.`
  } catch (reason) {
    combineMessage.value = reason instanceof Error ? reason.message : 'Die Stände passen nicht zusammen.'
  }
}
const candidate = computed(() => {
  const source = preview.value
  if (!source || choosing.value || (source.conflicts.length && !resolution.value)) return
  try {
    const next = resolution.value ? reconcileBackup(source.next, source.conflicts, resolution.value, choices)
      : combined.value?.next ?? source.next
    return { next, groups: storageProblem.value === 'invalid' ? [] : compareSnapshots(rawSnapshot(snapshot()), next) }
  } catch {
    return { error: 'Der gewählte Stand lässt sich nicht verlustfrei übernehmen. Prüfe die Datei oder wähle den anderen Stand.' }
  }
})
const changes = { added: 'Neu', changed: 'Geändert', removed: 'Entfallen' }
const busy = ref(false)
const notice = ref('')
const error = ref('')
const warnings = {
  unavailable: 'Lokales Speichern fehlgeschlagen. Prüfe den freien Speicher und lade eine Sicherung herunter, bevor du diese Seite verlässt.',
  conflict: `Die Karte wurde in einem anderen ${place} geändert. Automatisches Speichern pausiert. Sichere deine Änderungen und vergleiche die beiden Stände.`,
  invalid: 'Die gespeicherte Karte konnte nicht gelesen werden. Zurzeit siehst du Beispieldaten. Sichere die Originaldaten und prüfe sie vor dem Ersetzen.'
}

async function download() {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await props.flushChanges()
    downloadText(`safair-prozesskarte-${localFileDate()}.json`, serializeBackup(rawSnapshot(snapshot())), 'application/json')
    notice.value = 'Sicherung erstellt. Die Datei enthält alle lokalen Prozesse und Datenflüsse. Bitte vertraulich aufbewahren.'
  } catch {
    error.value = 'Die Sicherung konnte nicht erstellt werden. Bitte prüfe die Änderungen im Designer.'
  } finally {
    busy.value = false
  }
}

async function restore(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || busy.value || storageProblem.value === 'conflict') return
  await compare(file)
}

async function compare(file?: File | 'original') {
  if (busy.value || review.value?.open) return
  closeReview()
  busy.value = true
  notice.value = error.value = ''
  try {
    const conflicts: BpmnConflict[] = []
    const record = (change: BpmnConflict) => conflicts.push(change)
    let originalFields: string[] | undefined
    const recordFields = (fields: string[]) => { originalFields = fields }
    const source = file ? {
      filename: file === 'original' ? 'Lokal gespeicherte Originaldaten' : file.name,
      next: file === 'original'
        ? storage.readOriginal(record, recordFields)
        : parseBackup(await readUtf8(file), record, recordFields)
    } : storage.readLatest(record)
    await props.flushChanges()
    preview.value = { ...source, originalFields, conflicts }
    await nextTick()
    review.value?.showModal()
    if (review.value) review.value.scrollTop = 0
  } catch (reason) {
    preview.value = undefined
    error.value = reason instanceof Error ? reason.message : 'Sicherung konnte nicht gelesen werden.'
  } finally {
    busy.value = false
  }
}

function downloadRecovery() {
  if (!candidate.value?.next) return
  try {
    downloadText('safair-wiederherstellung.json', serializeBackup(candidate.value.next), 'application/json')
    error.value = ''
    notice.value = 'Geprüfte Kopie erstellt. Die gespeicherten Daten bleiben unverändert. Bewahre die Datei vertraulich auf.'
  } catch {
    error.value = 'Die geprüfte Kopie konnte nicht heruntergeladen werden.'
  }
}

async function retry() {
  busy.value = true
  notice.value = error.value = ''
  try {
    await props.flushChanges()
    await storage.retry()
    if (!storageProblem.value) notice.value = desktop ? 'Die Karte ist wieder lokal gespeichert.' : 'Die Karte ist wieder im Browser gespeichert.'
    else if (storageProblem.value === 'unavailable') error.value = 'Speichern ist weiterhin nicht möglich.'
  } catch {
    error.value = 'Die letzte Änderung konnte nicht gespeichert werden. Prüfe den Designer.'
  } finally {
    busy.value = false
  }
}

async function apply(next: ProcessSnapshot, raw?: string, repaired = false) {
  if (raw !== undefined) await storage.adoptLatest({ raw, next }, repaired)
  else restoreSnapshot(next)
  emit('reset')
  await nextTick()
  await storage.finishRestore()
}

async function confirmRestore() {
  if (!preview.value || !candidate.value?.next || busy.value || (storageProblem.value === 'conflict' && preview.value.raw === undefined)) return
  busy.value = true
  error.value = ''
  try {
    const { raw } = preview.value
    const merging = !!combined.value?.kept
    await apply(candidate.value.next, raw, !!resolution.value || merging)
    notice.value = storageProblem.value
      ? 'Die Sicherung ist geöffnet. Prüfe den Speicherstatus, bevor du diese Seite verlässt.'
      : merging ? 'Beide Stände zusammengeführt und gespeichert.'
        : raw === undefined ? 'Sicherung wiederhergestellt.' : `Stand aus dem anderen ${place} übernommen.`
    review.value?.close()
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Sicherung konnte nicht übernommen werden.'
  } finally {
    busy.value = false
  }
}

async function startEmpty() {
  if (!confirm('Alle Prozesse und Datenflüsse dieser Karte durch eine leere Karte ersetzen? Sichere sie bei Bedarf zuerst.')) return
  busy.value = true
  try {
    await props.flushChanges()
    await apply({ processes: [], dataFlows: [], bpmnDocuments: [], demoPreset: 'custom' })
    notice.value = 'Leere Karte angelegt. Füge einen Prozess hinzu oder importiere BPMN.'
    error.value = ''
  } catch {
    error.value = 'Die Karte konnte nicht zurückgesetzt werden. Prüfe den Speicherstatus und die Änderungen im Designer.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="storage" aria-label="Speicher und Sicherung">
    <div class="storage-bar">
      <span>
        <strong>{{ demoPreset === 'custom' ? 'Eigene Karte' : 'Beispieldaten' }}</strong>
        <span>{{ saveHint }}</span>
      </span>
      <div class="tool-actions">
        <button v-if="unreadableMap !== null" class="button-secondary" :disabled="busy" @click="downloadText('safair-originaldaten.json', unreadableMap, 'application/json')">Originaldaten herunterladen</button>
        <button v-if="storageProblem === 'invalid'" :disabled="busy" @click="compare('original')">Originaldaten prüfen</button>
        <button class="button-secondary" :disabled="busy || !storageLoaded" @click="download">Sicherung herunterladen</button>
        <button v-if="storageProblem === 'conflict'" :disabled="busy" @click="compare()">Stände vergleichen</button>
        <button v-if="storageProblem === 'unavailable'" :disabled="busy" @click="retry">Speichern erneut versuchen</button>
        <button class="button-ghost" :disabled="busy || !storageLoaded || storageProblem === 'conflict'" @click="fileInput?.click()">Wiederherstellen</button>
        <button class="button-ghost" :disabled="busy || !storageLoaded || !!storageProblem" @click="startEmpty">Leere Karte</button>
        <input ref="fileInput" type="file" accept=".json,application/json" hidden @change="restore" />
      </div>
    </div>
    <dialog ref="review" aria-labelledby="review-title" aria-describedby="review-description" :aria-busy="busy"
      @cancel="busy && $event.preventDefault()" @close="closeReview">
      <div v-if="preview" class="tool-stack">
        <h2 id="review-title" tabindex="-1" autofocus>{{ preview.raw === undefined ? 'Sicherung prüfen' : 'Stände vergleichen' }}</h2>
        <p v-if="combined?.kept" id="review-description">
          Die Vorschau zeigt die Änderungen gegenüber diesem {{ place }}. Erst beim Speichern wird die zusammengeführte Karte überall übernommen.
        </p>
        <p v-else-if="choosing" id="review-description">
          Prüfe deine Auswahl vor dem Speichern. Bis dahin bleiben beide Stände unverändert.
        </p>
        <p v-else-if="preview.raw !== undefined" id="review-description">
          Die Zahlen zeigen, was sich beim Wechsel zum gespeicherten Stand aus dem anderen {{ place }} ändert.
          Deine Änderungen in diesem {{ place }} werden dabei ersetzt. Sichere sie bei Bedarf vorher.
        </p>
        <p v-else id="review-description">„{{ preview.filename }}“ würde die aktuelle Karte vollständig ersetzen. Bis zur Bestätigung bleibt alles unverändert.</p>
        <div v-if="preview.raw !== undefined && !preview.conflicts.length" class="recovery">
          <strong>Änderungen aus beiden Tabs behalten</strong>
          <p v-if="combined" role="status">
            {{ combined.kept }} {{ combined.kept === 1 ? `Änderung aus diesem ${place} bleibt` : `Änderungen aus diesem ${place} bleiben` }} erhalten.
            {{ combined.incoming }} {{ combined.incoming === 1 ? 'Änderung kommt' : 'Änderungen kommen' }} aus dem anderen {{ place }} hinzu.
          </p>
          <p v-else-if="!choosing">Änderungen an verschiedenen Prozessen, Datenflüssen oder BPMN-Dokumenten kannst du vor dem Speichern zusammenführen.</p>
          <button class="button-secondary" :disabled="busy" @click="toggleCombination">
            {{ combined || choosing ? 'Nur den anderen Stand anzeigen' : 'Zusammenführen prüfen' }}
          </button>
        </div>
        <TabMergeChoices v-if="overlaps.length" :conflicts="overlaps" :choices="versions" :busy="busy" :checked="!!combined"
          @choose="chooseVersion" @check="checkCombination" />
        <p v-if="overlaps.length && combined" class="tool-message" role="status">
          {{ combined.kept ? `Auswahl geprüft. Die Übersicht zeigt die Änderungen gegenüber diesem ${place}.`
            : 'Deine Auswahl entspricht dem anderen Stand. Beim Übernehmen werden deine lokalen Änderungen verworfen.' }}
        </p>
        <p v-if="combineMessage" class="tool-message tool-message--warn" role="status">{{ combineMessage }}</p>
        <div v-if="preview.originalFields" class="recovery">
          <strong>Lokale Originaldaten</strong>
          <p>Du kannst eine geprüfte JSON-Sicherung herunterladen und danach abbrechen. Erst „Karte ersetzen“ ändert die gespeicherte Karte.</p>
          <template v-if="preview.originalFields.length">
            <p>Die Kopie ersetzt ungültige Zeichen durch Umbrüche, Leerzeichen oder „�“. Betroffene Textfelder · {{ preview.originalFields.length }}</p>
            <ul>
              <li v-for="field in preview.originalFields.slice(0, 5)" :key="field"><code>{{ field }}</code></li>
            </ul>
            <p v-if="preview.originalFields.length > 5">Weitere betroffene Felder · {{ preview.originalFields.length - 5 }}</p>
          </template>
        </div>
        <fieldset v-if="preview.conflicts.length" class="differences">
          <legend>Widersprüchliche Angaben in Prozesskarte und BPMN-Dokument</legend>
          <p>Wähle eine Standardquelle. Unter „Werte vergleichen“ kannst du einzelne Felder anders übernehmen.</p>
          <label><input type="radio" v-model="resolution" name="resolution" value="map" /> Angaben der Prozesskarte verwenden</label>
          <label><input type="radio" v-model="resolution" name="resolution" value="bpmn" /> Angaben aus dem BPMN-Dokument verwenden</label>
          <BpmnComparison :processes="preview.next.processes" :conflicts="preview.conflicts" :choices="choices" :source="resolution"
            @choose="chooseField" @clear="choices.clear()" />
          <p v-if="preview.raw !== undefined">Die Korrektur wird nach deiner Bestätigung auch für die anderen Tabs gespeichert.</p>
        </fieldset>
        <p v-if="candidate?.error" class="tool-message tool-message--error" role="alert">{{ candidate.error }}</p>
        <template v-if="candidate?.groups?.length">
          <div class="summary">
            <section v-for="group in candidate.groups" :key="group.title">
              <h3>{{ group.title }} · {{ group.total }}</h3>
              <dl>
                <div v-for="(title, kind) in changes" :key="kind" :class="{ removed: kind === 'removed' && group.removed.length }">
                  <dt>{{ title }}</dt><dd>{{ group[kind].length }}</dd>
                </div>
              </dl>
              <details v-if="group.added.length || group.changed.length || group.removed.length">
                <summary>Beispiele anzeigen</summary>
                <template v-for="(title, kind) in changes" :key="kind">
                  <p v-if="group[kind].length"><strong>{{ title }}</strong> · {{ group[kind].slice(0, 5).join(', ') }}{{ group[kind].length > 5 ? ' …' : '' }}</p>
                </template>
              </details>
            </section>
          </div>
          <p class="tool-note">Der Vergleich verwendet die IDs der Einträge. Gespeicherte Policies auf dem Server bleiben unverändert.</p>
        </template>
        <template v-else-if="candidate?.next">
          <p class="tool-message tool-message--warn">Die lokale Karte ist unlesbar. Ein Vergleich ist nicht möglich.</p>
          <p>{{ preview.next.processes.length }} Prozesse, {{ preview.next.dataFlows.length }} Datenflüsse und {{ preview.next.bpmnDocuments.length }} BPMN-Dokumente in der Sicherung.</p>
        </template>
        <p v-if="storageProblem === 'conflict' && preview.raw === undefined" class="tool-message tool-message--warn" role="alert">{{ warnings.conflict }}</p>
        <p v-if="error" class="tool-message tool-message--error" role="alert">{{ error }}</p>
        <p v-else-if="notice" class="tool-message" role="status">{{ notice }}</p>
        <p v-if="busy" class="tool-note" role="status">Bitte warten …</p>
        <div class="tool-actions">
          <button class="button-secondary" :disabled="busy" @click="review?.close()">Abbrechen</button>
          <button v-if="unreadableMap !== null" class="button-secondary" :disabled="busy" @click="downloadText('safair-originaldaten.json', unreadableMap, 'application/json')">Originaldaten herunterladen</button>
          <button v-else class="button-secondary" :disabled="busy" @click="download">Aktuelle Karte sichern</button>
          <button v-if="combined || preview.originalFields || preview.conflicts.length" class="button-secondary" :disabled="busy || !candidate?.next" @click="downloadRecovery">Geprüfte Kopie herunterladen</button>
          <button v-if="preview.raw !== undefined && !choosing" :disabled="busy || !candidate?.next" @click="confirmRestore">
            {{ combined?.kept ? 'Zusammengeführte Karte speichern' : 'Anderen Stand übernehmen' }}
          </button>
          <button v-else-if="preview.raw === undefined" :disabled="busy || !candidate?.next || storageProblem === 'conflict'" @click="confirmRestore">Karte ersetzen</button>
        </div>
      </div>
    </dialog>
    <p v-if="storageProblem" class="tool-message tool-message--warn" role="alert">{{ warnings[storageProblem] }}</p>
    <template v-if="!preview">
      <p v-if="error" class="tool-message tool-message--error" role="alert">{{ error }}</p>
      <p v-else-if="notice" class="tool-message" role="status">{{ notice }}</p>
    </template>
  </section>
</template>

<style scoped>
dialog { box-sizing: border-box; width: min(840px, 94vw); max-height: 90dvh; margin: auto; padding: clamp(16px, 3vw, 32px); background: var(--paper); color: var(--ink); border: 1px solid var(--ink); overflow-wrap: anywhere; }
dialog::backdrop { background: rgb(20 20 18 / .57); }
dialog p { font-size: 14px; line-height: 1.55; }
.recovery { padding: 14px; background: var(--surface-muted); font-size: 14px; line-height: 1.55; }
.recovery p { margin: 6px 0; }
.recovery ul { margin: 8px 0 0; padding-left: 18px; font-size: 12px; }
.differences { min-width: 0; border: 1px solid var(--warn); padding: 14px; }
.differences legend { font-weight: 700; font-size: 14px; padding: 0 6px; max-width: 100%; }
.differences label { display: flex; align-items: center; gap: 8px; min-height: 40px; font-size: 14px; cursor: pointer; }
.differences input { width: 18px; height: 18px; flex: none; }
.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); gap: 12px; }
.summary section { padding: 14px; border: 1px solid var(--border); background: var(--surface-raised); }
.summary h3 { margin: 0 0 12px; font-size: 16px; }
.summary dl, .summary dd { margin: 0; }
.summary dl > div { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; border-top: 1px solid var(--border); font-size: 14px; }
.summary dd { font-variant-numeric: tabular-nums; font-weight: 700; }
.removed { color: var(--err); font-weight: 700; }
.summary details { margin-top: 10px; font-size: 13px; }
.summary summary { cursor: pointer; font-weight: 650; }

.storage { margin: -10px 0 16px; }
.storage p { margin: 8px 0 0; }
.storage-bar, .storage-bar > span { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
.storage-bar { justify-content: space-between; }
.storage-bar > span { color: var(--muted); font-size: 12px; }
.storage-bar strong { color: var(--ink); }
.storage-bar button { min-height: 34px; font-size: 10px; padding: 0 10px; }
@media (max-width: 640px) { .tool-actions { gap: 6px; } .storage-bar > span { gap: 4px 8px; } }
</style>
