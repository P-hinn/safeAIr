// XML verwendet z. B. „serviceTask“, der Modeler und die Karte „bpmn:ServiceTask“.
// Aus derselben Liste bestimmen wir die unterstützten Knoten und die Kennzahlen.
export const subProcessNames = new Set(['subProcess', 'adHocSubProcess', 'transaction'])
const activities = [
  'task', 'userTask', 'manualTask', 'serviceTask', 'scriptTask', 'businessRuleTask',
  'sendTask', 'receiveTask', 'callActivity', ...subProcessNames
]

export const nodeNames = new Set([
  ...activities,
  'startEvent', 'endEvent', 'intermediateCatchEvent', 'intermediateThrowEvent', 'boundaryEvent',
  'exclusiveGateway', 'inclusiveGateway', 'parallelGateway', 'complexGateway', 'eventBasedGateway'
])

export function bpmnTypeForTag(name: string) {
  return 'bpmn:' + name.charAt(0).toUpperCase() + name.slice(1)
}

export const subProcessTypes = new Set(Array.from(subProcessNames, bpmnTypeForTag))
export const activityBpmnTypes = new Set(activities.map(bpmnTypeForTag))
export const bpmnNodeTypes = new Set(Array.from(nodeNames, bpmnTypeForTag))
