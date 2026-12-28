import { strict as assert } from 'node:assert'
import { createHmac, randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import Fastify from 'fastify'
import { Ajv } from 'ajv'
import { config } from '../src/config.js'
import { buildGateway } from '../src/app.js'

const upstream = Fastify()
const secret = randomBytes(32).toString('hex')
const payload = Buffer.from(String(Date.now() + 60_000)).toString('base64url')
const signature = createHmac('sha256', secret).update(payload).digest('base64url')
const headers = { cookie: `safair_session=${payload}.${signature}` }
let gateway: Awaited<ReturnType<typeof buildGateway>>
let health = 'ok'
let healthProbes = 0
const identity = { id: 'standard', name: 'Standard', builtin: true, revision: 1 }
let policyView: unknown
let policyList: unknown = { policies: [identity], invalid_policies: [] }
let inventory: unknown = { default: 'local', engines: [
  { name: 'local', title: 'Lokal', status: 'ready' },
  { name: 'optional', title: 'Optional', status: 'not_installed' }
] }
const manual = { name: 'openai', title: 'OpenAI', detail: '', status: 'manual', models: [] }
let providers: unknown = [manual]
let probes = 0

before(async () => {
  process.env.SESSION_SECRET = secret
  process.env.SITE_PASSWORD = randomBytes(16).toString('hex')
  upstream.get('/health', async () => { healthProbes++; return { status: health } })
  upstream.get('/v1/engines', async () => { probes++; return inventory })
  upstream.get('/v1/providers', async () => ({ providers }))
  upstream.get<{ Querystring: { view?: string } }>('/v1/policies', async request => {
    policyView = request.query.view
    return policyList
  })
  upstream.post('/v1/analyze', async req => ({ body: req.body, cookie: req.headers.cookie, auth: req.headers.authorization }))
  const url = await upstream.listen({ port: 0, host: '127.0.0.1' })
  gateway = await buildGateway([
    { name: 'pii-service', prefix: '/api/pii', url },
    { name: 'orchestrator', prefix: '/api/orchestrator', url }
  ])
})

after(async () => {
  await gateway?.close()
  await upstream.close()
})

test('public readiness, private API and malformed cookie', async () => {
  assert.equal((await gateway.inject('/ready')).statusCode, 200)
  for (const url of ['/health', '/api/monitoring', '/api/pii/v1/engines', '/openapi.json', '/docs/']) {
    assert.equal((await gateway.inject(url)).statusCode, 401)
  }
  for (const cookie of ['safair_session=%', headers.cookie + '.', headers.cookie + '..extra']) {
    assert.equal((await gateway.inject({ url: '/health', headers: { cookie } })).statusCode, 401)
  }
})

test('protected Swagger UI and policy preview schema', async () => {
  const spec = await gateway.inject({ url: '/openapi.json', headers })
  assert.equal(spec.statusCode, 200)
  assert.ok(spec.json().paths['/api/orchestrator/v1/policies/preview'].post)
  const docs = await gateway.inject({ url: '/docs/', headers })
  assert.equal(docs.statusCode, 200)
  const csp = String(docs.headers['content-security-policy'])
  assert.match(csp, /default-src 'self';/)
  assert.match(csp, /script-src 'self';/)
  assert.doesNotMatch(csp, /upgrade-insecure-requests|https:|validator\.swagger\.io/)
})

test('proxy forwards JSON without browser credentials', async () => {
  const payload = { text: 'Beispiel' }
  const response = await gateway.inject({
    method: 'POST', url: '/api/pii/v1/analyze', payload,
    headers: { ...headers, authorization: 'Bearer test' }
  })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { body: payload })
})

test('returns a stable error without network details when a service stops and recovers', async () => {
  const local = Fastify()
  const url = await local.listen({ port: 0, host: '127.0.0.1' })
  const instance = await buildGateway([{ name: 'pii-service', prefix: '/api/pii', url }])
  await local.close()
  const restarted = Fastify()
  let calls = 0
  restarted.post('/v1/analyze', async (_request, reply) => {
    calls++
    return reply.code(422).send({ detail: { error: { code: 'invalid_text', message: 'Eingabe prüfen' } } })
  })
  const base = await instance.listen({ port: 0, host: '127.0.0.1' })
  async function send() {
    const response = await fetch(base + '/api/pii/v1/analyze', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Beispiel' }), signal: AbortSignal.timeout(3000)
    })
    const body = await response.text()
    return { statusCode: response.status, body, json: () => JSON.parse(body) }
  }
  try {
    const unavailable = await send()
    assert.equal(unavailable.statusCode, 503)
    assert.equal(unavailable.json().error, 'upstream_unavailable')
    assert.match(unavailable.json().message, /nicht erreichbar/)
    assert.doesNotMatch(unavailable.body, /127\.0\.0\.1|Beispiel|ECONN|FST_REPLY/)
    await restarted.listen({ port: Number(new URL(url).port), host: '127.0.0.1' })
    const response = await send()
    assert.equal(response.statusCode, 422)
    assert.equal(response.json().detail.error.code, 'invalid_text')
    assert.equal(calls, 1)
  } finally {
    await instance.close()
    await restarted.close()
  }
})

test('shares only pending health probes and checks each browser session separately', async () => {
  const before = healthProbes
  const read = () => gateway.inject({ url: '/health', headers })
  const pending = Array.from({ length: 40 }, read)
  assert.equal((await gateway.inject('/health')).statusCode, 401)
  const responses = await Promise.all(pending)
  assert.ok(responses.every(result => result.json().status === 'ok'))
  assert.equal(healthProbes - before, 2)
  try {
    health = 'degraded'
    assert.equal((await read()).json().status, 'degraded')
    assert.equal(healthProbes - before, 4)
  } finally {
    health = 'ok'
  }
  assert.equal((await read()).json().status, 'ok')
})

test('distinguishes invalid JSON, server errors, lost connections and timeouts after HTTP headers', async t => {
  const cases = [
    { mode: 'invalid', expected: 'degraded', code: 200, message: /Unerwartete Antwort/ },
    { mode: 'server', expected: 'down', code: 503, message: /^HTTP 503$/ },
    { mode: 'broken', expected: 'down', code: null, message: /Verbindung/ },
    { mode: 'timeout', expected: 'down', code: null, message: /Zeitlimit/ }
  ]
  let mode = ''
  t.mock.method(AbortSignal, 'timeout', () => mode === 'timeout' ? AbortSignal.abort() : new AbortController().signal)
  t.mock.method(globalThis, 'fetch', async () => {
    if (mode === 'invalid') return new Response('{')
    if (mode === 'server') return new Response('Error', { status: 503, statusText: 'internal detail' })
    return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('internal detail')) } }))
  })
  for (const entry of cases) {
    mode = entry.mode
    const health = (await gateway.inject({ url: '/health', headers })).json()
    assert.equal(health.services['pii-service'].status, entry.expected)
    const report = (await gateway.inject({ url: '/api/monitoring/refresh', method: 'POST', headers })).json()
    assert.equal(report.status, entry.expected)
    for (const check of report.checks) {
      assert.equal(check.status, entry.expected)
      assert.equal(check.statusCode, entry.code)
      assert.match(check.error, entry.message)
      assert.doesNotMatch(check.error, /internal detail/)
    }
  }
})

test('monitoring reads compact policy metadata and detects invalid or ambiguous references', async () => {
  const refresh = async () => (await gateway.inject({ url: '/api/monitoring/refresh', method: 'POST', headers })).json()
  const original = policyList
  const invalid = { ...identity, id: 'alt', builtin: false }
  try {
    policyList = { policies: [identity], invalid_policies: [invalid] }
    assert.equal((await refresh()).status, 'up')
    assert.equal(policyView, 'summary')
    // Older services may ignore the view parameter.
    policyList = { policies: [{ ...identity, revision: undefined, config: { fail_closed: true } }] }
    assert.equal((await refresh()).status, 'up')
    for (const bad of [
      { policies: [{ id: 'standard' }] }, { policies: [{ ...identity, revision: 0 }] },
      { policies: [identity], invalid_policies: [identity] }, { policies: [identity], invalid_policies: false },
      { policies: [identity], invalid_policies: [{ ...invalid, builtin: 'false' }] }
    ]) {
      policyList = bad
      const report = await refresh()
      assert.equal(report.status, 'degraded')
      assert.equal(report.summary.activeIssues, 1)
    }
  } finally {
    policyList = original
  }
})

test('optional engines are not incidents, invalid JSON contracts are', async () => {
  const refresh = () => gateway.inject({ url: '/api/monitoring/refresh', method: 'POST', headers })
  const healthy = (await refresh()).json()
  assert.equal(healthy.status, 'up')
  assert.equal(healthy.summary.activeIssues, 0)
  assert.equal(healthy.services[0].capabilityIssues, 0)
  assert.equal(healthy.capabilities.length, 3)
  assert.equal(healthy.capabilities.find((item: { id: string }) => item.id === 'provider-openai').status, 'manual')
  assert.equal(healthy.summary.capabilitiesAvailable, 1)
  assert.equal((await gateway.inject({ url: '/monitoring', headers })).json().checkedAt, healthy.checkedAt)
})

test('malformed inventory and degraded health are counted as separate issues', async () => {
  const original = inventory
  try {
    const duplicate = { name: 'local', title: 'Lokal', status: 'ready' }
    for (const invalid of [{}, { engines: [] }, { engines: [null] }, { engines: [{ name: 'local' }] },
      { default: 'local', engines: [duplicate, duplicate] },
      { default: 'other', engines: [duplicate] }, { engines: [duplicate] },
      { default: 'local', engines: [{ ...duplicate, title: '  ' }] },
      { default: 'local', engines: [{ ...duplicate, docs_url: 12 }] },
      { default: 'local', engines: [{ ...duplicate, languages: true }] }]) {
      inventory = invalid
      health = 'degraded'
      const degraded = (await gateway.inject({ url: '/api/monitoring/refresh', method: 'POST', headers })).json()
      assert.equal(degraded.status, 'degraded')
      assert.equal(degraded.summary.activeIssues, 3)
      assert.equal((await gateway.inject({ url: '/health', headers })).json().status, 'degraded')
    }
  } finally {
    inventory = original
    health = 'ok'
  }
})

test('does not count unknown providers or missing or duplicate model IDs as healthy capabilities', async () => {
  const refresh = () => gateway.inject({ url: '/api/monitoring/refresh', method: 'POST', headers })
  try {
    for (const provider of [
      { ...manual, name: 'other' }, { ...manual, name: ' openai ' },
      ...[[], ['double', 'double'], [' '], ['a'.repeat(201)], ['a\nb'], ['a\0b'], ['a\ud800b']].map(models => ({ ...manual, status: 'ready', models }))
    ]) {
      providers = [provider]
      const reading = (await refresh()).json()
      assert.equal(reading.status, 'degraded')
      assert.equal(reading.summary.activeIssues, 1)
      assert.equal(reading.summary.capabilitiesTotal, 2)
    }
    providers = [{ ...manual, status: 'ready', models: ['🙂'.repeat(200)] }]
    const healthy = (await refresh()).json()
    assert.equal(healthy.status, 'up')
    assert.equal(healthy.summary.capabilitiesAvailable, 3)
    assert.equal(healthy.capabilities.at(-1).parentId, 'provider-openai')
  } finally {
    providers = [manual]
  }
})

test('monitoring output matches the served OpenAPI schema', async () => {
  const { components, paths } = (await gateway.inject({ url: '/openapi.json', headers })).json()
  const { schema } = paths['/api/monitoring'].get.responses[200].content['application/json']
  const ajv = new Ajv({ strict: false, validateFormats: false })
  const valid = ajv.compile<Record<string, unknown>>({ components, ...schema })
  const live = (await gateway.inject({ url: '/api/monitoring/refresh', method: 'POST', headers })).json()
  assert.ok(valid(live), ajv.errorsText(valid.errors))
  assert.ok(!valid({ ...live, summary: {} }))
  assert.ok(!valid({ ...live, services: [{}] }))
  assert.ok(!valid({ ...live, capabilities: [{}] }))
  assert.ok(!valid({ ...live, history: { test: [{}] } }))
})

test('caches and histories are scoped to one gateway instance', async () => {
  const second = await buildGateway([{ name: 'pii-service', prefix: '/api/pii', url: upstream.listeningOrigin }])
  try {
    const first = (await gateway.inject({ url: '/api/monitoring/refresh', method: 'POST', headers })).json()
    const isolated = (await second.inject({ url: '/api/monitoring', headers })).json()
    assert.equal(first.summary.servicesTotal, 2)
    assert.equal(isolated.summary.servicesTotal, 1)
    assert.deepEqual(Object.keys(isolated.history).sort(), ['pii-engines', 'pii-health'])
    assert.equal(isolated.history['pii-health'].length, 1)
    assert.deepEqual((await gateway.inject({ url: '/api/monitoring', headers })).json(), first)
  } finally {
    await second.close()
  }
})

test('coalesces concurrent refreshes and caps history at 60 measurements', async () => {
  const before = probes
  const refresh = () => gateway.inject({ url: '/api/monitoring/refresh', method: 'POST', headers })
  const readings = await Promise.all(Array.from({ length: 10 }, refresh))
  assert.equal(probes - before, 1)
  for (const reading of readings) assert.deepEqual(reading.json(), readings[0].json())
  for (let i = 0; i < 60; i++) await refresh()
  const latest = (await gateway.inject({ url: '/api/monitoring', headers })).json()
  assert.equal(latest.history['pii-engines'].length, 60)
})

test('browser preflight allows policy writes with an idempotency key from the configured web origin', async () => {
  const origin = config.corsOrigins[0]!
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const preflight = await gateway.inject({
      method: 'OPTIONS',
      url: '/api/orchestrator/v1/policies' + (method === 'POST' ? '' : '/example'),
      headers: { origin, 'access-control-request-method': method, 'access-control-request-headers': 'content-type,idempotency-key' }
    })
    assert.equal(preflight.statusCode, 204)
    assert.match(String(preflight.headers['access-control-allow-headers']), /idempotency-key/i)
    assert.equal(preflight.headers['access-control-allow-origin'], origin)
    assert.equal(preflight.headers['access-control-allow-credentials'], 'true')
    assert.ok(String(preflight.headers['access-control-allow-methods']).split(',').map(value => value.trim()).includes(method))
  }
  const denied = await gateway.inject({
    method: 'OPTIONS', url: '/api/orchestrator/v1/policies/example',
    headers: { origin: 'https://other.invalid', 'access-control-request-method': 'DELETE' }
  })
  assert.equal(denied.headers['access-control-allow-origin'], undefined)
})
