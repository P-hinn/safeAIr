import type { Policy, PolicyConfig, PolicyIdentity } from '../app/utils/policy'
import type { ProcessSnapshot } from '../app/utils/processBackup'
import assert from 'node:assert/strict'
import { jsonReply, byId, runBrowsers } from './browser.ts'

// Nur die eingebauten Regeln lesen. Eigene Regeln und sämtliche Änderungen bleiben im Test.
await runBrowsers(async ({ page, button, login, noOverflow, download, expectHttpError, width }) => {
  const policies: Policy[] = []
  const invalid = { id: 'qa-alt', name: 'Alte Regel', builtin: false, revision: 3 }
  const writes: { config: PolicyConfig }[] = []
  const creates: string[] = []
  let repairKey = ''
  const reply = jsonReply(page)
  await page.route(/\/v1\/policies\?view=summary$/, route => reply(route, {
    policies: policies.map(({ id, name, revision, builtin }) => ({ id, name, revision, builtin })),
    invalid_policies: writes.length ? [] : [invalid]
  }))
  await page.route('**/v1/policies', async route => {
    if (route.request().method() === 'POST') {
      creates.push(route.request().headers()['idempotency-key'] ?? '')
      if (creates.length === 1) {
        policies.push({ ...route.request().postDataJSON(), id: 'qa-new', revision: 1, builtin: false })
        return reply(route, { error: 'upstream_timeout' }, 504)
      }
      return reply(route, policies.at(-1), 201)
    }
    assert.equal(route.request().method(), 'GET')
    if (!policies.length) {
      const inventory: { policies: Policy[] } = await (await route.fetch()).json()
      policies.push(...inventory.policies.filter(policy => policy.builtin))
      const template = byId(policies, 'nur-pii')
      for (let i = 0; i < 32; i++) {
        policies.push({ ...template, builtin: false, id: 'qa-' + i, name: i < 2 ? 'Servicekopie' : 'Testregel ' + i })
      }
    }
    return reply(route, { policies, invalid_policies: writes.length ? [] : [invalid] })
  })
  await page.route('**/v1/policies/qa-alt*', async route => {
    const request = route.request()
    assert.equal(request.method(), 'PUT')
    repairKey = request.headers()['idempotency-key'] ?? ''
    assert.equal(new URL(request.url()).searchParams.get('revision'), '3')
    const body = request.postDataJSON()
    writes.push(body)
    const saved = { ...invalid, ...body, revision: 4 }
    policies.push(saved)
    return reply(route, saved)
  })
  await page.route('**/v1/policies/qa-0?*', route => {
    assert.equal(route.request().method(), 'DELETE')
    const index = policies.findIndex(policy => policy.id === 'qa-0')
    assert.ok(index >= 0)
    policies.splice(index, 1)
    return reply(route, { error: 'upstream_timeout' }, 504)
  })
  await page.route('**/v1/policies/preview', route => reply(route, {
    blocked: false, blocked_step: null, blocked_reason: null, processed_prompt: 'Text',
    reply: null, trace: [{ step: 'pii_prompt', status: 'ok', duration_ms: 2, detail: 'Geprüft' }]
  }))

  await login('/policies')
  const rows = page.locator('article.policy')
  const filter = page.getByLabel('Policy-Auswahl filtern')
  const search = page.getByLabel('Policies durchsuchen')
  const pager = page.getByRole('navigation', { name: 'Seiten der Policies' })
  await rows.first().waitFor()
  assert.equal(await rows.count(), 12)
  const template = structuredClone(byId(policies, 'nur-pii').config)
  template.llm.model = 'modell\nname'
  await page.locator('input[type="file"]').setInputFiles({
    name: 'vorlage.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'safair-policy', version: 1, name: 'Vorlage', config: template }))
  })
  await page.getByText(/Modell-ID muss einzeilig sein/).waitFor()
  assert.equal(await page.locator('#policy-editor').count(), 0)
  assert.equal(creates.length, 0)
  await page.evaluate(() => {
    const key = 'safair-process-map-v5'
    const map = JSON.parse(localStorage.getItem(key)!)
    for (const flow of map.dataFlows) flow.linkedPolicyIds = ['qa-0']
    map.dataFlows[0].linkedPolicyIds.push('qa-alt')
    localStorage.setItem(key, JSON.stringify(map))
  })
  await page.reload()
  await filter.selectOption('linked')
  await page.getByText('2 von 37 Policies', { exact: true }).waitFor()
  assert.match(await rows.first().textContent() ?? '', /qa-alt/)
  assert.match(await rows.last().textContent() ?? '', /qa-0/)
  await filter.selectOption('own')
  await search.fill('presidio')
  await page.getByText('32 von 37 Policies', { exact: true }).waitFor()
  await pager.getByRole('button', { name: 'Weiter' }).click()
  assert.match(await rows.first().textContent() ?? '', /Testregel 12/)
  assert.ok(await page.evaluate(() => {
    const heading = document.activeElement
    const bar = document.querySelector('.topbar')
    return heading?.tagName === 'H2' && bar && heading.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom
  }), 'Die Kopfzeile verdeckt die fokussierte Überschrift der Policy-Liste.')
  await rows.first().getByRole('link', { name: 'Testen' }).click()
  await page.waitForURL(url => url.searchParams.get('policy') === 'qa-12')
  const primary = page.getByRole('combobox', { name: 'Policy', exact: true })
  await primary.locator('option[value="qa-0"]').waitFor({ state: 'attached' })
  const names = await primary.locator('option').allTextContents()
  assert.equal(new Set(names).size, names.length)
  await primary.selectOption('qa-0')
  await page.getByRole('combobox', { name: 'Vergleichen mit', exact: true }).selectOption('qa-1')
  await button('Policies vergleichen').click()
  for (const id of ['qa-0', 'qa-1']) {
    await page.getByRole('heading', { name: 'Servicekopie · ' + id }).waitFor()
  }
  const report: { policies: PolicyIdentity[] } = JSON.parse(await download('Prüfbericht herunterladen'))
  assert.deepEqual(report.policies.map(policy => policy.id), ['qa-0', 'qa-1'])
  await noOverflow()
  await page.goBack()
  await page.getByText('Seite 2 von 3').waitFor()
  assert.equal(await filter.inputValue(), 'own')
  assert.equal(await search.inputValue(), 'presidio')

  // Ein Direktlink aus dem Register muss auch dann genau die gesperrte
  // Regel öffnen, wenn ein anderer Suchbegriff auf Seite zwei aktiv ist.
  if (width <= 980) await button('Navigation öffnen').click()
  await page.locator('.side-nav a[href="/data-flows"]').click()
  await page.getByLabel('Register durchsuchen').fill('Alte Regel')
  await page.getByText('Policy gesperrt · Alte Regel', { exact: true }).waitFor()
  assert.equal(await page.locator('.entries li').count(), 1)
  await page.getByRole('link', { name: 'Alte Regel in Policies öffnen' }).click()
  await page.waitForURL(url => url.pathname === '/policies' && url.searchParams.get('policy') === invalid.id)
  await button('Neu konfigurieren').waitFor()
  assert.equal(await rows.count(), 1)
  assert.match(await rows.first().textContent() ?? '', /qa-alt/)
  assert.equal(writes.length, 0)
  await page.getByRole('link', { name: 'Zur Policy-Liste' }).click()
  await page.getByText('Seite 2 von 3').waitFor()
  assert.equal(await filter.inputValue(), 'own')
  assert.equal(await search.inputValue(), 'presidio')
  await search.fill('Testregel 2')
  await page.getByText('11 von 37 Policies', { exact: true }).waitFor()
  await button('Filter zurücksetzen').click()
  await filter.selectOption('invalid')
  await button('Neu konfigurieren').click()
  assert.match(await page.getByRole('alert').first().textContent() ?? '', /Blockierung/)
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  const model = page.getByLabel('Modell', { exact: true })
  const current = await model.inputValue()
  await name.fill('🙂'.repeat(121))
  assert.equal(await name.inputValue(), '🙂'.repeat(121))
  assert.ok(await button('Speichern').isDisabled())
  await name.fill('🙂'.repeat(120))
  assert.ok(await button('Speichern').isEnabled())
  await model.fill('a'.repeat(201))
  assert.ok(await button('Speichern').isDisabled())
  await model.fill(current)
  await name.fill('Wiederhergestellt')
  await button('Speichern').click()
  await page.getByText(/Wiederhergestellt.*wurde gespeichert/).waitFor()
  assert.equal(writes.length, 1)
  assert.equal(writes[0]!.config.fail_closed, true)
  assert.equal(await filter.inputValue(), 'all')
  await rows.filter({ hasText: 'Wiederhergestellt' }).waitFor()
  assert.match(await rows.last().textContent() ?? '', /qa-alt.*Version 4/)
  assert.match(repairKey, /^[a-f0-9-]{32,36}$/)
  await noOverflow()

  // Ein verlorener HTTP-Erfolg darf weder eine zweite Regel anlegen noch
  // eine lokale Verknüpfung zu einer nachweislich gelöschten Regel behalten.
  expectHttpError('/api/orchestrator/v1/policies', 504)
  await button('Neue Policy').click()
  await name.fill('Nur einmal speichern')
  await button('Speichern').click()
  await page.getByRole('alert').filter({ hasText: 'Zeitlimit' }).waitFor()
  assert.equal(creates.length, 1)
  assert.equal(await name.inputValue(), 'Nur einmal speichern')
  await button('Speichern').click()
  await page.getByText(/Nur einmal speichern.*wurde gespeichert/).waitFor()
  assert.equal(creates.length, 2)
  assert.notEqual(creates[0], repairKey)
  assert.match(creates[0]!, /^[a-f0-9-]{32,36}$/)
  assert.equal(creates[0], creates[1])

  expectHttpError('/api/orchestrator/v1/policies/qa-0', 504)
  await filter.selectOption('linked')
  await rows.filter({ hasText: 'qa-0' }).waitFor()
  page.once('dialog', dialog => dialog.accept())
  await rows.filter({ hasText: 'qa-0' }).getByRole('button', { name: 'Löschen' }).click()
  await page.getByText(/ist nicht mehr in der Policy-Liste/).waitFor()
  await page.waitForFunction(() => {
    const map = JSON.parse(localStorage.getItem('safair-process-map-v5')!) as ProcessSnapshot
    return map.dataFlows.length && map.dataFlows.every(flow => !flow.linkedPolicyIds.includes('qa-0'))
  })
  assert.equal(await rows.count(), 1)
  assert.match(await rows.first().textContent() ?? '', /qa-alt.*Version 4/)
  await noOverflow()
})
