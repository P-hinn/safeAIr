import { defaultExecutionMode } from '../data/processTools'
import { arrangeLane, arrangeGeneratedSteps, generatedGeometry, sequencePath } from './bpmnGeometry'
import { processScopes, validateBoundaries } from './bpmnScopes'
import { bpmnTypeForTag, nodeNames, subProcessNames } from './bpmnTypes'
import { normalizeStringList } from './processLists'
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

export const SAFAIR_NS = 'https://safair.local/schema/bpmn'
const BPMN_NS = 'http://www.omg.org/spec/BPMN/20100524/MODEL'

const BPMN_DI_NS = 'http://www.omg.org/spec/BPMN/20100524/DI'
const DC_NS = 'http://www.omg.org/spec/DD/20100524/DC'
export const DI_NS = 'http://www.omg.org/spec/DD/20100524/DI'
const bpmnNamespaces = new Set([BPMN_NS, BPMN_DI_NS, DC_NS, DI_NS])

export interface BpmnImportResult {
  processes: BusinessProcess[]
  warnings: string[]
  document: BpmnDocument
}

// Erweiterungen können dieselben Elementnamen wie BPMN und Diagram Interchange nutzen.
// Maßgeblich ist die URI des Namensraums, unabhängig vom gewählten XML-Präfix.
function namespaceFor(name: string) {
  if (name.startsWith('BPMN')) return BPMN_DI_NS
  if (name === 'Bounds') return DC_NS
  if (name === 'waypoint') return DI_NS
  return BPMN_NS
}

export function bpmnElements(root: Document | Element, name: string): Element[] {
  return Array.from(root.getElementsByTagNameNS(namespaceFor(name), name))
}

// Erweiterungen verwenden oft eigene Feld-IDs. Bei einer Kollision liefert
// getElementById den ersten Treffer, auch wenn dieser zum Fremdsystem gehört.
export function findBpmnElement(document: XMLDocument, id: string) {
  const match = document.getElementById(id)
  if (!match || match.namespaceURI === BPMN_NS) return match
  return bpmnElements(document, '*').find(element => element.id === id) ?? null
}

export function directChildren(root: Element, name = ''): Element[] {
  const namespace = namespaceFor(name)
  return Array.from(root.children).filter(element => element.namespaceURI === namespace && (!name || element.localName === name))
}

export function parseXml(xml: string): XMLDocument {
  if (typeof DOMParser === 'undefined') throw new Error('BPMN-Import ist nur im Browser verfügbar.')
  if (/<!DOCTYPE/i.test(xml)) throw new Error('BPMN mit DOCTYPE wird nicht unterstützt.')
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  if (document.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('Die Datei enthält kein gültiges XML.')
  return document
}

function customAttribute(element: Element, name: string, fallback = ''): string {
  // Ein explizit geleertes Feld darf beim Einlesen nicht wieder mit einem
  // Vorschlag aus dem ursprünglichen BPMN-Dokument befüllt werden.
  return element.getAttributeNS(SAFAIR_NS, name) ?? fallback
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

function workflowType(element: Element, mode: ExecutionMode): WorkflowNodeType {
  const explicit = customAttribute(element, 'workflowType')
  const name = element.localName
  if (['trigger', 'task', 'ai', 'decision', 'approval', 'end'].includes(explicit)) return explicit as WorkflowNodeType
  if (name === 'startEvent') return 'trigger'
  if (name === 'endEvent') return 'end'
  if (name.endsWith('Gateway')) return 'decision'
  if (name === 'userTask' || name === 'manualTask') return 'approval'
  if (mode === 'ai_assisted' || mode === 'ai_autonomous') return 'ai'
  return 'task'
}

function executionMode(element: Element, type: string, toolIds: string[]): ExecutionMode {
  const explicit = customAttribute(element, 'executionMode')
  if (['manual', 'rule_automated', 'ai_assisted', 'ai_autonomous'].includes(explicit)) return explicit as ExecutionMode
  return defaultExecutionMode(type, toolIds)
}

function automationPotential(element: Element, mode: ExecutionMode): AutomationPotential {
  const explicit = customAttribute(element, 'automationPotential')
  if (['none', 'partial', 'full'].includes(explicit)) return explicit as AutomationPotential
  return mode === 'manual' ? 'partial' : 'full'
}

function defaultRisk(type: WorkflowNodeType, mode: ExecutionMode): RiskLevel {
  return type === 'decision' || type === 'approval' ? 'high' : type === 'ai' || mode !== 'manual' ? 'medium' : 'low'
}

export function parseNumber(value: string | null, fallback: number) {
  if (!value?.trim()) return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function positionMap(document: XMLDocument) {
  const positions = new Map<string, { x: number; y: number }>()
  for (const shape of bpmnElements(document, 'BPMNShape')) {
    const elementId = shape.getAttribute('bpmnElement')
    const bounds = directChildren(shape, 'Bounds')[0]
    if (!elementId || !bounds) continue
    positions.set(elementId, {
      x: Math.round(parseNumber(bounds.getAttribute('x') ?? '', 0)),
      y: Math.round(parseNumber(bounds.getAttribute('y') ?? '', 0))
    })
  }
  return positions
}

function laneMap(processElement: Element) {
  const lanes = new Map<string, Element>()
  for (const lane of bpmnElements(processElement, 'lane')) {
    for (const reference of directChildren(lane, 'flowNodeRef')) {
      const id = reference.textContent?.trim()
      if (id) lanes.set(id, lane)
    }
  }
  return lanes
}

function readBoundary(element: Element): NonNullable<ProcessStep['boundary']> {
  const cancel = element.getAttribute('cancelActivity') ?? 'true'
  if (!['true', 'false', '0', '1'].includes(cancel)) throw new Error('Die Unterbrechung des Randereignisses ist ungültig.')
  const boundary: NonNullable<ProcessStep['boundary']> = {
    attachedToRef: element.getAttribute('attachedToRef') ?? '',
    cancelActivity: cancel === 'true' || cancel === '1'
  }
  const timer = directChildren(element, 'timerEventDefinition')[0]
  if (timer) {
    for (const kind of ['timeDate', 'timeDuration', 'timeCycle'] as const) {
      const value = directChildren(timer, kind)[0]?.textContent
      if (value) {
        boundary.timer = { kind, value }
        break
      }
    }
  }
  return boundary
}

function connectionCondition(element: Element): WorkflowConnection['condition'] {
  const explicit = customAttribute(element, 'condition')
  if (explicit === 'always' || explicit === 'yes' || explicit === 'no' || explicit === 'fallback') return explicit
  return conditionForLabel(element.getAttribute('name'))
}

export function conditionForLabel(value: string | null): WorkflowConnection['condition'] {
  const label = value?.toLowerCase() ?? ''
  if (/\b(nicht freigegeben|not approved)\b/.test(label)) return 'no'
  if (/\b(ja|yes|approved|freigegeben)\b/.test(label)) return 'yes'
  if (/\b(nein|no|rejected|abgelehnt)\b/.test(label)) return 'no'
  if (/fallback|fehler|error/.test(label)) return 'fallback'
  return 'always'
}

function reserveId(used: Set<string>, candidate: string) {
  let result = candidate
  let suffix = 2
  while (used.has(result)) result = `${candidate}_${suffix++}`
  used.add(result)
  return result
}

function processRelations(element: Element): ProcessRelation[] {
  const value = customAttribute(element, 'relations')
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) return []
    const ids = new Set<string>()
    return parsed.flatMap((entry, index) => {
      if (!entry || typeof entry !== 'object') return []
      const relation = entry as Record<string, unknown>
      const targetId = typeof relation.targetId === 'string' ? relation.targetId : ''
      const type = relation.type
      if (!targetId || typeof type !== 'string' || !['handoff', 'governance', 'support', 'data'].includes(type)) return []
      return [{
        id: reserveId(ids, typeof relation.id === 'string' && relation.id ? relation.id : `imported-relation-${index + 1}`),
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
  const document = parseXml(xml)
  const definitions = document.documentElement
  if (definitions.localName !== 'definitions' || definitions.namespaceURI !== BPMN_NS) {
    throw new Error('Keine importierbaren BPMN-Prozesse gefunden. Bitte eine BPMN-2.0-Datei auswählen.')
  }
  const ids = new Set<string>()
  for (const element of Array.from(document.querySelectorAll('[id]'))) {
    if (!element.namespaceURI || !bpmnNamespaces.has(element.namespaceURI)) continue
    const id = element.getAttribute('id')!
    if (!id.trim() || ids.has(id)) throw new Error('Alle BPMN-Elemente benötigen eindeutige IDs.')
    ids.add(id)
  }
  const positions = positionMap(document)
  const warnings: string[] = []
  const processes: BusinessProcess[] = []
  let assigned = 0
  function ensureId(element: Element, fallback: string) {
    if (element.id) return element.id
    element.id = reserveId(ids, fallback)
    assigned++
    return element.id
  }

  for (const [processIndex, processElement] of directChildren(definitions, 'process').entries()) {
    const rawProcessId = ensureId(processElement, `imported-process-${processIndex + 1}`)
    const flowElements: Element[] = []
    const sequenceFlows: Element[] = []
    const containers = [processElement]
    // Nur echte, direkt eingebettete BPMN-Elemente. Erweiterungen und
    // ausgelagerte Prozesse einer Call Activity bleiben eigenständig.
    for (const scope of containers) {
      for (const element of directChildren(scope)) {
        if (nodeNames.has(element.localName)) flowElements.push(element)
        if (subProcessNames.has(element.localName)) containers.push(element)
        if (element.localName === 'sequenceFlow') sequenceFlows.push(element)
      }
    }
    const lanes = laneMap(processElement)
    for (const [index, lane] of [...new Set(lanes.values())].entries()) ensureId(lane, `${rawProcessId}-lane-${index + 1}`)
    if (!flowElements.length && !allowEmpty) {
      warnings.push(`${processElement.getAttribute('name') || rawProcessId}: keine unterstützten BPMN-Aktivitäten gefunden.`)
      continue
    }

    const steps: ProcessStep[] = flowElements.map((element, index) => {
      const id = ensureId(element, `${rawProcessId}-step-${index + 1}`)
      const toolIds = normalizeStringList(customAttribute(element, 'toolIds').split(','))
      const nativeType = bpmnTypeForTag(element.localName)
      const mode = executionMode(element, nativeType, toolIds)
      const type = workflowType(element, mode)
      const importedPosition = positions.get(id)
      return {
        id,
        ...(element.parentElement === processElement ? {} : { parentSubProcessId: element.parentElement!.id }),
        ...(element.localName === 'boundaryEvent' ? { boundary: readBoundary(element) } : {}),
        title: element.getAttribute('name') ?? `Prozessschritt ${index + 1}`,
        description: documentation(element),
        owner: customAttribute(element, 'owner'),
        department: customAttribute(element, 'department', lanes.get(id)?.getAttribute('name') || 'Fachbereich'),
        risk: validRisk(customAttribute(element, 'risk'), defaultRisk(type, mode)),
        toolIds,
        humanApproval: customAttribute(element, 'humanApproval') === 'true',
        control: customAttribute(element, 'control'),
        workflowType: type,
        bpmnElementType: nativeType,
        executionMode: mode,
        automationPotential: automationPotential(element, mode),
        position: importedPosition ?? { x: 0, y: 0 }
      }
    })

    const parents = new Map(flowElements.map(element => [element.id, element.parentElement]))
    const connections: WorkflowConnection[] = sequenceFlows.flatMap((element, index) => {
      const source = element.getAttribute('sourceRef') ?? ''
      const target = element.getAttribute('targetRef') ?? ''
      if (parents.get(source) !== element.parentElement || parents.get(target) !== element.parentElement) return []
      const condition = connectionCondition(element)
      return [{
        id: ensureId(element, `${rawProcessId}-flow-${index + 1}`),
        source,
        target,
        sourceHandle: condition === 'yes' || condition === 'no' ? condition : undefined,
        label: element.getAttribute('name') || undefined,
        condition
      }]
    })

    validateBoundaries(steps)
    if (steps.some(step => !positions.has(step.id))) arrangeGeneratedSteps(steps, connections, positions)
    const missing = sequenceFlows.length - connections.length
    if (missing) {
      const processName = processElement.getAttribute('name') || rawProcessId
      warnings.push(processName + ': Verbindungen mit fehlendem oder nicht unterstütztem Ziel oder Startpunkt (' + missing + ').')
    }
    processes.push({
      id: rawProcessId,
      name: processElement.getAttribute('name') || `Importierter Prozess ${processIndex + 1}`,
      description: documentation(processElement),
      owner: customAttribute(processElement, 'owner'),
      status: validStatus(customAttribute(processElement, 'status')),
      maturity: Math.min(100, Math.max(0, Math.round(parseNumber(customAttribute(processElement, 'maturity'), 30)))),
      volume: customAttribute(processElement, 'volume'),
      landscapeLayer: validLayer(customAttribute(processElement, 'landscapeLayer')),
      domain: customAttribute(processElement, 'domain', 'Importierte Prozesse'),
      relations: processRelations(processElement),
      steps,
      connections,
      bpmnProcessRef: rawProcessId
    })
  }

  if (!processes.length) throw new Error('Keine importierbaren BPMN-Prozesse gefunden.')
  if (assigned) warnings.unshift(`Fehlende BPMN-IDs ergänzt (${assigned}).`)
  const documentId = definitions.id || `bpmn-document-${Date.now()}`
  return {
    processes,
    warnings,
    document: {
      id: documentId,
      xml: assigned ? serializeBpmnXml(document) : xml,
      processRefs: processes.map((process) => process.bpmnProcessRef || process.id),
      updatedAt: new Date().toISOString()
    }
  }
}

export function serializeBpmnXml(document: XMLDocument) {
  // Numerische Wagenrückläufe in Dokumentationstexten werden sonst beim
  // nächsten XML-Import als Zeilenwechsel gelesen oder mit einem LF vereint.
  return new XMLSerializer().serializeToString(document).replaceAll('\r', '&#13;')
}

function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('\t', '&#9;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\r', '&#13;')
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

function generatedIds(processes: BusinessProcess[]) {
  const usedIds = new Set<string>()

  const uniqueId = (candidate: string) => reserveId(usedIds, candidate)
  const processIds = new Map(processes.map((process, index) => [
    process.id, uniqueId(xmlId(process.bpmnProcessRef || process.id, `Process_${index + 1}`))
  ]))
  // Erst alle fachlichen IDs sichern. Auch ein späterer Prozess kann einen
  // Schritt mit demselben Namen wie ein automatisch erzeugtes Diagramm haben.
  const elementIds = processes.map(process => {
    const stepIds = new Map(process.steps.map((step, index) => [step.id, uniqueId(xmlId(step.id, `Step_${index + 1}`))]))
    const edgeIds = new Map(process.connections.map((edge, index) => [edge.id, uniqueId(xmlId(edge.id, `Flow_${index + 1}`))]))
    return { stepIds, edgeIds }
  })
  return { processIds, elementIds, uniqueId }
}

// Für einen Prozess ohne Originaldatei erzeugt der Designer ein einzelnes
// BPMN-Dokument. Seine XML-IDs müssen schon vor der ersten Auswahl stimmen.
export function prepareGeneratedProcess(process: BusinessProcess) {
  const { processIds, elementIds } = generatedIds([process])
  const ref = processIds.get(process.id)!
  if (ref !== (process.bpmnProcessRef || process.id)) process.bpmnProcessRef = ref
  const { stepIds, edgeIds } = elementIds[0]!
  for (const step of process.steps) {
    step.id = stepIds.get(step.id)!
    if (step.parentSubProcessId) step.parentSubProcessId = stepIds.get(step.parentSubProcessId)!
    if (step.boundary) step.boundary.attachedToRef = stepIds.get(step.boundary.attachedToRef)!
  }
  for (const edge of process.connections) {
    edge.id = edgeIds.get(edge.id)!
    edge.source = stepIds.get(edge.source)!
    edge.target = stepIds.get(edge.target)!
  }
  return stepIds
}

export function createBpmn(processes: BusinessProcess[]): string {
  return createBpmnXml(processes, generatedIds(processes))
}

function createBpmnXml(processes: BusinessProcess[], ids: ReturnType<typeof generatedIds>): string {
  if (!processes.length) throw new Error('Keine Prozesse zum Exportieren vorhanden.')
  const processXml: string[] = []
  const diagrams: string[] = []
  const { processIds, elementIds, uniqueId } = ids
  for (const [processIndex, process] of processes.entries()) {
    const processId = processIds.get(process.id)!
    const relations = process.relations.map(relation => ({ ...relation, targetId: processIds.get(relation.targetId) ?? relation.targetId }))
    const { stepIds, edgeIds } = elementIds[processIndex]!
    validateBoundaries(process.steps)
    const scopes = processScopes(process)
    const outer = scopes.get(undefined)!
    const { positions, attachEvents, attachedTo } = generatedGeometry(process.steps)
    const hosts = attachedTo.size ? new Map(outer.steps.map(step => [step.id, step])) : undefined
    const stepsByLane = Map.groupBy(outer.steps, step => {
      const owner = step.boundary ? hosts?.get(step.boundary.attachedToRef) : step
      return owner?.department || 'Fachbereich'
    })
    const inputs = Map.groupBy(process.connections, edge => edge.target)
    const outputs = Map.groupBy(process.connections, edge => edge.source)
    const departments = [...stepsByLane.keys()]
    const laneIds = new Map(departments.map((department, index) => [department, uniqueId(xmlId(`${processId}_Lane_${department}`, `Lane_${index + 1}`))]))
    let top = 70
    const lanes = departments.map(department => {
      const boxes = stepsByLane.get(department)!
        .filter(step => !step.boundary)
        .map(step => positions.get(step.id)!)
      const y = departments.length > 1 ? top : Math.min(top, ...boxes.map(box => box.y - 36))
      const height = departments.length > 1
        ? arrangeLane(boxes, y, 180)
        : Math.max(180, ...boxes.map(box => box.y + box.height + 40 - y))
      top = y + height
      return { department, y, height }
    })
    attachEvents()
    const laneDefinitions = departments.map((department) => [
      `      <bpmn:lane id="${escapeXml(laneIds.get(department))}" name="${escapeXml(department)}">`,
      ...stepsByLane.get(department)!.map((step) => `        <bpmn:flowNodeRef>${escapeXml(stepIds.get(step.id))}</bpmn:flowNodeRef>`),
      '      </bpmn:lane>'
    ].join('\n'))

    function scopeXml(parent?: string): string[] {
      const scope = scopes.get(parent)
      if (!scope) return []
      const nodes = scope.steps.map((step) => {
        const id = stepIds.get(step.id)!
        const incoming = (inputs.get(step.id) ?? []).map((edge) => `      <bpmn:incoming>${escapeXml(edgeIds.get(edge.id))}</bpmn:incoming>`)
        const outgoing = (outputs.get(step.id) ?? []).map((edge) => `      <bpmn:outgoing>${escapeXml(edgeIds.get(edge.id))}</bpmn:outgoing>`)
        const boundary = step.boundary
        const timer = boundary?.timer
        const attributes = [
          `id="${escapeXml(id)}"`,
          `name="${escapeXml(step.title)}"`,
          ...(boundary ? [
            `attachedToRef="${escapeXml(stepIds.get(boundary.attachedToRef))}"`,
            `cancelActivity="${boundary.cancelActivity}"`
          ] : []),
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
          ...(timer ? [
            `      <bpmn:timerEventDefinition><bpmn:${timer.kind} xsi:type="bpmn:tFormalExpression">${escapeXml(timer.value)}</bpmn:${timer.kind}></bpmn:timerEventDefinition>`
          ] : []),
          ...scopeXml(step.id),
          `    </bpmn:${nodeTag(step.workflowType, step.bpmnElementType)}>`
        ].join('\n')
      })

      const flows = scope.connections.flatMap((edge) => {
        const sourceRef = stepIds.get(edge.source)
        const targetRef = stepIds.get(edge.target)
        if (!sourceRef || !targetRef) return []
        const name = edge.label ? ` name="${escapeXml(edge.label)}"` : ''
        return [`    <bpmn:sequenceFlow id="${escapeXml(edgeIds.get(edge.id))}" sourceRef="${escapeXml(sourceRef)}" targetRef="${escapeXml(targetRef)}"${name} safair:condition="${edge.condition}" />`]
      })
      return [...nodes, ...flows]
    }

    processXml.push([
      `  <bpmn:process id="${escapeXml(processId)}" name="${escapeXml(process.name)}" isExecutable="false" safair:owner="${escapeXml(process.owner)}" safair:status="${process.status}" safair:maturity="${process.maturity}" safair:volume="${escapeXml(process.volume)}" safair:landscapeLayer="${process.landscapeLayer}" safair:domain="${escapeXml(process.domain)}" safair:relations="${escapeXml(JSON.stringify(relations))}">`,
      `    <bpmn:documentation>${escapeXml(process.description)}</bpmn:documentation>`,
      `    <bpmn:laneSet id="${escapeXml(uniqueId(processId + '_LaneSet'))}">`,
      ...laneDefinitions,
      '    </bpmn:laneSet>',
      ...scopeXml(),
      '  </bpmn:process>'
    ].join('\n'))

    const diagramRight = Math.max(...outer.steps.map(step => {
      const position = positions.get(step.id)!
      return position.x + position.width
    }), 600) + 70
    const laneShapes = lanes.map(({ department, y, height }) => [
      `      <bpmndi:BPMNShape id="${escapeXml(uniqueId(laneIds.get(department) + '_di'))}" bpmnElement="${escapeXml(laneIds.get(department))}" isHorizontal="true">`,
      `        <dc:Bounds x="30" y="${y}" width="${diagramRight - 30}" height="${height}" />`,
      '      </bpmndi:BPMNShape>'
    ].join('\n'))
    // Aufklappbare Teilprozesse erhalten eine eigene Diagrammebene. Ihre
    // Knoten dürfen nicht zur Bahn oder zum Sequenzfluss des Elternprozesses gehören.
    for (const [parent, scope] of scopes) {
      const shapes = scope.steps.map((step) => {
        const position = positions.get(step.id)!
        return [
          `      <bpmndi:BPMNShape id="${escapeXml(uniqueId(stepIds.get(step.id) + '_di'))}" bpmnElement="${escapeXml(stepIds.get(step.id))}"${scopes.has(step.id) ? ' isExpanded="false"' : ''}>`,
          `        <dc:Bounds x="${Math.round(position.x)}" y="${Math.round(position.y)}" width="${position.width}" height="${position.height}" />`,
          '      </bpmndi:BPMNShape>'
        ].join('\n')
      })

      const edges = scope.connections.flatMap((edge) => {
        const source = positions.get(edge.source)
        const target = positions.get(edge.target)
        if (!source || !target) return []
        const host = positions.get(attachedTo.get(edge.source) ?? '')
        return [[
          `      <bpmndi:BPMNEdge id="${escapeXml(uniqueId(edgeIds.get(edge.id) + '_di'))}" bpmnElement="${escapeXml(edgeIds.get(edge.id))}">`,
          ...sequencePath(source, target, host).map(([x, y]) => `        <di:waypoint x="${Math.round(x)}" y="${Math.round(y)}" />`),
          '      </bpmndi:BPMNEdge>'
        ].join('\n')]
      })

      diagrams.push([
        `  <bpmndi:BPMNDiagram id="${uniqueId('BPMNDiagram_' + (processIndex + 1))}">`,
        `    <bpmndi:BPMNPlane id="${uniqueId('BPMNPlane_' + (processIndex + 1))}" bpmnElement="${escapeXml(parent ? stepIds.get(parent) : processId)}">`,
        ...(parent ? [] : laneShapes),
        ...shapes,
        ...edges,
        '    </bpmndi:BPMNPlane>',
        '  </bpmndi:BPMNDiagram>'
      ].join('\n'))
    }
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

function setDocumentation(element: Element, text: string) {
  let description = directChildren(element, 'documentation')[0]
  if (!description && text) {
    description = element.ownerDocument.createElementNS(element.namespaceURI, element.prefix ? element.prefix + ':documentation' : 'documentation')
    element.prepend(description)
  }
  if (description && description.textContent !== text) description.textContent = text
}

export function stepProperties(step: ProcessStep) {
  return {
    owner: step.owner, department: step.department, risk: step.risk,
    executionMode: step.executionMode, automationPotential: step.automationPotential,
    humanApproval: step.humanApproval, control: step.control,
    toolIds: step.toolIds.join(','), workflowType: step.workflowType
  }
}

export interface BpmnUpdate {
  record: ProcessStep | WorkflowConnection
  fields: string[]
}

// Nur die gewählten Angaben schreiben. Nicht gesetzte Attribute sollen weiterhin
// z. B. den Bereich der Lane übernehmen, wenn diese später umbenannt wird.
export function applyBpmnFields(xml: string, updates: BpmnUpdate[]) {
  const document = parseXml(xml)
  for (const { record, fields } of updates) {
    const element = findBpmnElement(document, record.id)!
    const write = (key: string, value: string | boolean) => element.setAttributeNS(SAFAIR_NS, 'safair:' + key, String(value))
    if ('source' in record) {
      if (fields.includes('label')) {
        if (record.label) element.setAttribute('name', record.label)
        else element.removeAttribute('name')
      }
      if (fields.includes('condition') || connectionCondition(element) !== record.condition) write('condition', record.condition)
      continue
    }
    if (fields.includes('title')) element.setAttribute('name', record.title)
    if (fields.includes('description')) setDocumentation(element, record.description)
    const properties = stepProperties(record)
    for (const [key, value] of Object.entries(properties)) {
      if (fields.includes(key)) write(key, value)
    }
    // Ein Werkzeug kann die Ausführung und diese weitere Standardwerte ändern.
    // Ausdrückliche Einzelentscheidungen müssen auch nach dem Einlesen gelten.
    const { executionMode: mode, workflowType: type } = record
    if (executionMode(element, record.bpmnElementType, record.toolIds) !== mode) write('executionMode', mode)
    if (workflowType(element, mode) !== type) write('workflowType', type)
    if (automationPotential(element, mode) !== record.automationPotential) write('automationPotential', record.automationPotential)
    if (validRisk(customAttribute(element, 'risk'), defaultRisk(type, mode)) !== record.risk) write('risk', record.risk)
  }
  return serializeBpmnXml(document)
}

// Aktualisiert die Kopfdaten, ohne Pools, Erweiterungen oder Wegpunkte aus Fremdsystemen neu aufzubauen.
export function exportBpmnDocument(xml: string, processes: BusinessProcess[]): string {
  const document = parseXml(xml)
  const refs = new Map(processes.map(process => [process.id, process.bpmnProcessRef || process.id]))
  const byRef = new Map(processes.map(process => [process.bpmnProcessRef || process.id, process]))
  for (const element of directChildren(document.documentElement, 'process')) {
    const process = byRef.get(element.id)
    if (!process) continue
    element.setAttribute('name', process.name)
    const relations = process.relations.map(relation => ({ ...relation, targetId: refs.get(relation.targetId) ?? relation.targetId }))
    for (const key of ['owner', 'status', 'maturity', 'volume', 'landscapeLayer', 'domain'] as const) {
      element.setAttributeNS(SAFAIR_NS, `safair:${key}`, String(process[key]))
    }
    element.setAttributeNS(SAFAIR_NS, 'safair:relations', JSON.stringify(relations))
    setDocumentation(element, process.description)
  }
  return serializeBpmnXml(document)
}

// Ein Dokument kann je Prozess ein eigenes Diagramm oder eine gemeinsame Collaboration enthalten.
export function processPlanes(document: XMLDocument) {
  const planes = bpmnElements(document, 'BPMNPlane')
  const byProcess = new Map<string, Element>()
  for (const plane of planes) {
    const ref = plane.getAttribute('bpmnElement')
    if (!ref) continue
    // Der Modeler öffnet die angegebene Hauptansicht, für jeden Teilprozess
    // jedoch die erste zugehörige Ansicht im Dokument.
    if (!byProcess.has(ref) || !subProcessNames.has(findBpmnElement(document, ref)?.localName ?? '')) byProcess.set(ref, plane)
  }
  for (const collaboration of bpmnElements(document, 'collaboration')) {
    const shared = byProcess.get(collaboration.id)
    if (!shared) continue
    for (const participant of directChildren(collaboration, 'participant')) {
      const ref = participant.getAttribute('processRef')
      if (ref && !byProcess.has(ref)) byProcess.set(ref, shared)
    }
  }
  return byProcess
}

function validPoint(point: Element) {
  return Number.isFinite(parseNumber(point.getAttribute('x'), NaN))
    && Number.isFinite(parseNumber(point.getAttribute('y'), NaN))
}

function drawing(plane: Element | undefined) {
  const shapes = new Map<string, Element>()
  const edges = new Set<string>()
  if (plane) {
    for (const shape of directChildren(plane, 'BPMNShape')) {
      const box = directChildren(shape, 'Bounds')[0]
      if (box && validPoint(box) && parseNumber(box.getAttribute('width'), 0) > 0 && parseNumber(box.getAttribute('height'), 0) > 0) {
        shapes.set(shape.getAttribute('bpmnElement') || '', shape)
      }
    }
    for (const edge of directChildren(plane, 'BPMNEdge')) {
      const points = directChildren(edge, 'waypoint')
      if (points.length >= 2 && points.every(validPoint)) edges.add(edge.getAttribute('bpmnElement') || '')
    }
  }
  return { shapes, edges }
}

// Aufgeklappte Teilprozesse teilen die Zeichenfläche mit dem Elternprozess.
// Eingeklappte haben eine eigene Ebene. Ältere Dateien zeichnen ihre Inhalte
// manchmal in die äußere Ansicht, was der Modeler beim Öffnen umsetzt.
function missingDiagrams(process: Element, planes: Map<string, Element>) {
  const missing = new Set<string>()
  const queue = [{ scope: process, root: process.id, view: drawing(planes.get(process.id)) }]
  for (const { scope, root, view } of queue) {
    const nodes = directChildren(scope).filter(element => nodeNames.has(element.localName))
    const ids = new Set(nodes.map(node => node.id))
    if (nodes.some(node => !view.shapes.has(node.id)) || directChildren(scope, 'sequenceFlow').some(edge =>
      ids.has(edge.getAttribute('sourceRef') ?? '') && ids.has(edge.getAttribute('targetRef') ?? '') && !view.edges.has(edge.id)
    )) missing.add(root)

    for (const child of nodes) {
      if (!subProcessNames.has(child.localName)) continue
      const contents = directChildren(child).filter(node => nodeNames.has(node.localName))
      if (!contents.length) continue
      const expanded = view.shapes.get(child.id)?.getAttribute('isExpanded')
      const own = planes.get(child.id)
      if (expanded === 'true' || expanded === '1' || (!own && contents.some(item => view.shapes.has(item.id)))) {
        queue.push({ scope: child, root, view })
      } else {
        queue.push({ scope: child, root: child.id, view: drawing(own) })
      }
    }
  }
  // Die erzeugte Ansicht nutzt für jeden inneren Ablauf eine eigene Ebene.
  for (const { scope, root } of queue) if (missing.has(root)) missing.add(scope.id)
  return missing
}

export function designerDiagram(xml: string, processRef?: string) {
  let document = parseXml(xml)
  const byProcess = processPlanes(document)
  if (!processRef && byProcess.size) return { xml, diagramId: undefined }
  const plane = processRef ? byProcess.get(processRef) : undefined
  const root = processRef && directChildren(document.documentElement, 'process').find(item => item.id === processRef)
  const missing = root ? missingDiagrams(root, byProcess) : new Set<string>()
  if (root && plane && !missing.size) {
    return { xml, diagramId: plane.parentElement?.id || undefined }
  }
  const parsed = parseBpmn(xml, { allowEmpty: true })
  if (parsed.document.xml !== xml) document = parseXml(parsed.document.xml)
  const processes = parsed.processes.filter(process => process.id === processRef || !byProcess.has(process.id))
  if (processRef && !processes.some(process => process.id === processRef)) {
    throw new Error('Das Dokument enthält den ausgewählten Prozess nicht.')
  }

  // Für das Layout nach tatsächlicher Lane-ID gruppieren. Ein Bereichsname
  // kann mehrfach vorkommen oder von der Governance-Zuordnung abweichen.
  const nativeProcesses = new Map(directChildren(document.documentElement, 'process').map(element => [element.id, element]))
  const projected = processes.map(process => {
    const lanes = laneMap(nativeProcesses.get(process.id)!)
    if (!byProcess.has(process.id)) {
      missing.add(process.id)
      for (const step of process.steps) if (step.parentSubProcessId) missing.add(step.parentSubProcessId)
    }
    const steps = process.steps.map(step => ({ ...step, department: lanes.get(step.id)?.id || '' }))
    // Bereits gezeichnete Teilansichten bleiben separat erhalten. Deren
    // Koordinaten passen oft nicht zur vollständigen Ansicht mit anderen Maßen.
    if (byProcess.has(process.id)) arrangeGeneratedSteps(steps, process.connections)
    return { ...process, steps }
  })
  const generated = generatedIds(projected)
  const layout = parseXml(createBpmnXml(projected, generated))
  const refs = new Map<string, string>()
  for (const [original, id] of generated.processIds) refs.set(id, original)
  for (const { stepIds, edgeIds } of generated.elementIds) {
    for (const [original, id] of stepIds) refs.set(id, original)
    for (const [original, id] of edgeIds) refs.set(id, original)
  }
  const originalLanes = new Set(bpmnElements(document, 'lane').map(lane => lane.id))
  for (const lane of bpmnElements(layout, 'lane')) {
    const id = lane.getAttribute('name')!
    if (originalLanes.has(id)) refs.set(lane.id, id)
  }

  const ids = new Set(Array.from(document.querySelectorAll('[id]'), el => el.id))
  const currentPlanes = processPlanes(document)
  let diagramId = plane?.parentElement?.id || undefined
  for (const diagram of bpmnElements(layout, 'BPMNDiagram')) {
    const generatedPlane = directChildren(diagram, 'BPMNPlane')[0]!
    const ref = refs.get(generatedPlane.getAttribute('bpmnElement')!)
    if (!ref || !missing.has(ref)) continue
    for (const element of diagram.querySelectorAll('[bpmnElement]')) {
      const original = refs.get(element.getAttribute('bpmnElement')!)
      if (original) element.setAttribute('bpmnElement', original)
      else element.remove()
    }
    for (const element of [diagram, ...Array.from(diagram.querySelectorAll('[id]'))]) {
      element.id = reserveId(ids, element.id)
    }

    const current = currentPlanes.get(ref)
    // Eine leere Prozessebene kann direkt ergänzt werden. Vorhandene
    // Teilansichten und gemeinsame Pools samt Positionen unangetastet lassen.
    if (current && current.getAttribute('bpmnElement') === ref && !current.children.length) {
      const original = current.parentElement!
      if (!original.id) original.id = diagram.id
      for (const shape of generatedPlane.children) current.appendChild(document.importNode(shape, true))
      if (ref === processRef) diagramId = original.id
      continue
    }
    if (ref === processRef) diagramId = diagram.id
    if (current) diagram.setAttribute('name', (findBpmnElement(document, ref)?.getAttribute('name') || ref) + ' · Vollständige Ansicht')
    const before = !nativeProcesses.has(ref) && current ? current.parentElement : null
    document.documentElement.insertBefore(document.importNode(diagram, true), before)
  }
  return { xml: serializeBpmnXml(document), diagramId }
}
