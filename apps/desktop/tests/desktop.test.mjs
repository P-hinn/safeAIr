import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { desktopResponse, localUrl, origin } from '../src/protocol.mjs'
import { runtimeEnv, startRuntime } from '../src/runtime.mjs'
import { settingsStore } from '../src/settings.mjs'

function tempDir(t) {
  const path = mkdtempSync(join(tmpdir(), 'safair-tests '))
  t.after(() => rmSync(path, {force:true, recursive:true}))
  return path
}

test('Only the desktop origin can read local assets or call the internal API', async t => {
  const web = tempDir(t)
  writeFileSync(join(web, 'index.html'), '<script>start()</script>')
  writeFileSync(join(web, 'private.json'), 'secret')
  assert.equal(localUrl(origin + '/?q=Test'), true)
  const gateway = {request: async () => new Response('api')}
  const request = url => desktopResponse(new Request(url), {gateway, web})
  assert.equal(localUrl('safair://user@local'), false)
  for (const host of ['safair://local.evil','safair://local:123','https://local']) {
    assert.equal(localUrl(host), false)
    assert.equal((await request(host + '/api/pii')).status, 403)
  }
  for (const path of ['/private.json', '/_nuxt/%2e%2e/private.json', '/_nuxt/..%5cprivate.json', '/_nuxt/unknown.css']) {
    assert.equal((await request(origin + path)).status, 404)
  }
  const ui = await request(origin + '/process-map?flow=test')
  assert.equal(ui.status, 200)
  const csp = ui.headers.get('content-security-policy')
  assert.match(csp, /script-src 'self' 'sha256-/)
  assert.match(csp, /connect-src 'self'/)
  assert.doesNotMatch(csp, /unsafe-eval/)
  assert.equal(await (await request(origin + '/api/monitoring')).text(), 'api')
})

const save = (store, body) => store.handle(new Request(origin + '/_desktop/settings', {
  method:'PUT', headers:{'content-type':'application/json'}, body:JSON.stringify(body)
}))
const read = async store => (await store.handle(new Request(origin + '/_desktop/settings'))).json()

test('Connections use the OS vault, only expose flags and change on restart', async t => {
  const path = tempDir(t)
  const vault = {
    isEncryptionAvailable: () => true,
    encryptString: key => Buffer.from(key.split('').reverse().join('')),
    decryptString: data => data.toString().split('').reverse().join('')
  }
  const store = settingsStore(path, vault)
  assert.deepEqual(store.startup, {})
  assert.equal((await save(store, {ollama:true, OPENAI_API_KEY:'invalid key'})).status, 400)
  const response = await save(store, {ollama:true, OPENAI_API_KEY:'fake-test-key'})
  assert.deepEqual(await response.json(), {
    ollama:true, openai:true, anthropic:false, pending:true, unreadable:false
  })
  assert.doesNotMatch(readFileSync(join(path, 'connections.json'), 'utf8'), /fake-test-key/)
  assert.deepEqual(store.startup, {})
  const reopened = settingsStore(path, vault)
  assert.deepEqual(reopened.startup, {OLLAMA_URL:'http://127.0.0.1:11434', OPENAI_API_KEY:'fake-test-key'})
  assert.equal((await read(reopened)).pending, false)
  await save(reopened, {ollama:false, OPENAI_API_KEY:null})
  assert.deepEqual(settingsStore(path, vault).startup, {})
})

test('Unusable vault and corrupt configuration fail closed', async t => {
  const path = tempDir(t)
  const vault = {isEncryptionAvailable: () => false}
  assert.equal((await save(settingsStore(path, vault), {ollama:false, ANTHROPIC_API_KEY:'key'})).status, 503)
  writeFileSync(join(path, 'connections.json'), '{')
  const store = settingsStore(path, vault)
  assert.deepEqual(store.startup, {})
  assert.equal((await read(store)).unreadable, true)
  assert.equal((await save(store, {ollama:false})).status, 409)
  assert.equal((await save(store, {ollama:false, reset:true})).status, 200)
  assert.equal((await read(store)).unreadable, false)
})

test('No ambient providers, runtime paths or proxies are inherited', () => {
  const env = runtimeEnv('profile', {})
  assert.equal(env.PATH, process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '')
  for (const key of ['OPENAI_API_KEY','OLLAMA_URL','ANTHROPIC_API_KEY','PYTHONPATH','HTTP_PROXY','HTTPS_PROXY']) {
    assert.ok(!(key in env))
  }
})

test('Missing embedded interpreter does not fall back to a system installation', async t => {
  const path = tempDir(t)
  const worker = startRuntime(path, path)
  await assert.rejects(worker.ready, /Laufzeit/)
  await worker.stopped
})
