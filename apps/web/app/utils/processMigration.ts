import type {
  AutomationPotential, BusinessProcess, DataFlow, DataSensitivity, ExecutionMode, LandscapeLayer, ProcessRelation, ProcessStep,
  WorkflowConnection, WorkflowNodeType, WorkflowPosition
} from '../composables/useProcessMap'
import { defaultExecutionMode, modelToolIds, piiTools } from '../data/processTools'
import { normalizeStringList } from './processLists'
import type { BpmnConflict } from './bpmnDifferences'
import { parseMapJson, validateImportedSnapshot, validateLegacyFlows } from './processBackup'

type RawProcessStep = Omit<ProcessStep, 'workflowType' | 'position' | 'bpmnElementType' | 'executionMode' | 'automationPotential'> & {
  workflowType?: WorkflowNodeType
  position?: WorkflowPosition
  bpmnElementType?: string
  executionMode?: ExecutionMode
  automationPotential?: AutomationPotential
  // In Version 4 lagen Datenflüsse noch an den Schritten.
  dataInput?: string
  dataOutput?: string
  dataClassification?: DataSensitivity
  dataBoundary?: 'unknown' | 'internal' | 'approved_external' | 'unapproved_external'
  guardrailAction?: 'not_defined' | 'log' | 'mask' | 'block'
}

export type RawBusinessProcess = Omit<BusinessProcess, 'steps' | 'connections' | 'landscapeLayer' | 'domain' | 'relations'> & {
  landscapeLayer?: LandscapeLayer
  domain?: string
  relations?: ProcessRelation[]
  steps: RawProcessStep[]
  connections?: WorkflowConnection[]
}

type RawDataFlow = Partial<DataFlow> & Pick<DataFlow, 'sourceProcessId'>

function inferWorkflowType(processId: string, step: RawProcessStep, index: number, length: number): WorkflowNodeType {
  if (step.workflowType) return step.workflowType
  if (processId === 'customer-service' && step.id === 'cs-approve') return 'decision'
  if (index === 0) return 'trigger'
  if (index === length - 1) return 'end'
  if (step.risk === 'high' && step.humanApproval) return 'approval'
  if (step.toolIds.some((id) => modelToolIds.has(id))) return 'ai'
  return 'task'
}

function inferBpmnElementType(step: RawProcessStep, workflowType: WorkflowNodeType): string {
  if (step.bpmnElementType) return step.bpmnElementType.startsWith('bpmn:')
    ? step.bpmnElementType
    : `bpmn:${step.bpmnElementType.charAt(0).toUpperCase()}${step.bpmnElementType.slice(1)}`
  if (workflowType === 'trigger') return 'bpmn:StartEvent'
  if (workflowType === 'end') return 'bpmn:EndEvent'
  if (workflowType === 'decision') return 'bpmn:ExclusiveGateway'
  if (workflowType === 'approval') return 'bpmn:UserTask'
  if (workflowType === 'ai') return 'bpmn:ServiceTask'
  return 'bpmn:Task'
}

function inferExecutionMode(step: RawProcessStep, bpmnElementType: string): ExecutionMode {
  return step.executionMode ?? defaultExecutionMode(bpmnElementType, step.toolIds)
}

function inferAutomationPotential(step: RawProcessStep, executionMode: ExecutionMode): AutomationPotential {
  if (step.automationPotential) return step.automationPotential
  return executionMode === 'manual' ? 'partial' : 'full'
}

export function buildDefaultConnections(processId: string, steps: ProcessStep[]): WorkflowConnection[] {
  const linear: WorkflowConnection[] = []
  steps.slice(0, -1).forEach((step, index) => {
    const next = steps[index + 1]
    if (!next) return
    linear.push({
      id: `${processId}-edge-${step.id}-${next.id}`,
      source: step.id,
      target: next.id,
      condition: 'always'
    })
  })

  if (processId !== 'customer-service') return linear

  const decisionIndex = steps.findIndex((step) => step.id === 'cs-approve')
  if (decisionIndex < 1 || decisionIndex >= steps.length - 1) return linear

  const beforeDecision = steps[decisionIndex - 1]
  const decision = steps[decisionIndex]
  const afterDecision = steps[decisionIndex + 1]
  if (!beforeDecision || !decision || !afterDecision) return linear
  return [
    ...linear.filter((edge) => edge.source !== decision.id),
    {
      id: `${processId}-edge-${decision.id}-yes`,
      source: decision.id,
      target: afterDecision.id,
      sourceHandle: 'yes',
      label: 'Freigeben',
      condition: 'yes'
    },
    {
      id: `${processId}-edge-${decision.id}-no`,
      source: decision.id,
      target: beforeDecision.id,
      sourceHandle: 'no',
      label: 'Überarbeiten',
      condition: 'no'
    }
  ]
}

export function normalizeProcesses(input: RawBusinessProcess[]): BusinessProcess[] {
  return input.map((rawProcess) => {
    const steps: ProcessStep[] = rawProcess.steps.map((rawStep, index) => {
      const { dataInput: _dataInput, dataOutput: _dataOutput, dataClassification: _dataClassification, dataBoundary: _dataBoundary, guardrailAction: _guardrailAction, ...baseStep } = rawStep
      const workflowType = inferWorkflowType(rawProcess.id, rawStep, index, rawProcess.steps.length)
      const bpmnElementType = inferBpmnElementType(rawStep, workflowType)
      const executionMode = inferExecutionMode(rawStep, bpmnElementType)
      return {
        ...baseStep,
        workflowType,
        bpmnElementType,
        executionMode,
        automationPotential: inferAutomationPotential(rawStep, executionMode),
        position: rawStep.position ?? { x: 70 + index * 270, y: 150 }
      }
    })

    return {
      ...rawProcess,
      landscapeLayer: rawProcess.landscapeLayer ?? 'core',
      domain: rawProcess.domain ?? 'Geschäftsprozesse',
      relations: (rawProcess.relations ?? []).filter((relation) => relation.type !== 'data').map((relation, index) => ({
        ...relation,
        id: relation.id || `${rawProcess.id}-relation-${index + 1}`
      })),
      steps,
      connections: rawProcess.connections !== undefined
        ? rawProcess.connections.map((edge) => ({ ...edge, condition: edge.condition ?? 'always' }))
        : buildDefaultConnections(rawProcess.id, steps)
    }
  })
}

export function normalizeDataFlow(raw: RawDataFlow, index = 0): DataFlow {
  return {
    id: raw.id || `data-flow-${index + 1}`,
    label: raw.label?.trim() || 'Datenfluss',
    sourceProcessId: raw.sourceProcessId,
    targetProcessId: raw.targetProcessId || undefined,
    sourceStepId: raw.sourceStepId || undefined,
    sourceSystem: raw.sourceSystem?.trim() || '',
    targetSystem: raw.targetSystem?.trim() || '',
    aiToolId: raw.aiToolId?.trim() || undefined,
    dataCategories: normalizeStringList(raw.dataCategories),
    sensitivity: raw.sensitivity ?? 'unclassified',
    direction: raw.direction ?? 'internal',
    aiRole: raw.aiRole ?? 'ai_input',
    isExternal: raw.isExternal ?? false,
    owner: raw.owner?.trim() || '',
    controlStatus: raw.controlStatus ?? 'review_required',
    controlNote: raw.controlNote?.trim() || '',
    linkedPolicyIds: normalizeStringList(raw.linkedPolicyIds),
    linkedGuardrailIds: normalizeStringList(raw.linkedGuardrailIds),
    monitoringStatus: raw.monitoringStatus ?? 'not_connected'
  }
}

function migrateLegacyDataFlows(rawProcesses: RawBusinessProcess[], processes: BusinessProcess[]): DataFlow[] {
  const migrated: RawDataFlow[] = []
  const byId = new Map(processes.map(item => [item.id, item]))
  // Schritt- und Relations-IDs sind nur innerhalb eines Prozesses eindeutig.
  const used = new Set<string>()
  function nextId(reference: string) {
    const base = 'flow-migrated-' + reference
    let id = base
    let suffix = 2
    while (used.has(id)) id = base + '-' + suffix++
    used.add(id)
    return id
  }
  for (const rawProcess of rawProcesses) {
    const process = byId.get(rawProcess.id)!
    for (const rawStep of rawProcess.steps) {
      if (![rawStep.dataInput, rawStep.dataOutput, rawStep.dataClassification, rawStep.dataBoundary, rawStep.guardrailAction].some(Boolean)) continue
      const external = rawStep.dataBoundary === 'approved_external' || rawStep.dataBoundary === 'unapproved_external'
      const action = rawStep.guardrailAction
      const measure = action === 'mask' ? 'Maskieren' : action === 'block' ? 'Blockieren' : action === 'log' ? 'Protokollieren' : ''
      const controls = measure
        ? rawStep.toolIds.filter(id => action === 'mask' ? piiTools.has(id) : id === 'safair-guard' || id === 'llm-guard')
        : []
      migrated.push({
        id: nextId(rawStep.id),
        label: `${rawStep.title} · migrierter Datenstrom`,
        sourceProcessId: process.id,
        sourceStepId: rawStep.id,
        sourceSystem: rawStep.dataInput || '',
        targetSystem: external ? 'Externer AI-Dienst' : rawStep.dataOutput || 'Internes Zielsystem',
        aiToolId: rawStep.toolIds.find((id) => modelToolIds.has(id)),
        dataCategories: [rawStep.dataInput, rawStep.dataOutput].filter(Boolean) as string[],
        sensitivity: rawStep.dataClassification || 'unclassified',
        direction: external ? 'outbound' : 'internal',
        aiRole: 'ai_input',
        isExternal: external,
        owner: rawStep.owner,
        controlStatus: controls.length && rawStep.dataBoundary !== 'unapproved_external' ? 'covered' : 'review_required',
        controlNote: measure
          ? 'Am bisherigen Prozessschritt war „' + measure + '“ dokumentiert.'
          : 'Am bisherigen Prozessschritt war keine bekannte Maßnahme dokumentiert.',
        linkedPolicyIds: [],
        linkedGuardrailIds: controls,
        monitoringStatus: 'not_connected'
      })
    }
    for (const relation of rawProcess.relations ?? []) {
      if (relation.type !== 'data') continue
      migrated.push({
        id: nextId(relation.id || process.id),
        label: relation.label || 'Migrierter Prozess-Datenfluss',
        sourceProcessId: process.id,
        targetProcessId: relation.targetId,
        sourceSystem: process.name,
        targetSystem: byId.get(relation.targetId)?.name || '',
        dataCategories: relation.label ? [relation.label] : [],
        sensitivity: 'unclassified',
        direction: 'internal',
        aiRole: 'ai_output',
        isExternal: false,
        owner: process.owner,
        controlStatus: 'review_required',
        controlNote: 'Aus einer unstrukturierten Datenfluss-Verbindung migriert.',
        linkedPolicyIds: [],
        linkedGuardrailIds: [],
        monitoringStatus: 'not_connected'
      })
    }
  }
  return migrated.map(normalizeDataFlow)
}

// Eine alte Karte erst nach Prüfung aller Verknüpfungen als v5 schreiben.
// Ein fehlendes Register unterscheidet sich von einem absichtlich geleerten.
export function migrateLegacyMap(
  raw: string, onConflict?: (conflict: BpmnConflict) => void, onOriginal?: (fields: string[]) => void
) {
  const parsed = parseMapJson(raw)
  if (!parsed || typeof parsed !== 'object' || 'version' in parsed || 'format' in parsed) {
    throw new Error('Das Format der älteren Prozesskarte wird nicht unterstützt.')
  }
  const input: Record<string, unknown> = Array.isArray(parsed) ? { processes: parsed } : { ...parsed }
  const original = input.processes
  const invalid = 'Die Angaben der älteren Prozesskarte sind unvollständig oder ungültig.'
  if (!Array.isArray(original)) throw new Error(invalid)
  let processes: BusinessProcess[]
  let dataFlows: DataFlow[]
  try {
    processes = normalizeProcesses(original)
    dataFlows = input.dataFlows === undefined
      ? migrateLegacyDataFlows(original, processes)
      : validateLegacyFlows(input.dataFlows).map(normalizeDataFlow)
  } catch (reason) {
    // Die alte Prozessstruktur war nicht typisiert. Keine internen
    // Fehlermeldungen oder Inhalte aus einzelnen Feldern anzeigen.
    if (reason instanceof TypeError) throw new Error(invalid)
    throw reason
  }
  return validateImportedSnapshot({
    processes, dataFlows,
    bpmnDocuments: input.bpmnDocuments ?? [],
    demoPreset: input.demoPreset ?? 'custom'
  }, { onConflict, onOriginal })
}
