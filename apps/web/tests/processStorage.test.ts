// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref, watch } from 'vue'
import { createDefaultProcesses, governanceIssues, useProcessMap } from '../app/composables/useProcessMap'
import { parseBackup, serializeBackup, validateSnapshot } from '../app/utils/processBackup'
import { createBpmn, parseBpmn } from '../app/utils/bpmn'
import { csvTable } from '../app/utils/files'

const key = 'safair-process-map-v5'
let cleanup: () => void

beforeEach(() => {
  localStorage.clear()
  const scope = effectScope()
  vi.stubGlobal('useState', (_key: string, initial: () => unknown) => ref(initial()))
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('onMounted', (fn: () => void) => scope.run(fn))
  vi.stubGlobal('onBeforeUnmount', (fn: () => void) => { cleanup = () => { scope.stop(); fn() } })
  vi.stubGlobal('watch', watch)
  cleanup = () => scope.stop()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Prozesskarte', () => {
  it.each(['compact', 'complex'] as const)('sichert und liest die vollständige %s-Demo', (preset) => {
    const map = useProcessMap()
    map.loadDemoPreset(preset)
    const snapshot = map.snapshot()
    const parsed = parseBackup(serializeBackup(snapshot))
    expect(parsed).toEqual(JSON.parse(JSON.stringify(snapshot)))
    expect(parseBpmn(createBpmn(parsed.processes)).processes).toHaveLength(parsed.processes.length)
  })

  it('erkennt ungültige Sicherungen vor dem Ersetzen', () => {
    const map = useProcessMap()
    const snapshot = map.snapshot()
    expect(() => parseBackup('hello')).toThrow('JSON')
    expect(() => parseBackup('{}')).toThrow('Sicherung')
    snapshot.dataFlows[0]!.sourceProcessId = 'unbekannt'
    expect(() => validateSnapshot(snapshot)).toThrow('Datenfluss')
    snapshot.processes.push(snapshot.processes[0]!)
    expect(() => parseBackup(serializeBackup(snapshot))).toThrow('Doppelte')
  })

  it('erstellt bearbeitbare Prozesse ohne fiktive Kontrollen und entfernt ihre Verknüpfungen', () => {
    const map = useProcessMap()
    const id = map.addProcess('Fakturierung', '')
    const process = map.processes.value.at(-1)!
    expect(process.connections.length).toBe(2)
    expect(governanceIssues(process.steps[1]!)).toEqual(['Verantwortung fehlt', 'Kontrolle fehlt'])
    map.addProcessRelation(map.processes.value[0]!.id, id, 'handoff', 'Übergabe')
    map.dataFlows.value[0]!.targetProcessId = id
    map.removeProcess(id)
    expect(map.dataFlows.value.some(flow => flow.targetProcessId === id)).toBe(false)
    expect(() => validateSnapshot(map.snapshot())).not.toThrow()
  })

  it('erhält importierte Beziehungen und Dokumente bei mehrfacher Übernahme', () => {
    const map = useProcessMap()
    const demo = createDefaultProcesses()
    demo[0]!.relations = [{ id: 'r', targetId: demo[1]!.id, type: 'handoff', label: 'Freigabe' }]
    const { processes, document } = parseBpmn(createBpmn(demo))
    const [first, second] = map.addImportedProcesses(processes, document)
    expect(first).not.toEqual(demo[0]!.id)
    const imported = map.processes.value.find(p => p.id === first)!
    expect(imported.relations[0]?.targetId).toEqual(second)
    expect(() => parseBackup(serializeBackup(map.snapshot()))).not.toThrow()
    map.removeProcess(first!)
    expect(map.bpmnDocuments.value).toHaveLength(1)
    for (const p of [...map.processes.value]) map.removeProcess(p.id)
    expect(map.bpmnDocuments.value).toHaveLength(0)
    expect(() => parseBackup(serializeBackup(map.snapshot()))).not.toThrow()
  })

  it('behält bewusst entfernte Verbindungen und leere Karten beim Laden', async () => {
    const map = useProcessMap()
    const saved = map.snapshot()
    saved.processes[0]!.connections = []
    localStorage.setItem(key, JSON.stringify(saved))
    map.bindStorage()
    expect(map.processes.value[0]?.connections).toHaveLength(0)
    map.restoreSnapshot({ processes: [], bpmnDocuments: [], dataFlows: [], demoPreset: 'custom' })
    await nextTick()
    expect(JSON.parse(localStorage.getItem(key)!).processes).toEqual([])
  })

  it.each([true, false])('migriert alte Schrittangaben nur ohne eigenes Datenflussregister (Register vorhanden: %s)', (exists) => {
    const map = useProcessMap()
    const processes = createDefaultProcesses()
    Object.assign(processes[0]!.steps[0]!, { dataInput: 'Vertragsdaten' })
    localStorage.setItem('safair-process-map-v4', JSON.stringify({ processes, dataFlows: exists ? [] : undefined }))
    map.bindStorage()
    expect(map.storageProblem.value).toBeNull()
    expect(map.dataFlows.value).toHaveLength(exists ? 0 : 1)
    expect(JSON.parse(localStorage.getItem(key)!).dataFlows).toEqual(map.dataFlows.value)
  })

  it('überschreibt beschädigte Daten erst nach bestätigter Wiederherstellung', async () => {
    localStorage.setItem(key, 'kaputt')
    const map = useProcessMap()
    map.bindStorage()
    map.addProcess('Neue lokale Arbeit', '')
    await nextTick()
    expect(map.storageProblem.value).toBe('invalid')
    expect(map.unreadableMap.value).toBe('kaputt')
    expect(localStorage.getItem(key)).toBe('kaputt')
    map.restoreSnapshot(parseBackup(serializeBackup(map.snapshot())))
    await nextTick()
    expect(map.storageProblem.value).toBeNull()
    expect(map.unreadableMap.value).toBeNull()
    expect(JSON.parse(localStorage.getItem(key)!).processes.at(-1).name).toBe('Neue lokale Arbeit')
  })

  it('überschreibt keine nebenläufigen Änderungen', async () => {
    const map = useProcessMap()
    map.bindStorage()
    localStorage.setItem(key, 'anderer Tab')
    map.addProcess('Änderung', '')
    await nextTick()
    expect(map.storageProblem.value).toBe('conflict')
    expect(() => map.restoreSnapshot(map.snapshot())).toThrow('anderen Tab')
    expect(localStorage.getItem(key)).toEqual('anderer Tab')
  })

  it('meldet eine ausgeschöpfte Speicherquote und behält die Daten im Arbeitsspeicher', async () => {
    const map = useProcessMap()
    map.bindStorage()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Quota') })
    map.addProcess('Lokale Arbeit', '')
    await nextTick()
    expect(map.storageProblem.value).toBe('unavailable')
    expect(parseBackup(serializeBackup(map.snapshot())).processes.at(-1)?.name).toBe('Lokale Arbeit')
  })

  it('exportiert CSV-Felder mit Anführungszeichen und ohne ausführbare Formeln', () => {
    expect(csvTable([['A;B', 'a"b', ' =1+1']])).toBe('\uFEFF"A;B";"a""b";"\' =1+1"')
  })
})
