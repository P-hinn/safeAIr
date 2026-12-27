import type {
  BusinessProcess,
  BpmnDocument,
  AutomationPotential,
  ExecutionMode,
  LandscapeLayer,
  ProcessRelation,
  ProcessStatus,
  ProcessStep,
  RiskLevel,
  WorkflowConnection,
  WorkflowNodeType
} from '~/composables/useProcessMap'

const SAFAIR_NS = 'https://safair.local/schema/bpmn'

export interface BpmnImportResult {
  processes: BusinessProcess[]
  warnings: string[]
  document: BpmnDocument
}

export const nodeNames = new Set([
  'startEvent',
  'endEvent',
  'task',
  'userTask',
  'manualTask',
  'serviceTask',
  'scriptTask',
  'businessRuleTask',
  'sendTask',
  'receiveTask',
  'exclusiveGateway',
  'inclusiveGateway',
  'parallelGateway',
  'complexGateway',
  'eventBasedGateway',
  'intermediateCatchEvent',
  'intermediateThrowEvent',
  'boundaryEvent',
  'subProcess',
  'callActivity'
])

function localName(element: Element): string {
  const name = element.localName || element.tagName
  return name.includes(':') ? name.split(':').at(-1) ?? name : name
}

export function elementsByLocalName(root: ParentNode, name: string): Element[] {
  return Array.from(root.querySelectorAll('*')).filter((element) => localName(element) === name)
}

export function directChildren(root: Element, name?: string): Element[] {
  return Array.from(root.children).filter((element) => !name || localName(element) === name)
}

function customAttribute(element: Element, name: string): string {
  return element.getAttributeNS(SAFAIR_NS, name)
    ?? element.getAttribute(`safair:${name}`)
    ?? ''
}

function documentation(element: Element): string {
  // Der Designer synchronisiert bei jedem Tastendruck, auch nach einem Leerzeichen.
  return directChildren(element, 'documentation')[0]?.textContent ?? ''
}

function validStatus(value: string): ProcessStatus {
  return value === 'active' || value === 'pilot' || value === 'planned' ? value : 'planned'
}

function validRisk(value: string, fallback: RiskLevel): RiskLevel {
  return value === 'low' || value === 'medium' || value === 'high' ? value : fallback
}

function validLayer(value: string): LandscapeLayer {
  return value === 'management' || value === 'core' || value === 'support' ? value : 'core'
}

function workflowType(element: Element, toolIds: string[]): WorkflowNodeType {
  const explicit = customAttribute(element, 'workflowType')
  const name = localName(element)
  if (['trigger', 'task', 'ai', 'decision', 'approval', 'end'].includes(explicit)) return explicit as WorkflowNodeType
  if (name === 'startEvent') return 'trigger'
  if (name === 'endEvent') return 'end'
  if (name.endsWith('Gateway')) return 'decision'
  if (name === 'userTask' || name === 'manualTask') return 'approval'
  if (['serviceTask', 'scriptTask', 'businessRuleTask'].includes(name) || toolIds.length) return 'ai'
  return 'task'
}

function bpmnElementType(element: Element): string {
  const name = localName(element)
  return `bpmn:${name.charAt(0).toUpperCase()}${name.slice(1)}`
}

function executionMode(element: Element, toolIds: string[]): ExecutionMode {
  const explicit = customAttribute(element, 'executionMode')
  if (['manual', 'rule_automated', 'ai_assisted', 'ai_autonomous'].includes(explicit)) return explicit as ExecutionMode
  if (toolIds.some((id) => ['gpt-4o', 'claude', 'llama'].includes(id))) return 'ai_assisted'
  if (['serviceTask', 'scriptTask', 'businessRuleTask'].includes(localName(element))) return 'rule_automated'
  return 'manual'
}

function automationPotential(element: Element, mode: ExecutionMode): AutomationPotential {
  const explicit = customAttribute(element, 'automationPotential')
  if (['none', 'partial', 'full'].includes(explicit)) return explicit as AutomationPotential
  return mode === 'manual' ? 'partial' : 'full'
}

function defaultRisk(type: WorkflowNodeType): RiskLevel {
  return type === 'decision' || type === 'approval' ? 'high' : type === 'ai' ? 'medium' : 'low'
}

export function parseNumber(value: string | null, fallback: number) {
  if (!value?.trim()) return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function positionMap(document: XMLDocument) {
  const positions = new Map<string, { x: number; y: number }>()
  for (const shape of elementsByLocalName(document, 'BPMNShape')) {
    const elementId = shape.getAttribute('bpmnElement')
    const bounds = elementsByLocalName(shape, 'Bounds')[0]
    if (!elementId || !bounds) continue
    positions.set(elementId, {
      x: Math.round(parseNumber(bounds.getAttribute('x') ?? '', 0)),
      y: Math.round(parseNumber(bounds.getAttribute('y') ?? '', 0))
    })
  }
  return positions
}

function laneMap(processElement: Element) {
  const departments = new Map<string, string>()
  for (const lane of elementsByLocalName(processElement, 'lane')) {
    const name = lane.getAttribute('name') || 'Fachbereich'
    for (const reference of directChildren(lane, 'flowNodeRef')) {
      const id = reference.textContent?.trim()
      if (id) departments.set(id, name)
    }
  }
  return departments
}

function connectionCondition(element: Element): WorkflowConnection['condition'] {
  const explicit = customAttribute(element, 'condition')
  if (explicit === 'always' || explicit === 'yes' || explicit === 'no' || explicit === 'fallback') return explicit
  const label = (element.getAttribute('name') ?? '').toLowerCase()
  if (/\b(ja|yes|approved|freigegeben)\b/.test(label)) return 'yes'
  if (/\b(nein|no|rejected|abgelehnt)\b/.test(label)) return 'no'
  if (/fallback|fehler|error/.test(label)) return 'fallback'
  return 'always'
}

function processRelations(element: Element): ProcessRelation[] {
  const value = customAttribute(element, 'relations')
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry, index) => {
      if (!entry || typeof entry !== 'object') return []
      const relation = entry as Record<string, unknown>
      const targetId = typeof relation.targetId === 'string' ? relation.targetId : ''
      const type = relation.type
      if (!targetId || !['handoff', 'governance', 'support', 'data'].includes(String(type))) return []
      return [{
        id: typeof relation.id === 'string' && relation.id ? relation.id : `imported-relation-${index + 1}`,
        targetId,
        type: type as ProcessRelation['type'],
        label: typeof relation.label === 'string' ? relation.label : 'Prozessübergabe'
      }]
    })
  } catch {
    return []
  }
}

export function parseBpmn(xml: string, { allowEmpty = false } = {}): BpmnImportResult {
  if (typeof DOMParser === 'undefined') throw new Error('BPMN-Import ist nur im Browser verfügbar.')
  if (/<!DOCTYPE/i.test(xml)) throw new Error('BPMN mit DOCTYPE wird nicht unterstützt.')
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  if (elementsByLocalName(document, 'parsererror').length) {
    throw new Error('Die Datei enthält kein gültiges XML.')
  }

  const ids = new Set<string>()
  for (const element of Array.from(document.querySelectorAll('[id]'))) {
    const id = element.getAttribute('id')!
    if (!id.trim() || ids.has(id)) throw new Error('Alle BPMN-Elemente benötigen eindeutige IDs.')
    ids.add(id)
  }
  const positions = positionMap(document)
  const warnings: string[] = []
  const processes: BusinessProcess[] = []

  for (const [processIndex, processElement] of elementsByLocalName(document, 'process').entries()) {
    const rawProcessId = processElement.getAttribute('id') || `imported-process-${processIndex + 1}`
    const flowElements = directChildren(processElement).filter((element) => nodeNames.has(localName(element)))
    const lanes = laneMap(processElement)
    if (!flowElements.length && !allowEmpty) {
      warnings.push(`${processElement.getAttribute('name') || rawProcessId}: keine unterstützten BPMN-Aktivitäten gefunden.`)
      continue
    }

    const steps: ProcessStep[] = flowElements.map((element, index) => {
      const id = element.getAttribute('id') || `${rawProcessId}-step-${index + 1}`
      const toolIds = customAttribute(element, 'toolIds').split(',').map((item) => item.trim()).filter(Boolean)
      const type = workflowType(element, toolIds)
      const nativeType = bpmnElementType(element)
      const mode = executionMode(element, toolIds)
      const importedPosition = positions.get(id)
      return {
        id,
        title: element.getAttribute('name') ?? `Prozessschritt ${index + 1}`,
        description: documentation(element),
        owner: customAttribute(element, 'owner'),
        department: customAttribute(element, 'department') || lanes.get(id) || 'Fachbereich',
        risk: validRisk(customAttribute(element, 'risk'), defaultRisk(type)),
        toolIds,
        humanApproval: customAttribute(element, 'humanApproval') === 'true',
        control: customAttribute(element, 'control'),
        workflowType: type,
        bpmnElementType: nativeType,
        executionMode: mode,
        automationPotential: automationPotential(element, mode),
        position: importedPosition ?? {
          x: 100 + index * 260,
          y: 120
        }
      }
    })

    const stepIds = new Set(steps.map((step) => step.id))
    const connections: WorkflowConnection[] = directChildren(processElement, 'sequenceFlow').flatMap((element, index) => {
      const source = element.getAttribute('sourceRef') ?? ''
      const target = element.getAttribute('targetRef') ?? ''
      if (!stepIds.has(source) || !stepIds.has(target)) return []
      const condition = connectionCondition(element)
      return [{
        id: element.getAttribute('id') || `${rawProcessId}-flow-${index + 1}`,
        source,
        target,
        sourceHandle: condition === 'yes' || condition === 'no' ? condition : undefined,
        label: element.getAttribute('name') || undefined,
        condition
      }]
    })

    processes.push({
      id: rawProcessId,
      name: processElement.getAttribute('name') || `Importierter Prozess ${processIndex + 1}`,
      description: documentation(processElement),
      owner: customAttribute(processElement, 'owner'),
      status: validStatus(customAttribute(processElement, 'status')),
      maturity: Math.min(100, Math.max(0, Math.round(parseNumber(customAttribute(processElement, 'maturity'), 30)))),
      volume: customAttribute(processElement, 'volume'),
      landscapeLayer: validLayer(customAttribute(processElement, 'landscapeLayer')),
      domain: customAttribute(processElement, 'domain') || 'Importierte Prozesse',
      relations: processRelations(processElement),
      steps,
      connections,
      bpmnProcessRef: rawProcessId
    })
  }

  if (!processes.length) throw new Error('Keine importierbaren BPMN-Prozesse gefunden.')
  const definitions = elementsByLocalName(document, 'definitions')[0]
  const documentId = definitions?.getAttribute('id') || `bpmn-document-${Date.now()}`
  return {
    processes,
    warnings,
    document: {
      id: documentId,
      xml,
      processRefs: processes.map((process) => process.bpmnProcessRef || process.id),
      updatedAt: new Date().toISOString()
    }
  }
}

function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function xmlId(value: string, prefix: string): string {
  const normalized = value.replace(/[^A-Za-z0-9_.-]/g, '_')
  return /^[A-Za-z_]/.test(normalized) ? normalized : `${prefix}_${normalized}`
}

function nodeTag(type: WorkflowNodeType, nativeType?: string): string {
  const fromNative = nativeType?.replace(/^bpmn:/, '')
  if (fromNative && nodeNames.has(fromNative.charAt(0).toLowerCase() + fromNative.slice(1))) {
    return fromNative.charAt(0).toLowerCase() + fromNative.slice(1)
  }
  if (type === 'trigger') return 'startEvent'
  if (type === 'end') return 'endEvent'
  if (type === 'decision') return 'exclusiveGateway'
  if (type === 'approval') return 'userTask'
  if (type === 'ai') return 'serviceTask'
  return 'task'
}

function nodeDimensions(type: WorkflowNodeType, nativeType?: string) {
  if (nativeType === 'bpmn:SubProcess') return { width: 260, height: 150 }
  if (nativeType === 'bpmn:CallActivity') return { width: 180, height: 86 }
  if (type === 'trigger' || type === 'end') return { width: 42, height: 42 }
  if (type === 'decision') return { width: 56, height: 56 }
  return { width: 180, height: 86 }
}

export type Bounds = { x: number; y: number; width: number; height: number }

// Pro Spalte nur parallele Knoten stapeln. Vor und nach einer Verzweigung
// bleiben die Aktivitäten in der Bahn zentriert.
export function arrangeLane(boxes: Bounds[], top: number, minHeight: number) {
  const stacks: { boxes: Bounds[]; right: number; height: number }[] = []
  const gap = 58
  for (const box of boxes.sort((a, b) => a.x - b.x)) {
    let stack = stacks.at(-1)
    if (!stack || box.x >= stack.right + 8) {
      stack = { boxes: [], right: box.x, height: 0 }
      stacks.push(stack)
    }
    stack.right = Math.max(stack.right, box.x + box.width)
    stack.height += box.height + (stack.boxes.length ? gap : 0)
    stack.boxes.push(box)
  }
  const height = Math.max(minHeight, ...stacks.map(stack => stack.height + 80))
  for (const stack of stacks) {
    let y = top + (height - stack.height) / 2
    for (const box of stack.boxes.sort((a, b) => a.y - b.y)) {
      box.y = Math.round(y)
      y += box.height + gap
    }
  }
  return height
}

// Nur für neue Diagramme und explizites Aufräumen. Beim Import bleibt das Original erhalten.
export function sequencePath(source: Bounds, target: Bounds): [number, number][] {
  const sx = source.x + source.width / 2
  const sy = source.y + source.height / 2
  const tx = target.x + target.width / 2
  const ty = target.y + target.height / 2
  const right = source.x + source.width
  const bottom = source.y + source.height
  if (source === target) {
    return [[right, sy], [right + 30, sy], [right + 30, bottom + 26], [sx, bottom + 26], [sx, bottom]]
  }
  if (right < target.x) {
    const mid = (right + target.x) / 2
    return sy === ty
      ? [[right, sy], [target.x, ty]]
      : [[right, sy], [mid, sy], [mid, ty], [target.x, ty]]
  }
  if (Math.abs(sx - tx) < (source.width + target.width) / 2) {
    const from = ty > sy ? bottom : source.y
    const to = ty > sy ? target.y : target.y + target.height
    const mid = (from + to) / 2
    return sx === tx ? [[sx, from], [tx, to]] : [[sx, from], [sx, mid], [tx, mid], [tx, to]]
  }
  // Rücksprung unter den Aktivitäten führen, nicht durch die Beschriftung.
  const targetBottom = target.y + target.height
  const bend = Math.max(bottom, targetBottom) + 26
  return [[sx, bottom], [sx, bend], [tx, bend], [tx, targetBottom]]
}

export function createBpmn(processes: BusinessProcess[]): string {
  if (!processes.length) throw new Error('Keine Prozesse zum Exportieren vorhanden.')
  const processXml: string[] = []
  const diagrams: string[] = []
  const usedIds = new Set<string>()

  const uniqueId = (candidate: string) => {
    let result = candidate
    let suffix = 2
    while (usedIds.has(result)) result = `${candidate}_${suffix++}`
    usedIds.add(result)
    return result
  }

  const processIds = new Map(processes.map((process, index) => [
    process.id, uniqueId(xmlId(process.bpmnProcessRef || process.id, `Process_${index + 1}`))
  ]))
  for (const [processIndex, process] of processes.entries()) {
    const processId = processIds.get(process.id)!
    const relations = process.relations.map(relation => ({ ...relation, targetId: processIds.get(relation.targetId) ?? relation.targetId }))
    const stepIds = new Map(process.steps.map((step, index) => [step.id, uniqueId(xmlId(step.id, `Step_${index + 1}`))]))
    const edgeIds = new Map(process.connections.map((edge, index) => [edge.id, uniqueId(xmlId(edge.id, `Flow_${index + 1}`))]))
    const departments = [...new Set(process.steps.map((step) => step.department || 'Fachbereich'))]
    const laneIds = new Map(departments.map((department, index) => [department, uniqueId(xmlId(`${processId}_Lane_${department}`, `Lane_${index + 1}`))]))
    const positions = new Map(process.steps.map(step => [
      step.id, { ...nodeDimensions(step.workflowType, step.bpmnElementType), ...step.position }
    ]))
    let top = 70
    const lanes = departments.map(department => {
      const boxes = process.steps.filter(step => (step.department || 'Fachbereich') === department)
        .map(step => positions.get(step.id)!)
      const y = departments.length > 1 ? top : Math.min(top, ...boxes.map(box => box.y - 36))
      const height = departments.length > 1
        ? arrangeLane(boxes, y, 180)
        : Math.max(180, ...boxes.map(box => box.y + box.height + 40 - y))
      top = y + height
      return { department, y, height }
    })
    const laneDefinitions = departments.map((department) => [
      `      <bpmn:lane id="${escapeXml(laneIds.get(department))}" name="${escapeXml(department)}">`,
      ...process.steps.filter((step) => (step.department || 'Fachbereich') === department).map((step) => `        <bpmn:flowNodeRef>${escapeXml(stepIds.get(step.id))}</bpmn:flowNodeRef>`),
      '      </bpmn:lane>'
    ].join('\n'))

    const nodes = process.steps.map((step) => {
      const id = stepIds.get(step.id)!
      const incoming = process.connections.filter((edge) => edge.target === step.id).map((edge) => `      <bpmn:incoming>${escapeXml(edgeIds.get(edge.id))}</bpmn:incoming>`)
      const outgoing = process.connections.filter((edge) => edge.source === step.id).map((edge) => `      <bpmn:outgoing>${escapeXml(edgeIds.get(edge.id))}</bpmn:outgoing>`)
      const attributes = [
        `id="${escapeXml(id)}"`,
        `name="${escapeXml(step.title)}"`,
        `safair:workflowType="${step.workflowType}"`,
        `safair:bpmnElementType="${escapeXml(step.bpmnElementType)}"`,
        `safair:executionMode="${step.executionMode}"`,
        `safair:automationPotential="${step.automationPotential}"`,
        `safair:owner="${escapeXml(step.owner)}"`,
        `safair:department="${escapeXml(step.department)}"`,
        `safair:risk="${step.risk}"`,
        `safair:humanApproval="${step.humanApproval}"`,
        `safair:control="${escapeXml(step.control)}"`,
        `safair:toolIds="${escapeXml(step.toolIds.join(','))}"`
      ].join(' ')
      return [
        `    <bpmn:${nodeTag(step.workflowType, step.bpmnElementType)} ${attributes}>`,
        `      <bpmn:documentation>${escapeXml(step.description)}</bpmn:documentation>`,
        ...incoming,
        ...outgoing,
        `    </bpmn:${nodeTag(step.workflowType, step.bpmnElementType)}>`
      ].join('\n')
    })

    const flows = process.connections.flatMap((edge) => {
      const sourceRef = stepIds.get(edge.source)
      const targetRef = stepIds.get(edge.target)
      if (!sourceRef || !targetRef) return []
      const name = edge.label ? ` name="${escapeXml(edge.label)}"` : ''
      return [`    <bpmn:sequenceFlow id="${escapeXml(edgeIds.get(edge.id))}" sourceRef="${escapeXml(sourceRef)}" targetRef="${escapeXml(targetRef)}"${name} safair:condition="${edge.condition}" />`]
    })

    processXml.push([
      `  <bpmn:process id="${escapeXml(processId)}" name="${escapeXml(process.name)}" isExecutable="false" safair:owner="${escapeXml(process.owner)}" safair:status="${process.status}" safair:maturity="${process.maturity}" safair:volume="${escapeXml(process.volume)}" safair:landscapeLayer="${process.landscapeLayer}" safair:domain="${escapeXml(process.domain)}" safair:relations="${escapeXml(JSON.stringify(relations))}">`,
      `    <bpmn:documentation>${escapeXml(process.description)}</bpmn:documentation>`,
      `    <bpmn:laneSet id="${escapeXml(processId)}_LaneSet">`,
      ...laneDefinitions,
      '    </bpmn:laneSet>',
      ...nodes,
      ...flows,
      '  </bpmn:process>'
    ].join('\n'))

    const diagramRight = Math.max(...Array.from(positions.values(), position => position.x + position.width), 600) + 70
    const laneShapes = lanes.map(({ department, y, height }) => [
      `      <bpmndi:BPMNShape id="${escapeXml(laneIds.get(department))}_di" bpmnElement="${escapeXml(laneIds.get(department))}" isHorizontal="true">`,
      `        <dc:Bounds x="30" y="${y}" width="${diagramRight - 30}" height="${height}" />`,
      '      </bpmndi:BPMNShape>'
    ].join('\n'))
    const shapes = process.steps.map((step) => {
      const position = positions.get(step.id)!
      return [
        `      <bpmndi:BPMNShape id="${escapeXml(stepIds.get(step.id))}_di" bpmnElement="${escapeXml(stepIds.get(step.id))}">`,
        `        <dc:Bounds x="${Math.round(position.x)}" y="${Math.round(position.y)}" width="${position.width}" height="${position.height}" />`,
        '      </bpmndi:BPMNShape>'
      ].join('\n')
    })

    const edges = process.connections.flatMap((edge) => {
      const source = positions.get(edge.source)
      const target = positions.get(edge.target)
      if (!source || !target) return []
      return [[
        `      <bpmndi:BPMNEdge id="${escapeXml(edgeIds.get(edge.id))}_di" bpmnElement="${escapeXml(edgeIds.get(edge.id))}">`,
        ...sequencePath(source, target).map(([x, y]) => `        <di:waypoint x="${Math.round(x)}" y="${Math.round(y)}" />`),
        '      </bpmndi:BPMNEdge>'
      ].join('\n')]
    })

    diagrams.push([
      `  <bpmndi:BPMNDiagram id="BPMNDiagram_${processIndex + 1}">`,
      `    <bpmndi:BPMNPlane id="BPMNPlane_${processIndex + 1}" bpmnElement="${escapeXml(processId)}">`,
      ...laneShapes,
      ...shapes,
      ...edges,
      '    </bpmndi:BPMNPlane>',
      '  </bpmndi:BPMNDiagram>'
    ].join('\n'))
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<bpmn:definitions xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:safair="https://safair.local/schema/bpmn" targetNamespace="https://safair.local/bpmn">',
    ...processXml,
    ...diagrams,
    '</bpmn:definitions>',
    ''
  ].join('\n')
}

// Aktualisiert die Kopfdaten, ohne Pools, Erweiterungen oder Wegpunkte aus Fremdsystemen neu aufzubauen.
export function exportBpmnDocument(xml: string, processes: BusinessProcess[]): string {
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  if (elementsByLocalName(document, 'parsererror').length) throw new Error('Das BPMN-Dokument ist ungültig.')
  const refs = new Map(processes.map(process => [process.id, process.bpmnProcessRef || process.id]))
  for (const element of elementsByLocalName(document, 'process')) {
    const process = processes.find(p => refs.get(p.id) === element.getAttribute('id'))
    if (!process) continue
    element.setAttribute('name', process.name)
    const relations = process.relations.map(relation => ({ ...relation, targetId: refs.get(relation.targetId) ?? relation.targetId }))
    for (const key of ['owner', 'status', 'maturity', 'volume', 'landscapeLayer', 'domain'] as const) {
      element.setAttributeNS(SAFAIR_NS, `safair:${key}`, String(process[key]))
    }
    element.setAttributeNS(SAFAIR_NS, 'safair:relations', JSON.stringify(relations))
    let description = directChildren(element, 'documentation')[0]
    if (!description && process.description) {
      description = document.createElementNS(element.namespaceURI, element.prefix ? `${element.prefix}:documentation` : 'documentation')
      element.prepend(description)
    }
    if (description && description.textContent !== process.description) description.textContent = process.description
  }
  return new XMLSerializer().serializeToString(document)
}

// Ein Dokument kann je Prozess ein eigenes Diagramm oder eine gemeinsame Collaboration enthalten.
export function processPlanes(document: XMLDocument) {
  const planes = elementsByLocalName(document, 'BPMNPlane')
  const byProcess = new Map(planes.map(plane => [plane.getAttribute('bpmnElement'), plane]))
  for (const collaboration of elementsByLocalName(document, 'collaboration')) {
    const shared = byProcess.get(collaboration.getAttribute('id'))
    if (!shared) continue
    for (const participant of directChildren(collaboration, 'participant')) {
      const ref = participant.getAttribute('processRef')
      if (ref && !byProcess.has(ref)) byProcess.set(ref, shared)
    }
  }
  return byProcess
}

export function designerDiagram(xml: string, processRef?: string) {
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  const byProcess = processPlanes(document)
  if (!processRef && byProcess.size) return { xml, diagramId: undefined }
  const plane = processRef ? byProcess.get(processRef) : undefined
  if (plane) return { xml, diagramId: plane.parentElement?.getAttribute('id') || undefined }
  // Ohne Diagram Interchange bleiben Semantik und Erweiterungen im Original erhalten.
  // Nur die fehlenden Diagramme und Positionen werden für den Designer ergänzt.
  const processes = parseBpmn(xml, { allowEmpty: true }).processes.filter(process => !byProcess.has(process.id))
  if (processRef && !processes.some(process => process.id === processRef)) {
    throw new Error('Das Dokument enthält den ausgewählten Prozess nicht.')
  }
  const layout = new DOMParser().parseFromString(createBpmn(processes), 'application/xml')
  const diagrams = elementsByLocalName(layout, 'BPMNDiagram')
  const ids = new Set(Array.from(document.querySelectorAll('[id]'), el => el.getAttribute('id')))
  let diagramId: string | undefined
  for (const [index, diagram] of diagrams.entries()) {
    for (const shape of elementsByLocalName(diagram, 'BPMNShape')) {
      if (!ids.has(shape.getAttribute('bpmnElement'))) shape.remove()
    }
    for (const element of [diagram, ...Array.from(diagram.querySelectorAll('[id]'))]) {
      let id = element.getAttribute('id')!
      while (ids.has(id)) id += '_di'
      ids.add(id)
      element.setAttribute('id', id)
    }
    if (processes[index]?.id === processRef) diagramId = diagram.getAttribute('id') || undefined
    document.documentElement.appendChild(document.importNode(diagram, true))
  }
  return { xml: new XMLSerializer().serializeToString(document), diagramId }
}
