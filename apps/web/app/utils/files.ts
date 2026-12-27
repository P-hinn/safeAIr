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
