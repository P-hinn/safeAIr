import { describe, expect, it } from 'vitest'
import { createSystemPositioner, landscapeGrid, systemGrid } from '../app/utils/landscapeLayout'

describe('Positionen externer Systeme', () => {
  it('lässt den Mindestabstand in beiden Richtungen zu', () => {
    const place = createSystemPositioner()
    expect([200, 132, 268, 201, 268, 65].map(place)).toEqual([200, 132, 268, 345, 484, 569])
  })

  it('liefert für verteilte Startpositionen dieselben freien Plätze wie eine vollständige Suche', () => {
    const place = createSystemPositioner()
    const occupied: number[] = []
    for (let i = 0; i < 250; i++) {
      const start = 80 + (i * 197 % 89) * 51
      let expected = start
      while (occupied.some(other => Math.abs(expected - other) < 68)) expected += 72
      expect(place(start)).toBe(expected)
      occupied.push(expected)
    }
  })

  it('verteilt auch sehr viele Flüsse desselben Prozesses ohne Überschneidungen', () => {
    const place = createSystemPositioner()
    const positions = Array.from({ length: 10_000 }, () => place(83))
    expect(positions.at(-1)).toBe(83 + 9999 * 72)
    expect(new Set(positions).size).toBe(positions.length)
  })
})

describe('Anordnung der Bereiche', () => {
  it('behält bei kleinen Karten die drei Spalten und den Platz für externe Systeme', () => {
    const grid = landscapeGrid([[], [4], []], false, true)
    expect(grid.width).toBe(1510)
    const group = grid.bands[1]!.groups[0]!
    expect(grid.position(group, 0)).toEqual({ x: 78, y: 344 })
    expect(grid.position(group, 3)).toEqual({ x: 78, y: 502 })
    expect(grid.bands[0]!.height).toBe(210)
  })

  it('passt 420 Prozesse aus acht Bereichen in die Übersicht am Desktop ein', () => {
    const grid = landscapeGrid([[], [53, 53, 53, 53, 52, 52, 52, 52], []], true, true)
    expect(grid.width / 4).toBeLessThan(1114)
    expect(grid.height / 4).toBeLessThan(960)
  })

  for (const compact of [true, false]) {
    it('trennt Ebenen, Bereiche und Karten auch bei ungleich großen Gruppen · ' + (compact ? 'kompakt' : 'detailliert'), () => {
      const layers = [[1, 3, 5], [77, 3, 16, 2, 48, 100, 1], [1, 12, 3, 11, 80]]
      const grid = landscapeGrid(layers, compact, true)
      let bottom = 0
      for (const [layerIndex, band] of grid.bands.entries()) {
        expect(band.y).toBeGreaterThan(bottom)
        bottom = band.y + band.height
        const occupied = new Set<string>()
        for (const [i, group] of band.groups.entries()) {
          expect(group.x + group.width).toBeLessThan(grid.width - 230)
          expect(group.y).toBeGreaterThan(band.y)
          expect(group.y + group.height).toBeLessThan(bottom)
          for (const other of band.groups.slice(0, i)) {
            expect(group.x > other.x + other.width || group.y > other.y + other.height).toBe(true)
          }
          for (let n = 0; n < layers[layerIndex]![i]!; n++) {
            const { x, y } = grid.position(group, n)
            expect(x + (compact ? 206 : 248)).toBeLessThan(group.x + group.width)
            expect(y + (compact ? 82 : 134)).toBeLessThan(group.y + group.height)
            expect(occupied.has(x + ',' + y)).toBe(false)
            occupied.add(x + ',' + y)
          }
        }
      }
      expect(bottom).toBe(grid.height)
    })
  }
})

describe('Systeme neben der Prozesskarte', () => {
  it('bewahrt die Position bei einem einzelnen System', () => {
    const grid = systemGrid({ width: 1510, height: 750 }, [366])
    expect(grid.positions).toEqual([{ x: 1322, y: 366 }])
    expect(grid.width).toBe(1510)
    expect(grid.height).toBe(750)
  })

  for (const count of [60, 100, 240, 500, 2100]) {
    it('ordnet ' + count + ' Systemkarten platzsparend ohne Überlappungen an', () => {
      const start = { width: 1510, height: 750 }
      const desired = Array.from({ length: count }, (_, i) => 112 + i * 27 % 540)
      const grid = systemGrid(start, desired)
      expect(grid.positions).toHaveLength(count)
      if (count <= 500) {
        expect(grid.width * .25).toBeLessThan(1114)
        expect(grid.height * .25).toBeLessThan(700)
      }
      const columns = new Map<number, number>()
      let previous = 0
      for (const item of desired.map((target, i) => ({ target, ...grid.positions[i]! })).sort((a, b) => a.target - b.target)) {
        expect(item.x).toBeGreaterThanOrEqual(start.width - 188)
        expect(item.x + 154).toBeLessThan(grid.width)
        expect(item.y).toBeGreaterThanOrEqual(previous)
        expect(item.y + 58).toBeLessThan(grid.height)
        expect(item.y - (columns.get(item.x) ?? -100)).toBeGreaterThanOrEqual(68)
        previous = item.y
        columns.set(item.x, item.y)
      }
      const left = [...columns.keys()].sort((a, b) => a - b)
      expect(left.length).toBeGreaterThan(1)
      for (let i = 1; i < left.length; i++) expect(left[i]! - left[i - 1]!).toBeGreaterThanOrEqual(164)
    })
  }
})
