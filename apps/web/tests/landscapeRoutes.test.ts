import { describe, it, expect } from 'vitest'
import { createLabelPlacer, createMapRouter, pathThrough, type MapObstacle } from '../app/utils/landscapeRoutes'
import { landscapeGrid, systemGrid } from '../app/utils/landscapeLayout'

function example(compact: boolean, counts: number[][], systems: number) {
  const grid = landscapeGrid(counts, compact, systems > 0)
  const obstacles: MapObstacle[] = []
  const processes: MapObstacle[] = []
  for (const [k, band] of grid.bands.entries()) {
    for (const [j, box] of band.groups.entries()) {
      obstacles.push({ ...box, id: 'group-' + k + '-' + j, kind: 'header', height: 48 })
      for (let i = 0; i < counts[k]![j]!; i++) {
        const process = {
          id: 'p' + processes.length, kind: 'process' as const,
          ...grid.position(box, i), ...grid.card
        }
        processes.push(process)
        obstacles.push(process)
      }
    }
  }
  const sources = Array.from({ length: systems }, (_, i) => processes[i % processes.length]!)
  const lane = systemGrid(grid, sources.map(p => p.y + 18))
  const links: [string, string][] = []
  lane.positions.forEach((point, index) => {
    const id = 'system' + index
    obstacles.push({ ...point, id, kind: 'system', width: 154, height: 58 })
    links.push([sources[index]!.id, id])
  })
  for (const [i, p] of processes.entries()) {
    const other = processes[(i + 1 + Math.floor(processes.length / 3)) % processes.length]!
    links.push([p.id, other.id])
  }
  return { obstacles, links }
}

describe('Pfeile zwischen Prozesskarten', () => {
  for (const compact of [false, true]) {
    it.each([
      { counts: [[1], [1, 1], [1]], systems: 4 },
      { counts: [[3, 5], [12, 3, 7], [5, 2]], systems: 90 },
      { counts: [[], [1], []], systems: 100 },
      { counts: [[72, 72], [70, 70], [68, 68]], systems: 18 }
    ])('führt die Linien um Bereiche, Prozesse und Systeme herum · ' + (compact ? 'kompakt' : 'Detail') + ' · $systems Systeme',
    ({ counts, systems }) => {
      const { obstacles, links } = example(compact, counts, systems)
      const route = createMapRouter(obstacles)
      for (const [from, to] of links) {
        const points = route(from, to)!
        expect(points?.length, from + ' → ' + to).toBeGreaterThanOrEqual(2)
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1]!, b = points[i]!
          expect(a.x === b.x).not.toBe(a.y === b.y)
          const crossing = obstacles.find(o => Math.max(a.x, b.x) > o.x && Math.min(a.x, b.x) < o.x + o.width
            && Math.max(a.y, b.y) > o.y && Math.min(a.y, b.y) < o.y + o.height)
          expect(crossing?.id, from + ' → ' + to).toBeUndefined()
        }
      }
    })
  }

  it('unterscheidet überlagerte Hin- und Rückwege sowie lokale Schleifen', () => {
    const { obstacles } = example(false, [[1], [1, 1]], 0)
    const find = createMapRouter(obstacles)
    const first = find('p0', 'p1')
    expect(first).toBeDefined()
    expect(find('p1', 'p0')?.toReversed()).not.toEqual(first)
    expect(find('p0', 'p0')?.length).toBeGreaterThanOrEqual(4)
    expect(find('p0', 'fehlt')).toBeUndefined()
    expect(createMapRouter(obstacles)('p0', 'p1')).toEqual(first)
  })

  it('begrenzt großen, unregelmäßigen Speicherbedarf und lässt den Standardpfeil zu', () => {
    const obstacles = Array.from({ length: 300 }, (_, i): MapObstacle => ({
      id: String(i), kind: 'process', x: i * 300, y: i * 200, width: 248, height: 134
    }))
    expect(createMapRouter(obstacles)('0', '1')).toBeUndefined()
  })

  it('rundet nur Ecken und legt kurze Wege vor lange', () => {
    expect(pathThrough([{ x: 10, y: 1 }, { x: 20, y: 1 }])).toMatchObject({ path: 'M10 1L20 1', zIndex: 3 })
    const line = pathThrough([{ x: 0, y: 30 }, { x: 0, y: 10 }, { x: 200, y: 10 }, { x: 200, y: 12 }])
    expect(line.path).toContain('Q200 10')
    expect(line.path).toMatch(/L200 12$/)
  })

  it('reserviert freie Stellen für Beschriftungen und hält Abstand zu Karten', () => {
    const place = createLabelPlacer([
      { id: 'a', x: 30, y: 30, width: 90, height: 60, kind: 'process' }
    ], { width: 300, height: 110 })
    const points = [{ x: 130, y: 5 }, { x: 130, y: 105 }]
    const box = place(points, 'Ein sehr langer vollständiger Name')!
    expect(box.x).toBeGreaterThan(120)
    expect(box.x + box.width).toBeLessThan(300)
    const second = place(points, 'Ein weiterer Name')!
    expect(Math.abs(box.y - second.y)).toBeGreaterThan(box.height)
    expect(place([{ x: 50, y: 45 }, { x: 70, y: 45 }], 'Kein Platz')).toBeUndefined()
  })
})
