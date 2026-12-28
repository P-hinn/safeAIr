import type { BpmnDocument, BusinessProcess, ProcessStep } from '../composables/useProcessMap'
import { findBpmnElement, parseXml, SAFAIR_NS, serializeBpmnXml } from './bpmn'

// Die erste Fassung der lokalen Karte mit BPMN-Dokumenten erfasste nur
// die Hauptebene und kannte dort weder Transaktionen noch Ad-hoc-Teilprozesse.
function wasVisible(step: ProcessStep) {
  return !step.parentSubProcessId && step.bpmnElementType !== 'bpmn:Transaction'
    && step.bpmnElementType !== 'bpmn:AdHocSubProcess'
}

function restoreOmittedSteps(process: BusinessProcess, original: BusinessProcess, element: (id: string) => Element | null) {
  const visible = original.steps.filter(wasVisible)
  const stored = new Map(process.steps.map((step, index) => [step.id, { step, index }]))
  if (visible.length !== stored.size || !visible.every(step => stored.has(step.id))) return
  const connections = new Map(process.connections.map(edge => [edge.id, edge]))
  const previous = original.connections.filter(edge => stored.has(edge.source) && stored.has(edge.target))
  if (previous.length !== connections.size || !previous.every(edge => connections.has(edge.id))) return

  // Nur eine exakt passende alte Projektion ergänzen. Einzelne Löschungen
  // oder abweichende Verbindungspunkte blockiert weiterhin die Strukturprüfung.
  process.steps = original.steps.map((step, index) => {
    const current = stored.get(step.id)
    if (!current) return step
    if (current.index !== index && current.step.title === 'Prozessschritt ' + (current.index + 1)
      && element(step.id)?.hasAttribute('name') === false) current.step.title = step.title
    return current.step
  })
  process.connections = original.connections.map(edge => connections.get(edge.id) ?? edge)
}

const formerlyAi = new Set(['bpmn:ServiceTask', 'bpmn:ScriptTask', 'bpmn:BusinessRuleTask'])

type ImportedProcess = { process: BusinessProcess; original: BusinessProcess; steps: Map<string, ProcessStep> }

export function migrateBpmnDocument(document: BpmnDocument, linked: ImportedProcess[]) {
  // Den XML-Baum nur bei einem möglichen Wechsel der früheren Standardwerte einlesen.
  let xml: XMLDocument | undefined
  let changed = false
  function element(id: string) {
    xml ??= parseXml(document.xml)
    return findBpmnElement(xml, id)
  }
  for (const { process, original, steps } of linked) {
    const nested = process.steps.some(step => step.parentSubProcessId)
    if (!nested && process.steps.length < original.steps.length) restoreOmittedSteps(process, original, element)
    for (const step of process.steps) {
      const current = steps.get(step.id)
      if (current?.boundary && !step.boundary) step.boundary = current.boundary
      if (nested) continue
      if (!current || step.workflowType === current.workflowType || step.executionMode !== current.executionMode) continue
      // Früher galt jede technische Aufgabe und jedes Werkzeug pauschal als KI.
      const oldType = formerlyAi.has(current.bpmnElementType) || current.toolIds.length ? 'ai' : 'task'
      if (step.workflowType !== oldType || (current.workflowType !== 'task' && current.workflowType !== 'ai')) continue
      const node = element(step.id)
      if (!node || node.hasAttributeNS(SAFAIR_NS, 'workflowType')) continue
      if (step.risk !== current.risk) {
        const oldRisk = oldType === 'ai' ? 'medium' : 'low'
        if (step.risk !== oldRisk || node.hasAttributeNS(SAFAIR_NS, 'risk')) continue
        // Die frühere Bewertung nicht stillschweigend ändern. Sie wird in
        // der Arbeitskopie explizit, damit sie auch nach einer Bearbeitung gilt.
        node.setAttributeNS(SAFAIR_NS, 'safair:risk', step.risk)
        current.risk = step.risk
        changed = true
      }
      step.workflowType = current.workflowType
    }
  }
  if (xml && changed) document.xml = serializeBpmnXml(xml)
}
