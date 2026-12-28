import { activityBpmnTypes, subProcessTypes } from './bpmnTypes'
import type { BusinessProcess, ProcessStep, WorkflowConnection } from '../composables/useProcessMap'

// Ein Randereignis gehört zu einer Aktivität auf derselben Ebene. Ältere
// Karten können die Zuordnung noch ausschließlich in der XML-Datei enthalten.
export function validateBoundaries(steps: ProcessStep[], hasDocument = false) {
  if (!steps.some(step => step.boundary || step.bpmnElementType === 'bpmn:BoundaryEvent')) return
  const byId = new Map(steps.map(step => [step.id, step]))
  for (const step of steps) {
    const event = step.bpmnElementType === 'bpmn:BoundaryEvent'
    if (!step.boundary && (!event || hasDocument)) continue
    const host = step.boundary && byId.get(step.boundary.attachedToRef)
    if (!event || !host || !activityBpmnTypes.has(host.bpmnElementType) || host.parentSubProcessId !== step.parentSubProcessId) {
      throw new Error('Das Randereignis „' + step.id + '“ benötigt eine Aktivität auf derselben Ebene.')
    }
  }
}

interface Scope {
  steps: ProcessStep[]
  connections: WorkflowConnection[]
}

// Die Karte führt alle Aktivitäten eines Prozesses in einer Liste. Im BPMN
// gehören Schritte und Sequenzflüsse jeweils zu genau einer Ebene.
export function processScopes({ steps, connections }: Pick<BusinessProcess, 'steps' | 'connections'>) {
  const scopes = new Map<string | undefined, Scope>()
  if (!steps.some(step => step.parentSubProcessId)) {
    scopes.set(undefined, { steps, connections })
    return scopes
  }
  const byId = new Map(steps.map(step => [step.id, step]))
  const invalid = 'Die Zuordnung zum BPMN-Teilprozess ist ungültig.'
  scopes.set(undefined, { steps: [], connections: [] })
  for (const step of steps) {
    const parent = step.parentSubProcessId
    if (parent && !subProcessTypes.has(byId.get(parent)?.bpmnElementType ?? '')) throw new Error(invalid)
    if (!scopes.has(parent)) scopes.set(parent, { steps: [], connections: [] })
    scopes.get(parent)!.steps.push(step)
  }
  // Ein Kreis ist von der Hauptebene aus nicht erreichbar.
  const reachable = new Set<string | undefined>([undefined])
  for (const parent of reachable) {
    for (const step of scopes.get(parent)!.steps) {
      if (scopes.has(step.id)) reachable.add(step.id)
    }
  }
  if (reachable.size !== scopes.size) throw new Error(invalid)
  for (const edge of connections) {
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (!source || !target || source.parentSubProcessId !== target.parentSubProcessId) throw new Error(invalid)
    scopes.get(source.parentSubProcessId)!.connections.push(edge)
  }
  return scopes
}
