export const localMarker = '[MASKIERT]'

export interface TextSelection {
  text: string
  start: number
  end: number
}

// Die Auswahl im Textfeld ist in UTF-16 angegeben. Der gewählte Treffer hat
// auch bei überlappenden Vorkommen Vorrang, etwa beim zweiten „ana“ in „Banana“.
export function localMask({ text, start, end }: TextSelection) {
  if (start < 0 || end <= start || end > text.length) return
  const term = text.slice(start, end)
  if (!term.trim() || !term.isWellFormed() || term === localMarker) return
  const left = text.slice(0, start)
  const right = text.slice(end)
  function count(part: string) {
    let hits = 0
    for (let i = part.indexOf(term); i !== -1; i = part.indexOf(term, i + term.length)) hits++
    return hits
  }
  return {
    count: 1 + count(left) + count(right),
    replace(all: boolean) {
      const prefix = all ? left.replaceAll(term, localMarker) : left
      const suffix = all ? right.replaceAll(term, localMarker) : right
      const caret = prefix.length + localMarker.length
      return { text: prefix + localMarker + suffix, start: caret, end: caret }
    }
  }
}
