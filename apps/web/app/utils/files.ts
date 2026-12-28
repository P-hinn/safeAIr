// File.text() würde fehlerhafte Bytes still durch das Ersatzzeichen ersetzen.
export async function readUtf8(file: File) {
  const bytes = await file.arrayBuffer()
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Die Datei muss als UTF-8 gespeichert sein.')
  }
}

// Im Dateinamen zählt der im Browser angezeigte Kalendertag.
// Zeitstempel im Inhalt der Berichte bleiben ISO-Zeitpunkte in UTC.
export function localFileDate(date = new Date()) {
  const part = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`
}

export function downloadText(filename: string, text: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  // Safari benötigt die URL noch nach dem Klick.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function csvTable(rows: string[][]) {
  // Beim Öffnen in einer Tabellenkalkulation keine Formeln aus Feldwerten ausführen.
  const cell = (value: string) => {
    const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  return '\uFEFF' + rows.map(row => row.map(cell).join(';')).join('\r\n')
}
