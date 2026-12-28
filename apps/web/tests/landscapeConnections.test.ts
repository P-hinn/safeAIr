import { describe, expect, it } from 'vitest'
import type { DataFlow } from '../app/composables/useProcessMap'
import { connectionsBetween, dataFlowArrows } from '../app/utils/landscapeConnections'

function link(id: string, from: string, to?: string, patch: Partial<DataFlow> = {}) {
  return {
    id, source: { id: from }, target: to ? { id: to } : undefined,
    flow: { sensitivity: 'internal' as const, isExternal: false, controlStatus: 'covered' as const, ...patch }
  }
}

describe('Mehrere Verbindungen zwischen zwei Prozessen', () => {
  it('bündelt nur gleichgerichtete Datenflüsse mit Zielprozess und behält ihre IDs', () => {
    const links = [
      link('A', 'a', 'b'), link('B', 'b', 'a'), link('C', 'a'), link('D', 'a', 'b'), link('E', 'a')
    ]
    const { groups, arrowFor } = dataFlowArrows(links)
    expect(groups.map(group => [group.first.id, group.count])).toEqual([['A', 2], ['B', 1], ['C', 1], ['E', 1]])
    expect(links.map(link => arrowFor.get(link.id))).toEqual(['A', 'B', 'C', 'A', 'E'])
    expect(connectionsBetween(links[0]!, links).map(link => link.id)).toEqual(['A', 'B', 'D'])
    expect(connectionsBetween(links[2]!, links)).toEqual([])
  })

  it('verschluckt keine Warnungen und bildet bei gemischten Daten keine einheitliche Einstufung ab', () => {
    const links = [
      link('A', 'a', 'b'), link('B', 'a', 'b', { controlStatus: 'blocked', sensitivity: 'personal' }),
      link('C', 'a', 'b', { controlStatus: 'review_required', isExternal: true }),
      link('D', 'b', 'a')
    ]
    const { groups } = dataFlowArrows(links)
    expect(groups[0]).toMatchObject({ count: 3, sensitivity: undefined, external: true, review: true, blocked: true })
    expect(groups[1]).toMatchObject({ count: 1, sensitivity: 'internal', external: false, review: false, blocked: false })
  })

  it('behandelt Sonderzeichen in importierten IDs eindeutig', () => {
    const links = [
      link('a::b', 'a::b', 'c'), link('b', 'a', 'b::c'), link('a', 'a::b'), link('A', 'c', 'a::b')
    ]
    expect(dataFlowArrows(links).groups.length).toBe(4)
    expect(connectionsBetween(links[3]!, links).map(link => link.id)).toEqual(['a::b', 'A'])
  })
})
