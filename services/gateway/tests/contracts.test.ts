import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { Ajv } from 'ajv'
import { openApiDocument } from '../src/openapi.js'

// Die Beispiele und Rückgabedaten gegen dieselben Schemata wie in Swagger abgleichen.
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true })
const { components, paths } = openApiDocument
function validator(schema: object) {
  return ajv.compile({ components, ...schema })
}

function schemaFor(name: string) {
  assert.ok(Object.hasOwn(components.schemas, name), 'Fehlendes Schema ' + name)
  return validator({ $ref: '#/components/schemas/' + name })
}

test('policy inventory distinguishes summaries and valid complete configurations', () => {
  const operation = paths['/api/orchestrator/v1/policies'].get
  const listing = validator(operation.responses[200].content['application/json'].schema)
  const identity = { id: 'test', name: 'Beispiel', revision: 1, builtin: false }
  const compact = { policies: [identity], invalid_policies: [] }
  assert.ok(listing(compact))
  assert.ok(listing({ policies: [], invalid_policies: [identity] }))
  assert.ok(!listing({ ...compact, policies: [{ ...identity, config: null }] }))
  assert.ok(!listing({ ...compact, policies: [{ ...identity, revision: 0 }] }))
  assert.ok(!listing({ ...compact, invalid_policies: [{ ...identity, config: {} }] }))
})

test('creating and updating a policy can reuse a UUID for a manual retry', () => {
  const writeKey = components.parameters.PolicyWriteKey
  assert.equal(writeKey.in, 'header')
  assert.equal(writeKey.name, 'Idempotency-Key')
  const valid = validator(writeKey.schema)
  assert.ok(valid('58c14fd0-36a2-42f2-b54c-af2cb0534635'))
  assert.ok(valid('58c14fd036a242f2b54caf2cb0534635'))
  assert.ok(!valid('keine UUID'))
  for (const operation of [paths['/api/orchestrator/v1/policies'].post, paths['/api/orchestrator/v1/policies/{policyId}'].put]) {
    assert.ok(operation.parameters.some(parameter => parameter.$ref.endsWith('/PolicyWriteKey')))
    assert.ok(operation.responses[409])
  }
})

test('published JSON examples satisfy their request schemas', () => {
  let checked = 0
  for (const [path, methods] of Object.entries(paths)) {
    for (const operation of Object.values(methods)) {
      if (!('requestBody' in operation)) continue
      const { content } = operation.requestBody
      if (!('application/json' in content)) continue
      const body = content['application/json']
      if (!('example' in body)) continue
      const valid = validator(body.schema)
      assert.ok(valid(body.example), path + ' · ' + ajv.errorsText(valid.errors))
      checked++
    }
  }
  assert.ok(checked >= 7)
})

test('service contracts describe guardrail findings and provider inventories', () => {
  const request = schemaFor('GuardrailRequest')
  assert.ok(request({ text: 'Beispiel', engine: 'heuristic', all_matches: true }))
  assert.ok(request({ text: 'Beispiel', engine: 'lakera' }))
  assert.ok(!request({ text: 'Beispiel', engine: 'lakera', all_matches: true }))
  assert.ok(!request({ text: 'Beispiel', engine: 'heuristic', all_matches: 'false' }))
  const guard = schemaFor('GuardrailResult')
  const result = { valid: true, risk_score: 0, engine: 'heuristic', triggered: [] }
  assert.ok(guard(result))
  assert.ok(guard({ ...result, valid: false, risk_score: 0.5, triggered: [{ category: 'test', rule: 'example', start: 0, end: 4 }] }))
  for (const patch of [{ risk_score: -1 }, { triggered: [{}] }, { engine: null }]) assert.ok(!guard({ ...result, ...patch }))
  const inventory = schemaFor('ProviderInventory')
  const provider = { name: 'ollama', title: 'Ollama', models: ['demo'], status: 'ready', detail: 'Ein Modell' }
  assert.ok(inventory({ providers: [provider] }))
  assert.ok(!inventory({ providers: [{ ...provider, models: ['demo', 'demo'] }] }))
  assert.ok(!inventory({ providers: [{ ...provider, status: 'ok' }] }))
  assert.ok(!inventory({ providers: [{ ...provider, models: ['a\nb'] }] }))
})

test('only consistent service responses qualify as completed checks', () => {
  const analysis = schemaFor('PiiAnalysis')
  const empty = { engine: 'presidio', language: 'de', findings: [], span_count: 0 }
  assert.ok(analysis(empty))
  assert.ok(!analysis({ ...empty, engine: ' ' }))
  assert.ok(!analysis({ ...empty, language: '' }))
  const guard = schemaFor('GuardrailResult')
  const decision = { valid: false, engine: 'heuristic', risk_score: 1 }
  const trigger = { category: 'Test', rule: 'Beispiel' }
  assert.ok(guard({ ...decision, triggered: [] }))
  assert.ok(guard({ ...decision, triggered: [trigger] }))
  assert.ok(!guard({ ...decision, valid: true, triggered: [trigger] }))
  assert.ok(!guard({ ...decision, triggered: [{ ...trigger, start: 2 }] }))
  assert.ok(!guard({ ...decision, triggered: [{ ...trigger, end: 4 }] }))
  const moderation = schemaFor('ModerationResult')
  const result = { safe: false, model: 'Beispiel', categories: [{ code: 'S1', label: 'Test' }], raw: 'unsafe S1' }
  assert.ok(moderation(result))
  assert.ok(moderation({ ...result, categories: [], raw: 'unsafe' }))
  assert.ok(!moderation({ ...result, safe: true }))
  assert.ok(!moderation({ ...result, model: ' ' }))
  assert.ok(!moderation({ ...result, categories: [{ code: ' ', label: 'Test' }] }))
})

test('pipeline results describe the decision and use metadata without raw PII in traces', () => {
  const valid = schemaFor('PipelineResult')
  const finding = { entity_type: 'PERSON', start: 0, end: 4, score: 0.9 }
  const entry = { step: 'pii_prompt', status: 'blocked', duration_ms: 3, detail: 'PII gefunden', data: { findings: [finding] } }
  const result = {
    blocked: true, blocked_step: 'pii_prompt', blocked_reason: 'rule', processed_prompt: '', reply: 'Gesperrt', trace: [entry]
  }
  assert.ok(valid(result))
  assert.ok(!valid({ ...result, trace: [] }))
  assert.ok(!valid({ ...result, blocked: false }))
  assert.ok(!valid({ ...result, blocked_reason: null }))
  assert.ok(!valid({ ...result, blocked_reason: 'model_error' }))
  assert.ok(!valid({ ...result, blocked_step: 'history' }))
  assert.ok(!valid({ ...result, trace: [{ ...entry, step: 'unbekannt' }] }))
  assert.ok(!valid({ ...result, trace: [{ ...entry, status: 'modified', data: {} }] }))
  for (const patch of [{ text: 'Anna' }, { score: 2 }, { start: -1 }, { entity_type: ' ' }]) {
    assert.ok(!valid({ ...result, trace: [{ ...entry, data: { findings: [{ ...finding, ...patch }] } }] }))
  }
  const direct = schemaFor('PiiFinding')
  assert.ok(direct({ ...finding, text: 'Anna' }))
  assert.ok(!direct(finding))
})

test('request schemas reject typos in nested settings and invalid chat parameters', () => {
  const policy = schemaFor('PolicyRequest')
  const chat = schemaFor('ChatRequest')
  const rule = { name: 'Test', config: { guardrails_prompt: { enabled: true, engine: 'heuristic' } } }
  assert.ok(policy(rule))
  for (const name of ['A\rB', 'A\nB', 'A\0B']) {
    assert.ok(!policy({ ...rule, name }))
    assert.ok(!policy({ ...rule, config: { llm: { model: name } } }))
    assert.ok(!policy({ ...rule, config: { pii_prompt: { enabled: true, engine: name } } }))
    assert.ok(!chat({ message: 'Test', model: name }))
  }
  assert.ok(!policy({ ...rule, typo: 'test' }))
  assert.ok(!policy({ ...rule, config: { guardrails_prompt: { enabled: true, acton: 'block' } } }))
  assert.ok(!policy({ ...rule, config: { llm: { modle: 'demo' } } }))
  assert.ok(chat({ message: 'Test', provider: null }))
  assert.ok(!chat({ message: 'Test', provider: 'unbekannt' }))
  assert.ok(!chat({ message: 'Test', history: [{ role: 'user', content: 'Test', typo: true }] }))
})

test('known API errors contain a machine-readable JSON response schema', () => {
  for (const [path, methods] of Object.entries(paths)) {
    for (const operation of Object.values(methods)) {
      for (const [status, response] of Object.entries(operation.responses)) {
        if (Number(status) < 400) continue
        assert.ok(response && typeof response === 'object' && 'content' in response, path + ' ' + status)
        assert.ok(response.content && typeof response.content === 'object' && 'application/json' in response.content)
      }
    }
  }
})
