// Launch the installed binary twice. An empty PATH, disposable profile and
// disabled Internet access exercise the actual first-run path on all platforms.
import { _electron } from 'playwright'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { origin } from '../src/protocol.mjs'

if (!process.argv[2]) throw Error('Expected the installed safAIr executable')
const executablePath = resolve(process.argv[2])
const directory = mkdtempSync(join(realpathSync(tmpdir()), 'safAIr Übung '))
const profile = join(directory, 'Dokumente')
const backup = join(directory, 'Prozesskarte.json')
const mapPath = '/process-map?process=customer-service&flow=flow-cs-governance-reporting'
const owner = 'Qualitätssicherung Geräteprüfung'
const policies = '/api/orchestrator/v1/policies'
const env = { ...process.env }
for (const key of Object.keys(env)) {
  if (/^(path|python.*|node_options|electron_run_as_node|.*api_key|ollama_url)$/i.test(key)) delete env[key]
}
env.PATH = process.platform === 'win32' ? join(env.SystemRoot, 'System32') : ''

async function launch(verify) {
  const started = Date.now()
  const app = await _electron.launch({
    executablePath, timeout: 90_000, env,
    args: ['--user-data-dir=' + profile, '--safair-test-hidden', '--disable-background-networking']
  })
  let page
  try {
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
    const errors = []
    app.process().stderr.on('data', data => {
      if (/Lokale Dienste|Die lokalen Dienste|Start fehlgeschlagen/.test(String(data))) console.log(String(data).slice(0, 170))
    })
    page = await app.firstWindow()
    page.setDefaultTimeout(25_000)
    page.on('pageerror', err => errors.push(err.message))
    page.on('request', req => {
      if (/^https?:/.test(req.url())) errors.push('Unexpected request to ' + new URL(req.url()).host)
    })
    await app.context().setOffline(true)
    await page.waitForURL(origin + '/', {timeout: 145_000})
    await page.getByRole('button', {name:'Lokale Einstellungen'}).waitFor()
    console.log('Dashboard offline after ' + (Date.now() - started) + ' ms')
    const button = name => page.getByRole('button', {name, exact:true})
    const go = path => page.goto(origin + path)
    const api = (path, body) => page.evaluate(async ({ path, body }) => {
      const result = await fetch(path, !body ? {} : {
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)
      })
      if (!result.ok) throw Error(path + ' returned ' + result.status)
      return result.json()
    }, {path, body})
    assert.equal((await api('/health')).status, 'ok')
    assert.equal((await api('/api/monitoring')).status, 'up')
    const editor = page.locator('.flow-editor').getByLabel('Verantwortung')
    await verify({app, page, button, go, api, editor})
    assert.deepEqual(errors, [])
  } catch (error) {
    if (page && !page.isClosed()) {
      // Only the synthetic data in the disposable test profile.
      console.error(page.url(), (await page.locator('body').innerText()).slice(-900))
    }
    throw error
  } finally {
    await app.close()
  }
}

try {
  let policyId
  await launch(async ({app, page, button, go, api, editor}) => {
    await button('Überspringen').click()
    await button('Lokale Einstellungen').click()
    const dialog = page.getByRole('dialog', {name: 'Lokale Einstellungen'})
    assert.equal(await dialog.getByRole('checkbox', {name:/Ollama/}).isChecked(), false)
    await button('Schließen').click()
    assert.deepEqual(await api('/_desktop/settings'), {
      ollama:false, openai:false, anthropic:false, pending:false, unreadable:false
    })
    const inventory = (await api('/api/orchestrator/v1/providers')).providers
    assert.deepEqual(inventory.filter(p => p.status === 'ready').map(p => p.name), ['local'])
    const { config } = (await api(policies)).policies.find(p => p.id === 'lokal')
    assert.equal(config.llm.provider, 'local')
    const saved = await api(policies, {name:'Richtlinie für Gerätetest', config})
    policyId = saved.id
    assert.ok(policyId)
    const preview = await api(policies + '/preview', {policy_id:policyId, message:'An test@example.org senden.'})
    assert.equal(preview.blocked, false)
    assert.match(preview.processed_prompt, /<EMAIL_ADDRESS>/)
    console.log('Saved policy and verified local preview')

    await go('/pii?engine=presidio')
    await page.getByRole('textbox', {name:'Eingabetext'}).fill('🙂 An test@example.org senden.')
    await button('Anonymisieren').click()
    await page.getByText('Maskierter Text', {exact:true}).waitFor()
    const output = await page.locator('.output').innerText()
    assert.match(output, /<EMAIL_ADDRESS>/)
    assert.doesNotMatch(output, /test@example/)
    for (const engine of ['presidio','scrubadub']) {
      const processed = await api('/api/pii/v1/anonymize', {engine, language:'en', text:'Email test@example.org today.'})
      assert.ok(processed.findings.length)
    }
    await go('/guardrails?engine=heuristic')
    await button('Text prüfen').click()
    await page.getByText('Auffälligkeit erkannt', {exact:true}).waitFor()
    console.log('PII in both languages and heuristic checks OK')

    await go('/playground?mode=chat')
    await page.getByRole('heading', { name:'Chat mit Lokal' }).waitFor()
    await page.getByPlaceholder('Schreibe eine Nachricht …').fill('Wie viel ist 17 + 5? Antworte nur mit der Zahl.')
    await button('Senden').click()
    const answer = await page.locator('.chat-feed .reply').innerText({timeout:135_000})
    assert.ok(answer.trim())
    assert.doesNotMatch(answer, /<think>|<\|im_/)
    console.log('Offline inference with the bundled model OK')

    await go(mapPath)
    await page.locator('.bpmn-designer .djs-element').first().waitFor({state:'attached'})
    assert.ok(await page.evaluate(async () => (await document.fonts.load('24px bpmn')).some(font => font.status === 'loaded')))
    await editor.fill(owner)
    await page.waitForFunction(value => localStorage.getItem('safair-process-map-v5')?.includes(value), owner)
    await app.evaluate(({session}, path) => {
      session.defaultSession.once('will-download', (_event, item) => item.setSavePath(path))
    }, backup)
    await button('Sicherung herunterladen').click()
    const until = Date.now() + 15_000
    let exported
    while (Date.now() < until) {
      try { exported = JSON.parse(readFileSync(backup, 'utf8')); break }
      catch { await new Promise(done => setTimeout(done, 100)) }
    }
    assert.ok(JSON.stringify(exported)?.includes(owner), 'Export did not include the edit')
    console.log('BPMN and backup export OK')
  })

  await launch(async ({go, api, editor}) => {
    const saved = (await api(policies)).policies.filter(p => p.id === policyId)
    assert.equal(saved.length, 1)
    assert.equal(saved[0].name, 'Richtlinie für Gerätetest')
    await go(mapPath)
    assert.equal(await editor.inputValue(), owner)
    console.log('Map and policy both persisted across restart')
  })
} finally {
  rmSync(directory, {force:true, recursive:true, maxRetries:8, retryDelay:250})
}
