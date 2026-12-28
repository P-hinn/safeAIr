import { describe, expect, it } from 'vitest'
import { createDefaultDataFlows, createDefaultProcesses, isBpmnActivity } from '../app/composables/useProcessMap'
import { actionsCsv, governanceActions } from '../app/utils/actions'
import { checkDetails, checkSummary, parseCheck } from '../app/utils/checks'
import {
  activeSteps, chatContext, chatReport, flowPolicyIndex, parsePolicyFile, policyConfig, policyCopyName, policyInventorySchema, policySummarySchema, policySearchText, policySettings, providerInventorySchema,
  serializePolicy, traceReport, verdict,
  type ChatTurn
} from '../app/utils/policy'
import type { PipelineResult } from '../app/utils/pipeline'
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

function chatHistory(turns: ChatTurn[]) {
  return chatContext(turns).messages
}

describe('Policy-Vergleich und Chat', () => {
  it('findet nur aktive Prüfdienste sowie ID, Name und Modell der Policy', () => {
    const config = policyConfig({
      pii_output: { enabled: true, mode: 'block', engine: 'scrubadub' },
      moderation_prompt: { enabled: true, action: 'warn' }
    })
    const text = policySearchText({ id: 'QA-1', name: 'Kunden Service', builtin: false, config })
    for (const phrase of ['kunden service', 'qa-1', 'ollama', 'llama3.2', 'personenbezogene daten', 'pii', 'scrubadub', 'moderation', 'llama-guard']) {
      expect(text).toContain(phrase)
    }
    for (const phrase of ['presidio', 'heuristic', 'guardrails']) expect(text).not.toContain(phrase)
  })

  it('vergleicht aktive Regeln in Ausführungsreihenfolge und blendet abgeschaltete Optionen aus', () => {
    const next = policyConfig()
    const old = policyConfig()
    old.pii_output.engine = 'andere-engine'
    old.guardrails_prompt.action = 'warn'
    old.pii_prompt.mode = 'block'
    old.fail_closed = true
    const changes = policySettings(next, old).filter(row => row.different)
    expect(changes).toEqual([
      { label: 'Eingabe · Personenbezogene Daten', current: 'presidio · Maskieren', other: 'presidio · Blockieren', different: true },
      { label: 'Eingabe · Guardrails', current: 'heuristic · Blockieren', other: 'heuristic · Warnen', different: true },
      { label: 'Bei Prüffehlern', current: 'Fortfahren', other: 'Blockieren', different: true }
    ])
    expect(policySettings(next).every(row => !row.different)).toBe(true)
  })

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
    expect(() => parsePolicyFile('ungültig')).toThrow(/kein gültiges JSON/)
    expect(() => parsePolicyFile('{"format":"safair-policy-suite"}')).toThrow(/Playground/)
    expect(() => parsePolicyFile('{"format":"safair-process-map"}')).toThrow(/Prozesskarte/)
  })

  it('lehnt für Eingabefelder ungeeignete Namen und IDs schon beim Import ab', () => {
    const provider = { name: 'ollama', title: 'Test', detail: '', status: 'ready' }
    for (const name of ['A\nB', 'A\rB', 'A\0B', 'A\ud83dB', 'A\ude00B']) {
      const config = policyConfig()
      const template = { format: 'safair-policy', version: 1, name: 'Vorlage', config }
      expect(() => parsePolicyFile(JSON.stringify({ ...template, name }))).toThrow(/Name muss einzeilig/)
      config.llm.model = name
      expect(() => parsePolicyFile(JSON.stringify(template))).toThrow(/Modell-ID muss einzeilig/)
      config.llm.model = 'modell'
      config.pii_prompt.engine = name
      expect(() => parsePolicyFile(JSON.stringify(template))).toThrow(/Prüfdienst-ID muss einzeilig/)
      expect(providerInventorySchema.safeParse({ providers: [{ ...provider, models: [name] }] }).success).toBe(false)
    }
  })

  it('wendet bei Policy-Namen, Engines und Modellen die Zeichengrenzen der API an', () => {
    const model = '🙂'.repeat(200)
    const config = policyConfig()
    config.llm.model = model
    config.pii_prompt.engine = '🙂'.repeat(80)
    const entry = { id: 'test', name: '🙂'.repeat(120), builtin: false, config }
    expect(policyInventorySchema.safeParse({ policies: [entry] }).success).toBe(true)
    expect(parsePolicyFile(serializePolicy(entry)).name).toBe(entry.name)
    expect(() => serializePolicy({ ...entry, name: entry.name + 'a' })).toThrow()
    const provider = { name: 'ollama', title: 'Test', detail: '', status: 'ready' }
    expect(providerInventorySchema.safeParse({ providers: [{ ...provider, models: [model] }] }).success).toBe(true)
    expect(providerInventorySchema.safeParse({ providers: [{ ...provider, models: [model + 'a'] }] }).success).toBe(false)
    config.llm.model += 'a'
    expect(() => serializePolicy(entry)).toThrow()
  })

  it('trennt für den Kopienamen auch an der Zeichengrenze keine Emojis', () => {
    const name = 'x'.repeat(111) + '🙂'
    expect(policyCopyName(name + 'Test')).toBe(name + ' (Kopie)')
    expect(Array.from(policyCopyName('🙂'.repeat(120)))).toHaveLength(120)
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

  it('lässt Beiträge gezielt aus, ohne ältere Paare unbemerkt nachzuschieben', () => {
    const turns = Array.from({ length: 26 }, (_, index) => turn(index + 1))
    turns[5]!.omitted = true
    const history = chatHistory(turns)
    expect(history).toHaveLength(48)
    expect(history[0]?.content).toBe('Bearbeitet 2')
    expect(history.some(entry => entry.content === 'Antwort 6')).toBe(false)
    turns[5]!.omitted = false
    expect(chatHistory(turns)).toHaveLength(50)
  })

  it('wiederholt keine unmaskierten Daten nach einem technischen PII-Fehler', () => {
    for (const step of ['pii_prompt', 'pii_output']) {
      const failed = turn(2)
      failed.result.trace = [{ step, status: 'error', detail: 'Prüfung fehlgeschlagen', duration_ms: 2 }]
      expect(chatHistory([turn(1), failed, turn(3)])).toEqual(chatHistory([turn(1), turn(3)]))
    }
  })

  it('zeigt nur versendbare Texte an und zählt die ausgewählten Paare mit ihren Trennzeichen', () => {
    const short = turn(1)
    short.result.processed_prompt = '🙂'
    short.result.reply = 'OK'
    const skipped = { ...turn(2), omitted: true }
    const turns = [short, skipped, turn(3, 'blocked'), { ...turn(4), isolated: true }, short]
    const context = chatContext(turns)
    expect(context.choices.map(pair => pair.number)).toEqual([1, 2, 5])
    expect(context.numbers).toEqual([1, 5])
    expect(context.characters).toBe(12)
    expect(JSON.stringify(context.choices)).not.toContain('Eingabe')
    expect(chatContext([{ ...short, omitted: true }]).messages).toEqual([])
    skipped.result.reply = 'a'.repeat(100_000)
    expect(chatContext(turns)).toMatchObject({ limited: true, numbers: [5], characters: 5 })
  })

  it('exportiert die Prüfungen aller Chatseiten ohne Inhalte, Modell-IDs oder freie Namen', () => {
    const policy = { id: 'strikt', name: 'Freier Name', builtin: false, revision: 3, config: policyConfig() }
    const turns = Array.from({ length: 60 }, (_, i) => ({
      ...turn(i, i === 30 ? 'blocked' : 'ok'), isolated: i === 0, historyTurns: i < 2 ? [] : [i]
    }))
    const text = chatReport(policy, 'ollama', turns, '2026-01-02')
    expect(text).not.toMatch(/Freier Name|llama3.2|Details|Bearbeitet|Eingabe \d|Antwort \d/)
    const report = JSON.parse(text)
    expect(report.policy).toEqual({ id: 'strikt', revision: 3 })
    expect(report.turns).toHaveLength(60)
    expect(report.turns[0]).toMatchObject({ number: 1, isolated: true, historyPairs: 0 })
    expect(report.turns[30]).toMatchObject({ number: 31, historyTurns: [30], historyPairs: 1, blocked: true, blocked_step: 'pii_prompt' })
    expect(report.turns[59].trace).toEqual([{ step: 'pii_prompt', status: 'ok', duration_ms: 12 }])
  })

  it('nimmt eigenständige Nachrichten auch nach dem Einschalten des Verlaufs nicht in den Kontext auf', () => {
    const separate: ChatTurn = { ...turn(2), isolated: true }
    expect(chatHistory([turn(1), separate, turn(3)])).toEqual(chatHistory([turn(1), turn(3)]))
    expect(chatHistory([separate])).toEqual([])
  })

  it('kürzt den Kontext bei langen Texten ausschließlich an Paargrenzen', () => {
    const long = turn(1)
    long.result.reply = 'a'.repeat(100_000)
    expect(chatHistory([turn(0), long, turn(2)])).toEqual(chatHistory([turn(2)]))
    expect(chatHistory([turn(0), long])).toEqual([])
  })

  it('zählt auch im Chatverlauf wie die API Unicode-Zeichen und die Trennzeilen', () => {
    const pair = turn(1)
    pair.result.processed_prompt = '🙂'.repeat(60_000)
    pair.result.reply = 'a'.repeat(39_998)
    expect(chatHistory([pair])).toHaveLength(2)
    pair.result.reply += 'b'
    expect(chatHistory([pair])).toHaveLength(0)
  })

  it('unterscheidet übersprungene und fehlgeschlagene Prüfungen von einer Freigabe', () => {
    const result = turn(1).result
    const entry = result.trace[0]!
    expect(verdict(result)).toEqual({ level: 'warn', text: 'Antwort ohne Prüfung durchgelassen' })
    result.reply = ''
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

  it('übernimmt weder Inhalte noch Rohdaten und Fehlermeldungen in den Bericht', () => {
    const policy = { id: 'test', name: 'Schutz', builtin: false, config: policyConfig() }
    const result: PipelineResult = turn(1).result
    const trace = [{ ...result.trace[0]!, data: { text: 'Rohdaten' } }]
    const report = traceReport([{ policy, result: { ...result, trace } }, { policy, error: 'Interner Fehler' }], '2026-01-01')
    expect(report).not.toContain(result.processed_prompt)
    expect(report).not.toContain(result.reply)
    expect(report).not.toMatch(/Details|Rohdaten|Interner Fehler|llama3.2/)
    expect(JSON.parse(report).policies[0].trace).toEqual([{ step: 'pii_prompt', status: 'modified', duration_ms: 12 }])
  })
})

describe('Antworten der Fachdienste', () => {
  it('erkennt leere, doppelte und unvollständige Einträge im Katalog', () => {
    const item = { name: 'presidio', title: 'Presidio', detail: '', status: 'ready' }
    const inventory = { default: 'presidio', engines: [item] }
    expect(engineInventorySchema.parse(inventory)).toEqual(inventory)
    expect(engineInventorySchema.safeParse({ ...inventory, default: 'unknown' }).success).toBe(false)
    for (const engines of [[], [null], [item, item], [{ name: 'falsch' }], [{ ...item, scopes: true }]]) {
      expect(engineInventorySchema.safeParse({ ...inventory, engines }).success).toBe(false)
    }
    const provider = { ...item, name: 'openai', models: ['demo'] }
    expect(providerInventorySchema.safeParse({ providers: [provider] }).success).toBe(true)
    for (const models of ['model', [], ['demo', 'demo'], ['  '], ['a'.repeat(201)]]) {
      expect(providerInventorySchema.safeParse({ providers: [{ ...provider, models }] }).success).toBe(false)
    }
    expect(providerInventorySchema.safeParse({ providers: [{ ...provider, models: [], status: 'manual' }] }).success).toBe(true)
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

  it('übernimmt aus alten Konfigurationen nur bekannte Felder und ausdrücklich aktivierte oder deaktivierte Prüfungen', () => {
    const identity = { id: 'vorhanden', revision: 1, builtin: false, name: 'Test' }
    const parse = (config: unknown) => ({ policies: [{ ...identity, config }] })
    for (const config of [
      {}, { pii_promt: { enabled: true } }, { fail_closed: null }, { llm: null },
      { guardrails_prompt: { action: 'block' } }, { pii_output: false },
      { moderation_prompt: { enabled: false, aktion: 'warn' } }
    ]) {
      expect(policyInventorySchema.safeParse(parse(config)).success).toBe(false)
      expect(policySummarySchema.safeParse(parse(config)).success).toBe(false)
    }
    const legacy = parse({ llm: { model: 'lokal' }, guardrails_output: { enabled: true } })
    const policy = policyInventorySchema.parse(legacy).policies[0]!
    expect(policy.config.llm).toEqual({ provider: 'ollama', model: 'lokal' })
    expect(policy.config.guardrails_output).toEqual({ enabled: true, engine: 'heuristic', action: 'warn' })
    expect(policySummarySchema.parse(legacy).policies).toEqual([identity])
  })

  it('trennt kompakte Policy-Identitäten von ausführbaren Konfigurationen und gesperrten Einträgen', () => {
    const identity = { id: 'vorhanden', builtin: false, name: 'Kontakt', revision: 3 }
    const invalid = { ...identity, id: 'alt' }
    const summary = { policies: [identity], invalid_policies: [invalid] }
    expect(policySummarySchema.parse(summary)).toEqual(summary)
    expect(policyInventorySchema.safeParse(summary).success).toBe(false)
    const full = { ...summary, policies: [{ ...identity, config: policyConfig() }] }
    expect(policySummarySchema.parse(full)).toEqual(summary)
    expect(policyInventorySchema.parse(full)).toEqual(full)
    for (const bad of [
      { ...summary, policies: [invalid] },
      { ...summary, policies: [{ ...identity, config: null }] },
      { ...summary, policies: [{ ...identity, revision: 0 }] },
      { ...summary, invalid_policies: [{ ...invalid, config: policyConfig() }] }
    ]) expect(policySummarySchema.safeParse(bad).success).toBe(false)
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
    for (const patch of [
      { checks: [null] }, { history: { pii: [{}] } }, { summary: { ...summary, servicesTotal: 3 } },
      { status: 'down' }, { summary: { ...summary, activeIssues: 1 } }, { summary: { ...summary, endpointsUp: 0 } },
      { services: [{ ...valid.services[0], endpointsUp: 0 }] }, { services: [{ ...valid.services[0], id: 'anderer-dienst' }] },
      { history: {} }, { history: { pii: [{ ...sample, status: 'down' }] } },
      { checks: [...valid.checks, ...valid.checks], summary: { ...summary, endpointsTotal: 2, endpointsUp: 2 } }
    ]) {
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

  it('erklärt Proxy-Ausfälle, ohne technische Fehlermeldungen anzuzeigen', () => {
    expect(serviceError({ status: 503, data: { message: 'Service Unavailable' } })).toContain('Monitoring')
    expect(serviceError({ status: 503, data: { message: 'Interne Notiz' } })).not.toContain('Interne Notiz')
    expect(serviceError({ status: 503, data: { error: 'protection_not_configured' } })).toContain('Zugriffsschutz')
    expect(serviceError({ status: 504, data: { message: 'Gateway Timeout' } })).toContain('Zeitlimit')
    expect(serviceError({ name: 'FetchError', cause: { name: 'TypeError' } })).toContain('Verbindung')
    expect(serviceError({ status: 503, data: { detail: { error: { message: 'Modell einrichten' } } } }))
      .toBe('Modell einrichten')
  })

  it('erklärt Ablauf, Zeitüberschreitung und Validierungsfehler ohne Rohdaten', () => {
    expect(serviceError({ data: { detail: [{ msg: 42 }] } })).toContain('Eingaben')
    expect(serviceError({ data: { detail: { error: { message: { input: 'Geheim' } } } } })).toBeTypeOf('string')
    expect(serviceError({ status: 503, data: { message: ['Geheim'] } })).toContain('Monitoring')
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
    const matched = (ids?: string[]) => governanceActions(processes, [flow],
      ids && flowPolicyIndex(ids.map(id => ({ id, name: id, builtin: false })))).find(item => item.query.flow === flow.id)
    expect(matched()).toBeUndefined()
    expect(matched(['standard', 'alte-policy'])).toBeUndefined()
    const missing = matched(['standard'])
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
    expect(actionsCsv([item], 'unavailable')).toContain('"Nicht geprüft"')
    expect(actionsCsv([item], 'checked')).toContain('"Abgeglichen"')
    expect(actionsCsv([item], 'unlinked')).toContain('"Keine Zuordnung"')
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
