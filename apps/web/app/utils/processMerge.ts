import { validateImportedSnapshot, validateSnapshot, type BpmnCache, type ProcessSnapshot } from './processBackup'
import type { BpmnDocument, BusinessProcess, DataFlow } from '../composables/useProcessMap'

export type MergeSide = 'local' | 'saved'
export type MergeChoices = ReadonlyMap<string, MergeSide>
export interface MergeConflict {
  key: string
  id: string
  kind: 'Prozess' | 'Datenfluss' | 'BPMN-Dokument'
  name: string
  localDeleted: boolean
  savedDeleted: boolean
  differences: () => { field: string; local?: string; saved?: string }[]
}
export type MergedMap = { next: ProcessSnapshot; kept: number; incoming: number }

const fieldLabels: Record<keyof BusinessProcess | keyof DataFlow | keyof BpmnDocument, string> = {
  id: 'ID', name: 'Name', description: 'Beschreibung', owner: 'Verantwortung', status: 'Status',
  maturity: 'Reifegrad', volume: 'Volumen', landscapeLayer: 'Ebene', domain: 'Bereich', relations: 'Beziehungen',
  steps: 'Schritte', connections: 'Verbindungen', bpmnDocumentId: 'BPMN-Dokument', bpmnProcessRef: 'BPMN-Prozess',
  label: 'Bezeichnung', sourceProcessId: 'Quellprozess', targetProcessId: 'Zielprozess', sourceStepId: 'Quellaktivität',
  sourceSystem: 'Quellsystem', targetSystem: 'Zielsystem', aiToolId: 'KI-Werkzeug', dataCategories: 'Datenkategorien',
  sensitivity: 'Sensitivität', direction: 'Richtung', aiRole: 'KI-Rolle', isExternal: 'Extern',
  controlStatus: 'Kontrollstatus', controlNote: 'Kontrollnotiz', linkedPolicyIds: 'Policies',
  linkedGuardrailIds: 'Prüfdienste', monitoringStatus: 'Monitoring-Status', xml: 'BPMN-XML',
  processRefs: 'BPMN-Prozesse', updatedAt: 'Geändert am'
}

// Erst nach ausdrücklichem Einblenden der Unterschiede auf Notizen und XML zugreifen.
function differences(local?: object, saved?: object) {
  const here = new Map<string, unknown>(Object.entries(local ?? {}))
  const there = new Map<string, unknown>(Object.entries(saved ?? {}))
  const display = (value: unknown) => {
    if (typeof value === 'string') return value
    if (typeof value === 'boolean') return value ? 'Ja' : 'Nein'
    return JSON.stringify(value, null, 2)
  }
  const result = []
  for (const key of new Set([...here.keys(), ...there.keys()])) {
    if (key === 'id' || key === 'updatedAt' || JSON.stringify(here.get(key)) === JSON.stringify(there.get(key))) continue
    result.push({ field: fieldLabels[key as keyof typeof fieldLabels], local: display(here.get(key)), saved: display(there.get(key)) })
  }
  return result
}

// Ganze Datensätze vergleichen. Einzelne Felder können voneinander abhängen,
// etwa das Ziel und die Richtung eines Datenflusses oder zwei BPMN-Ansichten.
export function combineSnapshots(
  opened: ProcessSnapshot, current: ProcessSnapshot, latest: ProcessSnapshot,
  { bpmnCache, choices }: { bpmnCache?: BpmnCache; choices?: MergeChoices } = {}
): MergedMap | { conflicts: MergeConflict[] } {
  // Das Schema vereinheitlicht die Reihenfolge der Eigenschaften und erzeugt
  // unabhängige Kopien, auch wenn die aktuelle Karte noch reaktiv ist.
  const base = validateSnapshot(opened)
  const local = validateSnapshot(current)
  const saved = validateSnapshot(latest)
  const conflicts: MergeConflict[] = []
  let kept = 0
  let incoming = 0

  function combine<T extends { id: string }>(
    kind: MergeConflict['kind'], original: T[], here: T[], there: T[],
    label: (item: T) => string, content: (item: T) => unknown = item => item
  ): T[] {
    const before = new Map(original.map(item => [item.id, item]))
    const ours = new Map(here.map(item => [item.id, item]))
    const theirs = new Map(there.map(item => [item.id, item]))
    const value = (item?: T) => item && JSON.stringify(content(item))
    const result: T[] = []
    // Reihenfolge des gespeicherten Stands beibehalten, lokale Ergänzungen anhängen.
    for (const id of new Set([...theirs.keys(), ...ours.keys()])) {
      const currentItem = ours.get(id)
      const savedItem = theirs.get(id)
      const currentValue = value(currentItem)
      const savedValue = value(savedItem)
      let chosen = savedItem
      if (currentValue !== savedValue) {
        const originalValue = value(before.get(id))
        let side: MergeSide | undefined
        if (savedValue === originalValue) side = 'local'
        else if (currentValue === originalValue) side = 'saved'
        else {
          const key = JSON.stringify([kind, id])
          side = choices?.get(key)
          if (side !== 'local' && side !== 'saved') {
            conflicts.push({
              kind, key, id, name: label(currentItem ?? savedItem!),
              localDeleted: !currentItem, savedDeleted: !savedItem,
              differences: () => differences(currentItem, savedItem)
            })
            continue
          }
        }
        if (side === 'saved') incoming++
        else {
          kept++
          chosen = currentItem
        }
      }
      if (chosen) result.push(chosen)
    }
    return result
  }

  const processes = combine('Prozess', base.processes, local.processes, saved.processes, item => item.name || item.id)
  const dataFlows = combine('Datenfluss', base.dataFlows, local.dataFlows, saved.dataFlows, item => item.label || item.id)
  // Bei der ersten Bearbeitung erzeugt jeder Tab ein eigenes XML-Dokument.
  // Die abgewählte Kopie darf nicht in der Sicherung verbleiben. Gemeinsame
  // Dokumente und zuvor eigenständige Dateien dagegen vollständig erhalten.
  const linked = new Set([...base.processes, ...local.processes, ...saved.processes].map(item => item.bpmnDocumentId))
  const selected = new Set(processes.map(item => item.bpmnDocumentId))
  const existing = new Set(base.bpmnDocuments.map(doc => doc.id))
  function relevant(here: BpmnDocument[], there: BpmnDocument[]) {
    const shared = new Set(there.map(doc => doc.id))
    return here.filter(({ id }) => !linked.has(id) || selected.has(id) || existing.has(id) || shared.has(id))
  }
  const bpmnDocuments = combine('BPMN-Dokument', base.bpmnDocuments,
    relevant(local.bpmnDocuments, saved.bpmnDocuments), relevant(saved.bpmnDocuments, local.bpmnDocuments),
    doc => doc.id, doc => [doc.xml, doc.processRefs])
  if (conflicts.length) return { conflicts }
  if (bpmnDocuments.some(doc => linked.has(doc.id) && !selected.has(doc.id))) {
    throw new Error('Das BPMN-Dokument würde alle Verknüpfungen zu seinen Prozessen verlieren. Wähle zusammenpassende Fassungen.')
  }
  try {
    const next = validateImportedSnapshot({ processes, dataFlows, bpmnDocuments, demoPreset: kept ? 'custom' : saved.demoPreset }, { bpmnCache })
    return { next, kept, incoming }
  } catch {
    throw new Error('Die Verknüpfungen oder BPMN-Dokumente beider Stände passen nicht zusammen.')
  }
}
