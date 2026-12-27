import {
  aiToolCatalog, analyzeDataFlowGaps, dataFlowIssues, governanceIssues, isAiDataFlowStep, isBpmnActivity, missingPiiProtection,
  type BusinessProcess, type DataFlow
} from '../composables/useProcessMap'
import { csvTable } from './files'

export interface ActionItem {
  id: string
  level: 'high' | 'medium'
  type: 'Aktivität' | 'Datenfluss' | 'Prozess'
  title: string
  processName: string
  owner: string
  detail: string
  query: { process: string; step?: string; flow?: string; handoff?: string }
}

export function governanceActions(processes: BusinessProcess[], flows: DataFlow[], policyIds?: ReadonlySet<string>): ActionItem[] {
  const items: ActionItem[] = []
  const byId = new Map(processes.map(process => [process.id, process]))

  for (const process of processes) {
    for (const step of process.steps.filter(isBpmnActivity)) {
      const reasons = governanceIssues(step)
      if (step.risk === 'high') {
        const pilots = aiToolCatalog.filter(tool => tool.status === 'pilot' && step.toolIds.includes(tool.id))
        for (const tool of pilots) reasons.push(`Pilotstatus von ${tool.name} prüfen`)
      }
      if (!reasons.length) continue
      items.push({
        id: JSON.stringify([process.id, step.id]), type: 'Aktivität', level: step.risk === 'high' ? 'high' : 'medium',
        title: step.title || 'Unbenannte Aktivität', processName: process.name, owner: step.owner,
        detail: reasons.join(' · '), query: { process: process.id, step: step.id }
      })
    }
  }

  // Alle Gründe pro Datensatz bündeln, auch wenn ein Datenfluss mehrere Lücken hat.
  for (const flow of flows) {
    const reasons = dataFlowIssues(flow)
    const missing = policyIds ? flow.linkedPolicyIds.filter(id => !policyIds.has(id)) : []
    if (missing.length) reasons.push(`${missing.length === 1 ? 'Policy fehlt' : 'Policies fehlen'} · ${missing.join(', ')}`)
    if (flow.controlStatus === 'review_required' && !flow.isExternal) reasons.push('Kontrolle prüfen')
    if (flow.monitoringStatus === 'deviation') reasons.push('Abweichung im Monitoring prüfen')
    if (!reasons.length) continue
    const urgent = flow.monitoringStatus === 'deviation' || (flow.isExternal && flow.controlStatus === 'review_required')
      || missingPiiProtection(flow) || (missing.length > 0 && (flow.isExternal || flow.sensitivity === 'personal'))
    items.push({
      id: 'flow-' + flow.id, type: 'Datenfluss', level: urgent ? 'high' : 'medium',
      title: flow.label || 'Unbenannter Datenfluss', processName: byId.get(flow.sourceProcessId)?.name ?? '', owner: flow.owner,
      detail: reasons.join(' · '), query: { process: flow.sourceProcessId, flow: flow.id }
    })
  }
  for (const gap of analyzeDataFlowGaps(processes, flows)) {
    if (gap.dataFlowId) continue
    const process = byId.get(gap.processId)
    if (!process) continue
    const step = gap.type === 'ai_without_input' ? process.steps.find(isAiDataFlowStep) : undefined
    items.push({
      id: gap.id, level: gap.priority, title: gap.title, type: 'Prozess',
      processName: process.name, owner: process.owner, detail: gap.detail,
      query: { process: gap.processId, step: step?.id, handoff: gap.relationId }
    })
  }
  return items.sort((a, b) => a.level === b.level ? a.processName.localeCompare(b.processName, 'de') : a.level === 'high' ? -1 : 1)
}

export function actionsCsv(items: ActionItem[]) {
  return csvTable([
    ['Priorität', 'Prozess', 'Typ', 'Eintrag', 'Verantwortlich', 'Handlungsbedarf', 'Prozess-ID', 'Schritt-ID', 'Datenfluss-ID', 'Übergabe-ID'],
    ...items.map(item => [
      item.level === 'high' ? 'Hoch' : 'Normal', item.processName, item.type, item.title, item.owner, item.detail,
      item.query.process, item.query.step ?? '', item.query.flow ?? '', item.query.handoff ?? ''
    ])
  ])
}
