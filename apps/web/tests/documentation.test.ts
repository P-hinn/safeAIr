import { describe, expect, it } from 'vitest'
import { checkDocumentation, headingIds } from './documentation'

describe('Lokale Anleitungen', () => {
  it('findet die Abschnitte mit Umlauten und lässt Überschriften in Beispielen aus', () => {
    const source = ['# Übersicht', '## Käufe & Übergaben!', '```sh', '# shell', '```', '### Ein `Wert`'].join('\n')
    expect([...headingIds(source)]).toEqual(['übersicht', 'käufe--übergaben', 'ein-wert'])
  })

  it('prüft Dateien, Abschnittslinks und Testbefehle der README und aller Anleitungen', () => {
    const result = checkDocumentation()
    expect(result.links).toBeGreaterThan(0)
    expect(result.commands).toBeGreaterThan(0)
  })
})
