import { processFieldOptions } from '../data/processFields'
import type { BusinessProcess, ProcessStep, WorkflowConnection } from '../composables/useProcessMap'
import { applyBpmnFields, type BpmnUpdate, type stepProperties } from './bpmn'
import type { ProcessSnapshot } from './processBackup'

type StepKey = 'title' | 'description' | keyof ReturnType<typeof stepProperties>
type ConnectionKey = 'label' | 'condition'
type FieldValue = ProcessStep[StepKey] | WorkflowConnection[ConnectionKey]
export type BpmnSource = 'map' | 'bpmn'
export type BpmnField = { key: StepKey | ConnectionKey; map: FieldValue; bpmn: FieldValue }
type Difference<T> = { map: T; fields: BpmnField[] }

export interface BpmnConflict {
  processId: string
  documentId: string
  steps: Difference<ProcessStep>[]
  connections: Difference<WorkflowConnection>[]
}

const stepLabels: Record<StepKey, string> = {
  title: 'Bezeichnung', description: 'Beschreibung', owner: 'Verantwortlich', department: 'Bereich',
  risk: 'Risikostufe', executionMode: 'Aktuelle Ausführung', automationPotential: 'Automatisierungspotenzial',
  humanApproval: 'Manuelle Prüfung', control: 'Kontrollmaßnahme', toolIds: 'Werkzeuge', workflowType: 'Schritttyp'
}
const connectionLabels: Record<ConnectionKey, string> = { label: 'Beschriftung', condition: 'Bedingung' }
export const fieldLabels = { ...stepLabels, ...connectionLabels }
const stepKeys = Object.keys(stepLabels) as StepKey[]
const connectionKeys = Object.keys(connectionLabels) as ConnectionKey[]

function compare<T extends ProcessStep | WorkflowConnection, K extends keyof T & BpmnField['key']>(
  map: T, bpmn: T, keys: K[], changes: Difference<T>[]
) {
  const fields: BpmnField[] = []
  for (const key of keys) {
    const left = map[key] as FieldValue
    const right = bpmn[key] as FieldValue
    if (left === right || (key === 'label' && !left && !right)) continue
    // Ein Komma in einer einzelnen Werkzeugkennung ist keine Listengrenze.
    if (Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((item, index) => item === right[index])) continue
    fields.push({ key, map: left, bpmn: right })
  }
  if (fields.length) changes.push({ map, fields })
}

// Die Struktur ist bereits geprüft. Die Übersicht und die Übernahme nutzen
// dieselben Felder, damit keine Änderung aus der Vorschau herausfällt.
export function compareBpmnFields(
  process: BusinessProcess, steps: Map<string, ProcessStep>, connections: Map<string, WorkflowConnection>
) {
  const changes: BpmnConflict = { processId: process.id, documentId: process.bpmnDocumentId!, steps: [], connections: [] }
  for (const step of process.steps) compare(step, steps.get(step.id)!, stepKeys, changes.steps)
  for (const edge of process.connections) compare(edge, connections.get(edge.id)!, connectionKeys, changes.connections)
  return changes
}

export function mergeBpmnFields(
  next: ProcessSnapshot, conflicts: BpmnConflict[], source: BpmnSource, overrides?: ReadonlyMap<BpmnField, BpmnSource>
) {
  function merge<T extends ProcessStep | WorkflowConnection>(records: T[], differences: Difference<T>[], updates: BpmnUpdate[]) {
    if (!differences.length) return
    const byId = new Map(records.map(record => [record.id, record]))
    for (const item of differences) {
      const record = byId.get(item.map.id)!
      const fields: string[] = []
      for (const field of item.fields) {
        if ((overrides?.get(field) ?? source) === 'map') fields.push(field.key)
        else Object.assign(record, { [field.key]: field.bpmn })
      }
      if (fields.length) updates.push({ record, fields })
    }
  }

  const processes = new Map(next.processes.map(process => [process.id, process]))
  const groups = Map.groupBy(conflicts, item => item.documentId)
  for (const document of next.bpmnDocuments) {
    const changes = groups.get(document.id)
    if (!changes) continue
    const updates: BpmnUpdate[] = []
    for (const change of changes) {
      const process = processes.get(change.processId)!
      merge(process.steps, change.steps, updates)
      merge(process.connections, change.connections, updates)
    }
    if (!updates.length) continue
    document.xml = applyBpmnFields(document.xml, updates)
    document.updatedAt = new Date().toISOString()
  }
}

export function describeField(field: BpmnField, side: BpmnSource) {
  const value = field[side]
  if (typeof value === 'boolean') return value ? 'Ja' : 'Nein'
  if (Array.isArray(value)) return value.map(id => JSON.stringify(id)).join('\n')
  if (!value) return ''
  const options: Partial<Record<BpmnField['key'], Record<string, string>>> = processFieldOptions
  const labels = options[field.key]
  return labels?.[value] ?? value
}
