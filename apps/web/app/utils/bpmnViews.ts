import { subProcessTypes } from './bpmnTypes'

// Beim Rückgängigmachen hängt der Modeler Elemente mitunter ans XML-Ende.
// Die Ablaufübersicht folgt den Verbindungen einschließlich Ereignissen und Gateways.
export function inFlowOrder<T extends { id: string; parentSubProcessId?: string }>(nodes: T[], flows: { source: string; target: string }[]): T[] {
  const remaining = new Map(nodes.map(node => [node.id, { node, incoming: 0, next: [] as string[] }]))
  for (const flow of flows) {
    const source = remaining.get(flow.source)
    const target = remaining.get(flow.target)
    if (!source || !target) continue
    source.next.push(flow.target)
    target.incoming++
  }
  const queue = nodes.filter(node => !remaining.get(node.id)!.incoming).map(node => node.id)
  const waiting = new Set<string>()
  const ordered: T[] = []
  let index = 0
  while (remaining.size) {
    // Bei einer Schleife zuerst am bereits erreichten Einstieg weitergehen.
    // Ein abgetrennter Kreis ohne Einstieg beginnt bei seinem ersten Element.
    const id = index < queue.length
      ? queue[index++]!
      : waiting.values().next().value ?? remaining.keys().next().value!
    const entry = remaining.get(id)!
    remaining.delete(id)
    waiting.delete(id)
    ordered.push(entry.node)
    for (const key of entry.next) {
      const target = remaining.get(key)
      if (!target) continue
      if (--target.incoming === 0) queue.push(key)
      else waiting.add(key)
    }
  }
  if (!ordered.some(item => item.parentSubProcessId)) return ordered
  const children = Map.groupBy(ordered, item => item.parentSubProcessId)
  const hierarchy: T[] = []
  const stack = (children.get(undefined) ?? []).reverse()
  while (stack.length) {
    const item = stack.pop()!
    hierarchy.push(item)
    const nested = children.get(item.id)
    if (nested) stack.push(...nested.reverse())
  }
  return hierarchy
}

interface ModelElement {
  $parent?: ModelElement | null
  $type?: string
}

interface PlaneItem {
  bpmnElement?: ModelElement
}

interface Diagram {
  plane?: PlaneItem & { planeElement?: PlaneItem[] }
}

interface Definitions {
  diagrams?: Diagram[]
}

// bpmn-js löscht die erste Ansicht eines Teilprozesses und hängt sie beim
// Rückgängigmachen hinten an. Ohne diese Korrektur löscht ein weiteres Redo
// eine fremde Teilansicht und das nächste Undo erzeugt doppelte XML-IDs.
export function prioritizeSubprocessDiagrams({ diagrams }: Definitions, roots: { di?: PlaneItem }[]) {
  if (!diagrams || diagrams.length < 2) return
  const active = new Set(roots.map(root => root.di))
  const positions = new Map<ModelElement, number[]>()
  for (const [index, diagram] of diagrams.entries()) {
    const plane = diagram.plane
    const model = plane?.bpmnElement
    if (!plane || !model || !subProcessTypes.has(model.$type ?? '')) continue
    const earlier = positions.get(model)
    if (!earlier) positions.set(model, [index])
    else if (!active.has(plane)) earlier.push(index)
    else {
      // Nur die Ansichten desselben Teilprozesses umordnen.
      let target = index
      for (let i = earlier.length - 1; i >= 0; i--) {
        diagrams[target] = diagrams[earlier[i]!]!
        target = earlier[i]!
      }
      diagrams[target] = diagram
    }
  }
}

// Moddle speichert Typen und fremde XML-Attribute als nicht aufzählbare Eigenschaften.
function copyWith<T extends object>(original: T, changes: Partial<T>): T {
  const clone = Object.create(Object.getPrototypeOf(original), Object.getOwnPropertyDescriptors(original))
  return Object.assign(clone, changes)
}

// bpmn-js entfernt beim Löschen nur die Grafik der aktiven Ansicht.
// Ein ganzer Teilprozess kann noch eigene Ansichten und Verweise auf Kinder
// haben, deren unmittelbarer $parent beim Entfernen erhalten bleibt.
function detached(item: PlaneItem) {
  let element = item.bpmnElement
  while (element && element.$type !== 'bpmn:Definitions') {
    if (element.$parent === null) return true
    element = element.$parent
  }
  return false
}

// Nur die Kopie für die Ausgabe filtern, damit Undo alle Ansichten wiederherstellt.
export function definitionsForExport({ definitions }: { definitions: Definitions }) {
  if (!definitions.diagrams || definitions.diagrams.length < 2) return
  const diagrams: Diagram[] = []
  let changed = false
  for (const diagram of definitions.diagrams) {
    const plane = diagram.plane
    if (plane && detached(plane)) {
      changed = true
      continue
    }
    if (plane?.planeElement?.some(detached)) {
      changed = true
      const planeElement = plane.planeElement.filter(item => !detached(item))
      diagrams.push(copyWith(diagram, { plane: copyWith(plane, { planeElement }) }))
    } else diagrams.push(diagram)
  }
  if (changed) return copyWith(definitions, { diagrams })
}
