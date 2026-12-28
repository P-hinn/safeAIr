import { bindProcessStorage, type StorageProblem } from '../utils/processStorage'
import { aiToolCatalog, defaultExecutionMode, modelToolIds, piiTools } from '../data/processTools'
import type { ProcessSnapshot } from '../utils/processBackup'
import { normalizeStringList } from '../utils/processLists'
import { dataFlowLabels } from '../utils/choiceLabels'
import { activityBpmnTypes } from '../utils/bpmnTypes'
import { complexDemoProcesses, defaultDataFlows, defaultProcesses } from '../data/processExamples'
import { buildDefaultConnections, normalizeDataFlow, normalizeProcesses } from '../utils/processMigration'

export { aiToolCatalog }

export type RiskLevel = 'low' | 'medium' | 'high'
export type ProcessStatus = 'active' | 'pilot' | 'planned'
export type ToolStatus = 'active' | 'pilot' | 'planned'
export type WorkflowNodeType = 'trigger' | 'task' | 'ai' | 'decision' | 'approval' | 'end'
export type LandscapeLayer = 'management' | 'core' | 'support'
export type ProcessRelationType = 'handoff' | 'governance' | 'support' | 'data'
export type ExecutionMode = 'manual' | 'rule_automated' | 'ai_assisted' | 'ai_autonomous'
export type AutomationPotential = 'none' | 'partial' | 'full'
export type DemoPreset = 'compact' | 'complex' | 'custom'
export type DataSensitivity = 'unclassified' | 'public' | 'internal' | 'confidential' | 'personal'
export type DataFlowDirection = 'inbound' | 'outbound' | 'internal'
export type DataFlowAiRole = 'ai_input' | 'retrieval_context' | 'ai_output' | 'tool_to_tool' | 'training_or_evaluation'
export type DataFlowControlStatus = 'covered' | 'review_required' | 'blocked'
export const flowMonitoringLabels = {
  expected: 'Erwartet', observed: 'Beobachtet', deviation: 'Abweichung', not_connected: 'Ohne Angabe'
}
export type DataFlowMonitoringStatus = keyof typeof flowMonitoringLabels

export interface ProcessRelation {
  id: string
  targetId: string
  type: ProcessRelationType
  label: string
}

export interface DataFlow {
  id: string
  label: string
  sourceProcessId: string
  targetProcessId?: string
  sourceStepId?: string
  sourceSystem: string
  targetSystem: string
  aiToolId?: string
  dataCategories: string[]
  sensitivity: DataSensitivity
  direction: DataFlowDirection
  aiRole: DataFlowAiRole
  isExternal: boolean
  owner: string
  controlStatus: DataFlowControlStatus
  controlNote: string
  linkedPolicyIds: string[]
  linkedGuardrailIds: string[]
  monitoringStatus: DataFlowMonitoringStatus
}

export type DataFlowPatch = Partial<Omit<DataFlow, 'id' | 'sourceProcessId'>>

export interface WorkflowPosition {
  x: number
  y: number
}

export interface WorkflowConnection {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  label?: string
  condition: 'always' | 'yes' | 'no' | 'fallback'
}

export interface AiTool {
  id: string
  name: string
  vendor: string
  category: 'AI-Modell' | 'Datenschutz' | 'Safety' | 'Moderation' | 'Testing'
  status: ToolStatus
  risk: RiskLevel
  color: string
  initials: string
}

export interface ProcessStep {
  id: string
  parentSubProcessId?: string
  boundary?: {
    attachedToRef: string
    cancelActivity: boolean
    timer?: { kind: 'timeDate' | 'timeDuration' | 'timeCycle'; value: string }
  }
  title: string
  description: string
  owner: string
  department: string
  risk: RiskLevel
  toolIds: string[]
  humanApproval: boolean
  control: string
  workflowType: WorkflowNodeType
  bpmnElementType: string
  executionMode: ExecutionMode
  automationPotential: AutomationPotential
  position: WorkflowPosition
}

export interface BpmnDocument {
  id: string
  xml: string
  processRefs: string[]
  updatedAt: string
}

export interface BusinessProcess {
  id: string
  name: string
  description: string
  owner: string
  status: ProcessStatus
  maturity: number
  volume: string
  landscapeLayer: LandscapeLayer
  domain: string
  relations: ProcessRelation[]
  steps: ProcessStep[]
  connections: WorkflowConnection[]
  bpmnDocumentId?: string
  bpmnProcessRef?: string
}

export interface ProcessMapMetrics {
  activities: number
  governedActivities: number
  automatedActivities: number
  aiActivities: number
  manualActivities: number
  potentialActivities: number
  aiAutonomousActivities: number
  aiHumanApprovalActivities: number
  automationRate: number
  aiShare: number
  automationPotential: number
  aiAutonomy: number
  humanOversight: number
  governanceScore: number
}

export function synchronizeExecutionModeForModelTool(step: ProcessStep, changedToolId: string) {
  if (!modelToolIds.has(changedToolId)) return
  const hasAssignedModel = step.toolIds.some((id) => modelToolIds.has(id))
  if (hasAssignedModel) {
    if (step.executionMode !== 'ai_assisted' && step.executionMode !== 'ai_autonomous') step.executionMode = 'ai_assisted'
    return
  }
  if (step.executionMode === 'ai_assisted' || step.executionMode === 'ai_autonomous') {
    step.executionMode = defaultExecutionMode(step.bpmnElementType, step.toolIds)
  }
}

export const createDefaultProcesses = () => normalizeProcesses(structuredClone(defaultProcesses))
export const createComplexDemoProcesses = () => normalizeProcesses(complexDemoProcesses())
export const createDefaultDataFlows = () => structuredClone(defaultDataFlows)

function complexDemoDataFlows(processes: BusinessProcess[]): DataFlow[] {
  return processes.flatMap((process, index) => {
    const step = process.steps.find(isAiDataFlowStep)
    if (!step) return []
    const external = index % 3 === 0
    return [{
      id: `flow-${process.id}`,
      label: `${process.name}: KI-Datenstrom`,
      sourceProcessId: process.id,
      sourceStepId: step.id,
      sourceSystem: `${process.domain} Fachsystem`,
      targetSystem: external ? 'Freigegebener AI-Anbieter' : 'Interne AI-Plattform',
      aiToolId: step.toolIds.find((id) => modelToolIds.has(id)) || 'gpt-4o',
      dataCategories: ['Vorgangsdaten', 'Fachlicher Kontext'],
      sensitivity: index % 5 === 0 ? 'personal' : 'internal',
      direction: external ? 'outbound' : 'internal',
      aiRole: 'ai_input',
      isExternal: external,
      owner: process.owner,
      controlStatus: index % 7 === 0 ? 'review_required' : 'covered',
      controlNote: index % 7 === 0 ? 'Kontrollwirksamkeit im Demo-Szenario prüfen.' : 'Freigegebener Demo-Datenstrom.',
      linkedPolicyIds: ['standard'],
      linkedGuardrailIds: index % 5 === 0 ? ['presidio', 'safair-guard'] : ['safair-guard'],
      monitoringStatus: 'not_connected'
    } satisfies DataFlow]
  })
}

export function isBpmnActivity(step: ProcessStep): boolean {
  return activityBpmnTypes.has(step.bpmnElementType)
}

export function isAiDataFlowStep(step: ProcessStep): boolean {
  return isBpmnActivity(step) && (
    step.executionMode === 'ai_assisted'
    || step.executionMode === 'ai_autonomous'
    || step.toolIds.some((id) => modelToolIds.has(id))
  )
}

export function missingPiiProtection(flow: DataFlow) {
  return flow.sensitivity === 'personal' && !flow.linkedGuardrailIds.some(id => piiTools.has(id))
}

export function hasOwner(owner: string) {
  return Boolean(owner.trim() && owner.trim() !== 'Noch nicht zugewiesen')
}

export function governanceIssues(step: ProcessStep) {
  const issues: string[] = []
  if (!hasOwner(step.owner)) issues.push('Verantwortung fehlt')
  if (!step.control.trim() || ['Kontrollmaßnahme definieren.', 'Kontrollmaßnahme nach Import prüfen.', 'Kontrollmaßnahme im Review ergänzen.'].includes(step.control.trim())) {
    issues.push('Kontrolle fehlt')
  }
  if (step.risk === 'high' && !step.humanApproval) issues.push('Manuelle Freigabe fehlt')
  return issues
}

export function linksByProcess<T>(items: T[], source: (item: T) => string, target: (item: T) => string | undefined) {
  const index = new Map<string, T[]>()
  function add(id: string, item: T) {
    const list = index.get(id)
    if (list) list.push(item)
    else index.set(id, [item])
  }
  for (const item of items) {
    const from = source(item)
    const to = target(item)
    add(from, item)
    if (to && to !== from) add(to, item)
  }
  return index
}

export function flowsByProcess(dataFlows: DataFlow[]) {
  return linksByProcess(dataFlows, flow => flow.sourceProcessId, flow => flow.targetProcessId)
}

interface TransferSummary {
  firstId: string
  count: number
  classified: boolean
}

// Über diese Zuordnung teilen sich Liste, Karte und Lückenanalyse dieselbe
// fachliche Richtung. Ein Gegenfluss zählt zu einer anderen Übergabe.
export function indexDataFlowTransfers(dataFlows: DataFlow[]) {
  const withInput = new Set<string>()
  const transfers = new Map<string, Map<string, TransferSummary>>()
  for (const flow of dataFlows) {
    if (flow.aiRole === 'ai_input' || flow.aiRole === 'retrieval_context') {
      withInput.add(flow.sourceProcessId)
      if (flow.targetProcessId) withInput.add(flow.targetProcessId)
    }
    const target = flow.targetProcessId
    if (!target) continue
    const targets = transfers.get(flow.sourceProcessId) ?? new Map<string, TransferSummary>()
    const summary = targets.get(target) ?? { firstId: flow.id, count: 0, classified: false }
    summary.count++
    if (flow.sensitivity !== 'unclassified') summary.classified = true
    targets.set(target, summary)
    transfers.set(flow.sourceProcessId, targets)
  }
  return { withInput, transfers }
}

export function calculateProcessMetrics(input: Array<BusinessProcess | ProcessStep>): ProcessMapMetrics {
  let activities = 0
  let manualActivities = 0
  let potentialActivities = 0
  let aiActivities = 0
  let aiAutonomousActivities = 0
  let aiHumanApprovalActivities = 0
  let governed = 0
  for (const entry of input) {
    for (const step of 'steps' in entry ? entry.steps : [entry]) {
      if (!isBpmnActivity(step)) continue
      activities++
      if (!governanceIssues(step).length) governed++
      if (step.executionMode === 'manual') {
        manualActivities++
        if (step.automationPotential === 'partial' || step.automationPotential === 'full') potentialActivities++
      } else if (step.executionMode === 'ai_assisted' || step.executionMode === 'ai_autonomous') {
        aiActivities++
        if (step.executionMode === 'ai_autonomous') aiAutonomousActivities++
        if (step.humanApproval) aiHumanApprovalActivities++
      }
    }
  }
  const automatedActivities = activities - manualActivities
  const percent = (part: number, total: number) => total ? part * 100 / total : 0
  return {
    activities, governedActivities: governed, automatedActivities, aiActivities, manualActivities, potentialActivities,
    aiAutonomousActivities, aiHumanApprovalActivities,
    automationRate: percent(automatedActivities, activities),
    aiShare: percent(aiActivities, activities),
    automationPotential: percent(potentialActivities, manualActivities),
    aiAutonomy: percent(aiAutonomousActivities, aiActivities),
    humanOversight: percent(aiHumanApprovalActivities, aiActivities),
    governanceScore: percent(governed, activities)
  }
}

// Erst bei der Anzeige runden. Ein einzelner fehlender Nachweis darf
// auch bei Hunderten Aktivitäten nicht als vollständige Abdeckung erscheinen.
export function metricPercent(value: number, total: number, suffix = '%') {
  if (!total) return '–'
  const rounded = Math.round(value)
  if (rounded === 0 && value > 0) return '<1' + suffix
  if (rounded === 100 && value < 100) return '>99' + suffix
  return rounded + suffix
}

// Gleichzeitige Eingaben und importierte IDs dürfen keine Referenzen verdoppeln.
function availableId(items: { id: string }[], base: string) {
  if (!items.some(item => item.id === base)) return base
  const used = new Set(items.map(item => item.id))
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) suffix++
  return `${base}-${suffix}`
}

export function useProcessMap() {
  const processes = useState<BusinessProcess[]>('business-processes', createDefaultProcesses)
  const dataFlows = useState<DataFlow[]>('data-flows', createDefaultDataFlows)
  const bpmnDocuments = useState<BpmnDocument[]>('bpmn-documents', () => [])
  const demoPreset = useState<DemoPreset>('process-demo-preset', () => 'compact')
  const storageLoaded = useState<boolean>('business-processes-loaded', () => false)
  const savePending = useState<boolean>('process-save-pending', () => false)

  const storageProblem = useState<StorageProblem>('process-storage-problem', () => null)
  const unreadableMap = useState<string | null>('unreadable-process-map', () => null)

  function snapshot(): ProcessSnapshot {
    return { processes: processes.value, dataFlows: dataFlows.value, bpmnDocuments: bpmnDocuments.value, demoPreset: demoPreset.value }
  }

  function replaceSnapshot(next: ProcessSnapshot) {
    processes.value = next.processes
    dataFlows.value = next.dataFlows
    bpmnDocuments.value = next.bpmnDocuments
    demoPreset.value = next.demoPreset
  }

  function bindStorage() {
    return bindProcessStorage({
      snapshot, replaceSnapshot, storageLoaded, savePending, storageProblem, unreadableMap
    })
  }

  function restoreSnapshot(next: ProcessSnapshot) {
    if (storageProblem.value === 'conflict') throw new Error('Die Karte wurde in einem anderen Tab geändert. Lade die Seite neu.')
    // Nur ein ausdrücklich bestätigter Import darf eine unlesbare Karte ersetzen.
    if (storageProblem.value === 'invalid') storageProblem.value = null
    replaceSnapshot(next)
  }

  const flowLabels = computed(() => dataFlowLabels(dataFlows.value))
  const metrics = computed(() => calculateProcessMetrics(processes.value))
  function markCustom() {
    demoPreset.value = 'custom'
  }

  function toggleTool(step: ProcessStep, toolId: string) {
    const index = step.toolIds.indexOf(toolId)
    if (index >= 0) step.toolIds.splice(index, 1)
    else step.toolIds.push(toolId)
    synchronizeExecutionModeForModelTool(step, toolId)
    markCustom()
  }

  function validFlowTarget(sourceId: string, patch: DataFlowPatch, current?: DataFlow) {
    const target = 'targetProcessId' in patch ? patch.targetProcessId : current?.targetProcessId
    const external = patch.isExternal ?? current?.isExternal
    if (patch.targetProcessId && (patch.targetProcessId === sourceId ||
      !processes.value.some(item => item.id === patch.targetProcessId))) return false
    // Bei Altdaten muss jede Unstimmigkeit einzeln korrigierbar bleiben.
    if (external && target && (patch.isExternal || patch.targetProcessId)) return false
    if (external && (patch.direction ?? current?.direction) === 'internal' && (patch.isExternal || patch.direction)) return false
    return true
  }

  function addDataFlow(input: Omit<DataFlow, 'id'> & { id?: string }) {
    if (!validFlowTarget(input.sourceProcessId, input)) return null
    const id = availableId(dataFlows.value, input.id || `data-flow-${Date.now()}`)
    const source = processes.value.find(process => process.id === input.sourceProcessId)
    if (!source || (input.sourceStepId && !source.steps.some(step => step.id === input.sourceStepId))) return null
    const normalized = normalizeDataFlow({ ...input, id })
    dataFlows.value.push(normalized)
    markCustom()
    return normalized
  }

  // Nur im aktuellen Designer merken. In der Sicherung darf keine
  // Referenz auf einen bereits entfernten Schritt stehen.
  const detachedSteps = new WeakMap<DataFlow, string>()

  function updateDataFlow(id: string, patch: DataFlowPatch) {
    const flow = dataFlows.value.find((item) => item.id === id)
    if (!flow) return null
    // Nur geänderte Felder anfassen. Während des Tippens dürfen Leerzeichen
    // und Zeilenumbrüche nicht durch die Import-Normalisierung verloren gehen.
    const next = { ...patch }
    if (!validFlowTarget(flow.sourceProcessId, next, flow)) return null
    if (next.sourceStepId && !processes.value.find(item => item.id === flow.sourceProcessId)?.steps.some(step => step.id === next.sourceStepId)) return null
    for (const key of ['dataCategories', 'linkedPolicyIds', 'linkedGuardrailIds'] as const) {
      if (key in next) next[key] = normalizeStringList(next[key])
    }
    if ('sourceStepId' in next) detachedSteps.delete(flow)
    Object.assign(flow, next)
    markCustom()
    return flow
  }

  function unlinkPolicy(id: string) {
    if (storageProblem.value) return 0
    let changed = 0
    for (const flow of dataFlows.value) {
      if (!flow.linkedPolicyIds.includes(id)) continue
      flow.linkedPolicyIds = flow.linkedPolicyIds.filter(policyId => policyId !== id)
      if (flow.controlStatus === 'covered') flow.controlStatus = 'review_required'
      changed++
    }
    if (changed) markCustom()
    return changed
  }

  function removeDataFlow(id: string) {
    const index = dataFlows.value.findIndex((flow) => flow.id === id)
    if (index < 0) return false
    dataFlows.value.splice(index, 1)
    markCustom()
    return true
  }

  function addProcess(name: string, owner: string, landscapeLayer: LandscapeLayer = 'support', domain = 'Fachbereich') {
    const id = availableId(processes.value, `process-${Date.now()}`)
    const steps: ProcessStep[] = (['trigger', 'task', 'end'] as const).map((type, index) => ({
      id: `${id}-step-${index + 1}`,
      title: { trigger: 'Start', task: 'Erste Aufgabe', end: 'Ende' }[type],
      description: '',
      owner,
      department: domain || 'Fachbereich',
      risk: type === 'task' ? 'medium' : 'low',
      toolIds: [],
      humanApproval: false,
      control: '',
      workflowType: type,
      bpmnElementType: { trigger: 'bpmn:StartEvent', task: 'bpmn:Task', end: 'bpmn:EndEvent' }[type],
      executionMode: 'manual',
      automationPotential: 'none',
      position: { x: 80 + index * 205, y: type === 'task' ? 140 : 160 }
    }))
    processes.value.push({
      id, name, description: '', owner, status: 'planned', maturity: 0, volume: '',
      landscapeLayer, domain: domain || 'Fachbereich', relations: [], steps,
      connections: buildDefaultConnections(id, steps)
    })
    markCustom()
    return id
  }

  function loadDemoPreset(preset: Exclude<DemoPreset, 'custom'>) {
    processes.value = preset === 'complex' ? createComplexDemoProcesses() : createDefaultProcesses()
    dataFlows.value = preset === 'complex' ? complexDemoDataFlows(processes.value) : createDefaultDataFlows()
    bpmnDocuments.value = []
    demoPreset.value = preset
  }

  function removeProcess(id: string) {
    const removed = processes.value.find(process => process.id === id)
    if (!removed) return
    processes.value = processes.value.filter(process => process.id !== id)
    for (const process of processes.value) {
      process.relations = process.relations.filter(relation => relation.targetId !== id)
    }
    dataFlows.value = dataFlows.value.filter(flow => flow.sourceProcessId !== id && flow.targetProcessId !== id)
    if (removed.bpmnDocumentId && !processes.value.some(process => process.bpmnDocumentId === removed.bpmnDocumentId)) {
      bpmnDocuments.value = bpmnDocuments.value.filter(document => document.id !== removed.bpmnDocumentId)
    }
    markCustom()
  }

  function addImportedProcesses(importedProcesses: BusinessProcess[], document?: BpmnDocument) {
    // IDs vorab für alle Pools reservieren, auch für vorwärts gerichtete Verweise.
    const reserved = new Set(processes.value.map(process => process.id))
    const remap = new Map<string, string>()
    for (const process of importedProcesses) {
      const base = process.id || `imported-process-${Date.now()}`
      let id = base
      let suffix = 2
      while (reserved.has(id)) id = `${base}-${suffix++}`
      remap.set(process.id, id)
      reserved.add(id)
    }
    const importedDataRelations: { process: BusinessProcess; relation: ProcessRelation }[] = []
    const documentClone = document ? JSON.parse(JSON.stringify(document)) as BpmnDocument : null
    if (documentClone) {
      documentClone.id = availableId(bpmnDocuments.value, documentClone.id || `bpmn-document-${Date.now()}`)
      documentClone.updatedAt = new Date().toISOString()
      bpmnDocuments.value.push(documentClone)
    }
    for (const imported of importedProcesses) {
      const clone = JSON.parse(JSON.stringify(imported)) as BusinessProcess
      clone.id = remap.get(imported.id)!
      clone.relations = clone.relations.flatMap(relation => {
        // Beim Wiederaufnehmen eines Pools sind seine Ziele bereits Karten-IDs.
        const targetId = documentClone ? remap.get(relation.targetId) ?? relation.targetId : relation.targetId
        if (!reserved.has(targetId)) return []
        const mapped = { ...relation, targetId }
        if (relation.type !== 'data') return [mapped]
        importedDataRelations.push({ process: clone, relation: mapped })
        return []
      })
      if (documentClone) clone.bpmnDocumentId = documentClone.id
      processes.value.push(clone)
    }
    for (const { process: clone, relation } of importedDataRelations) {
      addDataFlow({
        label: relation.label || 'Importierter Datenfluss',
        sourceProcessId: clone.id,
        targetProcessId: relation.targetId,
        sourceSystem: clone.name,
        targetSystem: processes.value.find((process) => process.id === relation.targetId)?.name || '',
        dataCategories: relation.label ? [relation.label] : [],
        sensitivity: 'unclassified',
        direction: 'internal',
        aiRole: 'ai_output',
        isExternal: false,
        owner: clone.owner,
        controlStatus: 'review_required',
        controlNote: 'Beim BPMN-Import als Datenfluss erkannt; Klassifizierung prüfen.',
        linkedPolicyIds: [],
        linkedGuardrailIds: [],
        monitoringStatus: 'not_connected'
      })
    }
    markCustom()
    return [...remap.values()]
  }

  // Einen neuen oder aus der Karte entfernten Pool im bestehenden Dokument
  // verknüpfen. Bei mehrfach importierten Dateien sind XML-ID und Karten-ID verschieden.
  function attachBpmnProcess(document: BpmnDocument, pool: BusinessProcess) {
    const ref = pool.bpmnProcessRef || pool.id
    if (!document.processRefs.includes(ref) || !bpmnDocuments.value.includes(document)) return
    const members = new Map(processes.value.filter(item => item.bpmnDocumentId === document.id)
      .map(item => [item.bpmnProcessRef || item.id, item.id]))
    if (members.has(ref)) return members.get(ref)
    const relations = pool.relations.flatMap(relation => {
      const targetId = members.get(relation.targetId)
      return targetId ? [{ ...relation, targetId }] : []
    })
    return addImportedProcesses([{ ...pool, bpmnDocumentId: document.id, bpmnProcessRef: ref, relations }])[0]
  }

  function getBpmnDocument(process: BusinessProcess | undefined) {
    if (!process?.bpmnDocumentId) return undefined
    return bpmnDocuments.value.find((document) => document.id === process.bpmnDocumentId)
  }

  function setBpmnDocument(process: BusinessProcess, xml: string, processRefs = [process.bpmnProcessRef || process.id]) {
    let document = getBpmnDocument(process)
    if (!document) {
      document = {
        id: availableId(bpmnDocuments.value, `bpmn-document-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
        xml,
        processRefs,
        updatedAt: new Date().toISOString()
      }
      bpmnDocuments.value.push(document)
      process.bpmnDocumentId = document.id
    } else {
      document.xml = xml
      document.processRefs = processRefs
      document.updatedAt = new Date().toISOString()
    }
    markCustom()
    return document
  }

  function updateProcessesFromDocument(documentId: string, importedProcesses: BusinessProcess[], replay = false) {
    const members = new Map(processes.value.filter(process => process.bpmnDocumentId === documentId)
      .map(process => [process.bpmnProcessRef || process.id, process]))
    const stepIds = new Map<string, Set<string>>()
    for (const imported of importedProcesses) {
      const existing = members.get(imported.bpmnProcessRef || imported.id)
      if (!existing) continue
      stepIds.set(existing.id, new Set(imported.steps.map(step => step.id)))
      existing.steps = imported.steps
      existing.connections = imported.connections
    }
    for (const flow of dataFlows.value) {
      const ids = stepIds.get(flow.sourceProcessId)
      if (!ids) continue
      if (flow.sourceStepId && !ids.has(flow.sourceStepId)) {
        detachedSteps.set(flow, flow.sourceStepId)
        flow.sourceStepId = undefined
      } else {
        const previous = detachedSteps.get(flow)
        if (!previous || !ids.has(previous)) continue
        if (replay && !flow.sourceStepId) flow.sourceStepId = previous
        detachedSteps.delete(flow)
      }
    }
    markCustom()
  }

  function addProcessRelation(
    sourceId: string,
    targetId: string,
    type: Exclude<ProcessRelationType, 'data'>,
    label: string
  ) {
    const source = processes.value.find((process) => process.id === sourceId)
    if (!source || sourceId === targetId || !processes.value.some((process) => process.id === targetId)) return null
    if (source.relations.some(relation => relation.targetId === targetId && relation.type === type)) return null
    const relation: ProcessRelation = {
      id: availableId(source.relations, `${sourceId}-relation-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
      targetId,
      type,
      label: label.trim() || { handoff: 'Prozessübergabe', governance: 'Governance', support: 'Unterstützung' }[type]
    }
    source.relations.push(relation)
    markCustom()
    return relation
  }

  function renameProcessRelation(sourceId: string, relationId: string, label: string) {
    const source = processes.value.find(process => process.id === sourceId)
    const relation = source?.relations.find(item => item.id === relationId)
    const next = label.trim()
    if (!relation || !next || relation.label === next) return false
    relation.label = next
    markCustom()
    return true
  }

  function removeProcessRelation(sourceId: string, relationId: string) {
    const source = processes.value.find(process => process.id === sourceId)
    if (!source) return false
    const index = source.relations.findIndex(relation => relation.id === relationId)
    if (index < 0) return false
    source.relations.splice(index, 1)
    markCustom()
    return true
  }

  return {
    processes,
    dataFlows,
    bpmnDocuments,
    demoPreset,
    storageLoaded,
    savePending,
    storageProblem,
    unreadableMap,
    bindStorage,
    snapshot,
    restoreSnapshot,
    removeProcess,
    tools: aiToolCatalog,
    flowLabels,
    metrics,
    toggleTool,
    addDataFlow,
    updateDataFlow,
    unlinkPolicy,
    removeDataFlow,
    addProcess,
    addImportedProcesses,
    attachBpmnProcess,
    getBpmnDocument,
    setBpmnDocument,
    updateProcessesFromDocument,
    addProcessRelation,
    renameProcessRelation,
    removeProcessRelation,
    loadDemoPreset,
    markCustom
  }
}
