import {
  aiToolCatalog, flowMonitoringLabels, hasOwner, missingPiiProtection,
  type BusinessProcess, type DataFlow
} from '../composables/useProcessMap'
import { catalogToolId } from '../data/processTools'
import { choiceLabels, dataFlowLabels } from './choiceLabels'
import { flowReview } from './flowReview'
import { csvTable } from './files'
import type { FlowPolicyIndex } from './policy'

export const dataSensitivityLabel: Record<DataFlow['sensitivity'], string> = {
  unclassified: 'Nicht klassifiziert', public: 'Öffentlich', internal: 'Intern',
  confidential: 'Vertraulich', personal: 'Personenbezogen'
}
export const dataFlowRoleLabel: Record<DataFlow['aiRole'], string> = {
  ai_input: 'AI-Input', retrieval_context: 'Retrieval-Kontext', ai_output: 'AI-Output',
  tool_to_tool: 'Tool-zu-Tool', training_or_evaluation: 'Training / Evaluation'
}
export const dataFlowControlLabel: Record<DataFlow['controlStatus'], string> = {
  covered: 'Abgedeckt', review_required: 'Prüfung erforderlich', blocked: 'Blockiert'
}
export const dataFlowDirectionLabel: Record<DataFlow['direction'], string> = {
  inbound: 'Eingang', outbound: 'Ausgang', internal: 'Intern'
}

const toolNames = new Map(aiToolCatalog.map(tool => [tool.id, tool.name]))
const toolName = (id: string) => toolNames.get(id) ?? id

export function toolReference(id: string) {
  return 'tool:' + catalogToolId(id)
}

// Dieselben Schlüssel für die Verweise im Katalog und die exakte Auswahl im Register.
// Ein gleichnamiger Modell- und Policy-Eintrag darf keine fremden Treffer liefern.
function referenceKeys(flow: DataFlow) {
  const keys = new Set(['monitoring:' + flow.monitoringStatus])
  if (flow.aiToolId) keys.add(toolReference(flow.aiToolId))
  for (const id of flow.linkedGuardrailIds) keys.add(toolReference(id))
  for (const id of flow.linkedPolicyIds) keys.add('policy:' + id)
  return keys
}

export function referenceIndex(flows: DataFlow[]) {
  const index = new Map<string, DataFlow[]>()
  for (const flow of flows) {
    for (const key of referenceKeys(flow)) {
      const bucket = index.get(key) ?? []
      bucket.push(flow)
      index.set(key, bucket)
    }
  }
  return index
}

function policyLabel(catalog: FlowPolicyIndex | undefined, id: string) {
  return catalog?.valid.get(id) ?? catalog?.invalid.get(id) ?? id
}

export function referenceOptions(flows: DataFlow[], catalog?: FlowPolicyIndex) {
  const groups = { Policies: new Map<string, string>(), Werkzeuge: new Map<string, string>(), Monitoring: new Map<string, string>() }
  for (const flow of flows) {
    for (const id of flow.linkedPolicyIds) groups.Policies.set('policy:' + id, policyLabel(catalog, id))
    for (const id of [...flow.linkedGuardrailIds, flow.aiToolId]) {
      if (id) groups.Werkzeuge.set(toolReference(id), toolName(catalogToolId(id)))
    }
    groups.Monitoring.set('monitoring:' + flow.monitoringStatus, flowMonitoringLabels[flow.monitoringStatus])
  }
  return Object.entries(groups).filter(([, options]) => options.size).map(([label, options]) => ({
    label, options: [...options].sort((a, b) => a[1].localeCompare(b[1], 'de'))
  }))
}

export function flowRegister(processes: BusinessProcess[], flows: DataFlow[], catalog?: FlowPolicyIndex) {
  const names = dataFlowLabels(flows)
  const sources = choiceLabels(processes, process => process.name)
  const steps = new Map(processes.map(p => [p.id, choiceLabels(p.steps, step => step.title)]))
  return flows.map(flow => {
    const title = names.get(flow.id)!
    const source = sources.get(flow.sourceProcessId) ?? flow.sourceProcessId
    const target = flow.targetProcessId ? sources.get(flow.targetProcessId) ?? flow.targetProcessId : ''
    const step = flow.sourceStepId ? steps.get(flow.sourceProcessId)?.get(flow.sourceStepId) ?? flow.sourceStepId : ''
    const tool = flow.aiToolId ? toolName(flow.aiToolId) : ''
    const controls = flow.linkedGuardrailIds.map(toolName)
    const linked = flow.linkedPolicyIds.map(id => policyLabel(catalog, id))
    const review = flowReview(flow, catalog)
    const searchable = [
      title, source, step, target, flow.sourceSystem, flow.targetSystem, tool, flow.owner,
      ...flow.dataCategories, ...linked, ...controls, ...flow.linkedPolicyIds, ...flow.linkedGuardrailIds,
      flow.id, flow.sourceProcessId, flow.targetProcessId, flow.sourceStepId, flow.aiToolId
    ].join(' ').toLowerCase()
    return { flow, title, source, target, step, tool, controls, linked, review, searchable, references: referenceKeys(flow), catalogChecked: !!catalog }
  })
}

export type RegisterEntry = ReturnType<typeof flowRegister>[number]
export const registerFilters = {
  all: 'Alle Datenflüsse', open: 'Handlungsbedarf', urgent: 'Hohe Priorität', external: 'Extern',
  personal: 'Personenbezogen', unprotected: 'PII-Schutz fehlt', owner: 'Verantwortung fehlt',
  unlinked: 'Keine Policy zugeordnet', unavailable: 'Policy nicht verfügbar', deviation: 'Abweichung im Monitoring', blocked: 'Blockiert'
}
export type RegisterFilter = keyof typeof registerFilters

export interface RegisterCriteria {
  search: string
  processId: string
  role: 'either' | 'source' | 'target'
  partnerId: string
  filter: RegisterFilter
  reference: string
}

export function filterRegister(rows: RegisterEntry[], {
  search = '', processId, role = 'either', partnerId, filter = 'all', reference
}: Partial<RegisterCriteria> = {}) {
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter(({ flow, review, searchable, references }) => {
    if (processId) {
      // Die fachliche Verbindung ist gerichtet. Das separate Merkmal
      // „Richtung“ eines Datenflusses bezieht sich auf die Organisation.
      const source = role !== 'target' && flow.sourceProcessId === processId && (!partnerId || flow.targetProcessId === partnerId)
      const target = role !== 'source' && flow.targetProcessId === processId && (!partnerId || flow.sourceProcessId === partnerId)
      if (!source && !target) return false
    }
    if (reference && !references.has(reference)) return false
    if (!terms.every(term => searchable.includes(term))) return false
    switch (filter) {
      case 'open': return review.reasons.length > 0
      case 'urgent': return review.urgent
      case 'external': return flow.isExternal
      case 'personal': return flow.sensitivity === 'personal'
      case 'unprotected': return missingPiiProtection(flow)
      case 'owner': return !hasOwner(flow.owner)
      case 'unlinked': return !flow.linkedPolicyIds.length
      case 'unavailable': return review.unavailable
      case 'deviation': return flow.monitoringStatus === 'deviation'
      case 'blocked': return flow.controlStatus === 'blocked'
      default: return true
    }
  })
}

export function registerCsv(items: RegisterEntry[], includeNotes = false) {
  return csvTable([
    ['Datenfluss', 'Quellprozess', 'Aktivität', 'Quellsystem', 'Zielprozess', 'Zielsystem', 'Richtung',
      'Extern', 'KI-Rolle', 'KI-Tool', 'Kategorien', 'Sensitivität', 'Verantwortung', 'Kontrollstatus',
      'Policies', 'Policy-IDs', 'Policy-Abgleich', 'Prüfdienste', 'Monitoring (manuell)', 'Priorität',
      'Handlungsbedarf', 'Datenfluss-ID', 'Quellprozess-ID', 'Schritt-ID', 'Zielprozess-ID',
      ...(includeNotes ? ['Kontrollnotiz'] : [])],
    ...items.map(({ flow, title, source, step, target, tool, controls, linked, review, catalogChecked }) => [
      title, source, step, flow.sourceSystem, target, flow.targetSystem, dataFlowDirectionLabel[flow.direction],
      flow.isExternal ? 'Ja' : 'Nein', dataFlowRoleLabel[flow.aiRole], tool, flow.dataCategories.join(', '),
      dataSensitivityLabel[flow.sensitivity], flow.owner, dataFlowControlLabel[flow.controlStatus],
      linked.join(', '), flow.linkedPolicyIds.join(', '),
      !linked.length ? 'Keine Zuordnung' : !catalogChecked ? 'Nicht geprüft' : review.unavailable ? 'Unvollständig' : 'Vorhanden',
      controls.join(', '), flowMonitoringLabels[flow.monitoringStatus],
      review.urgent ? 'Hoch' : review.reasons.length ? 'Normal' : '', review.reasons.join(' · '),
      flow.id, flow.sourceProcessId, flow.sourceStepId ?? '', flow.targetProcessId ?? '',
      ...(includeNotes ? [flow.controlNote] : [])
    ])
  ])
}
