// Check the fully staged runtime before creating an installer. All provider
// variables from the host must be ignored, even when running from a shell.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startRuntime } from '../src/runtime.mjs'

const profile = mkdtempSync(join(tmpdir(), 'safAIr Start Ü '))
process.env.OLLAMA_URL = 'http://127.0.0.1:1'
process.env.OPENAI_API_KEY = 'synthetic-unused-test-value'
const worker = startRuntime(resolve(process.argv[2] || '.stage/runtime'), profile, {}, console.log)
try {
  const address = await worker.ready
  console.log('Private runtime started')
  const root = new URL(address).origin
  assert.equal((await fetch(root + '/pii/health')).status, 404)
  assert.equal((await fetch(address + '/pii/health', {headers:{origin:'https://example.org'}})).status, 404)
  assert.equal((await fetch(address + '/pii/health')).status, 200)
  const {providers} = await (await fetch(address + '/orchestrator/v1/providers')).json()
  assert.deepEqual(providers.filter(p => p.status !== 'not_configured').map(p => p.name), ['local'])
  const request = (path, body, type = 'application/json') => fetch(address + '/orchestrator/v1/desktop/' + path, {
    method:'POST', headers:{'content-type':type}, body
  })
  const steps = ['Rechnung sichten', 'Freigabe erteilen', 'Zahlung anweisen']
  const result = await request('draft', JSON.stringify({description:steps.join('\n')}))
  const draft = await result.json()
  assert.equal(result.status, 200)
  assert.deepEqual(draft.activities.slice(1, -1).map(a => a.name), steps)
  assert.equal(draft.flows.length, steps.length + 1)
  assert.equal((await request('draft', JSON.stringify({description:'x'.repeat(3001)}))).status, 422)
  assert.equal((await request('draft', JSON.stringify({
    description:steps.join('\n'), company_context:'x'.repeat(1001)
  }))).status, 422)
  assert.equal((await request('transcribe', Buffer.alloc(32_000), 'application/octet-stream')).status, 422)
  assert.equal((await request('transcribe', '{}')).status, 415)
  console.log('Private runtime, default connections and local input handling OK')
} finally {
  await worker.stop()
  rmSync(profile, {recursive:true, force:true, maxRetries:8, retryDelay:250})
}
