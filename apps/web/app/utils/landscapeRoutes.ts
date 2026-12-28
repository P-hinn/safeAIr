type Point = { x: number; y: number }
export type MapObstacle = Point & { id: string; width: number; height: number; kind: 'system' | 'process' | 'header' }
type Port = Point & { index: number }
type Route = (source: string, target: string) => Point[] | undefined

function coordinates(values: number[]) {
  const sorted = [...new Set(values)].sort((a, b) => a - b)
  return { sorted, index: new Map(sorted.map((value, i) => [value, i])) }
}

// Die Karte ist fest angeordnet. Nur die Ränder und Mittellinien der Karten
// werden als Koordinaten benötigt, unabhängig von Zoom und Fenstergröße.
export function createMapRouter(obstacles: MapObstacle[]): Route {
  const boxes = obstacles.map(box => {
    const { x, y, width, height, kind } = box
    const dx = kind === 'header' ? 6 : 9
    const dy = kind === 'process' ? 8 : kind === 'system' ? 5 : 4
    return {
      box, left: x - dx, right: x + width + dx, top: y - dy, bottom: y + height + dy,
      cx: x + width / 2, cy: y + height / 2
    }
  })
  const { sorted: xs, index: columns } = coordinates(boxes.flatMap(b => [b.left, b.cx, b.right]))
  const { sorted: ys, index: rows } = coordinates(boxes.flatMap(b => [b.top, b.cy, b.bottom]))
  const width = xs.length
  const size = width * ys.length
  // Bei extrem unregelmäßiger Geometrie auf die Standardpfeile zurückfallen.
  if (size > 262144) return () => undefined

  const blocked = new Uint8Array(size)
  const ports = new Map<string, Port[]>()
  const cards = new Map<string, MapObstacle>()
  const targets = new Set<number>()
  for (const { box, left, right, top, bottom, cx, cy } of boxes) {
    const x0 = columns.get(left)!, x1 = columns.get(right)!
    const y0 = rows.get(top)!, y1 = rows.get(bottom)!
    // Jede Karte hat mindestens einen inneren Gitterpunkt. Zwischen
    // benachbarten freien Punkten kann daher kein Hindernis liegen.
    for (let y = y0 + 1; y < y1; y++) blocked.fill(1, y * width + x0 + 1, y * width + x1)
    if (box.kind === 'header') continue
    const row = rows.get(cy)! * width, column = columns.get(cx)!
    const ends = [{ index: row + x0, x: box.x - 2, y: cy }]
    if (box.kind === 'process') ends.push(
      { index: row + x1, x: box.x + box.width + 2, y: cy },
      { index: y0 * width + column, x: cx, y: box.y - 2 },
      { index: y1 * width + column, x: cx, y: box.y + box.height + 2 }
    )
    if (box.kind === 'process') cards.set(box.id, box)
    ports.set(box.id, ends)
  }

  // Eine Suche pro sichtbarem Pfeil. Markierungen der laufenden Suche
  // ersparen das Zurücksetzen des gesamten Gitters bei jeder Verbindung.
  let run = 0
  const seen = new Int32Array(size)
  const previous = new Int32Array(size)
  const costs = new Float64Array(size)
  const traffic = new Uint8Array(size * 2)
  // Bei vielen Karten das Ziel stärker gewichten und gemeinsame Wege zulassen.
  const dense = obstacles.length > 100
  const weight = dense ? 2.5 : 1
  const sharing = dense ? .3 : 2
  const available = (id: string) => ports.get(id)?.filter(port => !blocked[port.index]) ?? []

  return (source, target) => {
    let starts = available(source)
    let ends = available(target)
    const from = cards.get(source), to = cards.get(target)
    if (source === target) {
      // Ein importierter Selbstverweis benötigt zwei verschiedene Anschlüsse.
      starts.splice(1)
      ends.shift()
    } else if (from && to && from.y === to.y && Math.abs(from.x - to.x) - from.width < 80) {
      // Zwischen Nachbarkarten wäre der ganze Pfeil nur wenige Pixel lang.
      // Unterhalb bleibt er auch in der Bereichsansicht anklickbar.
      starts = starts.filter(p => p.y > from.y + from.height)
      ends = ends.filter(p => p.y > to.y + to.height)
    } else if (!dense && ends.some(p => !targets.has(p.index))) {
      ends = ends.filter(p => !targets.has(p.index))
    }
    if (!starts.length || !ends.length) return
    run++
    const queue: { index: number; rank: number; cost: number }[] = []
    const cx = ends.reduce((sum, p) => sum + p.x, 0) / ends.length
    const cy = ends.reduce((sum, p) => sum + p.y, 0) / ends.length

    function offer(index: number, cost: number, parent: number) {
      if (blocked[index] || seen[index] === -run || (seen[index] === run && costs[index]! <= cost)) return
      seen[index] = run
      previous[index] = parent
      costs[index] = cost
      const distance = Math.abs(xs[index % width]! - cx) + Math.abs(ys[Math.floor(index / width)]! - cy)
      const rank = cost + weight * distance
      // Kleinster Schätzwert am Ende, damit die Entnahme konstant bleibt.
      let low = 0, high = queue.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (queue[mid]!.rank >= rank) low = mid + 1
        else high = mid
      }
      queue.splice(low, 0, { index, rank, cost })
    }

    for (const start of starts) offer(start.index, 0, -1)
    while (queue.length) {
      const { index, cost } = queue.pop()!
      if (seen[index] === -run) continue
      seen[index] = -run
      const end = ends.find(p => p.index === index)
      if (end) {
        targets.add(index)
        const points: Point[] = []
        function add(p: Point) {
          const a = points.at(-2), b = points.at(-1)
          if (a && b && ((p.x === b.x && b.x === a.x) || (p.y === b.y && b.y === a.y))) points.pop()
          points.push({ x: p.x, y: p.y })
        }
        add(end)
        for (let i = index; i >= 0; i = previous[i]!) {
          add({ x: xs[i % width]!, y: ys[Math.floor(i / width)]! })
          const j = previous[i]!
          if (j < 0) add(starts.find(p => p.index === i)!)
          else {
            const segment = 2 * Math.min(i, j) + (Math.abs(i - j) === 1 ? 0 : 1)
            traffic[segment] = Math.min(3, traffic[segment]! + 1)
          }
        }
        return points.reverse()
      }

      const x = index % width, y = Math.floor(index / width)
      const parent = previous[index]!
      const horizontal = parent < 0
        ? starts.find(p => p.index === index)!.y === ys[y]
        : Math.abs(index - parent) === 1
      function visit(next: number, vertical: boolean, distance: number) {
        if (next === parent || blocked[next]) return
        const occupied = traffic[2 * Math.min(next, index) + Number(vertical)]!
        const turn = vertical === horizontal
        offer(next, cost + distance * (1 + occupied * sharing) + (turn ? 30 : 0), index)
      }
      if (x > 0) visit(index - 1, false, xs[x]! - xs[x - 1]!)
      if (x + 1 < width) visit(index + 1, false, xs[x + 1]! - xs[x]!)
      if (y > 0) visit(index - width, true, ys[y]! - ys[y - 1]!)
      if (y + 1 < ys.length) visit(index + width, true, ys[y + 1]! - ys[y]!)
    }
  }
}

function distance(a: Point, b: Point) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
}

// Kurze Teilstücke an den Anschlüssen nicht durch die Rundung verschlucken.
export function pathThrough(points: Point[]) {
  let path = 'M' + points[0]!.x + ' ' + points[0]!.y
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, c = points[i + 1]
    const length = distance(a, b)
    total += length
    if (c) {
      const r = Math.min(5, length / 2, distance(b, c) / 2)
      const toward = (p: Point) => [b.x + Math.sign(p.x - b.x) * r, b.y + Math.sign(p.y - b.y) * r].join(' ')
      path += 'L' + toward(a) + 'Q' + b.x + ' ' + b.y + ' ' + toward(c)
    } else path += 'L' + b.x + ' ' + b.y
  }
  // Kurze Verbindungen innerhalb einer oder zweier Kartenspalten über
  // lange Linien legen. Sonst fangen diese den gesamten Klickbereich ab.
  const zIndex = total < 330 ? 3 : total < 650 ? 2 : 1
  return { path, points, zIndex }
}

export type LabelBox = Point & { width: number; height: number }

// Freie Abschnitte einer Linie suchen. Die Zeilen begrenzen die Prüfung
// auf benachbarte Karten und bereits vergebene Beschriftungen.
export function createLabelPlacer(obstacles: MapObstacle[], area: { width: number; height: number }) {
  const height = 22
  const rows = new Map<number, LabelBox[]>()
  function occupy(rect: LabelBox) {
    for (let i = Math.floor((rect.y - 2) / height); i <= Math.floor((rect.y + rect.height + 2) / height); i++) {
      const row = rows.get(i)
      if (row) row.push(rect)
      else rows.set(i, [rect])
    }
  }
  obstacles.forEach(occupy)

  function space(x: number, y: number, desired: number) {
    if (y < 3 || y + height > area.height - 3) return
    let left = 3, right = area.width - 3
    for (let i = Math.floor(y / height); i <= Math.floor(y / height) + 1; i++) {
      for (const rect of rows.get(i) ?? []) {
        if (rect.y + rect.height + 2 <= y || rect.y >= y + height + 2) continue
        if (rect.x > x) right = Math.min(right, rect.x - 2)
        else left = Math.max(left, rect.x + rect.width + 2)
        if (x < left || x > right) return
      }
    }
    const width = Math.min(desired, right - left)
    if (width < Math.min(desired, 54)) return
    return { x: Math.max(left, Math.min(x - width / 2, right - width)), y, width, height }
  }

  return (points: Point[], text: string) => {
    const desired = Math.min(218, 18 + text.length * 6)
    let best: LabelBox | undefined
    let score = -Infinity
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!
      const length = distance(a, b)
      if (length < 16) continue
      for (const fraction of length < 80 ? [.5] : [.5, .25, .75]) {
        const x = a.x + (b.x - a.x) * fraction
        const y = a.y + (b.y - a.y) * fraction
        for (const offset of [0, -6, 6]) {
          const box = space(x, y - height / 2 + offset, desired)
          if (!box) continue
          const candidate = box.width - Math.abs(box.x + box.width / 2 - x) / 4
            - Math.abs(offset) + Math.min(length, 300) / 20
          if (candidate > score) {
            best = box
            score = candidate
          }
        }
      }
    }
    if (best) occupy(best)
    return best
  }
}
