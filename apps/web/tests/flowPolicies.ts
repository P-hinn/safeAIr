import type { PolicyIdentity } from '../app/utils/policy'
import type { ProcessSnapshot } from '../app/utils/processBackup'
import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'
import { readyDesigner, runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, button, login, noOverflow, expectHttpError }) => {
  const path = '/process-map?process=customer-service&flow=flow-cs-crm-input'
  const note = 'Nur lokal im Datenfluss 864219'
  const editor = page.locator('.flow-editor')
  const picker = editor.getByRole('combobox', { name: 'Policies zuordnen' })
  const filter = editor.getByRole('searchbox', { name: 'Policies zum Zuordnen filtern' })
  const comparison = editor.getByRole('link', { name: 'Beide Policies vergleichen' })
  const submissions: string[] = []
  let catalogues = 0
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.endsWith('/policies') || url.pathname.endsWith('/engines')) catalogues++
    if (url.href.includes('864219') || request.postData()?.includes('864219')
      || (url.pathname.startsWith('/api/') && request.method() !== 'GET')) submissions.push(url.pathname)
  })

  // Fehlende Kataloge dürfen bestehende Zuordnungen nicht entfernen.
  let failList = true
  let failService = true
  let blockedId = ''
  expectHttpError('/api/orchestrator/v1/policies', 503)
  expectHttpError('/api/moderation/v1/engines', 503)
  await page.route(/\/v1\/policies(?:\?view=summary)?$/, async route => {
    assert.equal(route.request().method(), 'GET')
    const compact = new URL(route.request().url()).searchParams.get('view') === 'summary'
    assert.equal(compact, new URL(page.url()).pathname === '/process-map')
    const response = await route.fetch()
    if (failList) {
      failList = false
      return route.fulfill({ response, status: 503, json: {} })
    }
    const { policies }: { policies: PolicyIdentity[] } = await response.json()
    const active = policies.filter(policy => policy.builtin)
    const template = active.find(policy => policy.id === 'nur-pii')
    assert.ok(template)
    assert.equal('config' in template, !compact)
    for (let index = 0; index < 1200; index++) {
      active.push({ ...template, id: 'test-' + index, name: 'Regel ' + Math.floor(index / 2), builtin: false })
    }
    return route.fulfill({ response, json: {
      policies: active.filter(item => item.id !== blockedId),
      invalid_policies: active.filter(item => item.id === blockedId)
        .map(({ id, name, revision, builtin }) => ({ id, name, revision, builtin }))
    } })
  })
  await page.route('**/moderation/v1/engines', async route => {
    if (!failService) return route.continue()
    failService = false
    return route.fulfill({ response: await route.fetch(), status: 503, json: {} })
  })
  await login(path)
  await readyDesigner(page)
  await button('Policies neu laden').waitFor()
  assert.ok(await picker.isDisabled())
  await editor.getByText('nur-pii', { exact: true }).waitFor()
  await button('Status neu laden').click()
  await button('Policies neu laden').click()
  await filter.waitFor()
  assert.equal(await picker.locator('option').count(), 41)
  await button('Policies zuordnen · Weitere anzeigen').click()
  assert.equal(await picker.locator('option').count(), 81)
  await filter.fill('Regel 599')
  assert.deepEqual(await picker.locator('option').allTextContents(),
    ['Policy auswählen …', 'Regel 599 · test-1198', 'Regel 599 · test-1199'])
  await filter.fill('test-1199')
  await picker.selectOption('test-1199')
  assert.equal(await filter.inputValue(), '')
  assert.equal(await picker.inputValue(), '')
  await editor.getByLabel('Kontrollnotiz').fill(note)
  const controls = editor.getByLabel('Prüfdienste zuordnen')
  await controls.selectOption('llama-guard')
  await editor.locator('a[href="/moderation?engine=llama-guard"]').waitFor()
  await editor.locator('a[href="/guardrails?engine=heuristic"]').waitFor()
  await editor.getByText('Weiteren Dienst eintragen').click()
  await editor.getByLabel('Weitere Dienst-ID').fill('heuristic, safair-guard, prüfung, prüfung')
  await button('Dienst hinzufügen').click()
  await page.waitForFunction(() => (JSON.parse(localStorage.getItem('safair-process-map-v5')!) as ProcessSnapshot).dataFlows
    .find(flow => flow.id === 'flow-cs-crm-input')?.linkedGuardrailIds.includes('prüfung'))
  const saved = await page.evaluate(() => (JSON.parse(localStorage.getItem('safair-process-map-v5')!) as ProcessSnapshot).dataFlows
    .find(flow => flow.id === 'flow-cs-crm-input'))
  assert.ok(saved)
  assert.deepEqual(saved.linkedGuardrailIds, ['presidio', 'safair-guard', 'llama-guard', 'prüfung'])
  assert.deepEqual(saved.linkedPolicyIds, ['nur-pii', 'test-1199'])
  assert.equal(saved.controlNote, note)
  await noOverflow()
  const audit = await new AxeBuilder({ page }).include('.flow-controls').analyze()
  assert.deepEqual(audit.violations.map(item => item.id), [])

  // Nur die ausgewählten IDs werden in den Playground übernommen.
  await comparison.click()
  await page.waitForURL('/playground?policy=nur-pii&compare=test-1199')
  const primary = page.getByRole('combobox', { name: 'Policy', exact: true })
  const secondary = page.getByRole('combobox', { name: 'Vergleichen mit' })
  assert.equal(await primary.inputValue(), 'nur-pii')
  assert.equal(await secondary.inputValue(), 'test-1199')
  assert.equal(await page.locator('main textarea').evaluateAll(fields => fields.some(field => field instanceof HTMLTextAreaElement && field.value.includes('864219'))), false)
  assert.ok(await secondary.locator('option').count() <= 42)
  await page.getByLabel('Vergleichs-Policy filtern').fill('Gibt es nicht')
  assert.equal(await secondary.inputValue(), 'test-1199')
  await page.getByLabel('Vergleichs-Policy filtern').fill('test-1050')
  await secondary.selectOption('test-1050')
  assert.equal(await secondary.inputValue(), 'test-1050')
  await page.getByLabel('Haupt-Policy filtern').fill('test-1050')
  await primary.selectOption('test-1050')
  await page.waitForURL('/playground?policy=test-1050')
  assert.equal(await secondary.inputValue(), '')
  assert.equal(await primary.inputValue(), 'test-1050')
  await noOverflow()
  await page.goBack()
  await page.waitForURL(path)
  await comparison.waitFor()
  assert.equal(await editor.getByLabel('Kontrollnotiz').inputValue(), note)

  // Bei mehr als zwei Policies die Kombination selbst bestimmen.
  await picker.selectOption('standard')
  await editor.getByText('Policies vergleichen', { exact: true }).click()
  const first = editor.getByRole('combobox', { name: 'Erste Policy' })
  const second = editor.getByRole('combobox', { name: 'Zweite Policy' })
  const open = editor.getByRole('link', { name: 'Im Playground vergleichen' })
  assert.equal(await open.count(), 0)
  await first.selectOption('test-1199')
  await second.selectOption('standard')
  assert.equal(await open.getAttribute('href'), '/playground?policy=test-1199&compare=standard')
  // Das Nachladen darf weder die gewählte Reihenfolge ändern noch eine
  // gesperrte Policy durch eine dritte Zuordnung ersetzen.
  await button('Kataloge aktualisieren').click()
  await button('Kataloge aktualisieren').waitFor()
  assert.ok(await first.isVisible())
  assert.equal(await open.getAttribute('href'), '/playground?policy=test-1199&compare=standard')
  blockedId = 'test-1199'
  await button('Kataloge aktualisieren').click()
  await button('Kataloge aktualisieren').waitFor()
  assert.equal(await first.inputValue(), '')
  assert.equal(await second.inputValue(), 'standard')
  assert.equal(await open.count(), 0)
  assert.equal(await comparison.count(), 0)
  assert.equal(await picker.locator('option[value="test-1199"]').count(), 0)
  const repair = editor.getByRole('link', { name: /in Policies öffnen/ })
  assert.equal(await repair.getAttribute('href'), '/policies?policy=test-1199')
  blockedId = ''
  await button('Kataloge aktualisieren').click()
  await button('Kataloge aktualisieren').waitFor()
  assert.equal(await first.inputValue(), '')
  assert.equal(await second.inputValue(), 'standard')
  assert.equal(await open.count(), 0)
  await first.selectOption('standard')
  assert.equal(await second.inputValue(), '')
  assert.equal(await open.count(), 0)
  await second.selectOption('nur-pii')
  await button('Zuordnung Standard entfernen').click()
  await comparison.waitFor()
  assert.equal(await comparison.getAttribute('href'), '/playground?policy=nur-pii&compare=test-1199')
  // Beim Wechsel nur die Formulareingaben zurücksetzen. Die Antworten der
  // vier Dienste reichen für die ganze Folge und sind manuell erneuerbar.
  const calls = catalogues
  const rows = page.locator('.flow-directory .data-flow-row')
  const current = rows.filter({ hasText: 'Kundenanfrage für Klassifizierung' })
  const other = rows.filter({ hasNotText: 'Kundenanfrage für Klassifizierung' }).first()
  const categories = editor.getByLabel(/Datenkategorien/)
  const serviceId = editor.getByLabel('Weitere Dienst-ID')
  await filter.fill('Regel 599')
  await editor.getByText('Weiteren Dienst eintragen').click()
  await serviceId.fill('Kein Eintrag im anderen Fluss')
  await categories.fill('Abrechnung, Kontakt, Kontakt, ')
  for (let index = 0; index < 4; index++) {
    await other.click()
    assert.notEqual(await editor.getByLabel('Kontrollnotiz').inputValue(), note)
    assert.doesNotMatch(await categories.inputValue(), /Abrechnung/)
    assert.equal(await filter.inputValue(), '')
    assert.equal(await serviceId.inputValue(), '')
    assert.equal(await serviceId.isVisible(), false)
    await current.click()
    await comparison.waitFor()
    assert.equal(await categories.inputValue(), 'Abrechnung, Kontakt')
    assert.equal(await editor.getByLabel('Kontrollnotiz').inputValue(), note)
  }
  assert.equal(catalogues, calls)
  await button('Kataloge aktualisieren').click()
  await button('Kataloge aktualisieren').waitFor()
  await comparison.waitFor()
  assert.equal(catalogues, calls + 4)
  assert.deepEqual(submissions, [])
  await noOverflow()
})
