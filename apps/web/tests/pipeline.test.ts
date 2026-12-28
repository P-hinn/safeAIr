import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import { policyConfig } from '../app/utils/policy'
import { parsePipelineResult } from '../app/utils/pipeline'

const message = '🙂 Anna Anna'
const first = { start: 2, end: 6, entity_type: 'PERSON', score: .88 }
const second = { ...first, start: 7, end: 11 }
const findings = [second, first, { ...first, entity_type: 'NAME', score: .7 }]
const masked = '🙂 <PERSON> <PERSON>'
const config = policyConfig({ pii_prompt: { enabled: true }, pii_output: { enabled: true } })
const preview = { mode: 'preview' as const, config, message, sample_reply: message }
const chat = { mode: 'chat' as const, config, message, historyLength: 0 }
const step = (step: string, status = 'skipped', data: object = {}) => ({ step, status, duration_ms: 2, detail: 'Details', data })
const prompt = step('pii_prompt', 'modified', { findings })
const output = step('pii_output', 'modified', { findings })
const start = [prompt, step('guardrails_prompt'), step('moderation_prompt')]
const end = [step('guardrails_output'), step('moderation_output'), output]
const trace = [...start, step('llm'), ...end]
const result = { blocked: false, blocked_step: null, blocked_reason: null, processed_prompt: masked, reply: masked, trace }
const answer = { ...result, trace: [...start, step('llm', 'ok'), ...end] }

describe('Abgleich mit der gesendeten Policy und den übermittelten Texten', () => {
  it('prüft überlappende Unicode-Positionen auf beiden Seiten und verwirft die Metadaten', () => {
    const checked = parsePipelineResult(result, preview)
    expect(checked.processed_prompt).toBe(masked)
    expect(checked.reply).toBe(masked)
    expect(checked.trace).toHaveLength(7)
    for (const item of checked.trace) expect(item).not.toHaveProperty('data')
    expect(findings[0]).toBe(second)
  })

  it.each([
    { error: { message: 'Intern' } }, { detail: { error: {} } }, { detail: 'Fehler' },
    { processed_prompt: message }, { processed_prompt: '🙂 <PERSON> Anna' }, { processed_prompt: masked + ' ' },
    { reply: message }, { reply: '🙂 Anna <PERSON>' }, { reply: masked + ' ' },
    { trace: trace.slice(1) }, { trace: trace.slice(0, -1) }, { trace: trace.toReversed() },
    { trace: [...trace, output] }, { trace: [...start, ...end] },
    { trace: [step('history', 'ok'), ...trace] }, { trace: [step('pii_history', 'error'), ...trace] },
    { trace: [step('pii_prompt', 'modified'), ...trace.slice(1)] },
    { trace: [step('pii_prompt', 'modified', { findings: [] }), ...trace.slice(1)] },
    { trace: [step('pii_prompt', 'modified', { findings: [{ ...first, end: 13 }] }), ...trace.slice(1)] },
    { trace: [step('pii_prompt', 'ok', { findings }), ...trace.slice(1)], processed_prompt: message },
    { trace: [step('pii_prompt', 'warned'), ...trace.slice(1)] },
    { trace: [step('pii_prompt'), ...trace.slice(1)], processed_prompt: message },
    { trace: [prompt, step('guardrails_prompt', 'ok'), ...trace.slice(2)] },
    { trace: [prompt, step('guardrails_prompt', 'modified', { findings }), ...trace.slice(2)] },
    { trace: [...start, step('llm', 'ok'), ...end] }
  ])('übernimmt kein widersprüchliches Ergebnis %#', patch => {
    expect(() => parsePipelineResult({ ...result, ...patch }, preview)).toThrow()
  })

  it('erwartet ohne Beispielantwort ausschließlich übersprungene Ausgabeprüfungen', () => {
    const request = { ...preview, sample_reply: null }
    const without = { ...result, reply: '', trace: [...trace.slice(0, -1), step('pii_output')] }
    expect(parsePipelineResult(without, request).reply).toBe('')
    expect(() => parsePipelineResult(result, request)).toThrow()
    expect(() => parsePipelineResult({ ...without, trace: [...trace.slice(0, -1), step('pii_output', 'ok')] }, request)).toThrow()
    expect(() => parsePipelineResult(without, preview)).toThrow()
  })

  it('vergleicht unveränderte Texte einschließlich aller Leerzeichen', () => {
    const unmodified = {
      ...result, processed_prompt: message, reply: message, trace: [step('pii_prompt', 'ok'), ...trace.slice(1, -1), step('pii_output', 'ok')]
    }
    expect(parsePipelineResult(unmodified, preview).processed_prompt).toBe(message)
    expect(() => parsePipelineResult({ ...unmodified, processed_prompt: ' ' + message }, preview)).toThrow()
    expect(() => parsePipelineResult({ ...unmodified, reply: message + ' ' }, preview)).toThrow()
  })

  it('prüft bei Modellantworten die erwarteten Platzhalter auch ohne Kenntnis der Rohantwort', () => {
    expect(parsePipelineResult(answer, chat).reply).toBe(masked)
    for (const reply of [message, '🙂 <PERSON> Anna', 'Anna <PERSON> <PERSON>', '🙂 <NAME> <PERSON>', '']) {
      expect(() => parsePipelineResult({ ...answer, reply }, chat)).toThrow()
    }
    expect(() => parsePipelineResult(result, chat)).toThrow()
  })

  it('unterscheidet fachliche Sperre, Prüffehler, Warnung und Modellfehler', () => {
    const blocked = {
      ...result, blocked: true, blocked_step: 'pii_prompt', blocked_reason: 'rule',
      processed_prompt: '', reply: 'Gesperrt', trace: [step('pii_prompt', 'blocked', { findings })]
    }
    const rule = { ...preview, config: policyConfig({ pii_prompt: { enabled: true, mode: 'block' } }) }
    expect(parsePipelineResult(blocked, rule).blocked).toBe(true)
    expect(() => parsePipelineResult({ ...blocked, trace: [] }, rule)).toThrow(ZodError)
    for (const change of [{ blocked_reason: null }, { blocked_reason: 'check_error' }, { processed_prompt: message }, { blocked_step: 'pii_output' }]) {
      expect(() => parsePipelineResult({ ...blocked, ...change }, rule)).toThrow()
    }
    expect(() => parsePipelineResult(blocked, preview)).toThrow()
    const strict = { ...preview, config: { ...config, fail_closed: true } }
    const failure = { ...blocked, blocked_reason: 'check_error', trace: [step('pii_prompt', 'blocked')] }
    expect(parsePipelineResult(failure, strict).blocked).toBe(true)
    expect(() => parsePipelineResult(failure, preview)).toThrow()
    const continued = { ...result, processed_prompt: message, trace: [step('pii_prompt', 'error'), ...trace.slice(1)] }
    expect(parsePipelineResult(continued, preview).blocked).toBe(false)
    expect(() => parsePipelineResult(continued, strict)).toThrow()
    const guard = { ...preview, config: { ...config, guardrails_prompt: { ...config.guardrails_prompt, enabled: true } } }
    const warning = { ...result, trace: [prompt, step('guardrails_prompt', 'warned'), ...trace.slice(2)] }
    expect(parsePipelineResult(warning, guard).blocked).toBe(false)
    guard.config.guardrails_prompt.action = 'block'
    expect(() => parsePipelineResult(warning, guard)).toThrow()
    const model = { ...blocked, blocked_step: 'llm', blocked_reason: 'model_error', processed_prompt: masked, trace: [...start, step('llm', 'error')] }
    expect(parsePipelineResult(model, chat).blocked).toBe(true)
    expect(() => parsePipelineResult(model, preview)).toThrow()
    expect(() => parsePipelineResult({ ...model, trace: [...model.trace, output] }, chat)).toThrow()
    const outputBlock = { ...blocked, blocked_step: 'pii_output', processed_prompt: masked, trace: [...trace.slice(0, -1), step('pii_output', 'blocked', { findings })] }
    const blockOutput = { ...preview, config: { ...config, pii_output: { ...config.pii_output, mode: 'block' as const } } }
    expect(parsePipelineResult(outputBlock, blockOutput).blocked).toBe(true)
    expect(() => parsePipelineResult({ ...outputBlock, processed_prompt: message }, blockOutput)).toThrow()
  })

  it('erkennt die zusammengefasste Verlaufsprüfung und getrennte Hinweise pro Nachricht', () => {
    const request = { ...chat, historyLength: 2 }
    const history = step('history', 'ok')
    const modified = step('pii_history', 'modified', { findings })
    const check = (...steps: typeof history[]) => parsePipelineResult({ ...answer, trace: [...steps, ...answer.trace] }, request)
    expect(check(history).blocked).toBe(false)
    expect(check(modified, modified).blocked).toBe(false)
    expect(check(modified, step('pii_history', 'error')).blocked).toBe(false)
    for (const invalid of [[], [history, history], [step('history')], [modified, history], [modified, modified, modified],
      [step('pii_history', 'ok')], [step('guardrails_history', 'warned')]]) {
      expect(() => check(...invalid)).toThrow()
    }
    const closed = { ...request, config: { ...config, fail_closed: true } }
    const blocked = {
      ...answer, blocked: true, blocked_step: 'pii_history', blocked_reason: 'check_error',
      processed_prompt: '', reply: 'Gesperrt', trace: [modified, step('pii_history', 'blocked')]
    }
    expect(parsePipelineResult(blocked, closed).blocked).toBe(true)
    expect(() => parsePipelineResult(blocked, chat)).toThrow()
  })
})
