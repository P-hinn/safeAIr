import { z } from 'zod'
import type {
  BpmnDocument, BusinessProcess, ExecutionMode, ProcessStep, WorkflowNodeType
} from '~/composables/useProcessMap'
import { conditionForLabel, createBpmn } from './bpmn'
import { validXmlText } from './xmlText'

const id = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/)
const text = z.string().refine(validXmlText)
const name = text.refine(value => Boolean(value.trim()))

// Auch eine formal erfolgreiche Antwort muss ein speicherbares BPMN-Dokument ergeben.
export const processDraftSchema = z.object({
  name, description: name, owner: text, domain: text,
  landscape_layer: z.enum(['management', 'core', 'support']),
  lanes: z.array(z.object({ id, name })).max(20),
  activities: z.array(z.object({
    id, name, description: text,
    bpmn_element_type: z.enum([
      'startEvent', 'endEvent', 'task', 'userTask', 'manualTask', 'serviceTask',
      'scriptTask', 'businessRuleTask', 'sendTask', 'receiveTask', 'exclusiveGateway',
      'inclusiveGateway', 'parallelGateway', 'subProcess', 'callActivity'
    ]),
    lane_id: id.nullable(),
    execution_mode: z.enum(['manual', 'rule_automated', 'ai_assisted', 'ai_autonomous']),
    automation_potential: z.enum(['none', 'partial', 'full']),
    risk: z.enum(['low', 'medium', 'high']),
    human_approval: z.boolean(), control: text
  })).min(3).max(80),
  flows: z.array(z.object({ id, source: id, target: id, label: text.nullable() })).min(2).max(160),
  assumptions: z.array(text).max(20),
  warnings: z.array(text).max(20)
}).refine(({ activities, lanes, flows }) => {
  const elements = [...activities, ...lanes, ...flows]
  if (new Set(elements.map(item => item.id)).size !== elements.length) return false
  const laneIds = new Set(lanes.map(lane => lane.id))
  if (activities.some(node => node.lane_id !== null && !laneIds.has(node.lane_id))) return false
  const ids = new Set(activities.map(node => node.id))
  if (flows.some(flow => !ids.has(flow.source) || !ids.has(flow.target))) return false
  // Von jedem Schritt muss es einen Weg zum Ende und vom Start dorthin geben.
  function coversGraph(event: 'startEvent' | 'endEvent', from: 'source' | 'target', to: 'source' | 'target') {
    const seen = new Set(activities.filter(node => node.bpmn_element_type === event).map(node => node.id))
    if (flows.some(flow => seen.has(flow[to]))) return false
    const edges = Map.groupBy(flows, flow => flow[from])
    for (const node of seen) {
      for (const edge of edges.get(node) ?? []) seen.add(edge[to])
    }
    return seen.size === ids.size
  }
  return coversGraph('startEvent', 'source', 'target') && coversGraph('endEvent', 'target', 'source')
})

export type AiProcessDraft = z.infer<typeof processDraftSchema>

function slug(value: string) {
  const normalized = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase()
  return normalized || `ki-prozess-${Date.now()}`
}

function workflowType(type: string, mode: ExecutionMode): WorkflowNodeType {
  if (type === 'startEvent') return 'trigger'
  if (type === 'endEvent') return 'end'
  if (type.endsWith('Gateway')) return 'decision'
  if (type === 'userTask' || type === 'manualTask') return 'approval'
  if (mode === 'ai_assisted' || mode === 'ai_autonomous') return 'ai'
  return 'task'
}

export function materializeAiDraft(draft: AiProcessDraft): { process: BusinessProcess; document: BpmnDocument } {
  const processId = `process-${slug(draft.name)}-${Date.now().toString(36)}`
  const laneNames = new Map(draft.lanes.map((lane) => [lane.id, lane.name]))
  const steps: ProcessStep[] = draft.activities.map((activity, index) => ({
    id: activity.id,
    title: activity.name,
    description: activity.description || 'Aus dem KI-Entwurf übernommene Aktivität.',
    owner: draft.owner || 'Noch nicht zugewiesen',
    department: (activity.lane_id && laneNames.get(activity.lane_id)) || draft.domain || 'Fachbereich',
    risk: activity.risk,
    toolIds: [],
    humanApproval: activity.human_approval,
    control: activity.control || 'Kontrollmaßnahme im Review ergänzen.',
    workflowType: workflowType(activity.bpmn_element_type, activity.execution_mode),
    bpmnElementType: `bpmn:${activity.bpmn_element_type.charAt(0).toUpperCase()}${activity.bpmn_element_type.slice(1)}`,
    executionMode: activity.execution_mode,
    automationPotential: activity.automation_potential,
    position: { x: 100 + index * 210, y: 120 }
  }))
  const process: BusinessProcess = {
    id: processId,
    bpmnProcessRef: processId,
    name: draft.name,
    description: draft.description,
    owner: draft.owner || 'Noch nicht zugewiesen',
    status: 'planned',
    maturity: 25,
    volume: 'Volumen noch offen',
    landscapeLayer: draft.landscape_layer,
    domain: draft.domain || 'Geschäftsprozesse',
    relations: [],
    steps,
    connections: draft.flows.map((flow) => ({
      id: flow.id,
      source: flow.source,
      target: flow.target,
      label: flow.label || undefined,
      condition: conditionForLabel(flow.label)
    }))
  }
  const xml = createBpmn([process])
  const document: BpmnDocument = {
    id: `bpmn-document-${processId}`,
    xml,
    processRefs: [processId],
    updatedAt: new Date().toISOString()
  }
  return { process, document }
}
