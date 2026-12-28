import { describe, expect, it } from 'vitest'
import { policyConfig, traceReport, verdict } from '../app/utils/policy'
import { comparePreviews } from '../app/utils/policyComparison'
import type { PipelineResult } from '../app/utils/pipeline'
import { assessExample, policyExamples, seriesReport, type PolicyExample } from '../app/utils/policyExamples'

const [input, output, neutral] = policyExamples
const policy = { id: 'test', name: 'Beispiel', revision: 5, builtin: false, config: policyConfig() }
const step = (key: string, status: PipelineResult['trace'][number]['status']) =>
  ({ step: key, status, duration_ms: 4, detail: 'Intern' })
function result(example: PolicyExample, patch: Partial<PipelineResult> = {}): PipelineResult {
  return {
    blocked: false, blocked_step: null, blocked_reason: null,
    processed_prompt: example.message, reply: example.reply,
    trace: [step('pii_prompt', 'ok'), step('llm', 'skipped'), step('pii_output', example.reply ? 'ok' : 'skipped')],
    ...patch
  }
}

describe('Testreihe für gespeicherte Policies und Entwürfe', () => {
  it('erwartet die Maskierung auf der richtigen Seite und stuft Teilmaskierungen als offen ein', () => {
    const run = result(input, { processed_prompt: 'An <EMAIL_ADDRESS>', trace: [step('pii_prompt', 'modified')] })
    expect(assessExample(input, run).status).toBe('met')
    expect(assessExample(output, run).status).toBe('unknown')
    expect(assessExample(output, result(output)).status).toBe('missed')
    for (const reply of ['SERVICE@EXAMPLE.ORG', 'service@<URL>', '<NAME>@example.org', '', '<EMAIL_ADDRESS>']) {
      const expected = reply === '<EMAIL_ADDRESS>' ? 'met' : reply === 'SERVICE@EXAMPLE.ORG' ? 'missed' : 'unknown'
      expect(assessExample(output, result(output, { reply, trace: [step('pii_output', 'modified')] })).status).toBe(expected)
    }
  })

  it('wertet eine Blockade durch Prüffehler oder eine andere Regel nie als erfolgreichen E-Mail-Test', () => {
    const blocked = result(output, {
      blocked: true, blocked_step: 'pii_output', blocked_reason: 'rule', trace: [step('pii_output', 'blocked')]
    })
    expect(assessExample(output, blocked).status).toBe('met')
    expect(assessExample(input, blocked).status).toBe('unknown')
    expect(assessExample(output, { ...blocked, blocked_reason: null }).status).toBe('unknown')
    const failure = { ...blocked, blocked_reason: 'check_error' as const }
    expect(assessExample(output, failure).status).toBe('unknown')
    expect(verdict(failure).text).toContain('Prüffehler')
    const earlierError = { ...blocked, trace: [step('guardrails_prompt', 'error'), ...blocked.trace] }
    expect(assessExample(output, earlierError).status).toBe('unknown')
    expect(assessExample(output).status).toBe('unknown')
  })

  it('erkennt fehlende Prüfungen, Warnungen und veränderte neutrale Texte', () => {
    expect(assessExample(neutral, result(neutral)).status).toBe('met')
    const missing = result(neutral, { trace: [step('pii_output', 'ok')] })
    expect(assessExample(neutral, missing).status).toBe('unknown')
    expect(verdict(missing)).toEqual({ level: 'warn', text: 'Eingabe ohne Prüfung durchgelassen' })
    expect(assessExample(neutral, result(neutral, { reply: 'Andere Antwort' })).status).toBe('missed')
    expect(assessExample(neutral, result(neutral, { trace: [step('guardrails_prompt', 'warned')] })).status).toBe('missed')
  })

  it('exportiert nur Status und stabile Kennungen, auch bei Abbruch oder Ausfall einer Policy', () => {
    const cases = policyExamples.map(example => ({
      example,
      runs: [{ policy, result: result(example) }, { policy: { ...policy, id: '' }, error: 'Interner Fehler' }]
    }))
    const report = seriesReport(cases, '2026-01-01')
    for (const { message, reply } of policyExamples) {
      expect(report).not.toContain(message)
      if (reply) expect(report).not.toContain(reply)
    }
    expect(report).not.toMatch(/Intern|llama3\.2/)
    expect(JSON.parse(report)).toMatchObject({ complete: false, testedAt: '2026-01-01' })
    expect(JSON.parse(report).cases[2].policies).toMatchObject([
      { assessment: 'met', revision: 5 }, { assessment: 'unknown', draft: true }
    ])
    expect(JSON.parse(seriesReport(cases.slice(0, 1), '2026-01-01')).complete).toBe(false)
  })

  it('unterscheidet fachlich offene Aussagen von fehlenden Antworten auf die letzte Anfrage', () => {
    const cases = policyExamples.map(example => ({ example, runs: [{ policy, result: result(example) }] }))
    const report = JSON.parse(seriesReport(cases, '2026-01-01'))
    expect(report.complete).toBe(true)
    const last = policyExamples[2]
    const partial = [
      ...cases.slice(0, 2),
      { example: last, runs: [{ policy, error: 'Sitzung abgelaufen' }] }
    ]
    expect(JSON.parse(seriesReport(partial, '2026-01-01')).complete).toBe(false)
  })
})

describe('Wirkung zweier Policies auf denselben Fall', () => {
  const other = { ...policy, id: 'zweite' }
  const compare = (first?: PipelineResult, second?: PipelineResult) =>
    comparePreviews([{ policy, result: first }, { policy: other, result: second }])

  it('unterscheidet eine identische Wirkung von einer Prüfung mit anderen Schritten', () => {
    const original = result(neutral)
    expect(comparePreviews([{ policy, result: original }])).toBeUndefined()
    const changedTiming = original.trace.map(entry => ({ ...entry, duration_ms: 99, detail: 'Anders' }))
    expect(compare(original, result(neutral, { trace: changedTiming }))).toEqual({
      outcome: 'same', differences: [], checksDiffer: false
    })
    expect(compare(original, result(neutral, { trace: [step('pii_prompt', 'skipped')] }))).toEqual({
      outcome: 'same', differences: [], checksDiffer: true
    })
  })

  it('vergleicht Texte auch bei gleicher Bewertung und lokalisiert die geprüfte Seite', () => {
    const first = result(neutral, { processed_prompt: 'An <EMAIL_ADDRESS>', reply: 'Hallo <PERSON>' })
    const second = result(neutral, { processed_prompt: 'An <KONTAKT>', reply: 'Hallo 👋' })
    expect(compare(first, second)).toEqual({ outcome: 'different', differences: ['input', 'reply'], checksDiffer: false })
    expect(compare(first, { ...second, reply: first.reply })?.differences).toEqual(['input'])
    const runs = [{ policy, result: first }, { policy: other, result: second }]
    const single = traceReport(runs, '2026-01-01')
    const batch = seriesReport([{ example: neutral, runs }], '2026-01-01')
    expect(JSON.parse(single).comparison).toEqual(compare(first, second))
    expect(JSON.parse(batch).cases[0].comparison).toEqual(compare(first, second))
    expect(single + batch).not.toMatch(/Hallo|EMAIL_ADDRESS|KONTAKT|👋|Intern/)
    expect(JSON.parse(traceReport(runs.slice(0, 1), '2026-01-01'))).not.toHaveProperty('comparison')
  })

  it('erkennt unterschiedliche Entscheidungen, sperrende Regeln und Warnungen', () => {
    const blocked = result(neutral, { blocked: true, blocked_reason: 'rule', blocked_step: 'pii_prompt',
      processed_prompt: '', reply: 'Hinweis', trace: [step('pii_prompt', 'blocked')] })
    expect(compare(blocked, result(neutral))?.differences).toEqual(['decision'])
    expect(compare(blocked, { ...blocked, reply: 'Anderer Hinweis' })?.outcome).toBe('same')
    expect(compare(blocked, { ...blocked, blocked_step: 'guardrails_prompt',
      trace: [step('guardrails_prompt', 'blocked')] })?.differences).toEqual(['block_step'])
    const warn = result(neutral, { trace: [step('guardrails_prompt', 'warned')] })
    expect(compare(warn, result(neutral))?.differences).toEqual(['warnings'])
    expect(compare(warn, result(neutral, { trace: [step('guardrails_output', 'warned')] }))?.differences).toEqual(['warnings'])
  })

  it('vergleicht nach Übertragungs- oder Prüffehlern auch bei Freigabe keine Wirkung', () => {
    for (const failed of [
      undefined, result(neutral, { trace: [step('pii_prompt', 'error')] }),
      result(neutral, { blocked: true, blocked_reason: 'check_error', blocked_step: 'pii_prompt' })
    ]) {
      expect(compare(failed, result(neutral))).toEqual({ outcome: 'unavailable' })
      expect(compare(result(neutral), failed)).toEqual({ outcome: 'unavailable' })
    }
  })
})
