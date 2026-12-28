// @vitest-environment jsdom
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref, watch } from 'vue'
import { createDefaultProcesses, governanceIssues, useProcessMap } from '../app/composables/useProcessMap'
import { flowReview } from '../app/utils/flowReview'
import type { BpmnConflict } from '../app/utils/bpmnDifferences'
import { compareSnapshots, parseBackup, reconcileBackup, serializeBackup, validateSnapshot } from '../app/utils/processBackup'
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
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Prozesskarte', () => {
  it('entfernt nur gelöschte Verknüpfungen, erhält Sperren und respektiert einen Tab-Konflikt', () => {
    const map = useProcessMap()
    const [active, blocked] = map.dataFlows.value
    active!.linkedPolicyIds = ['entfernen', 'bleibt']
    active!.controlStatus = 'covered'
    blocked!.linkedPolicyIds = ['entfernen']
    blocked!.controlStatus = 'blocked'
    map.storageProblem.value = 'conflict'
    expect(map.unlinkPolicy('entfernen')).toBe(0)
    expect(active!.linkedPolicyIds).toHaveLength(2)
    map.storageProblem.value = null
    expect(map.unlinkPolicy('entfernen')).toBe(2)
    expect(active!.linkedPolicyIds).toEqual(['bleibt'])
    expect(blocked!.linkedPolicyIds).toEqual([])
    expect(active!.controlStatus).toBe('review_required')
    expect(blocked!.controlStatus).toBe('blocked')
    expect(map.demoPreset.value).toBe('custom')
  })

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

  it('wertet leere oder doppelte Einträge in Datenflüssen beim Einlesen wie im Editor', () => {
    const map = useProcessMap()
    const flow = map.dataFlows.value[0]!
    flow.dataCategories = [' ', '']
    flow.linkedPolicyIds = ['standard', '', 'standard', 'strikt']
    flow.linkedGuardrailIds = ['heuristic', 'heuristic', ' ']
    flow.controlNote = '  mehrzeilige Notiz\n  '
    const copy = parseBackup(serializeBackup(map.snapshot())).dataFlows[0]!
    expect(copy.dataCategories).toEqual([])
    expect(flowReview(copy).reasons).toContain('Datenkategorien fehlen')
    expect(copy.linkedPolicyIds).toEqual(['standard', 'strikt'])
    expect(copy.linkedGuardrailIds).toEqual(['heuristic'])
    expect(copy.controlNote).toBe(flow.controlNote)
    expect(flow.dataCategories).toEqual([' ', ''])
  })

  it.each([{ format: 'fremd', version: 3 }, { version: 6 }, { weitereDaten: ['erhalten'] }])(
    'überschreibt einen fremden Browserstand auch nach Bearbeitung nicht (%j)', async metadata => {
      const map = useProcessMap()
      const source = JSON.stringify({ ...map.snapshot(), ...metadata })
      localStorage.setItem(key, source)
      const storage = map.bindStorage()
      map.addProcess('Eigene Bearbeitung', '')
      await nextTick()
      storage.retry()
      expect(map.storageProblem.value).toBe('invalid')
      expect(map.unreadableMap.value).toBe(source)
      expect(localStorage.getItem(key)).toBe(source)
      expect(() => storage.readOriginal(vi.fn(), vi.fn())).toThrow('unterstützte JSON-Sicherung')
    })

  it.each([
    'processes.0', 'processes.0.steps.0', 'processes.0.steps.0.position', 'processes.0.connections.0',
    'processes.0.relations.0', 'dataFlows.0', 'bpmnDocuments.0'
  ])('schützt zusätzliche Felder in %s beim Laden, Prüfen und Wiederherstellen', async path => {
    const map = useProcessMap()
    const snapshot = JSON.parse(JSON.stringify(map.snapshot()))
    snapshot.processes.sort((a: { relations: unknown[] }, b: { relations: unknown[] }) => b.relations.length - a.relations.length)
    if (path === 'bpmnDocuments.0') snapshot.bpmnDocuments.push(parseBpmn(createBpmn(snapshot.processes)).document)
    const record = path.split('.').reduce((value, key) => value[key], snapshot)
    record.nurInNeuerVersion = { kommentar: 'Privater Inhalt' }
    const raw = JSON.stringify(snapshot)
    localStorage.setItem(key, raw)
    const storage = map.bindStorage()
    map.addProcess('Eigene Bearbeitung', '')
    await nextTick()
    expect(map.storageProblem.value).toBe('invalid')
    expect(map.unreadableMap.value).toBe(raw)
    expect(localStorage.getItem(key)).toBe(raw)
    expect(() => storage.readOriginal(vi.fn(), vi.fn())).toThrow('nicht unterstützte Felder')
    const restore = () => parseBackup(serializeBackup(snapshot))
    expect(restore).toThrow(path.replace(/\.(\d+)/g, '[$1]'))
    expect(restore).not.toThrow(/Privater Inhalt|nurInNeuerVersion/)
  })

  it('weist zusätzliche Felder auch im Kopf einer versionierten Sicherung zurück', () => {
    const backup = JSON.parse(serializeBackup(useProcessMap().snapshot()))
    expect(() => parseBackup(JSON.stringify({ ...backup, extra: true }))).toThrow('nicht unterstützte Felder')
  })

  it('weist ein unbekanntes Speicherformat aus einem zweiten Tab ebenfalls zurück', () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const raw = JSON.stringify({ ...map.snapshot(), version: 6 })
    localStorage.setItem(key, raw)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }))
    expect(() => storage.readLatest()).toThrow('nicht lesbar')
    expect(map.storageProblem.value).toBe('conflict')
    expect(localStorage.getItem(key)).toBe(raw)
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

  it('überschreibt beim erneuten Anlegen keine Beschreibung und meldet nur tatsächliche Änderungen', () => {
    const map = useProcessMap()
    const source = map.processes.value.find(process => process.id === 'marketing-content')!
    const relation = source.relations.find(item => item.type === 'handoff')!
    const original = JSON.stringify(map.snapshot())
    expect(map.addProcessRelation(source.id, relation.targetId, 'handoff', 'Versehentlich')).toBeNull()
    expect(map.renameProcessRelation(source.id, relation.id, '  ')).toBe(false)
    expect(map.renameProcessRelation(source.id, relation.id, relation.label)).toBe(false)
    expect(map.renameProcessRelation(relation.targetId, relation.id, 'Andere Quelle')).toBe(false)
    expect(map.removeProcessRelation(source.id, 'unbekannt')).toBe(false)
    expect(JSON.stringify(map.snapshot())).toBe(original)
    expect(map.demoPreset.value).toBe('compact')
    const edited = { ...relation, label: 'Verbindlich' }
    expect(map.renameProcessRelation(source.id, relation.id, ' Verbindlich ')).toBe(true)
    expect(relation).toEqual(edited)
    expect(map.demoPreset.value).toBe('custom')
    expect(map.removeProcessRelation(source.id, relation.id)).toBe(true)
    expect(source.relations).not.toContainEqual(edited)
  })

  it('behält bei mehreren Verbindungen mit gleichen Endpunkten Typ, Richtung und eindeutige IDs bei', () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const map = useProcessMap()
    const a = map.addProcess('A', 'Antrag')
    const b = map.addProcess('B', 'Bestellung')
    const first = map.addProcessRelation(a, b, 'handoff', 'Lieferung')!
    const second = map.addProcessRelation(a, b, 'support', 'Beratung')!
    const third = map.addProcessRelation(b, a, 'handoff', 'Eingangsbestätigung')!
    expect(first.id).not.toBe(second.id)
    expect(map.renameProcessRelation(a, second.id, 'Rückfragen')).toBe(true)
    expect(map.processes.value.find(item => item.id === a)!.relations).toEqual([first, { ...second, label: 'Rückfragen' }])
    expect(third.label).toBe('Eingangsbestätigung')
    expect(() => validateSnapshot(map.snapshot())).not.toThrow()
  })

  it('bleibt auch bei gleichen Zeitstempeln speicherbar', () => {
    vi.useFakeTimers()
    const map = useProcessMap()
    const first = map.addProcess('Erster Prozess', '')
    const second = map.addProcess('Zweiter Prozess', '')
    expect(first).not.toEqual(second)
    expect(parseBackup(serializeBackup(map.snapshot())).processes.slice(-2).map(p => p.id)).toEqual([first, second])
  })

  it('ordnet einen wieder aufgenommenen Pool nur der richtigen Dokumentkopie zu', () => {
    const map = useProcessMap()
    const demo = createDefaultProcesses()
    demo[0]!.relations = [{ id: 'r', targetId: demo[1]!.id, type: 'handoff', label: 'Freigabe' }]
    const { processes, document } = parseBpmn(createBpmn(demo))
    map.addImportedProcesses(processes, document)
    const [first, second] = map.addImportedProcesses(processes, document)
    const copy = map.bpmnDocuments.value.at(-1)!
    map.removeProcess(first!)
    const id = map.attachBpmnProcess(copy, processes[0]!)
    expect(id).toBeTruthy()
    expect(map.attachBpmnProcess(copy, processes[0]!)).toBe(id)
    const restored = map.processes.value.find(p => p.id === id)!
    expect(restored.bpmnDocumentId).toBe(copy.id)
    expect(restored.relations[0]?.targetId).toBe(second)
    expect(map.bpmnDocuments.value).toHaveLength(2)
    expect(map.attachBpmnProcess(copy, { ...processes[0]!, bpmnProcessRef: 'nichtImDokument' })).toBeUndefined()
    expect(() => parseBackup(serializeBackup(map.snapshot()))).not.toThrow()
  })

  it('löst beim erneuten Verknüpfen die Karten-ID eines anderen Pools nicht ein zweites Mal auf', () => {
    const map = useProcessMap()
    const pair = createDefaultProcesses().slice(0, 2)
    const source = pair[1]!
    const target = pair[0]!
    target.relations = []
    source.id = target.id + '-2'
    source.relations = [{ id: 'r', targetId: target.id, type: 'handoff', label: 'Übergabe' }]
    const { processes, document } = parseBpmn(createBpmn(pair))
    const [targetId, sourceId] = map.addImportedProcesses(processes, document)
    expect(targetId).toBe(source.id)
    map.removeProcess(sourceId!)
    const restored = map.attachBpmnProcess(map.bpmnDocuments.value.at(-1)!, processes[1]!)
    const relation = map.processes.value.find(p => p.id === restored)?.relations[0]
    expect(relation?.targetId).toBe(targetId)
    expect(restored).not.toBe(targetId)
  })

  it('hält Verweise beim ersten Öffnen einer JSON-Karte ohne BPMN-Dokument konsistent', () => {
    const map = useProcessMap()
    const item = createDefaultProcesses()[0]!
    const step = item.steps[0]!
    const flow = map.snapshot().dataFlows[0]!
    const original = step.id
    item.id = 'Prozess "München"'
    item.relations = []
    step.id = 'Antrag prüfen'
    for (const edge of item.connections) {
      if (edge.source === original) edge.source = step.id
      if (edge.target === original) edge.target = step.id
    }
    item.connections[0]!.id = step.id
    const input = {
      processes: [item], bpmnDocuments: [], demoPreset: 'custom' as const,
      dataFlows: [{ ...flow, sourceProcessId: item.id, sourceStepId: step.id, targetProcessId: undefined }]
    }
    const restored = parseBackup(serializeBackup(input))
    const process = restored.processes[0]!
    const generated = parseBpmn(createBpmn([process])).processes[0]!
    expect(process.id).toBe(item.id)
    expect(process.bpmnProcessRef).toBe(generated.id)
    expect(process.steps.map(s => s.id)).toEqual(generated.steps.map(s => s.id))
    expect(process.connections.map(e => e.id)).toEqual(generated.connections.map(e => e.id))
    expect(restored.dataFlows[0]?.sourceStepId).toBe(generated.steps[0]?.id)
    expect(restored.dataFlows[0]?.sourceProcessId).toBe(item.id)
    expect(parseBackup(serializeBackup(restored))).toEqual(restored)
    expect(step.id).toBe('Antrag prüfen')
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

  it.each([1, 2, 3, 4])('ergänzt bei der Migration aus v%i keine Verweise aus der Beispielkarte', version => {
    const process = createDefaultProcesses().find(item => item.id === 'ai-governance')!
    const processes = [{ ...process, relations: undefined }]
    const original = JSON.stringify(version === 1 ? processes : { processes })
    const oldKey = 'safair-process-map-v' + version
    localStorage.setItem(oldKey, original)
    const map = useProcessMap()
    map.bindStorage()
    expect(map.storageProblem.value).toBeNull()
    expect(map.processes.value).toHaveLength(1)
    expect(map.processes.value[0]?.relations).toEqual([])
    expect(localStorage.getItem(oldKey)).toBe(original)
  })

  it('vergibt bei der Migration eindeutige IDs für gleich benannte Schritte und Beziehungen', () => {
    const process = createDefaultProcesses()[0]!
    Object.assign(process.steps[0]!, { dataInput: 'Vertragsdaten' })
    process.relations = [{ id: process.steps[0]!.id, type: 'data', targetId: 'kopie', label: 'Weitere Angaben' }]
    const copy = { ...process, id: 'kopie', relations: [] }
    localStorage.setItem('safair-process-map-v4', JSON.stringify([process, copy]))
    const map = useProcessMap()
    map.bindStorage()
    expect(map.storageProblem.value).toBeNull()
    expect(new Set(map.dataFlows.value.map(item => item.id)).size).toBe(3)
    expect(map.dataFlows.value.map(item => item.sourceProcessId)).toEqual([process.id, process.id, copy.id])
    expect(map.dataFlows.value[1]?.targetProcessId).toBe(copy.id)
  })

  it('setzt bei fehlendem Kontrollnachweis keine Guardrails oder Freigaben voraus', () => {
    const processes = createDefaultProcesses()
    const actions = [undefined, 'not_defined', 'mask', 'block', 'log', 'unbekannt', 'mask', 'block']
    const steps = processes.flatMap(process => process.steps)
    actions.forEach((action, index) => Object.assign(steps[index]!, {
      dataInput: 'Eingang', guardrailAction: action, toolIds: index === 6 ? [] : ['presidio', 'safair-guard'],
      dataBoundary: index === 7 ? 'unapproved_external' : 'internal'
    }))
    localStorage.setItem('safair-process-map-v4', JSON.stringify({ processes }))
    const map = useProcessMap()
    map.bindStorage()
    expect(map.storageProblem.value).toBeNull()
    expect(map.dataFlows.value.map(item => item.linkedGuardrailIds)).toEqual([[], [], ['presidio'], ['safair-guard'], ['safair-guard'], [], [], ['safair-guard']])
    expect(map.dataFlows.value.map(item => item.controlStatus)).toEqual([
      'review_required', 'review_required', 'covered', 'covered', 'covered', 'review_required', 'review_required', 'review_required'
    ])
    expect(map.dataFlows.value[6]?.controlNote).toContain('Maskieren')
  })

  it.each(['sourceProcessId', 'targetProcessId', 'sourceStepId', 'edge'] as const)(
    'bricht die Migration bei einer verwaisten Verknüpfung ab (%s)', field => {
      const map = useProcessMap()
      const snapshot = map.snapshot()
      if (field === 'edge') snapshot.processes[0]!.connections[0]!.source = 'entfallen'
      else snapshot.dataFlows[0]![field] = 'entfallen'
      const original = JSON.stringify(snapshot)
      localStorage.setItem('safair-process-map-v4', original)
      map.bindStorage()
      expect(map.storageProblem.value).toBe('invalid')
      expect(map.unreadableMap.value).toBe(original)
      expect(localStorage.getItem(key)).toBeNull()
    })

  it('erkennt im eigenen Prozess keine Beispielentscheidung anhand der Schritt-ID', () => {
    const example = createDefaultProcesses()[0]!
    const process = { ...example, id: 'kopie', relations: [], connections: undefined }
    const step = process.steps.find(item => item.id === 'cs-approve')!
    Object.assign(step, { workflowType: undefined, bpmnElementType: undefined, toolIds: [], risk: 'low', humanApproval: false })
    localStorage.setItem('safair-process-map-v2', JSON.stringify([process]))
    const map = useProcessMap()
    map.bindStorage()
    expect(map.processes.value[0]?.steps.find(item => item.id === step.id)?.workflowType).toBe('task')
  })

  it.each([
    ['linkedPolicyIds', [null, {}, 'standard']], ['linkedGuardrailIds', 42], ['dataCategories', [false]],
    ['isExternal', 'false'], ['targetProcessId', 0], ['sourceSystem', { name: 'Kontakt' }]
  ] as const)('lehnt falsche Datentypen in früheren Datenflüssen ab (%s)', (field, value) => {
    const map = useProcessMap()
    const saved = map.snapshot()
    Object.assign(saved.dataFlows[0]!, { [field]: value })
    const raw = JSON.stringify(saved)
    localStorage.setItem('safair-process-map-v4', raw)
    const storage = map.bindStorage()
    expect(map.storageProblem.value).toBe('invalid')
    expect(map.unreadableMap.value).toBe(raw)
    expect(localStorage.getItem(key)).toBeNull()
    expect(() => storage.readOriginal(vi.fn(), vi.fn())).toThrow('dataFlows[0].' + field)
  })

  it.each([
    ['{"defekt"', 'gültiges JSON'],
    ['{"processes":[{"steps":[null]}]}', 'älteren Prozesskarte'],
    ['{"processes":[],"version":8,"format":"safair-process-map"}', 'Format']
  ])('nennt bei nicht lesbaren Altständen einen deutschen Grund (%s)', (raw, message) => {
    localStorage.setItem('safair-process-map-v3', raw)
    const map = useProcessMap()
    const storage = map.bindStorage()
    expect(map.storageProblem.value).toBe('invalid')
    expect(() => storage.readOriginal(vi.fn(), vi.fn())).toThrow(message)
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('korrigiert ausschließlich die geprüfte Kopie einer alten Prozessliste mit Steuerzeichen', () => {
    const processes = createDefaultProcesses()
    processes[0]!.owner = 'Name\vRolle'
    const raw = JSON.stringify(processes)
    localStorage.setItem('safair-process-map-v1', raw)
    const map = useProcessMap()
    const storage = map.bindStorage()
    const fields = vi.fn()
    expect(map.storageProblem.value).toBe('invalid')
    const copy = storage.readOriginal(vi.fn(), fields)
    expect(copy.processes[0]?.owner).toBe('Name Rolle')
    expect(fields).toHaveBeenCalledWith(['processes[0].owner'])
    expect(localStorage.getItem('safair-process-map-v1')).toBe(raw)
    expect(localStorage.getItem(key)).toBeNull()
    expect(map.storageProblem.value).toBe('invalid')
    expect(map.unreadableMap.value).toBe(raw)
  })

  it('ermöglicht den ausdrücklichen Abgleich widersprüchlicher alter BPMN-Daten', () => {
    const { processes, document } = parseBpmn(createBpmn(createDefaultProcesses()))
    for (const process of processes) process.bpmnDocumentId = document.id
    processes[0]!.steps[0]!.title = 'Redaktion'
    const raw = JSON.stringify({ processes, bpmnDocuments: [document] })
    localStorage.setItem('safair-process-map-v3', raw)
    const map = useProcessMap()
    const storage = map.bindStorage()
    const fields = vi.fn()
    const conflicts: BpmnConflict[] = []
    const copy = storage.readOriginal(conflict => conflicts.push(conflict), fields)
    expect(fields).toHaveBeenCalledWith([])
    expect(conflicts).toHaveLength(1)
    expect(reconcileBackup(copy, conflicts, 'map').processes[0]?.steps[0]?.title).toBe('Redaktion')
    expect(reconcileBackup(copy, conflicts, 'bpmn').processes[0]?.steps[0]?.title).not.toBe('Redaktion')
    expect(localStorage.getItem(key)).toBeNull()
    expect(map.unreadableMap.value).toBe(raw)
  })

  it('lehnt neue Datenflüsse ohne gültigen Quellprozess oder Quellschritt ab', () => {
    const map = useProcessMap()
    const flow = map.dataFlows.value[0]!
    expect(map.addDataFlow({ ...flow, sourceProcessId: 'entfallen' })).toBeNull()
    expect(map.addDataFlow({ ...flow, sourceStepId: 'entfallen' })).toBeNull()
  })

  it.each(['drift', 'xml'])('erkennt eine unlesbare BPMN-Zuordnung schon beim Öffnen (%s)', reason => {
    const map = useProcessMap()
    const { processes, document } = parseBpmn(createBpmn(createDefaultProcesses()))
    const ids = map.addImportedProcesses(processes, document)
    const process = map.processes.value.find(item => item.id === ids[0])!
    if (reason === 'drift') process.steps[0]!.owner = 'Änderung nur in der Karte'
    else map.getBpmnDocument(process)!.xml = '<defekt'
    const original = JSON.stringify(map.snapshot())
    localStorage.setItem(key, original)
    map.bindStorage()
    expect(map.storageProblem.value).toBe('invalid')
    expect(map.unreadableMap.value).toBe(original)
    expect(localStorage.getItem(key)).toBe(original)
  })

  it('hält die Originaldaten bis zum erfolgreichen Schreiben einer Wiederherstellung verfügbar', async () => {
    const original = 'unlesbar'
    localStorage.setItem(key, original)
    const map = useProcessMap()
    const storage = map.bindStorage()
    const setter = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Quota') })
    map.restoreSnapshot(parseBackup(serializeBackup(map.snapshot())))
    await nextTick()
    expect(map.storageProblem.value).toBe('unavailable')
    expect(map.unreadableMap.value).toBe(original)
    expect(localStorage.getItem(key)).toBe(original)
    setter.mockRestore()
    storage.retry()
    expect(map.unreadableMap.value).toBeNull()
    expect(map.storageProblem.value).toBeNull()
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

  it('warnt nach einer zeitgleich verdrängten Änderung auch nach erfolgreichem Schreiben', async () => {
    const map = useProcessMap()
    map.bindStorage()
    const old = JSON.parse(localStorage.getItem(key)!)
    old.dataFlows[0].owner = 'Anderer Tab'
    map.addProcess('Nur hier vorhanden', '')
    await nextTick()
    const written = localStorage.getItem(key)
    expect(written).toContain('Nur hier vorhanden')
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
    const raw = JSON.stringify(old)
    localStorage.setItem(key, raw)
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue: written, newValue: raw }))
    expect(map.storageProblem.value).toBe('conflict')
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
    expect(map.processes.value.at(-1)?.name).toBe('Nur hier vorhanden')
    expect(localStorage.getItem(key)).toBe(raw)
  })

  it('lässt einen reinen Lesetab bei einem fremden Stand ohne Rückfrage schließen', () => {
    const map = useProcessMap()
    map.bindStorage()
    const raw = JSON.stringify({ ...map.snapshot(), demoPreset: 'custom' })
    localStorage.setItem(key, raw)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }))
    expect(map.storageProblem.value).toBe('conflict')
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  })

  it('aktualisiert eine unberührte Karte mehrfach auf Wunsch ohne Rückschreiben', async () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    expect(storage.canRefresh.value).toBe(false)
    for (const owner of ['Berlin', 'Bremen']) {
      const current = JSON.parse(localStorage.getItem(key)!)
      current.dataFlows[0].owner = owner
      const raw = JSON.stringify(current, null, 2)
      localStorage.setItem(key, raw)
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }))
      expect(storage.canRefresh.value).toBe(true)
      expect(map.dataFlows.value[0]!.owner).not.toBe(owner)
      const write = vi.spyOn(Storage.prototype, 'setItem')
      await storage.refreshUntouched()
      expect(write).not.toHaveBeenCalled()
      write.mockRestore()
      expect(map.dataFlows.value[0]!.owner).toBe(owner)
      expect(localStorage.getItem(key)).toBe(raw)
      expect(storage.canRefresh.value).toBe(false)
      expect(map.storageProblem.value).toBeNull()
    }
  })

  it.each(['vorher gespeichert', 'noch ausstehend', 'im selben Tick'])('schützt eigene Änderungen beim Aktualisieren – %s', async mode => {
    vi.useFakeTimers()
    const map = useProcessMap()
    const storage = map.bindStorage()
    const remote = JSON.stringify({ ...map.snapshot(), demoPreset: 'custom' })
    if (mode !== 'im selben Tick') {
      map.dataFlows.value[0]!.owner = 'Lokaler Entwurf'
      await nextTick()
      if (mode === 'vorher gespeichert') vi.advanceTimersByTime(200)
    }
    localStorage.setItem(key, remote)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: remote }))
    if (mode === 'im selben Tick') map.dataFlows.value[0]!.owner = 'Lokaler Entwurf'
    await expect(storage.refreshUntouched()).rejects.toThrow('vergleichen')
    vi.advanceTimersByTime(200)
    expect(storage.canRefresh.value).toBe(false)
    expect(map.dataFlows.value[0]!.owner).toBe('Lokaler Entwurf')
    expect(localStorage.getItem(key)).toBe(remote)
    expect(map.storageProblem.value).toBe('conflict')
  })

  it('erhält bei einem defekten oder entfernten neuen Stand die lesbare Karte', async () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const before = JSON.stringify(map.snapshot())
    localStorage.setItem(key, 'defekt')
    window.dispatchEvent(new StorageEvent('storage', { key }))
    await expect(storage.refreshUntouched()).rejects.toThrow('nicht lesbar')
    localStorage.removeItem(key)
    await expect(storage.refreshUntouched()).rejects.toThrow('entfernt')
    expect(JSON.stringify(map.snapshot())).toBe(before)
    expect(localStorage.getItem(key)).toBeNull()
    expect(map.storageProblem.value).toBe('conflict')
  })

  it('vergleicht nach mehreren lokalen Schreibvorgängen mit dem Stand beim Öffnen', async () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const before = JSON.parse(localStorage.getItem(key)!)
    map.addProcess('Meine Ergänzung', '')
    await nextTick()
    map.dataFlows.value[0]!.owner = 'Vertrieb'
    await nextTick()
    window.dispatchEvent(new Event('pagehide'))
    before.dataFlows[1].owner = 'Support'
    const raw = JSON.stringify(before)
    localStorage.setItem(key, raw)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }))
    const latest = storage.readLatest()
    const merged = latest.combine()
    assert('next' in merged)
    expect(merged.kept).toBe(2)
    expect(merged.incoming).toBe(1)
    expect(localStorage.getItem(key)).toBe(raw)
    expect(map.dataFlows.value[1]!.owner).not.toBe('Support')
    storage.adoptLatest({ raw, next: merged.next }, true)
    expect(map.processes.value.at(-1)?.name).toBe('Meine Ergänzung')
    expect(map.dataFlows.value[0]!.owner).toBe('Vertrieb')
    expect(map.dataFlows.value[1]!.owner).toBe('Support')
    expect(map.storageProblem.value).toBeNull()
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(JSON.parse(JSON.stringify(merged.next)))
    const again = JSON.parse(localStorage.getItem(key)!)
    again.dataFlows[0].owner = 'Geändert'
    localStorage.setItem(key, JSON.stringify(again))
    window.dispatchEvent(new StorageEvent('storage', { key }))
    expect(storage.readLatest().combine()).toMatchObject({ kept: 0 })
    expect(() => latest.combine()).toThrow('erneut geändert')
  })

  it('wendet die Auswahl für einen Tab-Konflikt nie auf eine neue Fassung an', async () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const saved = JSON.parse(localStorage.getItem(key)!)
    map.dataFlows.value[0]!.owner = 'Dieser Tab'
    await nextTick()
    window.dispatchEvent(new Event('pagehide'))
    saved.dataFlows[0].owner = 'Anderer Tab'
    localStorage.setItem(key, JSON.stringify(saved))
    window.dispatchEvent(new StorageEvent('storage', { key }))
    const latest = storage.readLatest()
    const result = latest.combine()
    assert('conflicts' in result)
    const choices = new Map([[result.conflicts[0]!.key, 'local' as const]])
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
    expect(latest.combine(choices)).toMatchObject({ kept: 1 })
    map.dataFlows.value[0]!.owner = 'Lokale Änderung nach Auswahl'
    expect(() => latest.combine(choices)).toThrow('in diesem Tab')
    saved.dataFlows[0].owner = 'Auch dort geändert'
    localStorage.setItem(key, JSON.stringify(saved))
    expect(() => latest.combine(choices)).toThrow('erneut geändert')
    expect(localStorage.getItem(key)).toBe(JSON.stringify(saved))
  })

  it('erkennt beim Schließen bereits im anderen Stand enthaltene Änderungen', async () => {
    const map = useProcessMap()
    map.bindStorage()
    map.addProcess('In beiden Ständen', '')
    await nextTick()
    const merged = JSON.parse(localStorage.getItem(key)!)
    merged.dataFlows[0].owner = 'Anderer Tab'
    localStorage.setItem(key, JSON.stringify(merged))
    window.dispatchEvent(new StorageEvent('storage', { key }))
    expect(map.storageProblem.value).toBe('conflict')
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
    map.processes.value.at(-1)!.owner = 'Weitere lokale Bearbeitung'
    await nextTick()
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  })

  it('meldet einen verspäteten Konflikt außerhalb des Lock-Callbacks und versucht die Übernahme nur einmal', async () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const first = JSON.stringify({ ...map.snapshot(), demoPreset: 'custom' })
    localStorage.setItem(key, first)
    window.dispatchEvent(new StorageEvent('storage', { key }))
    const latest = storage.readLatest()
    let thrown = false
    const request = vi.fn(async (_name: string, run: () => void) => {
      localStorage.setItem(key, 'Neue Fassung')
      try { return run() } catch (error) { thrown = true; throw error }
    })
    vi.stubGlobal('navigator', { locks: { request } })
    await expect(storage.adoptLatest(latest, true)).rejects.toThrow('erneut geändert')
    expect(thrown).toBe(false)
    expect(request).toHaveBeenCalledOnce()
    expect(localStorage.getItem(key)).toBe('Neue Fassung')
    expect(map.storageProblem.value).toBe('conflict')
  })

  it('fragt den Speicher unter der gemeinsamen Sperre erneut ab und bündelt wartende Schreibvorgänge', async () => {
    const map = useProcessMap()
    map.bindStorage()
    const pending: (() => void)[] = []
    const request = vi.fn(async (_name: string, run: () => void) => { pending.push(run) })
    vi.stubGlobal('navigator', { locks: { request } })
    const original = JSON.parse(localStorage.getItem(key)!)
    map.addProcess('Erster', '')
    await nextTick()
    map.addProcess('Zweiter', '')
    await nextTick()
    expect(request).toHaveBeenCalledOnce()
    expect(map.savePending.value).toBe(true)
    const remote = JSON.stringify({ ...original, dataFlows: [] })
    localStorage.setItem(key, remote)
    pending[0]!()
    expect(map.storageProblem.value).toBe('conflict')
    expect(map.savePending.value).toBe(false)
    expect(localStorage.getItem(key)).toBe(remote)
  })

  it('wartet vor der Bestätigung einer Wiederherstellung auf das Schreiben im Browser', async () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const original = localStorage.getItem(key)!
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const request = vi.fn(async (_key: string, run: () => void) => { await wait; run() })
    vi.stubGlobal('navigator', { locks: { request } })
    const backup = JSON.parse(original)
    backup.processes[0].name = 'Wiederhergestellt'
    map.restoreSnapshot(backup)
    await nextTick()
    let resolved = false
    const saving = storage.finishRestore().then(() => { resolved = true })
    await Promise.resolve()
    expect(resolved).toBe(false)
    expect(localStorage.getItem(key)).toBe(original)
    release()
    await saving
    expect(request).toHaveBeenCalledOnce()
    expect(map.savePending.value).toBe(false)
    expect(localStorage.getItem(key)).toContain('Wiederhergestellt')
  })

  it('schließt beim Verlassen sofort ab und verwirft den verspäteten Schreibauftrag', async () => {
    vi.useFakeTimers()
    const map = useProcessMap()
    map.bindStorage()
    const pending: (() => void)[] = []
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, run: () => void) => { pending.push(run) } } })
    const write = vi.spyOn(Storage.prototype, 'setItem')
    map.dataFlows.value[0]!.owner = 'Entwurf A'
    await nextTick()
    vi.advanceTimersByTime(160)
    expect(write).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem(key)).toContain('Entwurf A')
    expect(map.savePending.value).toBe(false)
    map.dataFlows.value[0]!.owner = 'Entwurf B'
    await nextTick()
    vi.advanceTimersByTime(160)
    pending[0]!()
    expect(write).toHaveBeenCalledOnce()
    expect(map.savePending.value).toBe(true)
    pending[1]!()
    expect(write).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(key)).toContain('Entwurf B')
  })

  it('speichert auch dann, wenn der Browser die gemeinsame Sperre ablehnt', async () => {
    const map = useProcessMap()
    map.bindStorage()
    const request = vi.fn().mockRejectedValue(new DOMException('Nicht unterstützt'))
    vi.stubGlobal('navigator', { locks: { request } })
    map.addProcess('Lokaler Prozess', '')
    await nextTick()
    await Promise.resolve()
    expect(request).toHaveBeenCalledOnce()
    expect(localStorage.getItem(key)).toContain('Lokaler Prozess')
    expect(map.savePending.value).toBe(false)
  })

  it('ersetzt bei fehlendem Speicherplatz weder den lokalen Entwurf noch den Stand des anderen Tabs', async () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const raw = JSON.stringify({ ...map.snapshot(), demoPreset: 'custom' })
    localStorage.setItem(key, raw)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }))
    map.processes.value[0]!.name = 'Noch lokal'
    await nextTick()
    const incoming = storage.readLatest()
    incoming.next.processes[0]!.name = 'Bearbeitete Übernahme'
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Quota') })
    expect(() => storage.adoptLatest(incoming, true)).toThrow('Speicher')
    expect(map.processes.value[0]!.name).toBe('Noch lokal')
    expect(map.storageProblem.value).toBe('conflict')
    expect(localStorage.getItem(key)).toBe(raw)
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

  it('übernimmt eine geprüfte Tab-Fassung ohne Rückschreiben und speichert zukünftige Änderungen wieder', async () => {
    vi.useFakeTimers()
    const map = useProcessMap()
    const storage = map.bindStorage()
    const local = map.processes.value[0]!
    local.name = 'Lokale Änderung'
    await nextTick()
    const other = JSON.parse(localStorage.getItem(key)!)
    other.processes[0].name = 'Fassung aus Tab 2'
    const raw = JSON.stringify(other, null, 2)
    localStorage.setItem(key, raw)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }))
    const write = vi.spyOn(Storage.prototype, 'setItem')
    const latest = storage.readLatest()
    expect(map.storageProblem.value).toBe('conflict')
    expect(map.processes.value[0]!.name).toBe('Lokale Änderung')
    expect(latest.next.processes[0]!.name).toBe('Fassung aus Tab 2')
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
    storage.adoptLatest(latest)
    await nextTick()
    vi.advanceTimersByTime(200)
    expect(write).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBe(raw)
    expect(map.storageProblem.value).toBeNull()
    expect(map.savePending.value).toBe(false)
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
    local.name = 'Veraltete Referenz'
    map.processes.value[0]!.name = 'Nach Wechsel'
    await nextTick()
    vi.advanceTimersByTime(200)
    expect(write).toHaveBeenCalledTimes(1)
    expect(JSON.parse(localStorage.getItem(key)!).processes[0].name).toBe('Nach Wechsel')
  })

  it('verwirft eine veraltete Vorschau und übernimmt weder leere noch unlesbare Fassungen', () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const other = JSON.parse(localStorage.getItem(key)!)
    const local = map.processes.value[0]!.name
    other.processes[0].name = 'Zweiter Tab'
    localStorage.setItem(key, JSON.stringify(other))
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: JSON.stringify(other) }))
    const latest = storage.readLatest()
    other.processes[0].name = 'Weitere Änderung'
    localStorage.setItem(key, JSON.stringify(other))
    expect(() => storage.adoptLatest(latest)).toThrow('erneut')
    expect(map.processes.value[0]!.name).toBe(local)
    expect(map.storageProblem.value).toBe('conflict')
    localStorage.setItem(key, 'ungültig')
    expect(() => storage.readLatest()).toThrow()
    localStorage.removeItem(key)
    expect(() => storage.readLatest()).toThrow('entfernt')
    expect(map.processes.value[0]!.name).toBe(local)
  })

  it('verhindert das Verlassen bei fehlgeschlagenem Speichern und prüft beim Wiederholen auf fremde Änderungen', async () => {
    const map = useProcessMap()
    const storage = map.bindStorage()
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Quota') })
    map.addProcess('Lokaler Entwurf', '')
    await nextTick()
    const close = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(close()).toBe(false)
    write.mockRestore()
    storage.retry()
    expect(map.storageProblem.value).toBeNull()
    expect(close()).toBe(true)
    expect(JSON.parse(localStorage.getItem(key)!).processes.at(-1).name).toBe('Lokaler Entwurf')
    localStorage.setItem(key, 'anderer Stand')
    map.addProcess('Noch eine Änderung', '')
    await nextTick()
    storage.retry()
    expect(map.storageProblem.value).toBe('conflict')
    expect(localStorage.getItem(key)).toBe('anderer Stand')
  })

  it('bündelt Änderungen an mehreren Datensätzen und sichert vor dem Verlassen sofort', async () => {
    vi.useFakeTimers()
    const map = useProcessMap()
    map.bindStorage()
    const write = vi.spyOn(Storage.prototype, 'setItem')
    const process = map.processes.value[0]!
    for (const word of ['An', 'Anfrage', 'Anfrage prüfen']) {
      process.steps[0]!.description = word
      await nextTick()
    }
    map.dataFlows.value[0]!.owner = 'Vertrieb'
    await nextTick()
    expect(write).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('pagehide'))
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(JSON.parse(JSON.stringify(map.snapshot())))
    vi.advanceTimersByTime(500)
    expect(write).toHaveBeenCalledTimes(1)
    process.name = 'Aktualisiert'
    await nextTick()
    vi.advanceTimersByTime(500)
    expect(write).toHaveBeenCalledTimes(2)
    expect(JSON.parse(localStorage.getItem(key)!).processes[0].name).toBe('Aktualisiert')
  })

  it('verwirft geplante Schreibvorgänge nach einem Tab-Konflikt', async () => {
    vi.useFakeTimers()
    const map = useProcessMap()
    map.bindStorage()
    map.processes.value[0]!.name = 'Lokale Änderung'
    await nextTick()
    localStorage.setItem(key, 'anderer Tab')
    vi.advanceTimersByTime(500)
    expect(localStorage.getItem(key)).toBe('anderer Tab')
    expect(map.storageProblem.value).toBe('conflict')
  })

  it('beobachtet nach einer Wiederherstellung nur noch die neuen Datensätze', async () => {
    vi.useFakeTimers()
    const map = useProcessMap()
    map.bindStorage()
    const old = map.processes.value[0]!
    const next = parseBackup(serializeBackup(map.snapshot()))
    map.restoreSnapshot(next)
    await nextTick()
    const write = vi.spyOn(Storage.prototype, 'setItem')
    old.name = 'Zurückgelassen'
    await nextTick()
    vi.advanceTimersByTime(500)
    expect(write).not.toHaveBeenCalled()
    map.processes.value[0]!.steps[0]!.toolIds.push('test-tool')
    await nextTick()
    vi.advanceTimersByTime(500)
    expect(write).toHaveBeenCalledTimes(1)
    expect(JSON.parse(localStorage.getItem(key)!).processes[0].steps[0].toolIds).toContain('test-tool')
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

describe('Sicherung und BPMN-Verlauf', () => {
  function importedMap() {
    const map = useProcessMap()
    const { processes, document } = parseBpmn(createBpmn(createDefaultProcesses()))
    const ids = map.addImportedProcesses(processes, document)
    const process = map.processes.value.find(p => p.id === ids[0])!
    return { map, process, document: map.getBpmnDocument(process)! }
  }

  it('liest dasselbe XML pro Tab-Vergleich nur einmal und prüft abweichende Dokumente erneut', () => {
    const { map, document } = importedMap()
    const storage = map.bindStorage()
    const saved = JSON.parse(localStorage.getItem(key)!)
    saved.dataFlows[0].owner = 'Anderer Tab'
    localStorage.setItem(key, JSON.stringify(saved))
    window.dispatchEvent(new StorageEvent('storage', { key }))
    map.dataFlows.value[1]!.owner = 'Dieser Tab'
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString')
    const latest = storage.readLatest()
    expect(latest.combine()).toMatchObject({ kept: 1, incoming: 1 })
    expect(parse).toHaveBeenCalledTimes(1)
    document.xml += '\n'
    expect(latest.combine()).toMatchObject({ kept: 2, incoming: 1 })
    expect(parse).toHaveBeenCalledTimes(2)
    document.xml = '<unvollständig>'
    expect(() => latest.combine()).toThrow('BPMN-Dokumente')
    expect(parse).toHaveBeenCalledTimes(3)
    expect(storage.readLatest().next.bpmnDocuments[0]?.xml).not.toContain('unvollständig')
    expect(parse).toHaveBeenCalledTimes(4)
  })

  it('akzeptiert eine UTF-8-Sicherung mit BOM und einen gemeinsamen Pool nach dem Entfernen eines Prozesses', () => {
    const { map, process } = importedMap()
    map.removeProcess(process.id)
    const file = serializeBackup(map.snapshot())
    expect(parseBackup('\uFEFF' + file)).toEqual(parseBackup(file))
  })

  it('weist unbekannte Dokumentverweise und doppelte Zuordnungen vor dem Ersetzen zurück', () => {
    const { map, process, document } = importedMap()
    const refs = document.processRefs
    document.processRefs = ['fremd']
    expect(() => parseBackup(serializeBackup(map.snapshot()))).toThrow('BPMN')
    document.processRefs = refs
    map.processes.value.push({ ...process, id: 'weitere-kopie' })
    expect(() => parseBackup(serializeBackup(map.snapshot()))).toThrow('BPMN')
  })

  it('erkennt ungültige XML-Zeichen auch vor der ersten Erzeugung eines Diagramms', () => {
    const map = useProcessMap()
    map.processes.value[0]!.steps[0]!.control = 'Text\u000bmit Umbruch'
    expect(() => parseBackup(serializeBackup(map.snapshot()))).toThrow('ungültige XML-Zeichen')
  })

  it('bereinigt in der Vorschau nur menschliche Textfelder einer lokalen Kopie', () => {
    const map = useProcessMap()
    const process = map.processes.value[0]!
    process.steps[0]!.description = 'Erste\vZweite Zeile'
    process.owner = 'Beispiel\fRolle'
    map.dataFlows.value[0]!.controlNote = 'Kontrollnotiz\vbewahren'
    const original = JSON.stringify(map.snapshot())
    const corrections: string[] = []
    const review = parseBackup(original, undefined, fields => corrections.push(...fields))
    expect(corrections).toHaveLength(2)
    expect(corrections.join(' ')).not.toContain('Beispiel')
    expect(review.processes[0]?.steps[0]?.description).toBe('Erste\nZweite Zeile')
    expect(review.processes[0]?.owner).toBe('Beispiel Rolle')
    expect(review.dataFlows[0]?.controlNote).toBe('Kontrollnotiz\vbewahren')
    expect(parseBackup(serializeBackup(review))).toEqual(review)
    expect(() => parseBackup(original)).toThrow('unterstützte JSON-Sicherung')
    expect(() => parseBackup(serializeBackup(map.snapshot()), undefined, vi.fn())).toThrow('ungültige XML-Zeichen')
  })

  it('ändert weder technische IDs noch XML-Dateien oder unbekannte Sicherungsformate', () => {
    const { map, document } = importedMap()
    const inspect = (snapshot: unknown) => parseBackup(JSON.stringify(snapshot), undefined, vi.fn())
    for (const metadata of [{ format: 'anders' }, { version: 5 }, { neu: [] }]) {
      expect(() => inspect({ ...map.snapshot(), ...metadata })).toThrow('unterstützte JSON-Sicherung')
    }
    const xml = document.xml
    document.xml = xml + '\v'
    expect(() => inspect(map.snapshot())).toThrow('ungültige XML-Zeichen')
    document.xml = xml
    map.processes.value[0]!.id += '\v'
    expect(() => inspect(map.snapshot())).toThrow('ungültige XML-Zeichen')
  })

  it('meldet Abweichungen zwischen BPMN und gespeicherten Schritten oder Verbindungen', () => {
    const { map, process } = importedMap()
    const first = process.connections[0]!
    const target = first.target
    first.target = first.source
    expect(() => parseBackup(serializeBackup(map.snapshot()))).toThrow('BPMN')
    first.target = target
    process.steps.push({ ...process.steps[0]!, id: 'nur-in-der-karte' })
    expect(() => parseBackup(serializeBackup(map.snapshot()))).toThrow('BPMN')
  })

  it('verhindert einen abweichenden Aktivitätstyp bei übereinstimmenden BPMN-Kennungen', () => {
    const { map, process } = importedMap()
    const step = process.steps.find(step => step.bpmnElementType === 'bpmn:StartEvent')!
    step.bpmnElementType = 'bpmn:ServiceTask'
    expect(() => parseBackup(serializeBackup(map.snapshot()), vi.fn())).toThrow('BPMN-Dokument')
  })

  it('lässt beim ersten BPMN-Export weder unbekannte Typen noch mehrdeutige Werkzeugkennungen zu', () => {
    const map = useProcessMap()
    const step = map.processes.value[0]!.steps[0]!
    const original = step.bpmnElementType
    step.bpmnElementType = 'bpmn:Unbekannt'
    expect(() => parseBackup(serializeBackup(map.snapshot()))).toThrow('bpmnElementType')
    step.bpmnElementType = original
    step.toolIds = ['Ein,einzelner,Wert']
    expect(() => parseBackup(serializeBackup(map.snapshot()))).toThrow(/Werkzeug/)
  })

  it('gleicht Metadaten mehrerer Pools nur nach einer ausdrücklichen Wahl ab', () => {
    const { map, process, document } = importedMap()
    const other = map.processes.value.find(p => p.bpmnDocumentId === document.id && p !== process)!
    const xml = document.xml
    process.name = 'Eigene Kopfdaten'
    process.steps[2]!.position.x += 22
    expect(() => parseBackup(serializeBackup(map.snapshot()))).not.toThrow()
    const nativeTitle = process.steps[0]!.title
    Object.assign(process.steps[0]!, {
      title: 'Freigabe & "Prüfung"', department: '', description: 'Erste Zeile\r\nZweite Zeile',
      toolIds: ['presidio', 'lokal'], control: 'Prüfung\nmit Rückfrage', humanApproval: true
    })
    Object.assign(process.connections[0]!, { label: 'Sonderfall', condition: 'fallback' })
    other.steps[1]!.owner = 'Anderer Pool'
    const text = serializeBackup(map.snapshot())
    expect(() => parseBackup(text)).toThrow('Widersprüchliche Angaben')
    const differences: BpmnConflict[] = []
    const next = parseBackup(text, change => differences.push(change))
    expect(differences).toHaveLength(2)
    expect(differences.map(change => change.steps.length)).toEqual([1, 1])
    expect(differences.flatMap(change => change.connections)).toHaveLength(1)
    const original = JSON.stringify(next)
    const repaired = reconcileBackup(next, differences, 'map')
    expect(repaired.processes).toEqual(next.processes)
    const updated = parseBpmn(repaired.bpmnDocuments[0]!.xml).processes
    expect(updated[0]!.steps[0]).toMatchObject({
      title: process.steps[0]!.title, description: process.steps[0]!.description, department: '',
      toolIds: ['presidio', 'lokal'], control: 'Prüfung\nmit Rückfrage', humanApproval: true
    })
    expect(updated[0]!.connections[0]).toMatchObject({ label: 'Sonderfall', condition: 'fallback' })
    expect(updated[1]!.steps[1]!.owner).toBe('Anderer Pool')
    const imported = reconcileBackup(next, differences, 'bpmn')
    expect(imported.bpmnDocuments[0]!.xml).toBe(xml)
    expect(imported.processes.find(p => p.id === process.id)).toMatchObject({ name: 'Eigene Kopfdaten' })
    expect(imported.processes.find(p => p.id === process.id)!.steps[0]!.title).toBe(nativeTitle)
    expect(imported.dataFlows).toEqual(next.dataFlows)
    expect(JSON.stringify(next)).toBe(original)
    expect(document.xml).toBe(xml)
  })

  it('kombiniert gewählte Felder von Schritten und Verbindungen, ohne die Vorlage anzutasten', () => {
    const { map, process } = importedMap()
    const step = process.steps[0]!
    const link = process.connections[0]!
    const initial = { owner: step.owner, title: step.title, condition: link.condition }
    Object.assign(step, { title: 'Neue Bezeichnung', owner: 'Team West', control: 'Abstimmung', toolIds: ['test', 'lokal'] })
    Object.assign(link, { label: 'Sonderfall', condition: 'fallback' })
    const conflicts: BpmnConflict[] = []
    const snapshot = parseBackup(serializeBackup(map.snapshot()), change => conflicts.push(change))
    const raw = JSON.stringify(snapshot)
    const changes = conflicts[0]!
    const fields = [...changes.steps[0]!.fields, ...changes.connections[0]!.fields]
    expect(fields.map(item => item.key)).toEqual(['title', 'owner', 'control', 'toolIds', 'label', 'condition'])
    const overrides = new Map(fields.filter(item => ['owner', 'condition'].includes(item.key)).map(item => [item, 'bpmn' as const]))
    const otherChoices = new Map(fields.filter(item => !overrides.has(item)).map(item => [item, 'map' as const]))
    const result = reconcileBackup(snapshot, conflicts, 'map', overrides)
    const mixed = result.processes.find(p => p.id === process.id)!
    expect(mixed.steps[0]).toMatchObject({ title: step.title, owner: initial.owner, toolIds: step.toolIds, control: step.control })
    expect(mixed.connections[0]).toMatchObject({ label: link.label, condition: initial.condition })
    expect(reconcileBackup(snapshot, conflicts, 'bpmn', otherChoices).processes).toEqual(result.processes)
    expect(parseBackup(serializeBackup(result))).toEqual(result)
    expect(JSON.stringify(snapshot)).toBe(raw)
    const fromXml = reconcileBackup(snapshot, conflicts, 'bpmn')
    expect(fromXml.processes.find(p => p.id === process.id)!.steps[0]!.title).toBe(initial.title)
  })

  it('lehnt eine nicht verlustfreie Reparatur ab und lässt die BPMN-Wahl offen', () => {
    const { map, process } = importedMap()
    process.steps[0]!.toolIds = ['Ein,einzelner,Wert']
    const differences: BpmnConflict[] = []
    const snapshot = parseBackup(serializeBackup(map.snapshot()), change => differences.push(change))
    expect(() => reconcileBackup(snapshot, differences, 'map')).toThrow('Widersprüchliche Angaben')
    expect(() => reconcileBackup(snapshot, differences, 'bpmn')).not.toThrow()
  })

  it('speichert einen ausdrücklich abgeglichenen zweiten Tab erst nach der Bestätigung', () => {
    const { map, process } = importedMap()
    const storage = map.bindStorage()
    const remote = JSON.parse(localStorage.getItem(key)!)
    const index = map.processes.value.findIndex(p => p.id === process.id)
    remote.processes[index].steps[0].owner = 'Übernahme'
    localStorage.setItem(key, JSON.stringify(remote))
    window.dispatchEvent(new StorageEvent('storage', { key }))
    const differences: BpmnConflict[] = []
    const write = vi.spyOn(Storage.prototype, 'setItem')
    const { next, raw } = storage.readLatest(change => differences.push(change))
    const resolved = reconcileBackup(next, differences, 'map')
    expect(write).not.toHaveBeenCalled()
    storage.adoptLatest({ next: resolved, raw }, true)
    expect(write).toHaveBeenCalledTimes(1)
    const stored = JSON.parse(localStorage.getItem(key)!)
    expect(stored.bpmnDocuments[0].xml).toContain('Übernahme')
    expect(map.storageProblem.value).toBeNull()
  })

  it('verknüpft beim Rückgängigmachen zuvor entfernte Schritte erneut, ohne neuere Zuordnungen zu überschreiben', () => {
    const { map, process, document } = importedMap()
    const original = parseBpmn(document.xml).processes
    const ref = original[0]!
    const [one, two] = ref.steps
    const first = map.addDataFlow({ ...map.dataFlows.value[0]!, sourceProcessId: process.id, sourceStepId: one!.id })!
    const second = map.addDataFlow({ ...first })!
    const current = (id: string) => map.dataFlows.value.find(item => item.id === id)!
    const removed = { ...ref, steps: ref.steps.slice(1), connections: [] }
    map.updateProcessesFromDocument(document.id, [removed])
    expect(current(first.id).sourceStepId).toBeUndefined()
    expect(current(second.id).sourceStepId).toBeUndefined()
    map.updateDataFlow(second.id, { sourceStepId: two!.id })
    map.updateProcessesFromDocument(document.id, original, true)
    expect(current(first.id).sourceStepId).toBe(one!.id)
    expect(current(second.id).sourceStepId).toBe(two!.id)
  })

  it('hält externe Ziele und interne Prozessverknüpfungen beim Bearbeiten auseinander', () => {
    const map = useProcessMap()
    const flow = map.dataFlows.value.find(item => item.targetProcessId)!
    const original = { ...flow }
    for (const targetProcessId of ['unbekannt', flow.sourceProcessId]) {
      expect(map.addDataFlow({ ...flow, targetProcessId })).toBeNull()
      expect(map.updateDataFlow(flow.id, { targetProcessId })).toBeNull()
    }
    expect(map.addDataFlow({ ...flow, isExternal: true })).toBeNull()
    expect(map.updateDataFlow(flow.id, { isExternal: true })).toBeNull()
    expect(flow).toEqual(original)
    map.updateDataFlow(flow.id, { isExternal: true, targetProcessId: undefined, direction: 'outbound' })
    expect(flow.isExternal).toBe(true)
    expect(flow.targetProcessId).toBeUndefined()
    expect(map.updateDataFlow(flow.id, { targetProcessId: original.targetProcessId })).toBeNull()
    expect(map.updateDataFlow(flow.id, { direction: 'internal' })).toBeNull()
    expect(map.updateDataFlow(flow.id, { direction: 'inbound' })?.direction).toBe('inbound')
    expect(map.updateDataFlow(flow.id, { isExternal: false, targetProcessId: original.targetProcessId })?.targetProcessId)
      .toBe(original.targetProcessId)
  })

  it('erhält widersprüchliche Altdaten zur ausdrücklichen Korrektur', () => {
    const map = useProcessMap()
    const flow = map.dataFlows.value.find(item => item.targetProcessId)!
    flow.isExternal = true
    const backup = parseBackup(serializeBackup(map.snapshot()))
    expect(backup.dataFlows.find(item => item.id === flow.id)).toEqual(flow)
    expect(flowReview(flow).reasons).toEqual(['Externer Datenfluss mit Zielprozess', 'Richtung bei externem Ziel prüfen'])
    expect(map.updateDataFlow(flow.id, { controlNote: 'Ziel prüfen' })?.controlNote).toBe('Ziel prüfen')
    map.updateDataFlow(flow.id, { isExternal: false })
    expect(flowReview(flow).reasons).toEqual([])
  })

  it('speichert angefangene Texte einschließlich Leerzeichen und bereinigt nur geänderte Listen', () => {
    const map = useProcessMap()
    const flow = map.dataFlows.value[0]!
    const links = flow.linkedPolicyIds
    map.updateDataFlow(flow.id, { controlNote: 'Test \n', label: 'Neu ', dataCategories: [' Test ', 'Test', ''] })
    expect(flow.controlNote).toBe('Test \n')
    expect(flow.label).toBe('Neu ')
    expect(flow.dataCategories).toEqual(['Test'])
    expect(flow.linkedPolicyIds).toBe(links)
    expect(map.updateDataFlow(flow.id, { sourceStepId: 'unbekannt' })).toBeNull()
  })
})

describe('Änderungsvorschau einer Sicherung', () => {
  it('unterscheidet anhand der IDs zwischen neuen, geänderten und entfernten Einträgen', () => {
    const map = useProcessMap()
    const before = parseBackup(serializeBackup(map.snapshot()))
    map.processes.value[0]!.owner = 'Anderes Team'
    map.dataFlows.value[0]!.controlNote = 'Vertraulicher Inhalt'
    map.removeDataFlow(before.dataFlows[1]!.id)
    map.addProcess('Neuer Prozess', '')
    const diff = compareSnapshots(before, map.snapshot())
    expect(diff[0]).toMatchObject({ added: ['Neuer Prozess'], changed: [before.processes[0]!.name], removed: [] })
    expect(diff[1]).toMatchObject({
      total: before.dataFlows.length - 1, added: [], changed: [before.dataFlows[0]!.label], removed: [before.dataFlows[1]!.label]
    })
    expect(JSON.stringify(diff)).not.toMatch(/Anderes Team|Vertraulicher Inhalt/)
  })

  it('ignoriert Zeitstempel und Reihenfolge der Datensätze, erkennt aber XML-Änderungen', () => {
    const map = useProcessMap()
    const { processes, document } = parseBpmn(createBpmn(createDefaultProcesses()))
    map.addImportedProcesses(processes, document)
    const next = parseBackup(serializeBackup(map.snapshot()))
    next.processes.reverse()
    next.bpmnDocuments[0]!.updatedAt = '2026-01-02T03:04:05Z'
    const unchanged = compareSnapshots(map.snapshot(), next)
    for (const group of unchanged) expect(group).toMatchObject({ added: [], changed: [], removed: [] })
    next.bpmnDocuments[0]!.xml += '\n'
    expect(compareSnapshots(map.snapshot(), next)[2]?.changed).toEqual([document.id])
  })
})
