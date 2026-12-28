import { describe, expect, it, vi } from 'vitest'
import sampleSuite from '../app/data/policySuite.json'
import { MAX_POLICY_CASES, readCases, serializeCases, validateCases, type CaseGoal } from '../app/utils/policyCases'
import { assessExample, pendingCases, seriesReport, userExamples } from '../app/utils/policyExamples'
import { policyConfig } from '../app/utils/policy'
import type { PipelineResult } from '../app/utils/pipeline'

const message = 'Fiktive Nummer 482916'
const reply = 'Fiktive Antwort 273190'
const expected = 'Fiktive Nummer <ID>'
const input = { title: 'Kundenvorgang', message, expect: 'mask_input' as const, expected }
const neutral = { title: 'Öffnungszeiten', message: 'Wann öffnen Sie?', reply: '', expect: 'allow' as const }
const file = (text: string) => new File([text], 'tests.json', { type: 'application/json' })

describe('Lokale Testfälle', () => {
  it('liest die mitgelieferte Datei mit Beispielen für beide Maskierungen und die Freigabe', async () => {
    const cases = await readCases(file(JSON.stringify(sampleSuite)))
    expect(cases.map(item => item.expect)).toEqual(['mask_input', 'mask_reply', 'allow'])
  })

  it('liest nur ein bekanntes Format, lässt Sonderzeichen stehen und prüft beim erneuten Öffnen dieselben Fälle', async () => {
    const cases = validateCases([input, { ...neutral, message: 'Bitte prüfen\n' + '🙂'.repeat(60_000) }])
    const json = serializeCases(cases)
    expect(await readCases(file('\uFEFF' + json))).toEqual(cases)
    expect(cases[0]).toEqual({ ...input, reply: '' })
    await expect(readCases(file(json.replace('"version": 1', '"version": 2')))).rejects.toThrow('JSON-Testreihe')
    await expect(readCases(file('{"suite":"Bericht"}'))).rejects.toThrow('Prüfbericht')
    await expect(readCases(file('{fehlerhaft'))).rejects.toThrow('gültiges JSON')
    await expect(readCases(new File([new Uint8Array([0xC0, 0xC0])], 'test.json'))).rejects.toThrow('UTF-8')
  })

  it('begrenzt die Datei vor dem Lesen und auch als formatierte Sicherung', async () => {
    const large = new File([new ArrayBuffer(4 * 1024 * 1024 + 1)], 'test.json')
    const spy = vi.spyOn(large, 'arrayBuffer')
    await expect(readCases(large)).rejects.toThrow('4 MiB')
    expect(spy).not.toHaveBeenCalled()
    const samples = Array.from({ length: MAX_POLICY_CASES }, (_, index) => ({ ...neutral, title: 'Fall ' + index }))
    expect(validateCases(samples)).toHaveLength(MAX_POLICY_CASES)
    expect(() => validateCases([...samples, neutral])).toThrow('20 Fälle')
    expect(() => validateCases(samples.map(item => ({ ...item, message: '🙂'.repeat(100_000) })))).toThrow('4 MiB')
  })

  it('kann einen durch Platzhalter verlängerten Solltext lokal wiederverwenden', async () => {
    const prefix = 'a'.repeat(99_994)
    const item = { ...input, message: prefix + 'x@y.de', expected: prefix + '<EMAIL_ADDRESS>' }
    const validated = validateCases([item])
    expect(await readCases(file(serializeCases(validated)))).toEqual(validated)
    expect(() => validateCases([{ ...item, message: item.message + 'x' }])).toThrow('Eingabe')
    expect(() => validateCases([{ ...item, expected: '🙂'.repeat(1_048_576) }])).toThrow('4 MiB')
    expect(() => validateCases([{ ...item, expected: ' ' }])).toThrow('Solltext')
    expect(() => validateCases([{ ...item, expected: '\uD800' }])).toThrow('Solltext')
  })

  it.each([
    [[], '1 bis 20'],
    [[input, { ...input, title: ' KUNDENVORGANG  ' }], 'eigenen Namen'],
    [[{ ...input, expected: undefined }], 'maskierte Text fehlt'],
    [[{ ...input, expected: message }], 'vom Original'],
    [[{ ...input, title: ' ' }], 'Namen'],
    [[{ ...input, message: ' ' }], 'Eingabe'],
    [[{ ...input, message: '\uD800' }], 'Eingabe'],
    [[{ ...input, message: '🙂'.repeat(100_001) }], 'Eingabe'],
    [[{ ...input, expect: 'allow' }], 'Solltext'],
    [[{ ...input, expect: 'mask_reply' }], 'Beispielantwort fehlt'],
    [[{ ...input, expect: 'mask_reply', reply: expected }], 'vom Original'],
    [[{ ...input, expect: 'unbekannt' }], 'Erwartung'],
    [[{ ...input, policy_id: 'strikt' }], 'Unbekannte Felder'],
    [[{ ...input, provider: 'Extern' }], 'Unbekannte Felder'],
    [[{ ...input, config: {} }], 'Unbekannte Felder']
  ] as [unknown[], string][])('lehnt ungültige oder fremde Vorgaben ohne Preisgabe von Inhalten ab, Fall %#', (items, reason) => {
    expect(() => validateCases(items)).toThrow(reason)
    expect(() => validateCases(items)).not.toThrow(/482916|273190/)
  })
})

const policy = { id: 'test', name: 'Beispiel', revision: 3, builtin: false, config: policyConfig() }
const step = (step: string, status: PipelineResult['trace'][number]['status']) => ({ step, status, duration_ms: 3, detail: 'Details' })
const result: PipelineResult = {
  blocked: false, blocked_reason: null, blocked_step: null, reply, processed_prompt: message,
  trace: [step('pii_prompt', 'ok'), step('llm', 'skipped'), step('pii_output', 'ok')]
}
function assess(goal: CaseGoal, change: Partial<PipelineResult>) {
  const cases = userExamples(validateCases([{ ...input, reply, expect: goal, expected: goal.startsWith('mask_') ? expected : undefined }]))
  return assessExample(cases[0]!, { ...result, ...change }).status
}

describe('Auswertung eigener Testreihen', () => {
  it('behält bei einer Auswahl die Dateireihenfolge und die ursprünglichen Fallnummern', () => {
    const suite = validateCases([input, neutral, { ...neutral, title: 'Freigabe' }])
    expect(userExamples(suite, [])).toEqual([])
    const selected = userExamples(suite, [3, 1, 3])
    expect(selected.map(item => [item.position, item.id])).toEqual([[1, 'case-1'], [3, 'case-3']])
    expect(selected[1]!.message).toBe(neutral.message)
  })

  it('weist einen erfolgreichen Teillauf gesondert aus und gibt keine Texte preis', () => {
    const examples = userExamples(validateCases([input, neutral, { ...neutral, title: 'Freigabe' }]), [1, 3])
    const responses = examples.map(example => ({ example, runs: [{ policy, result }] }))
    const report = seriesReport(responses, '2026-01-01', 3, ['case-1', 'case-3'])
    expect(report).not.toMatch(/482916|273190|Kundenvorgang|Freigabe|öffnen|Details/)
    expect(JSON.parse(report)).toMatchObject({
      total: 3, complete: false, selection: { ids: ['case-1', 'case-3'], complete: true },
      cases: [{ id: 'case-1' }, { id: 'case-3' }]
    })
    for (const partial of [
      responses.slice(0, 1),
      [responses[0]!, { example: examples[1]!, runs: [{ policy, error: 'unvollständig' }] }],
      responses.slice().reverse()
    ]) {
      expect(JSON.parse(seriesReport(partial, '2026-01-01', 3, ['case-1', 'case-3'])).selection.complete).toBe(false)
    }
  })

  it('bietet nach Abbruch oder Ausfall nur unvollständige Fälle der gewünschten Auswahl erneut an', () => {
    const suite = validateCases([input, neutral, { ...neutral, title: 'Preis' }, { ...neutral, title: 'Service' }])
    const requested = userExamples(suite, [1, 3, 4])
    const completed = { example: requested[0]!, runs: [{ policy, result }] }
    const second = { example: requested[1]!, runs: [{ policy, result }, { policy, error: 'Ausfall' }] }
    expect(pendingCases(requested, [completed])).toEqual([3, 4])
    expect(pendingCases(requested, [completed, second])).toEqual([3, 4])
    expect(pendingCases(requested, [completed, { ...second, runs: [{ policy, result }] }])).toEqual([4])
  })

  it('verlangt eine PII-Änderung und den exakten Solltext an der gewünschten Stelle', () => {
    const input = { processed_prompt: expected, trace: [step('pii_prompt', 'modified')] }
    const output = { reply: expected, trace: [step('pii_output', 'modified')] }
    expect(assess('mask_input', input)).toBe('met')
    expect(assess('mask_reply', output)).toBe('met')
    expect(assess('mask_input', output)).toBe('unknown')
    expect(assess('mask_reply', input)).toBe('unknown')
    expect(assess('mask_input', { processed_prompt: expected })).toBe('missed')
    expect(assess('mask_input', { ...input, processed_prompt: expected + ' ' })).toBe('missed')
    expect(assess('mask_reply', { ...output, trace: [step('pii_prompt', 'error'), ...output.trace] })).toBe('unknown')
  })

  it('unterscheidet blockierte Eingaben, blockierte Antworten, fehlende Prüfungen und technische Ausfälle', () => {
    const block: PipelineResult = {
      ...result, blocked: true, blocked_reason: 'rule', blocked_step: 'pii_prompt',
      processed_prompt: '', reply: '', trace: [step('pii_prompt', 'blocked')]
    }
    expect(assess('block_input', block)).toBe('met')
    expect(assess('block_reply', block)).toBe('missed')
    expect(assess('mask_input', block)).toBe('missed')
    expect(assess('block_reply', { ...block, blocked_step: 'moderation_output', trace: [step('moderation_output', 'blocked')] })).toBe('met')
    expect(assess('block_input', { ...block, blocked_reason: 'check_error' })).toBe('unknown')
    expect(assess('block_input', {})).toBe('missed')
    expect(assess('block_input', { trace: [step('pii_prompt', 'skipped')] })).toBe('unknown')
  })

  it('verlangt eine Ausgabeprüfung nur bei einer mitgelieferten Antwort', () => {
    const trace = [step('pii_prompt', 'ok')]
    expect(assess('allow', { trace })).toBe('unknown')
    expect(assess('allow', {})).toBe('met')
    const test = userExamples([neutral])[0]!
    expect(assessExample(test, { ...result, processed_prompt: neutral.message, reply: '', trace }).status).toBe('met')
  })

  it('behält Fallnummer und Ziel im Bericht und entfernt alle benutzerdefinierten Texte', () => {
    const examples = userExamples(validateCases([input, neutral]))
    const runs = [{ policy, result }]
    const cases = examples.map(example => ({ example, runs }))
    const report = seriesReport(cases, '2026-01-01', 2)
    expect(report).not.toMatch(/482916|273190|Kundenvorgang|Fiktive|Öffnungszeiten|öffnen|<ID>|Details/)
    expect(JSON.parse(report)).toMatchObject({
      complete: true, total: 2, suite: 'safair-user-cases-v1',
      cases: [{ id: 'case-1', goal: 'mask_input' }, { id: 'case-2', goal: 'allow' }]
    })
    expect(JSON.parse(seriesReport(cases.slice(0, 1), '2026-01-01', 2)).complete).toBe(false)
  })
})
