// Systemkarten sind 58 px hoch und benötigen mindestens 10 px Abstand.
// In einem 68-px-Abschnitt liegt höchstens eine Oberkante. Daher können
// nur dieser Abschnitt und seine beiden Nachbarn den Platz blockieren.
export function createSystemPositioner() {
  const minimum = 68
  const step = 72
  const occupied = new Map<number, number>()
  const next = new Map<number, number>()
  return (desiredY: number) => {
    let y = next.get(desiredY) ?? desiredY
    for (;;) {
      const row = Math.floor(y / minimum)
      const above = occupied.get(row - 1) ?? -Infinity
      const below = occupied.get(row + 1) ?? Infinity
      if (!occupied.has(row) && y - above >= minimum && below - y >= minimum) {
        occupied.set(row, y)
        // Mehrere Flüsse desselben Prozesses können die belegten Plätze überspringen.
        next.set(desiredY, y + step)
        return y
      }
      y = next.get(y) ?? y + step
    }
  }
}

interface GroupBox { x: number; y: number; width: number; height: number }

// Die Reihenfolge der Ebenen, Bereiche und Prozesse bleibt beim Einpassen gleich.
export function landscapeGrid(layers: number[][], compact: boolean, hasSystems: boolean) {
  const gap = compact ? 18 : 24
  const card = compact ? { width: 206, height: 82 } : { width: 248, height: 134 }
  const dx = card.width + gap
  const dy = card.height + gap
  const groupGap = compact ? 26 : 36
  const inset = compact ? 18 : 20
  const header = compact ? 48 : 52
  const systemLane = hasSystems ? 230 : 0
  const minimum = (compact ? 1480 : 1280) + systemLane
  const bandGap = 28

  function pack(columns: number, limit: number) {
    let width = minimum
    let top = 12
    const bands = layers.map(counts => {
      let x = 58
      let y = top + 42
      let rowHeight = 0
      const groups = counts.map(count => {
        const w = 2 * inset + Math.min(count, columns) * dx - gap
        const h = header + inset + Math.ceil(count / columns) * dy - gap
        if (x > 58 && x + w + 38 + systemLane > limit) {
          x = 58
          y += rowHeight + groupGap
          rowHeight = 0
        }
        const box = { x, y, width: w, height: h }
        width = Math.max(width, x + w + 38 + systemLane)
        x += w + groupGap
        rowHeight = Math.max(rowHeight, h)
        return box
      })
      const height = Math.max(210, y - top + rowHeight + 20)
      const band = { y: top, height, groups }
      top += height + bandGap
      return band
    })
    function position(box: GroupBox, index: number) {
      return { x: box.x + inset + index % columns * dx, y: box.y + header + Math.floor(index / columns) * dy }
    }
    return { width, height: top - bandGap, bands, position, card }
  }

  let best = pack(3, minimum)
  // Bei langen Karten die Bereiche auf mehrere Spalten verteilen. Pro
  // Spaltenzahl die Umbruchbreite an das Format der Übersicht annähern.
  const aspect = 1.16
  const extent = (grid: typeof best) => Math.max(grid.width, grid.height * aspect)
  if (best.height * aspect <= best.width) return best
  const sizes = layers.flat()
  if (sizes.reduce((a, b) => a + b, 0) <= 12) return best
  const largest = sizes.reduce((a, b) => Math.max(a, b), 0)
  const maxColumns = Math.max(3, Math.ceil(Math.sqrt(largest * dy * aspect / dx)))
  for (let columns = 3; columns <= maxColumns; columns++) {
    let low = minimum
    let high = Math.ceil(extent(best))
    while (low <= high) {
      const limit = Math.floor((low + high) / 2)
      const grid = pack(columns, limit)
      if (extent(grid) < extent(best)) best = grid
      if (grid.height * aspect > limit) low = limit + 1
      else high = limit - 1
    }
  }
  return best
}

// Eine hohe Spalte von Systemkarten kann alle Prozesse aus dem sichtbaren
// Ausschnitt verdrängen. Kurze Spalten bleiben bei ihren Quellprozessen.
export function systemGrid(grid: { width: number; height: number }, desired: number[]) {
  const x = grid.width - 188
  const dx = 178
  const dy = 72
  if (desired.length * 68 <= grid.height) {
    const place = createSystemPositioner()
    const positions = desired.map(y => ({ x, y: place(y) }))
    if (positions.every(item => item.y + 58 < grid.height)) {
      return { positions, width: grid.width, height: grid.height }
    }
  }

  // Die erste Spalte ist in der Breite der Prozessebenen bereits enthalten.
  const widthFor = (columns: number) => grid.width + (columns - 1) * dx
  const heightFor = (columns: number) => Math.max(grid.height, Math.ceil(desired.length / columns) * dy + 24)
  const extent = (columns: number) => Math.max(widthFor(columns), heightFor(columns) * 1.6)
  let columns = 1
  for (let n = 2; n <= desired.length && widthFor(n) < extent(columns); n++) {
    if (extent(n) < extent(columns)) columns = n
  }

  // Die Zuordnung zu den Datenflüssen bleibt trotz Sortierung bestehen.
  const height = heightFor(columns)
  const sorted = desired.map((target, index) => ({ target, index })).sort((a, b) => a.target - b.target)
  const positions: { x: number; y: number }[] = []
  let y = 12 - dy
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i]!
    const column = i % columns
    if (!column) {
      const remaining = Math.ceil((sorted.length - i) / columns)
      y = Math.max(y + dy, Math.min(item.target, height - 12 - remaining * dy))
    }
    positions[item.index] = { x: x + column * dx, y }
  }
  return { positions, width: widthFor(columns), height }
}
