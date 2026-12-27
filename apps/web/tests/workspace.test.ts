import { describe, expect, it } from 'vitest'
import { createDefaultDataFlows, createDefaultProcesses, isBpmnActivity } from '../app/composables/useProcessMap'
import { actionsCsv, governanceActions } from '../app/utils/actions'
import { checkDetails, checkSummary, parseCheck } from '../app/utils/checks'
import {
  activeSteps, chatHistory, parsePipelineResult, parsePolicyFile, policyConfig, policyInventorySchema, providerInventorySchema,
  serializePolicy, traceReport, verdict,
  type ChatTurn, type PipelineResult
} from '../app/utils/policy'
import { compatibleEngine, engineInventorySchema, platformHealthSchema, scanSchema, serviceError, supportsEngine } from '../app/utils/service'
import { monitoringSchema } from '../app/utils/monitoring'

function turn(id: number, status: 'ok' | 'blocked' | 'modified' = 'modified'): ChatTurn {
  return {
    message: 'Eingabe ' + id,
    result: {
      blocked: status === 'blocked',
      blocked_step: status === 'blocked' ? 'pii_prompt' : null,
      processed_prompt: 'Bearbeitet ' + id,
      reply: 'Antwort ' + id,
      trace: [{ step: 'pii_prompt', status, detail: 'Details ' + id, duration_ms: 12 }]
    }
  }
}

describe('Policy-Vergleich und Chat', () => {
  it('überträgt nur Name und Einstellungen einer Policy als neuen Entwurf', () => {
    const policy = { id: 'nur-pii', builtin: true, revision: 3, name: 'Kontakt', config: policyConfig() }
    const file = serializePolicy(policy)
    expect(JSON.parse(file)).toEqual({ format: 'safair-policy', version: 1, name: 'Kontakt', config: policy.config })
    const copy = parsePolicyFile('\uFEFF' + file)
    expect(copy).toEqual({ id: '', builtin: false, name: 'Kontakt', config: policy.config })
    copy.config.pii_prompt.enabled = false
    expect(policy.config.pii_prompt.enabled).toBe(true)
  })

  it('verwirft fremde Dateien, ungültige Regeln und versteckte Server-IDs', () => {
    const config = policyConfig()
    const template = { format: 'safair-policy', name: 'Kontakt', version: 1, config }
    for (const patch of [
      { format: 'safair-process-map' }, { version: 2 }, { name: ' ' }, { id: 'standard' }, { builtin: true },
      { config: {} }, { config: { ...config, auth: 'unerwartet' } },
      { config: { ...config, pii_prompt: { ...config.pii_prompt, enabled: 'false' } } },
      { config: { ...config, llm: { ...config.llm, token: 'unerwartet' } } }
    ]) expect(() => parsePolicyFile(JSON.stringify({ ...template, ...patch }))).toThrow()
    expect(() => parsePolicyFile('ungültig')).toThrow()
  })

  it('unterscheidet im Prüfbericht Entwürfe und gespeicherte Versionen', () => {
    const saved = { id: 'test', name: 'Schutz', builtin: false, revision: 4, config: policyConfig() }
    const draft = { id: '', name: 'Test', builtin: false, config: policyConfig() }
    const report = JSON.parse(traceReport([{ policy: draft }, { policy: saved }], '2026-01-01'))
    expect(report.policies[0]).toMatchObject({ name: 'Test', draft: true })
    expect(report.policies[0]).not.toHaveProperty('id')
    expect(report.policies[1]).toMatchObject({ name: 'Schutz', id: 'test', revision: 4, draft: false })
  })

  it('aktiviert bei alten Teilkonfigurationen keine zusätzlichen Prüfungen', () => {
    const config = policyConfig({ pii_output: { enabled: true, mode: 'block', engine: 'presidio' } })
    expect(activeSteps(config, 'prompt')).toEqual([])
    expect(activeSteps(config).map(step => step.key)).toEqual(['pii_output'])
    expect(activeSteps(policyConfig()).length).toBeGreaterThan(0)
  })

  it('sendet nur bearbeitete freigegebene Paare und berücksichtigt die letzten 25 davon', () => {
    const turns = Array.from({ length: 28 }, (_, index) => turn(index))
    turns.splice(15, 0, turn(123, 'blocked'))
    turns.push(turn(456, 'blocked'))
    const history = chatHistory(turns)
    expect(history).toHaveLength(50)
    expect(history[0]).toEqual({ role: 'user', content: 'Bearbeitet 3' })
    expect(history.at(-1)).toEqual({ role: 'assistant', content: 'Antwort 27' })
    expect(JSON.stringify(history)).not.toMatch(/Eingabe|123|456/)
  })

  it('kürzt den Kontext bei langen Texten ausschließlich an Paargrenzen', () => {
    const long = turn(1)
    long.result.reply = 'a'.repeat(100_000)
    expect(chatHistory([turn(0), long, turn(2)])).toEqual(chatHistory([turn(2)]))
    expect(chatHistory([turn(0), long])).toEqual([])
  })

  it('unterscheidet übersprungene und fehlgeschlagene Prüfungen von einer Freigabe', () => {
    const result = turn(1).result
    const entry = result.trace[0]!
    expect(verdict(result).level).toBe('ok')
    entry.status = 'skipped'
    result.trace.push({ ...entry, step: 'llm', status: 'ok' })
    expect(verdict(result).text).toContain('Ohne Prüfung')
    entry.status = 'warned'
    expect(verdict(result).text).toContain('Warnung')
    entry.status = 'error'
    expect(verdict(result).text).toContain('Prüffehler')
    expect(verdict(turn(2, 'blocked').result).level).toBe('error')
  })

  it('verwirft widersprüchliche Antworten, leere Chats und unbekannte Prüfschritte', () => {
    const result = turn(1).result
    const preview = { ...result, reply: '' }
    expect(parsePipelineResult(preview, 'preview')).toEqual(preview)
    expect(() => parsePipelineResult(preview, 'chat')).toThrow()
    expect(() => parsePipelineResult({ ...result, blocked: true }, 'preview')).toThrow()
    expect(() => parsePipelineResult({ ...result, trace: [] }, 'chat')).toThrow()
    expect(() => parsePipelineResult({ ...result, trace: [{ ...result.trace[0], step: 'Fremder Text' }] }, 'chat')).toThrow()
  })

  it('übernimmt weder Inhalte noch Rohdaten und Fehlermeldungen in den Bericht', () => {
    const policy = { id: 'test', name: 'Schutz', builtin: false, config: policyConfig() }
    const result: PipelineResult = turn(1).result
    const trace = [{ ...result.trace[0]!, data: { text: 'Rohdaten' } }]
    const parsed = parsePipelineResult({ ...result, trace }, 'preview')
    expect(parsed.trace[0]).not.toHaveProperty('data')
    const report = traceReport([{ policy, result: { ...result, trace } }, { policy, error: 'Interner Fehler' }], '2026-01-01')
    expect(report).not.toMatch(/Bearbeitet|Antwort|Details|Rohdaten|Interner Fehler|llama3.2/)
    expect(JSON.parse(report).policies[0].trace).toEqual([{ step: 'pii_prompt', status: 'modified', duration_ms: 12 }])
  })
})

describe('Antworten der Fachdienste', () => {
  it('erkennt leere, doppelte und unvollständige Einträge im Katalog', () => {
    const item = { name: 'presidio', title: 'Presidio', detail: '', status: 'ready' }
    const inventory = { default: 'presidio', engines: [item] }
    expect(engineInventorySchema.parse(inventory)).toEqual(inventory)
    for (const engines of [[], [null], [item, item], [{ name: 'falsch' }], [{ ...item, scopes: true }]]) {
      expect(engineInventorySchema.safeParse({ ...inventory, engines }).success).toBe(false)
    }
    expect(providerInventorySchema.safeParse({ providers: [{ ...item, name: 'openai', models: 'model' }] }).success).toBe(false)
  })

  it('liest alte Teilkonfigurationen und lehnt mehrdeutige Policy-IDs und ungültige Versionen ab', () => {
    const policy = { id: 'vorhanden', builtin: false, name: 'Kontakt', config: { pii_prompt: { enabled: true } } }
    const { policies } = policyInventorySchema.parse({ policies: [policy] })
    expect(activeSteps(policies[0]!.config).map(s => s.key)).toEqual(['pii_prompt'])
    expect(policies[0]!.config.pii_prompt.mode).toBe('anonymize')
    for (const invalid of [[policy, policy], [{ ...policy, revision: 0 }], [{ ...policy, config: 'falsch' }]]) {
      expect(policyInventorySchema.safeParse({ policies: invalid }).success).toBe(false)
    }
  })

  it('verhindert einen irreführenden grünen Status und ungültige Zeitangaben', () => {
    const down = { status: 'degraded', services: { pii: { status: 'down' } } }
    expect(platformHealthSchema.safeParse(down).success).toBe(true)
    expect(platformHealthSchema.safeParse({ ...down, status: 'ok' }).success).toBe(false)
    expect(platformHealthSchema.safeParse({ status: 'ok', services: {} }).success).toBe(false)
    const scan = { id: 'demo', preset: 'demo', tool: 'demo', status: 'completed', started_at: 'unbekannt' }
    expect(scanSchema.safeParse(scan).success).toBe(false)
  })

  it('verwirft unvollständige oder widersprüchliche Monitoring-Messungen', () => {
    const sample = { checkedAt: '2026-04-04T10:00:00Z', status: 'up', latencyMs: 2 }
    const summary = {
      servicesUp: 1, servicesTotal: 1, endpointsUp: 1, endpointsTotal: 1, capabilitiesAvailable: 0,
      capabilitiesTotal: 0, averageLatencyMs: 2, uptimePercent: 100, activeIssues: 0
    }
    const valid = {
      ...sample, durationMs: 2, summary, capabilities: [], history: { pii: [sample] },
      checks: [{ ...sample, id: 'pii', name: 'Health', service: 'pii', path: '/health', critical: true, kind: 'health', statusCode: 200 }],
      services: [{ ...sample, id: 'pii', name: 'PII', endpointsUp: 1, endpointsTotal: 1, capabilityIssues: 0, uptimePercent: 100 }]
    }
    expect(monitoringSchema.safeParse(valid).success).toBe(true)
    for (const patch of [{ checks: [null] }, { history: { pii: [{}] } }, { summary: { ...summary, servicesTotal: 3 } }]) {
      expect(monitoringSchema.safeParse({ ...valid, ...patch }).success).toBe(false)
    }
  })
})

describe('Prüfergebnisse', () => {
  it('unterscheidet überlappende Erkennungen von betroffenen Textstellen', () => {
    const finding = { entity_type: 'PERSON', score: 0.9, text: 'Bernd', start: 0, end: 5 }
    const result = parseCheck('pii', {
      engine: 'presidio', language: 'de', span_count: 1,
      findings: [finding, { ...finding, entity_type: 'ORGANIZATION' }]
    })
    expect(checkSummary(result)).toEqual({ text: '2 Erkennungen an einer Textstelle', warn: true })
  })

  it('sortiert Fundstellen und hält Rohtexte aus den technischen Details heraus', () => {
    const finding = { entity_type: 'PERSON', score: 0.9, text: 'Bernd', start: 8, end: 13 }
    const result = parseCheck('pii', {
      engine: 'presidio', language: 'de', anonymized_text: '<PERSON> + <PERSON>',
      findings: [finding, { ...finding, text: 'Peter', start: 0, end: 5 }]
    }, true)
    expect(checkSummary(result)).toEqual({ text: '2 Fundstellen erkannt', warn: true })
    const details = checkDetails(result)
    expect(JSON.parse(details).findings[0].start).toBe(0)
    expect(details).not.toMatch(/Bernd|Peter|anonymized_text/)
  })

  it('weist fehlende Maskierungen und ungültige Entscheidungen zurück', () => {
    expect(() => parseCheck('pii', { engine: 'presidio', language: 'de', findings: [] }, true)).toThrow()
    expect(() => parseCheck('guardrails', { engine: 'heuristic', valid: 'false', risk_score: 0, triggered: [] })).toThrow()
    expect(() => parseCheck('moderation', { model: 'm', categories: [] })).toThrow()
    expect(checkDetails(parseCheck('moderation', { safe: true, categories: [], model: 'm', raw: 'Intern' }))).not.toContain('Intern')
  })

  it('prüft Sprachen, Einsatzbereich und Verfügbarkeit getrennt', () => {
    const engine = { name: 'test', title: 'Test', detail: '', status: 'ready', languages: ['*'], scopes: ['prompt'] }
    expect(supportsEngine(engine, 'de', 'prompt')).toBe(true)
    expect(supportsEngine(engine, undefined, 'output')).toBe(false)
    expect(supportsEngine({ ...engine, status: 'not_configured' }, 'de')).toBe(false)
    expect(compatibleEngine({ languages: ['en', 'es'] }, 'de')).toBe(false)
  })

  it('erklärt Ablauf, Zeitüberschreitung und Validierungsfehler ohne Rohdaten', () => {
    expect(serviceError({ status: 401 })).toContain('erneut anmelden')
    expect(serviceError({ cause: { name: 'TimeoutError' } })).toContain('Zeitlimit')
    expect(serviceError({ data: { detail: [{ msg: 'Value error, Bitte prüfen', input: 'Geheim' }] } })).toEqual('Bitte prüfen')
    expect(serviceError(new Error('Rohantwort'))).not.toContain('Rohantwort')
  })
})

describe('Aufgaben im Dashboard', () => {
  it('meldet fehlende Policies nur bei bekannter Liste und ordnet sie dem Datenfluss zu', () => {
    const processes = createDefaultProcesses()
    const flow = createDefaultDataFlows()[0]!
    Object.assign(flow, { linkedPolicyIds: ['standard', 'alte-policy'], isExternal: true, controlStatus: 'covered' })
    const matched = (policies?: Set<string>) => governanceActions(processes, [flow], policies).find(item => item.query.flow === flow.id)
    expect(matched()).toBeUndefined()
    expect(matched(new Set(['standard', 'alte-policy']))).toBeUndefined()
    const missing = matched(new Set(['standard']))
    expect(missing?.detail).toBe('Policy fehlt · alte-policy')
    expect(missing?.level).toBe('high')
  })

  it('verlinkt Übergaben zum Anlegen und vermeidet eine zweite Aufgabe für vorhandene Datenflüsse', () => {
    const processes = createDefaultProcesses()
    const source = processes[0]!
    source.relations = [{ id: 'übergabe', type: 'handoff', label: 'Angebot übergeben', targetId: processes[1]!.id }]
    const pending = governanceActions(processes, []).find(item => item.query.handoff === 'übergabe')
    expect(pending?.query.process).toBe(source.id)
    expect(actionsCsv([pending!])).toContain('übergabe')
    const flow = createDefaultDataFlows()[0]!
    Object.assign(flow, { sourceProcessId: source.id, targetProcessId: processes[1]!.id, sensitivity: 'unclassified' })
    const actions = governanceActions(processes, [flow])
    expect(actions.some(item => item.query.handoff === 'übergabe')).toBe(false)
    expect(actions.find(item => item.query.flow === flow.id)?.detail).toContain('Sensitivität')
  })

  it('bündelt gleichzeitige Lücken und verlinkt den richtigen Datensatz', () => {
    const processes = createDefaultProcesses()
    const flow = createDefaultDataFlows()[0]!
    Object.assign(flow, { owner: '', label: '=Wert', sensitivity: 'personal', linkedGuardrailIds: [], monitoringStatus: 'deviation' })
    const actions = governanceActions(processes, [flow])
    const matches = actions.filter(item => item.query.flow === flow.id)
    expect(matches).toHaveLength(1)
    const item = matches[0]!
    expect(item.level).toBe('high')
    expect(item.query.process).toBe(flow.sourceProcessId)
    expect(item.detail).toContain('PII-Schutz')
    expect(item.detail).toContain('Abweichung')
    expect(item.detail).toContain('Owner')
    expect(actionsCsv([item])).toContain('"' + "'=Wert" + '"')
    const firstMedium = actions.findIndex(item => item.level === 'medium')
    expect(firstMedium).toBeGreaterThan(0)
    expect(actions.slice(firstMedium).every(item => item.level === 'medium')).toBe(true)
  })

  it('berücksichtigt menschliche Freigabe, PII-Dienste und den Schritt im Direktlink', () => {
    const processes = createDefaultProcesses()
    const process = processes[0]!
    const step = process.steps.find(isBpmnActivity)!
    Object.assign(step, { risk: 'high', owner: 'Team', humanApproval: false, control: 'Prüfung', toolIds: [] })
    const flow = createDefaultDataFlows()[0]!
    Object.assign(flow, { sensitivity: 'personal', linkedGuardrailIds: ['aws-comprehend'] })
    const actions = governanceActions(processes, [flow])
    const item = actions.find(item => item.query.step === step.id && item.query.process === process.id)
    expect(item?.level).toBe('high')
    expect(item?.detail).toEqual('Manuelle Freigabe fehlt')
    expect(actions.some(item => item.query.flow === flow.id && item.detail.includes('PII-Schutz'))).toBe(false)
  })
})
