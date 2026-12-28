import { describe, it, expect } from 'vitest'
import { findingLabel, parseCheck } from '../app/utils/checks'

const request = { engine: 'presidio', language: 'de', text: '🙂 Anna Anna' }
const first = { start: 2, end: 6, score: 0.9, entity_type: 'PERSON', text: 'Anna' }
const second = { ...first, start: 7, end: 11 }
const response = {
  engine: 'presidio', language: 'de', findings: [second, first], span_count: 2, anonymized_text: '🙂 <PERSON> <PERSON>'
}

describe('Konsistenz der Einzelprüfung', () => {
  it('zeigt auch unbekannte Regelbezeichnungen als Text an', () => {
    expect(findingLabel('constructor')).toBe('constructor')
    expect(findingLabel('ALTE_REGEL')).toBe('ALTE REGEL')
    expect(findingLabel('password_assignment')).toBe('Mögliches Passwort oder Token')
  })
  it('vergleicht Unicode-Codepunkte und zählt überlappende Treffer nur einmal', () => {
    const input = { ...response, findings: [...response.findings, { ...first, entity_type: 'NAME' }] }
    const result = parseCheck('pii', input, true, request)
    expect(result).toMatchObject({ findings: [first, { ...first, entity_type: 'NAME' }, second] })
    expect(input.findings[0]).toEqual(second)
  })
  it('akzeptiert unter „Nur erkennen“ keine vom Dienst mitgelieferte Maskierung', () => {
    for (const anonymized_text of [request.text, response.anonymized_text]) {
      expect(() => parseCheck('pii', { ...response, anonymized_text }, false, request)).toThrow()
    }
  })
  it('prüft bei gleichen Positionen die längste und dann die am höchsten bewertete Erkennung', () => {
    const findings = [
      { ...first, entity_type: 'NAME', score: .5 }, { ...first, end: 4, text: 'An', score: 1 },
      first, { ...second, start: 5, text: 'a Anna', entity_type: 'ORT' }
    ]
    const input = { ...response, findings, anonymized_text: '🙂 <PERSON>', span_count: 1 }
    expect(parseCheck('pii', input, true, request)).toMatchObject({ span_count: 1 })
    expect(() => parseCheck('pii', { ...input, anonymized_text: '🙂 <NAME>' }, true, request)).toThrow()
  })
  it.each([
    { span_count: 0 }, { span_count: 1 }, { span_count: 3 }, { span_count: null },
    { findings: [first, { ...first, text: 'Fremder Text' }] },
    { findings: [first, { ...second, end: 15 }] },
    { findings: [first, { ...second, start: 8 }] },
    { anonymized_text: '🙂 <PERSON> Anna' }, { anonymized_text: '🙂 Anna <PERSON>' },
    { anonymized_text: '🙂 <PERSON>' }, { anonymized_text: '🙂 <PERSON><PERSON>' },
    { anonymized_text: '🙂 <PERSON> <NAME>' }, { anonymized_text: 'Zusatz 🙂 <PERSON> <PERSON>' },
    { anonymized_text: request.text }, { anonymized_text: ' ' }, { language: 'en' },
    { engine: 'andere' }, { findings: [], span_count: 0 }
  ])('verwirft widersprüchliche Ergebnisse %j', patch => {
    expect(() => parseCheck('pii', { ...response, ...patch }, true, request)).toThrow()
  })
  it('verwirft Freigaben mit gemeldeten Verstößen', () => {
    expect(() => parseCheck('guardrails', {
      valid: true, risk_score: 1, engine: 'heuristic', triggered: [{ rule: 'test', category: 'A' }]
    })).toThrow()
    expect(() => parseCheck('moderation', { safe: true, categories: [{ code: 'S1', label: 'Violence' }], model: 'm' })).toThrow()
  })
})

describe('Rückmeldungen der Guardrails', () => {
  const request = { text: '🙂 Mia', engine: 'heuristic' }
  const decision = { valid: false, risk_score: 0.9, engine: request.engine }
  const rule = { rule: 'Name', category: 'Test' }

  it('akzeptiert Unicode-Positionen und volltextbezogene Regeln', () => {
    const triggered = [{ ...rule, start: 2, end: 5 }, { ...rule, score: -1 }]
    expect(parseCheck('guardrails', { ...decision, triggered }, false, request)).toEqual({ ...decision, triggered })
  })
  it.each([
    { start: 1 }, { end: 2 }, { start: 2, end: 6 }, { start: 2, end: 2 },
    { score: 1.1 }, { score: -1.1 }, { score: null }, { category: '' }, { rule: ' ' }
  ])('verwirft widersprüchliche Regelangaben %j', patch => {
    const raw = { ...decision, triggered: [{ ...rule, ...patch }] }
    expect(() => parseCheck('guardrails', raw, false, request)).toThrow()
  })
})

describe('Unvollständige Prüfergebnisse', () => {
  const clean = { valid: true, risk_score: 0, triggered: [], engine: 'heuristic' }
  const safe = { safe: true, model: 'Test', categories: [] }
  it.each([
    { model: ' ' }, { error: 'Interne Meldung' }, { detail: { error: 'Interne Meldung' } }, { detail: ['Fehler'] },
    { safe: false, categories: [{ code: 'S1', label: '' }] },
    { safe: false, categories: [{ code: ' ', label: 'Test' }] }
  ])('wertet unvollständige Moderation nicht aus %j', patch => {
    expect(() => parseCheck('moderation', { ...safe, ...patch })).toThrow()
  })

  it('lehnt Fehlermeldungen mit gleichzeitiger Freigabe und leere Dienstnamen ab', () => {
    for (const patch of [{ engine: ' ' }, { error: 'Fehler' }, { detail: { error: { code: 'Fehler' } } }]) {
      expect(() => parseCheck('guardrails', { ...clean, ...patch })).toThrow()
      expect(() => parseCheck('pii', { ...response, ...patch }, true)).toThrow()
    }
    expect(() => parseCheck('pii', { ...response, language: ' ' }, true)).toThrow()
  })
})
