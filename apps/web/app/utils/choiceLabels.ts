// Wiederholt importierte Prozesse und gleichnamige Aktivitäten bleiben auswählbar.
// Auch die ergänzte Beschriftung kann bereits ein eigenständiger Name sein.
export function choiceLabels<T extends { id: string }>(items: T[], name: (item: T) => string) {
  const labels = new Map<string, string>()
  const used = new Set<string>()
  const duplicates = new Set<string>()
  for (const item of items) {
    const label = name(item).trim() || item.id
    if (used.has(label)) duplicates.add(label)
    used.add(label)
    labels.set(item.id, label)
  }
  for (const [id, label] of labels) {
    if (!duplicates.has(label)) continue
    const base = label + ' · ' + (id || 'Entwurf')
    let choice = base
    let n = 2
    while (used.has(choice)) choice = base + ' (' + n++ + ')'
    labels.set(id, choice)
    used.add(choice)
  }
  return labels
}

// Die ID ist nur bei gleichnamigen Flüssen Teil der Anzeige.
// Die Bezeichnung im Editor und in der Sicherung bleibt unverändert.
export function dataFlowLabels(flows: { id: string; label: string }[]) {
  return choiceLabels(flows, flow => flow.label.trim() || 'Unbenannter Datenfluss')
}

// Kürzel dürfen weder kombinierte Buchstaben noch Emoji-Folgen auftrennen.
// Ältere Browser ohne Segmenter iterieren zumindest über ganze Codepoints.
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('de') : undefined

export function labelPrefix(value: string, count = 2) {
  let prefix = ''
  for (const part of graphemes?.segment(value) ?? value) {
    prefix += typeof part === 'string' ? part : part.segment
    if (--count === 0) break
  }
  return prefix.toUpperCase().trimEnd()
}

export function departmentInitials(value: string) {
  return value.split(/[\s&/]+/).filter(Boolean).slice(0, 2).map(part => labelPrefix(part, 1)).join('')
}
