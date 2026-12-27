import { z } from 'zod'
import type { BpmnDocument, BusinessProcess, DataFlow, DemoPreset } from '../composables/useProcessMap'
import { parseBpmn } from './bpmn'

export interface ProcessSnapshot {
  processes: BusinessProcess[]
  dataFlows: DataFlow[]
  bpmnDocuments: BpmnDocument[]
  demoPreset: DemoPreset
}

const id = z.string().min(1)
const strings = z.array(z.string())
const processSchema = z.object({
  id, name: z.string(), description: z.string(), owner: z.string(), volume: z.string(),
  status: z.enum(['active', 'pilot', 'planned']), maturity: z.number(),
  landscapeLayer: z.enum(['management', 'core', 'support']), domain: z.string(),
  bpmnDocumentId: id.optional(), bpmnProcessRef: id.optional(),
  relations: z.array(z.object({
    id, targetId: id, type: z.enum(['handoff', 'governance', 'support']), label: z.string()
  })),
  steps: z.array(z.object({
    id, title: z.string(), description: z.string(), owner: z.string(), department: z.string(),
    risk: z.enum(['low', 'medium', 'high']), toolIds: strings, humanApproval: z.boolean(), control: z.string(),
    workflowType: z.enum(['trigger', 'task', 'ai', 'decision', 'approval', 'end']),
    bpmnElementType: z.string(), executionMode: z.enum(['manual', 'rule_automated', 'ai_assisted', 'ai_autonomous']),
    automationPotential: z.enum(['none', 'partial', 'full']), position: z.object({ x: z.number(), y: z.number() })
  })),
  connections: z.array(z.object({
    id, source: id, target: id, sourceHandle: z.string().nullish(), label: z.string().optional(),
    condition: z.enum(['always', 'yes', 'no', 'fallback'])
  }))
})

const snapshotSchema = z.object({
  processes: z.array(processSchema),
  dataFlows: z.array(z.object({
    id, label: z.string(), sourceProcessId: id, targetProcessId: id.optional(), sourceStepId: id.optional(),
    sourceSystem: z.string(), targetSystem: z.string(), aiToolId: z.string().optional(), dataCategories: strings,
    sensitivity: z.enum(['unclassified', 'public', 'internal', 'confidential', 'personal']),
    direction: z.enum(['inbound', 'outbound', 'internal']),
    aiRole: z.enum(['ai_input', 'retrieval_context', 'ai_output', 'tool_to_tool', 'training_or_evaluation']),
    isExternal: z.boolean(), owner: z.string(), controlStatus: z.enum(['covered', 'review_required', 'blocked']),
    controlNote: z.string(), linkedPolicyIds: strings, linkedGuardrailIds: strings,
    monitoringStatus: z.enum(['not_connected', 'expected', 'observed', 'deviation'])
  })),
  bpmnDocuments: z.array(z.object({ id, xml: id, processRefs: strings, updatedAt: z.string() })),
  demoPreset: z.enum(['compact', 'complex', 'custom'])
})

function uniqueIds(items: { id: string }[]) {
  const ids = new Set(items.map(item => item.id))
  if (ids.size !== items.length) throw new Error('Doppelte IDs in der Prozesslandkarte.')
  return ids
}

export function validateSnapshot(input: unknown): ProcessSnapshot {
  const parsed = snapshotSchema.safeParse(input)
  if (!parsed.success) throw new Error('Die Prozessdaten sind unvollständig oder ungültig.')
  const { processes, bpmnDocuments, dataFlows } = parsed.data
  const processIds = uniqueIds(processes)
  const documents = uniqueIds(bpmnDocuments)
  const steps = new Map<string, Set<string>>()
  uniqueIds(dataFlows)
  for (const process of processes) {
    const ids = uniqueIds(process.steps)
    steps.set(process.id, ids)
    uniqueIds(process.connections)
    uniqueIds(process.relations)
    if (process.connections.some(edge => !ids.has(edge.source) || !ids.has(edge.target))
      || process.relations.some(relation => !processIds.has(relation.targetId))
      || (process.bpmnDocumentId && !documents.has(process.bpmnDocumentId))) {
      throw new Error('Eine Prozessverknüpfung verweist auf fehlende Daten.')
    }
  }
  for (const flow of dataFlows) {
    if (!processIds.has(flow.sourceProcessId) || (flow.targetProcessId && !processIds.has(flow.targetProcessId))
      || (flow.sourceStepId && !steps.get(flow.sourceProcessId)?.has(flow.sourceStepId))) {
      throw new Error('Ein Datenfluss verweist auf einen fehlenden Prozess oder Schritt.')
    }
  }
  return parsed.data
}

export function serializeBackup(snapshot: ProcessSnapshot) {
  return JSON.stringify({ format: 'safair-process-map', version: 1, exportedAt: new Date().toISOString(), ...snapshot })
}

export function parseBackup(text: string): ProcessSnapshot {
  let input
  try { input = JSON.parse(text) } catch { throw new Error('Die Datei enthält kein gültiges JSON.') }
  if (input?.format !== 'safair-process-map' || input.version !== 1) {
    throw new Error('Bitte eine unterstützte JSON-Sicherung aus safAIr auswählen.')
  }
  const snapshot = validateSnapshot(input)
  for (const document of snapshot.bpmnDocuments) {
    const parsed = parseBpmn(document.xml, { allowEmpty: true })
    const refs = new Set(parsed.document.processRefs)
    if (snapshot.processes.some(p => p.bpmnDocumentId === document.id && !refs.has(p.bpmnProcessRef || p.id))) {
      throw new Error('Ein BPMN-Dokument passt nicht zum zugehörigen Prozess.')
    }
  }
  return snapshot
}
