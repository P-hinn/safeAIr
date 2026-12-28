import type { ProcessStep, WorkflowConnection, WorkflowPosition } from '../composables/useProcessMap'
import { subProcessTypes } from './bpmnTypes'
import { inFlowOrder } from './bpmnViews'

function nodeDimensions(type: string) {
  if (type === 'bpmn:BoundaryEvent') return { width: 36, height: 36 }
  if (subProcessTypes.has(type)) return { width: 200, height: 100 }
  if (type.endsWith('Event')) return { width: 42, height: 42 }
  if (type.endsWith('Gateway')) return { width: 56, height: 56 }
  return { width: 180, height: 86 }
}

export function generatedGeometry(steps: ProcessStep[]) {
  const events = steps.filter(step => step.boundary)
  const groups = Map.groupBy(events, step => step.boundary!.attachedToRef)
  const positions = new Map(steps.map(step => {
    const size = nodeDimensions(step.bpmnElementType)
    const count = groups.get(step.id)?.length
    if (count) size.width = Math.max(size.width, (count + 1) * 52)
    return [step.id, { ...size, ...step.position }]
  }))

  // Erst nach dem Anordnen der Bahnen anheften. Mehrere Erinnerungen
  // teilen sich den unteren Rand und werden gemeinsam mit dem Schritt bewegt.
  function attachEvents() {
    for (const [id, items] of groups) {
      const host = positions.get(id)!
      for (const [index, event] of items.entries()) {
        const box = positions.get(event.id)!
        box.x = Math.round(host.x + host.width * (index + 1) / (items.length + 1) - box.width / 2)
        box.y = host.y + host.height - box.height / 2
      }
    }
  }
  const attachedTo = new Map(events.map(step => [step.id, step.boundary!.attachedToRef]))
  return { positions, attachEvents, attachedTo }
}

// Schnelle Erstansicht für Dateien ohne Zeichnung. Jede Ebene beginnt links.
// Die längste bereits besuchte Vorgängerkette bestimmt die Spalte. Rücksprünge
// verschieben keine fertigen Spalten und unverknüpfte Listen bleiben lesbar.
export function arrangeGeneratedSteps(
  steps: ProcessStep[], connections: WorkflowConnection[], existing?: ReadonlyMap<string, WorkflowPosition>
) {
  const { positions, attachEvents, attachedTo } = generatedGeometry(steps)
  const flows = attachedTo.size ? connections.map(edge => ({
    source: attachedTo.get(edge.source) ?? edge.source, target: attachedTo.get(edge.target) ?? edge.target
  })) : connections
  const edges = Map.groupBy(flows, edge => edge.source)
  const order = inFlowOrder(attachedTo.size ? steps.filter(step => !step.boundary) : steps, flows)
  const scopes = Map.groupBy(order, step => step.parentSubProcessId)
  for (const nodes of scopes.values()) {
    if (existing && nodes.every(step => existing.has(step.id))) continue
    const linked = nodes.some(step => edges.has(step.id))
    const ranks = new Map<string, number>()
    const columns: { items: Bounds[]; width: number; height: number }[] = []
    let maxHeight = 0
    for (const step of nodes) {
      const rank = linked ? ranks.get(step.id) ?? 0 : columns.length
      for (const edge of edges.get(step.id) ?? []) {
        ranks.set(edge.target, Math.max(ranks.get(edge.target) ?? 0, rank + 1))
      }
      const column = columns[rank] ??= { items: [], width: 0, height: 0 }
      const box = positions.get(step.id)!
      column.height += box.height + (column.items.length ? 58 : 0)
      column.width = Math.max(column.width, box.width)
      column.items.push(box)
      maxHeight = Math.max(maxHeight, column.height)
    }
    let left = 100
    const center = Math.max(163, 90 + maxHeight / 2)
    for (const column of columns) {
      let top = center - column.height / 2
      for (const box of column.items) {
        box.x = left + (column.width - box.width) / 2
        box.y = top
        top += box.height + 58
      }
      left += column.width + 80
    }
  }
  attachEvents()
  for (const step of steps) {
    if (existing?.has(step.id)) continue
    const { x, y } = positions.get(step.id)!
    step.position = { x, y }
  }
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
  const height = stacks.reduce((max, stack) => Math.max(max, stack.height + 80), minHeight)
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
export function sequencePath(source: Bounds, target: Bounds, host?: Bounds): [number, number][] {
  const sx = source.x + source.width / 2
  const sy = source.y + source.height / 2
  const tx = target.x + target.width / 2
  const ty = target.y + target.height / 2
  const right = source.x + source.width
  const bottom = source.y + source.height
  if (source === target) {
    return [[right, sy], [right + 30, sy], [right + 30, bottom + 26], [sx, bottom + 26], [sx, bottom]]
  }
  // Bei einem Ereignis am unteren Rand zunächst schräg nach außen.
  // Eine Gerade vom rechten Rand würde durch benachbarte Ereignisse führen.
  if (host && Math.abs(sy - host.y - host.height) < 1 && target.x > host.x + host.width + 20) {
    const turn = right + 8
    const path: [number, number][] = [
      [sx + source.width * Math.SQRT1_2 / 2, sy + source.height * Math.SQRT1_2 / 2],
      [turn, bottom + 8]
    ]
    if (ty > bottom + 24) return [...path, [turn, ty], [target.x, ty]]
    const y = bottom + 32
    const x = (host.x + host.width + target.x) / 2
    return [...path, [turn, y], [x, y], [x, ty], [target.x, ty]]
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
