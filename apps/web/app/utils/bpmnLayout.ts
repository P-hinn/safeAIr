import ELK, { type ElkNode } from 'elkjs/lib/elk-api.js'
import workerUrl from 'elkjs/lib/elk-worker.min.js?url'
import {
  directChildren as children, bpmnElements as all, DI_NS, parseXml,
  parseNumber, processPlanes, serializeBpmnXml
} from './bpmn'
import { arrangeLane, sequencePath, type Bounds } from './bpmnGeometry'
import { nodeNames, subProcessNames } from './bpmnTypes'

// Nur den Graphen mit IDs und Maßen an den lokalen Worker geben. Bei einem
// Prozesswechsel oder Fehler darf kein Worker im Hintergrund weiterlaufen.
async function calculate(graph: ElkNode, signal?: AbortSignal): Promise<ElkNode> {
  signal?.throwIfAborted()
  const worker = new Worker(workerUrl)
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    const failure = new Promise<never>((_, reject) => {
      abort = () => reject(signal?.reason)
      signal?.addEventListener('abort', abort, { once: true })
      const failed = () => reject(new Error('Die Layout-Berechnung konnte nicht geladen werden. Bitte lade die Seite neu.'))
      worker.addEventListener('error', failed)
      worker.addEventListener('messageerror', failed)
      timer = setTimeout(() => reject(new Error('Die Layout-Berechnung dauert zu lange. Das Diagramm bleibt unverändert.')), 25_000)
    })
    const elk = new ELK({ workerFactory: () => worker, algorithms: ['layered'] })
    return await Promise.race([elk.layout(graph), failure])
  } finally {
    clearTimeout(timer)
    if (abort) signal?.removeEventListener('abort', abort)
    worker.terminate()
  }
}

function readBounds(shape: Element, size = 0): Bounds {
  const box = children(shape, 'Bounds')[0]
  if (!box) throw new Error('Das Diagramm enthält ein Element ohne Position.')
  return {
    x: parseNumber(box.getAttribute('x'), 0),
    y: parseNumber(box.getAttribute('y'), 0),
    width: parseNumber(box.getAttribute('width'), size || 120),
    height: parseNumber(box.getAttribute('height'), size || 80)
  }
}

function move(element: Element, dx: number, dy: number) {
  element.setAttribute('x', String(parseNumber(element.getAttribute('x'), 0) + dx))
  element.setAttribute('y', String(parseNumber(element.getAttribute('y'), 0) + dy))
}

function position(shape: Element, box: Bounds) {
  const original = readBounds(shape)
  const bounds = children(shape, 'Bounds')[0]!
  for (const [key, value] of Object.entries(box)) bounds.setAttribute(key, String(value))
  for (const label of children(shape, 'BPMNLabel')) {
    for (const text of children(label, 'Bounds')) move(text, box.x - original.x, box.y - original.y)
  }
}

function route(edge: Element, source: Bounds, target: Bounds, host?: Bounds) {
  const points = sequencePath(source, target, host)
  for (const waypoint of children(edge, 'waypoint')) waypoint.remove()
  const label = children(edge, 'BPMNLabel')[0]
  for (const [x, y] of points) {
    const waypoint = edge.ownerDocument.createElementNS(DI_NS, 'di:waypoint')
    waypoint.setAttribute('x', String(Math.round(x)))
    waypoint.setAttribute('y', String(Math.round(y)))
    edge.insertBefore(waypoint, label ?? null)
  }
  // Den Text der Kante erhalten, die Position am neuen Verlauf neu bestimmen lassen.
  if (label) children(label, 'Bounds')[0]?.remove()
}

export async function layoutBpmnXml(xml: string, processRef: string, signal?: AbortSignal): Promise<string> {
  if (typeof DOMParser === 'undefined') throw new Error('Das BPMN-Layout ist nur im Browser verfügbar.')
  const document = parseXml(xml)
  const process = children(document.documentElement, 'process').find(item => item.getAttribute('id') === processRef)
    ?? [...subProcessNames].flatMap(name => all(document, name)).find(item => item.id === processRef)
  const plane = processPlanes(document).get(processRef)
  if (!process || !plane) throw new Error('Zu diesem Prozess fehlt das Diagramm.')
  const shapes = new Map(children(plane, 'BPMNShape').map(shape => [shape.getAttribute('bpmnElement'), shape]))
  const edges = new Map(children(plane, 'BPMNEdge').map(edge => [edge.getAttribute('bpmnElement'), edge]))
  const nodes = children(process).filter(node => nodeNames.has(node.localName) && shapes.has(node.id))
  const attachments = new Map(nodes.filter(node => node.hasAttribute('attachedToRef'))
    .map(node => [node.id, node.getAttribute('attachedToRef')!]))
  const boxes = new Map(nodes.filter(node => !attachments.has(node.id)).map(node => [
    node.id, readBounds(shapes.get(node.id)!, node.localName.endsWith('Event') ? 36 : node.localName.endsWith('Gateway') ? 50 : 0)
  ]))
  if (!boxes.size) throw new Error('Füge zuerst einen Schritt zum Diagramm hinzu.')

  const participant = all(document, 'participant').find(item => item.getAttribute('processRef') === processRef && shapes.has(item.id))
  const pool = participant && shapes.get(participant.id)
  const poolBox = pool && readBounds(pool)
  const lanes = children(process, 'laneSet').flatMap(set => children(set, 'lane')).flatMap(lane => {
    const shape = shapes.get(lane.id)
    if (!shape) return []
    if (shape.getAttribute('isHorizontal') === 'false' || children(lane, 'childLaneSet').length) {
      throw new Error('Bitte ordne verschachtelte oder senkrechte Bahnen direkt im Designer an.')
    }
    const members = children(lane, 'flowNodeRef').flatMap(ref => boxes.get(ref.textContent?.trim() ?? '') ?? [])
    return [{ shape, box: readBounds(shape), members }]
  }).sort((a, b) => a.box.y - b.box.y)

  const flows = children(process, 'sequenceFlow')
  const result = await calculate({
    id: 'layout-' + processRef,
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT',
      'elk.layered.spacing.nodeNodeBetweenLayers': '90', 'elk.spacing.nodeNode': '70',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX'
    },
    children: Array.from(boxes, ([id, box]) => ({ id, width: box.width, height: box.height })),
    edges: flows.flatMap(flow => {
      const source = flow.getAttribute('sourceRef') ?? ''
      const target = flow.getAttribute('targetRef') ?? ''
      const from = attachments.get(source) ?? source
      const to = attachments.get(target) ?? target
      return boxes.has(from) && boxes.has(to) ? [{ id: flow.id, sources: [from], targets: [to] }] : []
    })
  }, signal)

  const placed = result.children ?? []
  const left = Math.min(...placed.map(node => node.x ?? 0))
  const baseX = lanes.length ? Math.max(...lanes.map(lane => lane.box.x)) + 90 : (poolBox?.x ?? 0) + 80
  for (const node of placed) {
    const box = boxes.get(node.id)!
    box.x = Math.round(baseX + (node.x ?? 0) - left)
    box.y = Math.round((poolBox?.y ?? 0) + 60 + (node.y ?? 0))
  }
  const right = Math.max(...Array.from(boxes.values(), box => box.x + box.width)) + 90
  let growth = 0
  for (const { shape, box, members } of lanes) {
    box.y += growth
    const height = arrangeLane(members, box.y, box.height)
    growth += height - box.height
    position(shape, { ...box, height, width: Math.max(box.width, right - box.x) })
  }
  if (pool && poolBox) {
    const bottom = Math.max(...Array.from(boxes.values(), box => box.y + box.height)) + 40
    const height = Math.max(poolBox.height + growth, bottom - poolBox.y)
    const width = Math.max(poolBox.width, right - poolBox.x)
    for (const other of all(document, 'participant')) {
      const shape = shapes.get(other.id)
      if (!shape || shape === pool) continue
      const box = readBounds(shape)
      if (box.x < poolBox.x + width && box.x + box.width > poolBox.x && box.y < poolBox.y + height && box.y + box.height > poolBox.y) {
        throw new Error('Das neue Layout würde einen anderen Pool überdecken. Bitte schaffe im Designer mehr Platz.')
      }
    }
    position(pool, { ...poolBox, width, height })
  }

  // Randereignisse und aufgeklappte Teilprozesse mit der Aktivität bewegen.
  const offsets = new Map<string, { dx: number; dy: number }>()
  for (const node of nodes) {
    const box = boxes.get(node.id)
    if (!box) continue
    const shape = shapes.get(node.id)!
    const old = readBounds(shape)
    const dx = box.x - old.x
    const dy = box.y - old.y
    offsets.set(node.id, { dx, dy })
    position(shape, box)
    if (!subProcessNames.has(node.localName)) continue
    for (const child of node.querySelectorAll('[id]')) {
      if (child.namespaceURI !== node.namespaceURI) continue
      const item = shapes.get(child.id) ?? edges.get(child.id)
      if (!item) continue
      offsets.set(child.id, { dx, dy })
      for (const point of [...all(item, 'Bounds'), ...children(item, 'waypoint')]) move(point, dx, dy)
    }
  }
  for (const [id, host] of attachments) {
    const shift = offsets.get(host)
    if (!shift) continue
    const shape = shapes.get(id)!
    const box = readBounds(shape, 36)
    box.x += shift.dx
    box.y += shift.dy
    position(shape, box)
    boxes.set(id, box)
    offsets.set(id, shift)
  }
  for (const flow of flows) {
    const edge = edges.get(flow.id)
    const sourceId = flow.getAttribute('sourceRef') ?? ''
    const source = boxes.get(sourceId)
    const host = boxes.get(attachments.get(sourceId) ?? '')
    const target = boxes.get(flow.getAttribute('targetRef') ?? '')
    if (edge && source && target) route(edge, source, target, host)
  }
  // Nachrichten zwischen Pools bleiben am bewegten Schritt angedockt.
  for (const link of [...all(document, 'messageFlow'), ...children(process, 'association')]) {
    const edge = edges.get(link.id)
    if (!edge) continue
    const points = children(edge, 'waypoint')
    for (const [key, point] of [['sourceRef', points[0]], ['targetRef', points.at(-1)]] as const) {
      const offset = offsets.get(link.getAttribute(key) ?? '')
      if (point && offset) move(point, offset.dx, offset.dy)
    }
  }
  return serializeBpmnXml(document)
}
