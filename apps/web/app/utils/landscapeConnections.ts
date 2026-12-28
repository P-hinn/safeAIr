import type { DataFlow } from '~/composables/useProcessMap'

interface Link {
  id: string
  source: { id: string }
  target?: { id: string }
}

interface FlowLink extends Link {
  flow: Pick<DataFlow, 'sensitivity' | 'isExternal' | 'controlStatus'>
}

// Parallele Pfeile würden einander vollständig verdecken. Eine einzelne
// Systemkarte bleibt immer einem eigenen Datenfluss zugeordnet.
export function dataFlowArrows<T extends FlowLink>(flows: T[]) {
  const routes = new Map<string, T[]>()
  const arrowFor = new Map<string, string>()
  for (const item of flows) {
    const key = item.target ? JSON.stringify([item.source.id, item.target.id]) : JSON.stringify([item.id])
    const route = routes.get(key)
    if (route) route.push(item)
    else routes.set(key, [item])
    arrowFor.set(item.id, route?.[0]?.id ?? item.id)
  }
  const groups = Array.from(routes.values(), items => {
    const first = items[0]!
    const sensitivity = first.flow.sensitivity
    return {
      first,
      count: items.length,
      sensitivity: items.every(item => item.flow.sensitivity === sensitivity) ? sensitivity : undefined,
      external: items.some(item => item.flow.isExternal),
      review: items.some(item => item.flow.controlStatus === 'review_required'),
      blocked: items.some(item => item.flow.controlStatus === 'blocked')
    }
  })
  return { groups, arrowFor }
}

// Im geöffneten Bereich auch eine überlagerte Übergabe und die Gegenrichtung
// anbieten. Die übergebene Liste berücksichtigt bereits die aktuellen Filter.
export function connectionsBetween<T extends Link>(selected: Link, items: T[]) {
  if (!selected.target) return []
  const from = selected.source.id
  const to = selected.target.id
  return items.filter(item => (item.source.id === from && item.target?.id === to)
    || (item.source.id === to && item.target?.id === from))
}
