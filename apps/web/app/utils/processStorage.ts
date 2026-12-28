import { computed, nextTick, ref, toRaw, type InjectionKey, type Ref } from 'vue'
import { migrateLegacyMap } from './processMigration'
import { combineSnapshots, type MergeChoices } from './processMerge'
import type { BpmnConflict } from './bpmnDifferences'
import { parseBackup, parseStoredMap, type BpmnCache, type ProcessSnapshot } from './processBackup'

const storageKey = 'safair-process-map-v5'
const previousStorageKey = 'safair-process-map-v4'
const olderV3StorageKey = 'safair-process-map-v3'
const olderStorageKey = 'safair-process-map-v2'
const legacyStorageKey = 'safair-process-map-v1'

export type StorageProblem = 'unavailable' | 'conflict' | 'invalid' | null
type StoredMap = { raw: string; next: ProcessSnapshot }
export type MapComparison = StoredMap & { combine: (choices?: MergeChoices) => ReturnType<typeof combineSnapshots> }
export const processStorageControls: InjectionKey<ReturnType<typeof bindProcessStorage>> = Symbol('process-storage')

interface MapState {
  snapshot: () => ProcessSnapshot
  replaceSnapshot: (next: ProcessSnapshot) => void
  storageProblem: Ref<StorageProblem>
  storageLoaded: Ref<boolean>
  savePending: Ref<boolean>
  unreadableMap: Ref<string | null>
}

// Im normalen Betrieb Vergleich und Schreiben zwischen allen Tabs koordinieren.
// Bei HTTP ohne Web Locks oder gesperrter API bleibt der Versionsvergleich aktiv.
function withStorageLock(action: () => void) {
  let entered = false
  try {
    if (navigator.locks?.request) {
      return navigator.locks.request(storageKey, () => {
        entered = true
        // Firefox meldet innerhalb des Lock-Callbacks geworfene Fehler auch
        // bei behandeltem Promise global. Erst nach Freigabe weiterreichen.
        try { action() } catch (error) { return { error } }
      }).then(failure => {
        if (failure) throw failure.error
      }, error => {
        if (entered) throw error
        action()
      })
    }
  } catch (error) {
    if (entered) throw error
  }
  action()
}

// Nur zum Lesen und Serialisieren. Bei großen Karten soll der Vergleich
// nicht jedes einzelne Feld als reaktive Abhängigkeit erfassen.
export function rawSnapshot({ processes, dataFlows, bpmnDocuments, demoPreset }: ProcessSnapshot): ProcessSnapshot {
  return {
    processes: toRaw(processes), dataFlows: toRaw(dataFlows), bpmnDocuments: toRaw(bpmnDocuments), demoPreset
  }
}

// Einmal im Layout binden. Einzelne Texteingaben beobachten, ohne für jedes
// Zeichen alle übrigen Prozesse und Datenflüsse zu durchlaufen.
export function bindProcessStorage(state: MapState) {
  const { snapshot, replaceSnapshot, storageProblem, storageLoaded, savePending, unreadableMap } = state
  // Ausgangsstand für den Vergleich im aktuellen Tab. Keine zweite
  // Sicherung im Browserspeicher anlegen.
  let opened: string | null = null
  let lastStored: string | null = null
  const untouched = ref(false)
  const canRefresh = computed(() => storageProblem.value === 'conflict' && untouched.value && !savePending.value)
  let queued: { done?: Promise<void> } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopWatching: (() => void) | undefined
  const observers = new Map<object, () => void>()

  function records() {
    const { processes, dataFlows, bpmnDocuments } = snapshot()
    return [...processes, ...dataFlows, ...bpmnDocuments]
  }

  function observe(items: object[]) {
    const current = new Set(items)
    for (const [item, stop] of observers) {
      if (current.has(item)) continue
      stop()
      observers.delete(item)
    }
    for (const item of current) {
      if (!observers.has(item)) observers.set(item, watch(item, schedule))
    }
  }

  function startWatching() {
    observe(records())
    stopWatching = watch([records, () => snapshot().demoPreset], ([items]) => {
      observe(items)
      protectChanges()
      queueSave()
    })
  }

  function protectChanges() {
    untouched.value = false
    window.addEventListener('beforeunload', warnOnLeave)
  }

  function rememberOpened() {
    opened = lastStored
    untouched.value = opened !== null
  }

  function warnOnLeave(event: BeforeUnloadEvent) {
    flush()
    if (!storageProblem.value) return
    // Hat ein anderer Tab bereits alle hier gespeicherten Änderungen
    // übernommen, darf dieser Tab ohne eine weitere Rückfrage schließen.
    if (storageProblem.value === 'conflict' && lastStored !== opened) {
      try {
        const result = readLatest().combine()
        if ('next' in result && !result.kept) return
      } catch {
        // Unlesbare oder überlappende Stände weiter schützen.
      }
    }
    event.preventDefault()
  }

  // Bei fortlaufender Eingabe spätestens nach 150 ms das Speichern anfordern.
  function schedule() {
    protectChanges()
    savePending.value = true
    if (!queued) timer ??= setTimeout(queueSave, 150)
  }

  function queueSave() {
    if (queued) return queued.done
    const request: { done?: Promise<void> } = {}
    queued = request
    savePending.value = true
    request.done = withStorageLock(() => {
      if (request === queued) persist()
    })
    return request.done
  }

  async function finishRestore() {
    if (savePending.value) await queueSave()
    if (!storageProblem.value) rememberOpened()
  }

  function flush() {
    // Beim Schließen kann der Browser keine asynchronen Aufträge garantieren.
    if (timer !== undefined || queued) persist()
  }

  function cancelPending() {
    queued = undefined
    clearTimeout(timer)
    timer = undefined
    savePending.value = false
  }

  function persist() {
    cancelPending()
    if (storageProblem.value === 'invalid' || storageProblem.value === 'conflict') return
    try {
      const content = JSON.stringify(rawSnapshot(snapshot()))
      if (localStorage.getItem(storageKey) !== lastStored) {
        storageProblem.value = 'conflict'
        return
      }
      if (content !== lastStored) localStorage.setItem(storageKey, content)
      lastStored = content
      // Bei einem fehlgeschlagenen Wiederherstellungsversuch muss die
      // ursprüngliche Datei weiterhin zum Download bereitstehen.
      unreadableMap.value = null
      storageProblem.value = null
      window.removeEventListener('beforeunload', warnOnLeave)
    } catch {
      storageProblem.value = 'unavailable'
    }
  }

  function handleStorageChange(event: StorageEvent) {
    if (event.key !== storageKey && event.key !== null) return
    try {
      if (event.storageArea && event.storageArea !== localStorage) return
      if (localStorage.getItem(storageKey) !== lastStored) {
        storageProblem.value = 'conflict'
        // Etwa bei gleichzeitigem pagehide können beide Tabs zuvor einen
        // erfolgreichen Schreibvorgang gesehen haben. Den Entwurf schützen.
        if (lastStored !== opened) protectChanges()
      }
    } catch {
      storageProblem.value = 'unavailable'
    }
  }

  function readOriginal(onConflict: (conflict: BpmnConflict) => void, onOriginal: (fields: string[]) => void) {
    const raw = unreadableMap.value
    if (raw === null) throw new Error('Es liegen keine unlesbaren Originaldaten vor.')
    // Nur ein tatsächlich unter v1 bis v4 gefundener Eintrag ist ein Altstand.
    // Eine hochgeladene Datei darf keine Versionsprüfung umgehen.
    return lastStored === null
      ? migrateLegacyMap(raw, onConflict, onOriginal)
      : parseBackup(raw, onConflict, onOriginal)
  }

  function readLatest(onConflict?: (conflict: BpmnConflict) => void): MapComparison {
    const raw = localStorage.getItem(storageKey)
    if (raw === null) throw new Error('Die gespeicherte Karte wurde entfernt. Sichere zuerst deine aktuelle Karte.')
    // XML nur für diesen Vergleich vorhalten. Verweise und Feldwerte in
    // jedem der drei Stände unabhängig voneinander prüfen.
    const bpmnCache: BpmnCache = new Map()
    try {
      const next = parseStoredMap(raw, { onConflict, bpmnCache })
      let compared: string | undefined
      return {
        raw, next,
        combine(choices) {
          checkLatest(raw)
          if (opened === null) throw new Error('Für diesen Vergleich fehlt der gemeinsame Ausgangsstand.')
          const current = rawSnapshot(snapshot())
          if (choices?.size && compared !== JSON.stringify(current)) {
            throw new Error('Die Karte in diesem Tab wurde erneut geändert. Schließe die Vorschau und vergleiche die Stände erneut.')
          }
          const result = combineSnapshots(parseStoredMap(opened, { bpmnCache }), current, next, { bpmnCache, choices })
          if ('conflicts' in result) compared = JSON.stringify(current)
          return result
        }
      }
    } catch {
      throw new Error('Der andere Stand ist nicht lesbar. Deine aktuelle Karte bleibt erhalten.')
    }
  }

  function checkLatest(raw: string) {
    if (storageProblem.value !== 'conflict' || localStorage.getItem(storageKey) !== raw) {
      throw new Error('Die Karte hat sich erneut geändert. Schließe die Vorschau und vergleiche die Stände erneut.')
    }
  }

  function adoptLatest({ raw, next }: StoredMap, save = false) {
    const apply = () => {
      const content = save ? JSON.stringify(rawSnapshot(next)) : raw
      checkLatest(raw)
      // Eine unveränderte Übernahme darf keinen Konflikt im ersten Tab auslösen.
      // Bei einer bearbeiteten Kopie zuerst Platz und Schreibzugriff prüfen.
      if (content !== raw) {
        try {
          localStorage.setItem(storageKey, content)
        } catch {
          throw new Error('Speichern fehlgeschlagen. Beide Stände bleiben erhalten. Bitte prüfe den freien Speicher.')
        }
      }
      stopWatching?.()
      cancelPending()
      replaceSnapshot(next)
      lastStored = content
      rememberOpened()
      unreadableMap.value = null
      storageProblem.value = null
      window.removeEventListener('beforeunload', warnOnLeave)
      startWatching()
    }
    return save ? withStorageLock(apply) : apply()
  }

  async function refreshUntouched() {
    // Auch Änderungen aus demselben Ereignis müssen die Beobachter erst
    // erreichen. Nur reine Lesetabs dürfen den Vergleich überspringen.
    await nextTick()
    if (!canRefresh.value) throw new Error('Bitte die Stände auf der Prozesskarte vergleichen.')
    return adoptLatest(readLatest())
  }

  onMounted(() => {
    try {
      lastStored = localStorage.getItem(storageKey)
      const legacy = lastStored === null
        ? localStorage.getItem(previousStorageKey) ?? localStorage.getItem(olderV3StorageKey)
          ?? localStorage.getItem(olderStorageKey) ?? localStorage.getItem(legacyStorageKey)
        : null
      const raw = lastStored ?? legacy
      if (raw === null) persist()
      else {
        try {
          replaceSnapshot(legacy !== null ? migrateLegacyMap(raw) : parseStoredMap(raw))
          if (legacy !== null) persist()
        } catch {
          // Beschädigte Daten nicht durch Beispieldaten überschreiben.
          unreadableMap.value = raw
          storageProblem.value = 'invalid'
        }
      }
    } catch {
      storageProblem.value = 'unavailable'
    }
    if (!storageProblem.value) rememberOpened()
    storageLoaded.value = true
    window.addEventListener('storage', handleStorageChange)
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', flush)
    startWatching()
  })

  onBeforeUnmount(() => {
    flush()
    stopWatching?.()
    for (const stop of observers.values()) stop()
    observers.clear()
    window.removeEventListener('storage', handleStorageChange)
    window.removeEventListener('beforeunload', warnOnLeave)
    window.removeEventListener('pagehide', flush)
    document.removeEventListener('visibilitychange', flush)
  })

  return { readOriginal, readLatest, adoptLatest, canRefresh, refreshUntouched, finishRestore, retry: queueSave }
}
