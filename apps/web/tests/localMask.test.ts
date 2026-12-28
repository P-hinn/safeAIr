import { describe, expect, it } from 'vitest'
import { localMarker, localMask } from '../app/utils/localMask'

describe('Lokale Ergänzung einer Maskierung', () => {
  it('ersetzt nur die Markierung oder alle identischen Stellen und setzt den Cursor richtig', () => {
    const term = 'X-4.$*'
    const text = '🙂 X-4.$* und x-4.$*\nX-4.$* <EMAIL_ADDRESS>'
    const start = text.lastIndexOf(term)
    const selection = localMask({ text, start, end: start + term.length })!
    expect(selection.count).toBe(2)
    expect(selection.replace(false).text).toBe('🙂 X-4.$* und x-4.$*\n[MASKIERT] <EMAIL_ADDRESS>')
    const all = selection.replace(true)
    expect(all.text).toBe('🙂 [MASKIERT] und x-4.$*\n[MASKIERT] <EMAIL_ADDRESS>')
    expect(all.start).toBe(all.end)
    expect(all.text.slice(all.end)).toBe(' <EMAIL_ADDRESS>')
  })

  it('behält bei überlappenden Vorkommen die markierte Stelle bei', () => {
    const mask = localMask({ text: 'Banana und Bandana', start: 3, end: 6 })!
    expect(mask.count).toBe(2)
    expect(mask.replace(true).text).toBe('Ban[MASKIERT] und Band[MASKIERT]')
  })

  it('verhindert leere oder abgeschnittene Markierungen', () => {
    for (const [start, end] of [[0, 0], [1, 2], [0, 1], [2, 4], [-1, 2], [0, 5]] as const) {
      expect(localMask({ text: '🙂 \n', start, end })).toBeUndefined()
    }
    expect(localMask({ text: localMarker, start: 0, end: localMarker.length })).toBeUndefined()
  })

  it('behandelt 50.000 identische Symbole ohne eine Liste einzelner Treffer', () => {
    const mask = localMask({ text: '🙂'.repeat(50_000), start: 2, end: 4 })!
    expect(mask.count).toBe(50_000)
    expect(mask.replace(true).text).toBe(localMarker.repeat(50_000))
  })
})
