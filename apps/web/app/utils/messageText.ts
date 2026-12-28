import { readUtf8 } from './files'

export const MAX_MESSAGE_CHARS = 100_000

// Einzeilige Formularfelder entfernen Zeilenumbrüche beim Anzeigen.
// Vor dem Öffnen einer Vorlage müssen sichtbare und übertragene Werte übereinstimmen.
export function isSingleLine(value: string) {
  return value.isWellFormed() && !/[\r\n\0]/.test(value)
}

// Pydantic zählt Unicode-Codepunkte. JS length und HTML maxlength zählen
// UTF-16-Codeeinheiten und würden z. B. ein Emoji doppelt berücksichtigen.
export function codePointLength(value: string) {
  if (!/[\uD800-\uDBFF]/.test(value)) return value.length
  let length = 0
  for (let i = 0; i < value.length; i++) {
    if (value.codePointAt(i)! > 0xffff) i++
    length++
  }
  return length
}

function describeCharacter(code: number | undefined) {
  if (code === undefined) return 'Textende'
  if (code === 32) return 'Leerzeichen'
  if (code === 10) return 'Zeilenumbruch'
  if (code === 9) return 'Tabulator'
  const char = String.fromCodePoint(code)
  // Unsichtbare Trenn-, Steuer- und Kombinationszeichen eindeutig benennen.
  return /[\p{C}\p{Z}\p{M}]/u.test(char) ? 'U+' + code.toString(16).toUpperCase().padStart(4, '0') : '„' + char + '“'
}

// Derselbe Unicode-Maßstab wie bei der Zeichengrenze, mit Positionen ab 1.
export function firstTextDifference(expected: string, actual: string) {
  if (expected === actual) return
  let position = 1
  let offset = 0
  while (offset < expected.length || offset < actual.length) {
    const left = expected.codePointAt(offset)
    const right = actual.codePointAt(offset)
    if (left !== right) return { position, expected: describeCharacter(left), actual: describeCharacter(right) }
    offset += left! > 0xffff ? 2 : 1
    position++
  }
}

// Die API zählt Codepunkte, setSelectionRange erwartet UTF-16-Positionen.
export function selectionRange(text: string, start: number, end: number): [number, number] {
  let from = 0
  let to = 0
  for (let i = 0; i < end && to < text.length; i++) {
    if (i === start) from = to
    to += text.codePointAt(to)! > 0xffff ? 2 : 1
  }
  return [from, to]
}

// Nach einem neuen Feldwert scrollt Chromium mitunter ans Textende, WebKit
// lässt den alten Ausschnitt stehen. Die Höhe bis zur UTF-16-Position mit
// denselben Zeilenumbrüchen messen und die Fundstelle wieder sichtbar machen.
export function selectTextRange(field: HTMLTextAreaElement, from: number, to: number, block: ScrollLogicalPosition = 'center') {
  field.setSelectionRange(from, to)
  field.focus({ preventScroll: true })
  if (field.scrollHeight > field.clientHeight) {
    const measure = field.cloneNode(false) as HTMLTextAreaElement
    measure.style.cssText = `position:absolute;visibility:hidden;width:${field.offsetWidth}px;min-height:0;height:0`
    measure.value = field.value.slice(0, from)
    field.after(measure)
    field.scrollTop = measure.scrollHeight - field.clientHeight / 2
    measure.remove()
  }
  field.scrollIntoView({ block })
}

export async function readCheckFile(file: File) {
  if (!/\.(?:txt|md)$/i.test(file.name)) throw new Error('Wähle eine Textdatei im Format TXT oder Markdown (.md).')
  const tooLarge = 'Die Datei ist zu groß. Wähle einen Text mit höchstens 100.000 Zeichen.'
  // Höchstens vier Bytes je Zeichen plus eine optionale UTF-8-Kennung.
  if (file.size > MAX_MESSAGE_CHARS * 4 + 3) throw new Error(tooLarge)
  const text = (await readUtf8(file)).replace(/\r\n?/g, '\n')
  if (!text.trim()) throw new Error('Die Datei enthält keinen Text.')
  if (text.includes('\0')) throw new Error('Die Datei enthält Binärdaten. Wähle eine reine Textdatei.')
  if (codePointLength(text) > MAX_MESSAGE_CHARS) throw new Error(tooLarge)
  return text
}
