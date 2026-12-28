import {
  aiToolCatalog, governanceIssues, indexDataFlowTransfers, isAiDataFlowStep, isBpmnActivity,
  type BusinessProcess, type DataFlow
} from '../composables/useProcessMap'
import { flowReview, processGaps } from './flowReview'
import { csvTable } from './files'
import { choiceLabels, dataFlowLabels } from './choiceLabels'
import type { FlowPolicyIndex } from './policy'

export interface ActionItem {
  id: string
  level: 'high' | 'medium'
  type: 'Aktivität' | 'Datenfluss' | 'Prozess'
  affectsScore?: boolean
  title: string
  processName: string
  owner: string
  detail: string
  query: { process: string; step?: string; flow?: string; handoff?: string }
}

export function governanceActions(processes: BusinessProcess[], flows: DataFlow[], policies?: FlowPolicyIndex): ActionItem[] {
  const items: ActionItem[] = []
  const byId = new Map(processes.map(process => [process.id, process]))
  const processNames = choiceLabels(processes, process => process.name)
  const flowNames = dataFlowLabels(flows)

  for (const process of processes) {
    const names = choiceLabels(process.steps, step => step.title.trim() || 'Unbenannte Aktivität')
    for (const step of process.steps) {
      if (!isBpmnActivity(step)) continue
      const reasons = governanceIssues(step)
      const affectsScore = reasons.length > 0
      if (step.risk === 'high') {
        const pilots = aiToolCatalog.filter(tool => tool.status === 'pilot' && step.toolIds.includes(tool.id))
        for (const tool of pilots) reasons.push(`Pilotstatus von ${tool.name} prüfen`)
      }
      if (!reasons.length) continue
      items.push({
        id: JSON.stringify([process.id, step.id]), type: 'Aktivität', affectsScore, level: step.risk === 'high' ? 'high' : 'medium',
        title: names.get(step.id)!, processName: processNames.get(process.id)!, owner: step.owner,
        detail: reasons.join(' · '), query: { process: process.id, step: step.id }
      })
    }
  }

  // Alle Gründe pro Datensatz bündeln, auch wenn ein Datenfluss mehrere Lücken hat.
  for (const flow of flows) {
    const { reasons, urgent } = flowReview(flow, policies)
    if (!reasons.length) continue
    items.push({
      id: 'flow-' + flow.id, type: 'Datenfluss', level: urgent ? 'high' : 'medium',
      title: flowNames.get(flow.id)!, processName: processNames.get(flow.sourceProcessId) ?? flow.sourceProcessId, owner: flow.owner,
      detail: reasons.join(' · '), query: { process: flow.sourceProcessId, flow: flow.id }
    })
  }
  for (const gap of processGaps(processes, indexDataFlowTransfers(flows))) {
    if (gap.dataFlowId) continue
    const process = byId.get(gap.processId)
    if (!process) continue
    const step = gap.type === 'ai_without_input' ? process.steps.find(isAiDataFlowStep) : undefined
    items.push({
      id: gap.id, level: gap.priority, title: gap.title, type: 'Prozess',
      processName: processNames.get(process.id)!, owner: process.owner, detail: gap.detail,
      query: { process: gap.processId, step: step?.id, handoff: gap.relationId }
    })
  }
  return items.sort((a, b) => a.level === b.level ? a.processName.localeCompare(b.processName, 'de') : a.level === 'high' ? -1 : 1)
}

const reviewLabels = { unlinked: 'Keine Zuordnung', checked: 'Abgeglichen', unavailable: 'Nicht geprüft' }

export function actionsCsv(items: ActionItem[], review: keyof typeof reviewLabels = 'unavailable') {
  return csvTable([
    ['Priorität', 'Prozess', 'Typ', 'Eintrag', 'Verantwortlich', 'Handlungsbedarf', 'Prozess-ID', 'Schritt-ID', 'Datenfluss-ID', 'Übergabe-ID', 'Policy-Abgleich der Karte'],
    ...items.map(item => [
      item.level === 'high' ? 'Hoch' : 'Normal', item.processName, item.type, item.title, item.owner, item.detail,
      item.query.process, item.query.step ?? '', item.query.flow ?? '', item.query.handoff ?? '', reviewLabels[review]
    ])
  ])
}
