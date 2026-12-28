import {
  hasOwner, indexDataFlowTransfers, isAiDataFlowStep, missingPiiProtection,
  type BusinessProcess, type DataFlow, type DataFlowPatch
} from '../composables/useProcessMap'
import { dataFlowLabels } from './choiceLabels'
import type { FlowPolicyIndex } from './policy'

export const gapLabels = {
  ai_without_input: 'AI ohne Input-Flow',
  external_uncontrolled: 'Externe Kontrolle',
  personal_unprotected: 'PII-Schutz',
  owner_missing: 'Owner fehlt',
  handoff_unclassified: 'Übergabe unklassifiziert',
  policy_unavailable: 'Policy nicht verfügbar',
  monitoring_deviation: 'Abweichung im Monitoring',
  internal_control: 'Interne Kontrolle',
  documentation: 'Angaben unvollständig'
}
export type DataFlowGapType = keyof typeof gapLabels

export interface DataFlowGap {
  id: string
  type: DataFlowGapType
  priority: 'high' | 'medium'
  processId: string
  dataFlowId?: string
  relationId?: string
  title: string
  detail: string
}

type IssueType = Exclude<DataFlowGapType, 'ai_without_input' | 'handoff_unclassified'>
interface FlowIssue {
  field: keyof DataFlowPatch
  message: string
  type: IssueType
  priority: DataFlowGap['priority']
}

// Derselbe Befund bestimmt Feldsprung, Kartenhinweis, Aufgabe und CSV-Eintrag.
export function flowReview(flow: DataFlow, policies?: FlowPolicyIndex) {
  const issues: FlowIssue[] = []
  function add(field: FlowIssue['field'], message: string, type: IssueType = 'documentation', priority: FlowIssue['priority'] = 'medium') {
    issues.push({ field, message, type, priority })
  }
  if (!flow.dataCategories.length) add('dataCategories', 'Datenkategorien fehlen')
  if (flow.sensitivity === 'unclassified') add('sensitivity', 'Sensitivität nicht klassifiziert')
  if (!hasOwner(flow.owner)) add('owner', 'Owner fehlt', 'owner_missing')
  if (!flow.sourceSystem.trim()) add('sourceSystem', 'Quellsystem fehlt')
  if (!flow.targetSystem.trim() && !flow.targetProcessId) add('targetSystem', 'Ziel fehlt')
  if (flow.targetProcessId === flow.sourceProcessId) add('targetProcessId', 'Quelle und Ziel sind derselbe Prozess')
  if (flow.isExternal && flow.targetProcessId) add('isExternal', 'Externer Datenfluss mit Zielprozess')
  if (flow.isExternal && flow.direction === 'internal') add('direction', 'Richtung bei externem Ziel prüfen')
  if (flow.controlStatus === 'review_required') {
    if (flow.isExternal) add('controlStatus', 'Externe Kontrolle prüfen', 'external_uncontrolled', 'high')
    else add('controlStatus', 'Kontrolle prüfen', 'internal_control')
  }
  if (flow.monitoringStatus === 'deviation') add('monitoringStatus', 'Abweichung im Monitoring prüfen', 'monitoring_deviation', 'high')
  if (missingPiiProtection(flow)) add('linkedGuardrailIds', 'PII-Schutz fehlt', 'personal_unprotected', 'high')
  if (flow.controlStatus === 'blocked' && !flow.controlNote.trim()) add('controlNote', 'Blockiergrund fehlt')

  const missing: string[] = []
  const invalid: string[] = []
  if (policies) {
    for (const id of flow.linkedPolicyIds) {
      if (policies.invalid.has(id)) invalid.push(id)
      else if (!policies.valid.has(id)) missing.push(id)
    }
    const priority = flow.isExternal || flow.sensitivity === 'personal' ? 'high' : 'medium'
    if (invalid.length) add('linkedPolicyIds',
      (invalid.length === 1 ? 'Policy gesperrt' : 'Policies gesperrt') + ' · ' + invalid.map(id => policies.invalid.get(id)).join(', '),
      'policy_unavailable', priority)
    if (missing.length) add('linkedPolicyIds',
      (missing.length === 1 ? 'Policy fehlt' : 'Policies fehlen') + ' · ' + missing.join(', '),
      'policy_unavailable', priority)
  }
  const unavailable = missing.length + invalid.length > 0
  const unchecked = !policies && flow.linkedPolicyIds.length > 0
  const urgent = issues.some(issue => issue.priority === 'high')
  return { issues, reasons: issues.map(issue => issue.message), missing, invalid, unavailable, unchecked, urgent }
}

// Prozesse und fachliche Übergaben können auch ohne zugehörigen Datenfluss offen sein.
export function processGaps(
  processes: BusinessProcess[], { withInput, transfers }: ReturnType<typeof indexDataFlowTransfers>
): DataFlowGap[] {
  const gaps: DataFlowGap[] = []
  for (const process of processes) {
    if (!withInput.has(process.id) && process.steps.some(isAiDataFlowStep)) gaps.push({
      id: `gap-ai-input-${process.id}`,
      type: 'ai_without_input',
      priority: 'medium',
      processId: process.id,
      title: 'AI-Prozess ohne Input-Datenfluss',
      detail: `${process.name} nutzt KI, hat aber keinen dokumentierten Input oder Retrieval-Kontext.`
    })
    for (const relation of process.relations) {
      if (relation.type !== 'handoff') continue
      const transfer = transfers.get(process.id)?.get(relation.targetId)
      if (!transfer?.classified) gaps.push({
        id: 'gap-handoff-' + JSON.stringify([process.id, relation.id]),
        type: 'handoff_unclassified',
        priority: 'medium',
        processId: process.id,
        dataFlowId: transfer?.firstId,
        relationId: relation.id,
        title: 'Prozessübergabe ohne klassifizierte Daten',
        detail: `${relation.label}: Die Übergabe ist fachlich verknüpft, aber noch nicht als Datenfluss klassifiziert.`
      })
    }
  }
  return gaps
}

const titles: Record<IssueType, string> = {
  external_uncontrolled: 'Externer Datenfluss ohne bestätigte Kontrolle',
  personal_unprotected: 'Personenbezogene Daten ohne PII-Schutz',
  owner_missing: 'Datenfluss ohne Owner',
  policy_unavailable: 'Policy nicht verfügbar',
  monitoring_deviation: 'Abweichung im Monitoring',
  internal_control: 'Interne Kontrolle offen',
  documentation: 'Datenfluss unvollständig dokumentiert'
}

interface GapOptions {
  transfers?: ReturnType<typeof indexDataFlowTransfers>
  review?: (flow: DataFlow) => ReturnType<typeof flowReview>
  labels?: ReadonlyMap<string, string>
}

export function analyzeDataFlowGaps(processes: BusinessProcess[], flows: DataFlow[], {
  transfers = indexDataFlowTransfers(flows), review = flowReview, labels = dataFlowLabels(flows)
}: GapOptions = {}): DataFlowGap[] {
  const gaps = processGaps(processes, transfers)
  for (const flow of flows) {
    const { issues } = review(flow)
    if (!issues.length) continue
    // Pro Kategorie höchstens ein Hinweis je Datenfluss, auch bei mehreren fehlenden Angaben.
    for (const [type, group] of Map.groupBy(issues, issue => issue.type)) {
      gaps.push({
        id: JSON.stringify([type, flow.id]), type, processId: flow.sourceProcessId, dataFlowId: flow.id,
        priority: group.some(item => item.priority === 'high') ? 'high' : 'medium',
        title: titles[type], detail: labels.get(flow.id) + ' · ' + group.map(item => item.message).join(' · ')
      })
    }
  }
  return gaps.sort((a, b) => (a.priority === b.priority ? 0 : a.priority === 'high' ? -1 : 1) || a.title.localeCompare(b.title, 'de'))
}
