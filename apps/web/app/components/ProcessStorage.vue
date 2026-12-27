<script setup lang="ts">
import { parseBackup, serializeBackup, type ProcessSnapshot } from '~/utils/processBackup'

const props = defineProps<{ flushChanges: () => Promise<void> }>()
const emit = defineEmits<{ reset: [] }>()
const { snapshot, restoreSnapshot, demoPreset, storageProblem, storageLoaded, unreadableMap } = useProcessMap()
const fileInput = ref<HTMLInputElement>()
const busy = ref(false)
const notice = ref('')
const error = ref('')
const warnings = {
  unavailable: 'Speichern im Browser fehlgeschlagen. Prüfe den freien Speicher und lade eine Sicherung herunter, bevor du diese Seite verlässt.',
  conflict: 'Die Karte wurde in einem anderen Tab geändert. Automatisches Speichern pausiert. Sichere deine Änderungen und lade die Seite neu.',
  invalid: 'Die gespeicherte Karte konnte nicht gelesen werden. Zurzeit siehst du Beispieldaten. Lade die ursprünglichen Daten vor der Wiederherstellung zur Reparatur herunter.'
}

async function download() {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await props.flushChanges()
    downloadText(`safair-prozesskarte-${new Date().toISOString().slice(0, 10)}.json`, serializeBackup(snapshot()), 'application/json')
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
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    const next = parseBackup(await file.text())
    await props.flushChanges()
    const counts = `${next.processes.length} Prozesse, ${next.dataFlows.length} Datenflüsse und ${next.bpmnDocuments.length} BPMN-Dokumente`
    if (confirm(`${counts} aus „${file.name}“ wiederherstellen? Die aktuelle Karte wird vollständig ersetzt. Sichere sie bei Bedarf zuerst.`)) {
      apply(next)
      notice.value = 'Sicherung wiederhergestellt.'
    }
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Sicherung konnte nicht gelesen werden.'
  } finally {
    busy.value = false
  }
}

function apply(next: ProcessSnapshot) {
  restoreSnapshot(next)
  emit('reset')
}

async function startEmpty() {
  if (!confirm('Alle Prozesse und Datenflüsse dieser Karte durch eine leere Karte ersetzen? Sichere sie bei Bedarf zuerst.')) return
  busy.value = true
  try {
    await props.flushChanges()
    apply({ processes: [], dataFlows: [], bpmnDocuments: [], demoPreset: 'custom' })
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
        <span>{{ !storageLoaded ? 'Wird geladen …' : storageProblem ? 'Nicht gespeichert' : 'Nur in diesem Browser gespeichert' }}</span>
      </span>
      <div class="tool-actions">
        <button v-if="unreadableMap !== null" class="button-secondary" :disabled="busy" @click="downloadText('safair-originaldaten.json', unreadableMap, 'application/json')">Originaldaten herunterladen</button>
        <button class="button-secondary" :disabled="busy || !storageLoaded" @click="download">Sicherung herunterladen</button>
        <button class="button-ghost" :disabled="busy || !storageLoaded || storageProblem === 'conflict'" @click="fileInput?.click()">Wiederherstellen</button>
        <button class="button-ghost" :disabled="busy || !storageLoaded || !!storageProblem" @click="startEmpty">Leere Karte</button>
        <input ref="fileInput" type="file" accept=".json,application/json" hidden @change="restore" />
      </div>
    </div>
    <p v-if="storageProblem" class="tool-message tool-message--warn" role="alert">{{ warnings[storageProblem] }}</p>
    <p v-if="error" class="tool-message tool-message--error" role="alert">{{ error }}</p>
    <p v-else-if="notice" class="tool-message" role="status">{{ notice }}</p>
  </section>
</template>

<style scoped>
.storage { margin: -10px 0 16px; }
.storage p { margin: 8px 0 0; }
.storage-bar, .storage-bar > span { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
.storage-bar { justify-content: space-between; }
.storage-bar > span { color: var(--muted); font-size: 12px; }
.storage-bar strong { color: var(--ink); }
.storage-bar button { min-height: 34px; font-size: 10px; padding: 0 10px; }
@media (max-width: 640px) { .tool-actions { gap: 6px; } .storage-bar > span { gap: 4px 8px; } }
</style>
