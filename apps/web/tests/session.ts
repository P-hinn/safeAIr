import type { Request } from 'playwright'
import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'
import { runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, login, signIn, button, expectHttpError, noOverflow }) => {
  const path = '/pii?engine=scrubadub'
  const endpoint = '/api/pii/v1/anonymize'
  const text = 'Rückfrage 🙂 test@example.org'
  const calls: Request[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith(endpoint)) calls.push(request)
  })
  // Scrubadub wechselt beim Eintreffen des Katalogs auf Englisch. Der
  // Sprachwechsel darf eine bereits getroffene Textauswahl nicht aufheben.
  const inventory = Promise.withResolvers<void>()
  await page.route('**/pii/v1/engines', async route => {
    await inventory.promise
    await route.continue()
  }, { times: 1 })
  await login(path)
  const field = page.getByRole('textbox', { name: 'Eingabetext' })
  const run = button('Anonymisieren')
  const sample = await field.inputValue()
  assert.ok(sample.length > 0 && await run.isDisabled())
  await field.focus()
  await field.selectText()
  inventory.resolve()
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled === false)
  assert.equal(await page.getByLabel('Textsprache').inputValue(), 'en')
  assert.equal(await field.inputValue(), sample)
  await page.keyboard.insertText(text)
  assert.equal(await field.inputValue(), text)
  await page.waitForLoadState('networkidle')
  // Zeitstempel können im selben Dokument um eine Millisekunde schwanken.
  const initialDocument = await page.evaluateHandle(() => document)
  expectHttpError(endpoint, 401)
  await page.context().clearCookies({ name: 'safair_session' })
  await run.click()
  const link = page.getByRole('link', { name: 'Erneut anmelden (neuer Tab)' })
  await link.waitFor()
  assert.equal(await field.inputValue(), text)
  assert.ok(await link.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom < innerHeight && el.contains(document.elementFromPoint(rect.x + 5, rect.y + rect.height / 2))
  }))
  await noOverflow()

  async function renew() {
    const [tab] = await Promise.all([page.context().waitForEvent('page'), link.click()])
    await tab.waitForURL(url => url.pathname === '/login' && url.searchParams.get('next') === '/sitzung')
    assert.equal(await tab.evaluate(() => window.opener), null)
    await signIn(tab, '/sitzung')
    await tab.getByRole('heading', { name: 'Du bist wieder angemeldet.' }).waitFor()
    const { violations } = await new AxeBuilder({ page: tab }).analyze()
    assert.deepEqual(violations.map(item => item.id), [])
    assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await tab.close()
    await page.bringToFront()
    // Headless-Browser liefern nicht bei jedem Tab-Wechsel ein Fokusereignis.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await link.waitFor({ state: 'detached' })
  }
  await renew()
  assert.ok(await initialDocument.evaluate(saved => saved === document))
  assert.ok(page.url().endsWith(path))
  assert.equal(await field.inputValue(), text)
  assert.equal(calls.length, 1)
  await run.click()
  await button('Werte einblenden').waitFor()
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.postDataJSON().text, text)
  assert.doesNotMatch(await page.locator('.output').innerText(), /test@example.org/)

  // Einen Dienstausfall unabhängig vom Sitzungsablauf prüfen.
  const analyze = '/api/pii/v1/analyze'
  const analysisCalls: Request[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith(analyze)) analysisCalls.push(request)
  })
  expectHttpError(analyze, 503)
  await page.route('**' + analyze, route => route.fulfill({
    status: 503,
    headers: {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-credentials': 'true'
    },
    json: { message: 'Service Unavailable' }
  }), { times: 1 })
  await button('Nur erkennen').click()
  await button('Analysieren').click()
  const alert = page.locator('.output').getByRole('alert')
  const monitoring = alert.getByRole('link', { name: /Monitoring in neuem Tab öffnen/ })
  await monitoring.waitFor()
  assert.match(await alert.innerText(), /momentan nicht verfügbar/)
  await noOverflow()
  const [detail] = await Promise.all([page.context().waitForEvent('page'), monitoring.click()])
  await detail.waitForURL(url => url.pathname === '/monitoring' && !url.search)
  await detail.getByRole('heading', { name: 'Plattform-Monitoring', exact: true }).waitFor()
  await detail.locator('.status-hero').waitFor()
  await detail.waitForLoadState('networkidle')
  assert.equal(await detail.evaluate(() => window.opener), null)
  await detail.close()
  await page.bringToFront()
  assert.ok(await initialDocument.evaluate(saved => saved === document))
  assert.equal(await field.inputValue(), text)
  assert.equal(analysisCalls.length, 1)
  await button('Analysieren').click()
  await button('Jetzt maskieren').waitFor()
  assert.equal(analysisCalls.length, 2)
  assert.equal(analysisCalls[1]!.postDataJSON().text, text)
  assert.equal(await alert.count(), 0)

  // Wird die Sitzung zwischen zwei Seitenaufrufen ungültig, fehlen die
  // Kataloge. Eine alte Antwort trifft hier erst nach der Anmeldung ein.
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const catalogs = [
    '/api/orchestrator/v1/policies', '/api/pii/v1/engines', '/api/guardrails/v1/engines',
    '/api/moderation/v1/engines', '/api/orchestrator/v1/providers'
  ]
  const late = catalogs.at(-1)!
  const release = Promise.withResolvers<void>()
  const reads: string[] = []
  let writes = 0
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && catalogs.includes(url.pathname)) reads.push(url.pathname)
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes++
  })
  for (const pathname of catalogs) expectHttpError(pathname, 401)
  await page.route('**' + late, async route => {
    const response = await route.fetch()
    await release.promise
    await route.fulfill({ response })
  }, { times: 1 })
  await page.context().clearCookies({ name: 'safair_session' })
  const menu = button('Navigation öffnen')
  if (await menu.isVisible()) await menu.click()
  await page.locator('.side-nav a[href="/policies"]').click()
  await link.waitFor()
  await button('Neue Policy').click()
  const draft = page.getByLabel('Name', { exact: true })
  await draft.fill('Offener Entwurf vor der Anmeldung')
  const same = await page.evaluateHandle(() => document)
  const restored = Promise.all(catalogs.map(pathname => page.waitForResponse(response =>
    response.status() === 200 && new URL(response.url()).pathname === pathname)))
  await Promise.all([restored, renew().finally(() => release.resolve())])
  await page.waitForLoadState('networkidle')
  assert.equal(await link.count(), 0)
  assert.equal(await draft.inputValue(), 'Offener Entwurf vor der Anmeldung')
  assert.ok(await same.evaluate(saved => saved === document))
  assert.equal(writes, 0)
  assert.deepEqual(reads.sort(), [...catalogs, ...catalogs].sort())
  page.once('dialog', dialog => dialog.accept())
  await button('Abbrechen').click()
  await page.getByRole('searchbox', { name: 'Policies durchsuchen' }).waitFor()
  await noOverflow()
})
