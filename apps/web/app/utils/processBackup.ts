import { z } from 'zod'
import type { BpmnDocument, BusinessProcess, DataFlow, DemoPreset } from '../composables/useProcessMap'
import { parseBpmn, prepareGeneratedProcess } from './bpmn'
import { compareBpmnFields, mergeBpmnFields, type BpmnConflict, type BpmnField, type BpmnSource } from './bpmnDifferences'
import { migrateBpmnDocument } from './bpmnMigration'
import { processScopes, validateBoundaries } from './bpmnScopes'
import { bpmnNodeTypes } from './bpmnTypes'
import { normalizeStringList } from './processLists'
import { normalizeXmlInput, validXmlText } from './xmlText'

export interface ProcessSnapshot {
  processes: BusinessProcess[]
  dataFlows: DataFlow[]
  bpmnDocuments: BpmnDocument[]
  demoPreset: DemoPreset
}

const unsupportedText = 'Ein Text der Prozesskarte enthält ungültige XML-Zeichen. Bitte prüfe die Datei auf Steuerzeichen.'
const xmlText = z.string().refine(validXmlText, unsupportedText)
const id = xmlText.regex(/\S/)
const strings = z.array(z.string())
const flowValues = strings.transform(normalizeStringList)
const processSchema = z.strictObject({
  id, name: xmlText, description: xmlText, owner: xmlText, volume: xmlText,
  status: z.enum(['active', 'pilot', 'planned']), maturity: z.number(),
  landscapeLayer: z.enum(['management', 'core', 'support']), domain: xmlText,
  bpmnDocumentId: id.optional(), bpmnProcessRef: id.optional(),
  relations: z.array(z.strictObject({
    id, targetId: id, type: z.enum(['handoff', 'governance', 'support']), label: xmlText
  })),
  steps: z.array(z.strictObject({
    id, parentSubProcessId: id.optional(),
    boundary: z.strictObject({
      attachedToRef: id, cancelActivity: z.boolean(),
      timer: z.strictObject({ kind: z.enum(['timeDate', 'timeDuration', 'timeCycle']), value: xmlText }).optional()
    }).optional(),
    title: xmlText, description: xmlText, owner: xmlText, department: xmlText,
    risk: z.enum(['low', 'medium', 'high']), toolIds: z.array(xmlText).transform(normalizeStringList), humanApproval: z.boolean(), control: xmlText,
    workflowType: z.enum(['trigger', 'task', 'ai', 'decision', 'approval', 'end']),
    bpmnElementType: xmlText.refine(type => bpmnNodeTypes.has(type)), executionMode: z.enum(['manual', 'rule_automated', 'ai_assisted', 'ai_autonomous']),
    automationPotential: z.enum(['none', 'partial', 'full']), position: z.strictObject({ x: z.number(), y: z.number() })
  })),
  connections: z.array(z.strictObject({
    id, source: id, target: id, sourceHandle: z.string().nullish(), label: xmlText.optional(),
    condition: z.enum(['always', 'yes', 'no', 'fallback'])
  }))
})

const snapshotSchema = z.strictObject({
  processes: z.array(processSchema),
  dataFlows: z.array(z.strictObject({
    id, label: z.string(), sourceProcessId: id, targetProcessId: id.optional(), sourceStepId: id.optional(),
    sourceSystem: z.string(), targetSystem: z.string(), aiToolId: z.string().optional(), dataCategories: flowValues,
    sensitivity: z.enum(['unclassified', 'public', 'internal', 'confidential', 'personal']),
    direction: z.enum(['inbound', 'outbound', 'internal']),
    aiRole: z.enum(['ai_input', 'retrieval_context', 'ai_output', 'tool_to_tool', 'training_or_evaluation']),
    isExternal: z.boolean(), owner: z.string(), controlStatus: z.enum(['covered', 'review_required', 'blocked']),
    controlNote: z.string(), linkedPolicyIds: flowValues, linkedGuardrailIds: flowValues,
    monitoringStatus: z.enum(['not_connected', 'expected', 'observed', 'deviation'])
  })),
  bpmnDocuments: z.array(z.strictObject({ id, xml: id, processRefs: strings, updatedAt: z.string() })),
  demoPreset: z.enum(['compact', 'complex', 'custom'])
})

function uniqueIds(items: { id: string }[]) {
  const ids = new Set(items.map(item => item.id))
  if (ids.size !== items.length) throw new Error('Doppelte IDs in der Prozesslandkarte.')
  return ids
}

function fieldPath(path: PropertyKey[]) {
  return path.map((key, index) => typeof key === 'number' ? '[' + key + ']' : (index ? '.' : '') + String(key)).join('')
}

// Früher konnte ein Teil der Angaben fehlen. Vor dem Ergänzen von
// Standardwerten die vorhandenen Typen prüfen, insbesondere die Freigaben.
const legacyFlows = z.array(snapshotSchema.shape.dataFlows.element.partial().extend({
  id: z.string().optional(), sourceProcessId: id,
  targetProcessId: z.string().optional(), sourceStepId: z.string().optional()
}))

export function validateLegacyFlows(input: unknown) {
  const result = legacyFlows.safeParse(input)
  if (result.success) return result.data
  const path = fieldPath(['dataFlows', ...(result.error.issues[0]?.path ?? [])])
  throw new Error('Unvollständige oder ungültige Daten in der älteren Prozesskarte. Betroffenes Feld „' + path + '“.')
}

export function validateSnapshot(input: unknown): ProcessSnapshot {
  const parsed = snapshotSchema.safeParse(input)
  if (!parsed.success) {
    const invalid = parsed.error.issues.find(issue => issue.message === unsupportedText) ?? parsed.error.issues[0]
    const path = invalid && fieldPath(invalid.path)
    const message = invalid?.message === unsupportedText ? unsupportedText
      : invalid?.code === 'unrecognized_keys' ? 'Die Prozesskarte enthält nicht unterstützte Felder. Öffne sie mit der passenden Version von safAIr.'
        : 'Die Prozessdaten sind unvollständig oder ungültig.'
    throw new Error(path ? message + ' Betroffenes Feld „' + path + '“.' : message)
  }
  const { processes, bpmnDocuments, dataFlows } = parsed.data
  const processIds = uniqueIds(processes)
  const documents = uniqueIds(bpmnDocuments)
  const stepIds = new Map<string, Map<string, string>>()
  uniqueIds(dataFlows)
  for (const process of processes) {
    const ids = uniqueIds(process.steps)
    uniqueIds(process.connections)
    uniqueIds(process.relations)
    if (process.connections.some(edge => !ids.has(edge.source) || !ids.has(edge.target))
      || process.relations.some(relation => !processIds.has(relation.targetId))
      || (process.bpmnDocumentId && !documents.has(process.bpmnDocumentId))) {
      throw new Error('Eine Prozessverknüpfung verweist auf fehlende Daten.')
    }
    validateBoundaries(process.steps, !!process.bpmnDocumentId)
    if (process.steps.some(step => step.parentSubProcessId)) processScopes(process)
    if (!process.bpmnDocumentId && process.steps.some(step => step.toolIds.some(tool => tool.includes(',')))) {
      throw new Error('Eine Werkzeugkennung enthält das BPMN-Trennzeichen Komma. Betroffener Prozess „' + process.name + '“.')
    }
    // Nur an der validierten Kopie arbeiten und Originaldokumente unverändert lassen.
    stepIds.set(process.id, process.bpmnDocumentId
      ? new Map(process.steps.map(step => [step.id, step.id]))
      : prepareGeneratedProcess(process))
  }
  for (const flow of dataFlows) {
    if (!processIds.has(flow.sourceProcessId) || (flow.targetProcessId && !processIds.has(flow.targetProcessId))
      || (flow.sourceStepId && !stepIds.get(flow.sourceProcessId)?.has(flow.sourceStepId))) {
      throw new Error('Ein Datenfluss verweist auf einen fehlenden Prozess oder Schritt.')
    }
    if (flow.sourceStepId) flow.sourceStepId = stepIds.get(flow.sourceProcessId)!.get(flow.sourceStepId)!
  }
  return parsed.data
}

export function serializeBackup(snapshot: ProcessSnapshot) {
  return JSON.stringify({ format: 'safair-process-map', version: 1, exportedAt: new Date().toISOString(), ...snapshot })
}

const localKeys = Object.keys(snapshotSchema.shape)
function hasLocalKeys(input: unknown) {
  return !!input && typeof input === 'object' && Object.keys(input).length === localKeys.length
    && localKeys.every(key => Object.hasOwn(input, key))
}

export type BpmnCache = Map<string, ReturnType<typeof parseBpmn>>
interface ImportOptions {
  onConflict?: (conflict: BpmnConflict) => void
  onOriginal?: (fields: string[]) => void
  bpmnCache?: BpmnCache
}

export function parseStoredMap(raw: string, options?: ImportOptions) {
  const input = parseMapJson(raw)
  // Ein versionierter Dateiexport ist kein roher Browserstand.
  if (!hasLocalKeys(input)) throw new Error('Das Format der gespeicherten Prozesskarte wird nicht unterstützt.')
  return validateImportedSnapshot(input, options)
}

const editableFields = new Set(['name', 'description', 'owner', 'domain', 'volume', 'title', 'department', 'control', 'label'])

// Nur bei der ausdrücklichen Prüfung einer Kopie des lokalen Speichers.
// Das frisch eingelesene JSON ist unabhängig von der aktuellen Karte.
// Technische IDs, XML-Dokumente und Datenflussnotizen bleiben unangetastet.
function recoverLocalText(input: unknown) {
  const result = snapshotSchema.safeParse(input)
  const fields: string[] = []
  if (result.success) return fields
  for (const issue of result.error.issues) {
    if (issue.message !== unsupportedText || issue.path[0] !== 'processes') continue
    const key = issue.path.at(-1)
    if (typeof key !== 'string' || !editableFields.has(key)) continue
    let record: unknown = input
    for (const segment of issue.path.slice(0, -1)) record = (record as Record<PropertyKey, unknown>)[segment]
    const item = record as Record<string, unknown>
    if (typeof item[key] !== 'string') continue
    const singleLine = !['description', 'title', 'control', 'label'].includes(key)
    item[key] = normalizeXmlInput(item[key], singleLine)
    fields.push(fieldPath(issue.path))
  }
  return fields
}

export function parseMapJson(text: string): unknown {
  try { return JSON.parse(text.replace(/^\uFEFF/, '')) } catch { throw new Error('Die Datei enthält kein gültiges JSON.') }
}

export function parseBackup(text: string, onConflict?: (conflict: BpmnConflict) => void, onOriginal?: (fields: string[]) => void): ProcessSnapshot {
  const input = parseMapJson(text)
  if (input && typeof input === 'object' && 'format' in input && input.format === 'safair-process-map'
    && 'version' in input && input.version === 1) {
    const { format: _format, version: _version, exportedAt: _exportedAt, ...snapshot } = input as Record<string, unknown>
    return validateImportedSnapshot(snapshot, { onConflict })
  }
  // Eine unbekannte oder unvollständige Dateiversion niemals als Rohdaten lesen.
  if (onOriginal && hasLocalKeys(input)) {
    return validateImportedSnapshot(input, { onConflict, onOriginal })
  }
  throw new Error('Bitte eine unterstützte JSON-Sicherung aus safAIr auswählen.')
}

function readDocument(xml: string, cache?: BpmnCache) {
  const parsed = cache?.get(xml) ?? parseBpmn(xml, { allowEmpty: true })
  if (!cache) return parsed
  // Die Migration alter Karten kann Risikostufen und Schritte ergänzen.
  // Jeder Stand braucht dafür seine eigene Kopie.
  cache.set(xml, parsed)
  return structuredClone(parsed)
}

export function validateImportedSnapshot(input: unknown, { onConflict, onOriginal, bpmnCache }: ImportOptions = {}) {
  const fields = onOriginal ? recoverLocalText(input) : undefined
  const snapshot = validateSnapshot(input)
  const members = Map.groupBy(snapshot.processes, process => process.bpmnDocumentId)
  for (const document of snapshot.bpmnDocuments) {
    const parsed = readDocument(document.xml, bpmnCache)
    document.xml = parsed.document.xml
    const source = new Map(parsed.processes.map(process => [process.id, process]))
    const refs = new Set(document.processRefs)
    if (refs.size !== document.processRefs.length || document.processRefs.some(ref => !source.has(ref))) {
      throw new Error('Die Prozessverweise im BPMN-Dokument sind ungültig.')
    }
    // Bei gemeinsamen Dokumenten dürfen entfernte Pools im Original verbleiben.
    // Jeder noch zugeordnete Pool muss eindeutig sein und zum Diagramm passen.
    const linked = (members.get(document.id) ?? []).map(process => {
      const ref = process.bpmnProcessRef || process.id
      const original = source.get(ref)
      if (!original || !refs.delete(ref)) throw new Error('Ein BPMN-Dokument passt nicht zum zugehörigen Prozess.')
      return { process, original, steps: new Map(original.steps.map(step => [step.id, step])) }
    })
    migrateBpmnDocument(document, linked)
    for (const { process, original, steps } of linked) {
      const edges = new Map(original.connections.map(edge => [edge.id, edge]))
      if (process.steps.length !== steps.size || process.steps.some(step =>
        steps.get(step.id)?.bpmnElementType !== step.bpmnElementType
        || steps.get(step.id)?.parentSubProcessId !== step.parentSubProcessId
        || (step.boundary && JSON.stringify(steps.get(step.id)?.boundary) !== JSON.stringify(step.boundary)))
        || process.connections.length !== edges.size || process.connections.some(edge => {
          const native = edges.get(edge.id)
          return !native || native.source !== edge.source || native.target !== edge.target
        })) {
        throw new Error('Schritte oder Verbindungen weichen vom BPMN-Dokument ab. Betroffener Prozess „' + process.name + '“.')
      }
      // Kopfdaten werden separat gepflegt. Bei Schritten und Verbindungen
      // würde die nächste Änderung im Designer dagegen die Karte überschreiben.
      const changes = compareBpmnFields(process, steps, edges)
      if (changes.steps.length || changes.connections.length) {
        if (!onConflict) throw new Error('Widersprüchliche Angaben in Prozesskarte und BPMN-Dokument für „' + process.name + '“.')
        onConflict(changes)
      }
    }
  }
  if (fields) onOriginal?.(fields)
  return snapshot
}

export function reconcileBackup(
  snapshot: ProcessSnapshot, conflicts: BpmnConflict[], source: BpmnSource, overrides?: ReadonlyMap<BpmnField, BpmnSource>
) {
  const next = validateSnapshot(snapshot)
  mergeBpmnFields(next, conflicts, source, overrides)
  // Auch das Ergebnis der gewählten Reparatur muss verlustfrei lesbar sein.
  return validateImportedSnapshot(next)
}

function compareRecords<T extends { id: string }>(
  title: string, before: T[], after: T[], name: (item: T) => string, content: (item: T) => unknown = item => item
) {
  const remaining = new Map(before.map(item => [item.id, item]))
  const added: string[] = []
  const changed: string[] = []
  for (const item of after) {
    const current = remaining.get(item.id)
    if (!current) added.push(name(item))
    else if (JSON.stringify(content(current)) !== JSON.stringify(content(item))) changed.push(name(item))
    remaining.delete(item.id)
  }
  return { title, total: after.length, added, changed, removed: [...remaining.values()].map(name) }
}

export function compareSnapshots(current: ProcessSnapshot, candidate: ProcessSnapshot) {
  // Das Schema liefert unabhängig von der Quelle dieselbe Reihenfolge der Felder.
  // Nur sichtbare Bezeichnungen für die Vorschau übernehmen, keine Notizen oder XML.
  const before = validateSnapshot(current)
  const after = validateSnapshot(candidate)
  return [
    compareRecords('Prozesse', before.processes, after.processes, process => process.name || process.id),
    compareRecords('Datenflüsse', before.dataFlows, after.dataFlows, flow => flow.label || flow.id),
    compareRecords('BPMN-Dokumente', before.bpmnDocuments, after.bpmnDocuments, doc => doc.id, doc => [doc.xml, doc.processRefs])
  ]
}
