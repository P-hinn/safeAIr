import { describe, expect, it, vi } from 'vitest'
import { codePointLength, firstTextDifference, readCheckFile, selectionRange } from '../app/utils/messageText'

describe('Text für eine Einzelprüfung', () => {
  it.each(['', 'abc', 'A\r\nB', 'Жüße 🙂', '🙂🙂', 'e\u0301', '👩‍💻', '\ud800X\udc00'])('zählt %j wie die API', text => {
    expect(codePointLength(text)).toBe(Array.from(text).length)
  })

  it('übersetzt Fundstellen für die Markierung im Textfeld auch hinter mehrteiligen Emojis', () => {
    const text = '👩‍💻 Mia\nMia 🙂'
    const characters = Array.from(text)
    for (let start = 0; start < characters.length; start++) {
      for (let end = start + 1; end <= characters.length; end++) {
        expect(text.slice(...selectionRange(text, start, end))).toBe(characters.slice(start, end).join(''))
      }
    }
  })

  it('findet die erste Abweichung einschließlich unsichtbarer Zeichen und Textende', () => {
    expect(firstTextDifference('korrekt', 'korrekt')).toBeUndefined()
    expect(firstTextDifference('👩‍💻🙂', '👩‍💻😉')).toEqual({ position: 4, expected: '„🙂“', actual: '„😉“' })
    expect(firstTextDifference('a b', 'a\u00a0b')).toEqual({ position: 2, expected: 'Leerzeichen', actual: 'U+00A0' })
    expect(firstTextDifference('\t', '\n')).toEqual({ position: 1, expected: 'Tabulator', actual: 'Zeilenumbruch' })
    expect(firstTextDifference('A\u200b', 'A')).toEqual({ position: 2, expected: 'U+200B', actual: 'Textende' })
    const prefix = '🙂'.repeat(99_999)
    expect(firstTextDifference(prefix, prefix + 'B')).toEqual({ position: 100_000, expected: 'Textende', actual: '„B“' })
  })

  it('liest UTF-8 mit und ohne BOM und gleicht Zeilenumbrüche ans Eingabefeld an', async () => {
    expect(await readCheckFile(new File(['\uFEFF🙂 März\r\nText\rEnde\n'], 'Text.TXT'))).toBe('🙂 März\nText\nEnde\n')
    expect(await readCheckFile(new File(['# Überschrift'], 'Notiz.md'))).toBe('# Überschrift')
  })

  it('übernimmt vollständige Unicode-Texte bis zur API-Grenze ohne Abschneiden', async () => {
    const value = '🙂'.repeat(100_000)
    expect(await readCheckFile(new File(['\uFEFF', value], 'abc.txt'))).toBe(value)
    await expect(readCheckFile(new File(['a'.repeat(100_001)], 'Text.txt'))).rejects.toThrow('100.000')
  })

  it('liest zu große Dateien gar nicht erst in den Speicher', async () => {
    const file = new File(['x'.repeat(400_004)], 'Text.txt')
    const read = vi.spyOn(file, 'arrayBuffer')
    await expect(readCheckFile(file)).rejects.toThrow('zu groß')
    expect(read).not.toHaveBeenCalled()
  })

  it('weist Binärdaten, andere Dateitypen, ungültige Codierung und leere Dateien zurück', async () => {
    await expect(readCheckFile(new File(['a\0b'], 'Test.txt'))).rejects.toThrow('Binärdaten')
    await expect(readCheckFile(new File(['abc'], 'Test.txt.pdf'))).rejects.toThrow('TXT')
    await expect(readCheckFile(new File([new Uint8Array([0xff])], 'Test.txt'))).rejects.toThrow('UTF-8')
    await expect(readCheckFile(new File([' \r\n'], 'Test.txt'))).rejects.toThrow('keinen Text')
  })
})
