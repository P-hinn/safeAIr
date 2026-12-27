import { strict as assert } from 'node:assert'
import { createHmac, randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import Fastify from 'fastify'
import { config } from '../src/config.js'
import { buildGateway } from '../src/app.js'

const upstream = Fastify()
const secret = randomBytes(32).toString('hex')
const payload = Buffer.from(String(Date.now() + 60_000)).toString('base64url')
const signature = createHmac('sha256', secret).update(payload).digest('base64url')
const headers = { cookie: `safair_session=${payload}.${signature}` }
let gateway: Awaited<ReturnType<typeof buildGateway>>
let health = 'ok'
let inventory: unknown = { engines: [{ name: 'local', status: 'ready' }, { name: 'optional', status: 'not_installed' }] }

before(async () => {
  process.env.SESSION_SECRET = secret
  process.env.SITE_PASSWORD = randomBytes(16).toString('hex')
  upstream.get('/health', async () => ({ status: health }))
  upstream.get('/v1/engines', async () => inventory)
  upstream.get('/v1/providers', async () => ({ providers: [{ name: 'openai', status: 'manual', models: [] }] }))
  upstream.get('/v1/policies', async () => ({ policies: [{ id: 'standard' }] }))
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
    for (const invalid of [{}, { engines: [null] }, { engines: [{ name: 'local' }] }]) {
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

test('browser preflight allows policy updates and deletes from the configured web origin', async () => {
  const origin = config.corsOrigins[0]!
  for (const method of ['PUT', 'DELETE']) {
    const preflight = await gateway.inject({
      method: 'OPTIONS',
      url: '/api/orchestrator/v1/policies/example',
      headers: { origin, 'access-control-request-method': method, 'access-control-request-headers': 'content-type' }
    })
    assert.equal(preflight.statusCode, 204)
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
