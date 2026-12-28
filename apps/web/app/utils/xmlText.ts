// XML 1.0 erlaubt von den C0-Steuerzeichen nur Tabulator und Zeilenwechsel.
const unsupported = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu

export function validXmlText(value: string) {
  return value.search(unsupported) === -1
}

export function normalizeXmlInput(value: string, singleLine = false) {
  return value.replace(unsupported, char => {
    // Text aus Office-Dokumenten enthält teils manuelle Zeilen- oder Seitenumbrüche.
    if (char === '\v' || char === '\f') return singleLine ? ' ' : '\n'
    return '\uFFFD'
  })
}
