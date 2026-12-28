import assert from 'node:assert/strict'
import { jsonReply, runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, button, login, noOverflow, download, width, expectHttpError }) => {
  await login('/')
  const guide = page.getByRole('dialog')
  await guide.waitFor()
  for (let i = 0; i < 8; i++) {
    await guide.getByRole('button', { name: 'Weiter' }).click()
    await page.waitForFunction(count => document.querySelectorAll('.tour-progress .active').length === count, i + 2)
    if (i === 3) await guide.getByText('Was ist von einer Änderung betroffen?').waitFor()
    const box = await guide.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1)
  }
  await button('Tour abschließen').click()
  await guide.waitFor({ state: 'hidden' })
  // Eine einzelne fehlende Kontrolle darf bei mehr als 200 Aktivitäten
  // nicht in der Rundung oder zwischen reinen Pilot-Hinweisen verschwinden.
  await page.evaluate(() => {
    const key = 'safair-process-map-v5'
    const sample = JSON.parse(localStorage.getItem(key)!).processes[0]
    const task = sample.steps.find((step: { bpmnElementType: string }) => step.bpmnElementType.includes('Task'))
    const steps = Array.from({ length: 201 }, (_, i) => ({
      ...task, id: 's' + i, title: 'Aktivität ' + i, owner: 'Prüfteam', control: i ? 'Geprüft' : '',
      risk: 'high', humanApproval: true, executionMode: i ? 'manual' : 'ai_assisted',
      toolIds: i === 1 ? ['claude'] : [], workflowType: 'task', bpmnElementType: 'bpmn:Task',
      position: { x: 120 + i % 12 * 200, y: 120 + Math.floor(i / 12) * 160 }
    }))
    const process = { ...sample, id: 'score', steps, relations: [], connections: [] }
    localStorage.setItem(key, JSON.stringify({ processes: [process], dataFlows: [], bpmnDocuments: [], demoPreset: 'custom' }))
  })
  await page.reload()
  const kpis = page.locator('.kpi-content strong')
  await page.getByText('200 von 201 Aktivitäten', { exact: false }).waitFor()
  assert.equal(await kpis.nth(4).textContent(), '>99/100')
  assert.equal(await kpis.nth(2).textContent(), '<1%')
  await page.getByLabel('Offene Punkte durchsuchen').fill('Pilotstatus')
  await button('Lücken im Governance Score anzeigen').click()
  assert.ok(await page.locator('#aufgaben').evaluate(el => el === document.activeElement))
  const scoreTasks = page.locator('.attention-item')
  assert.equal(await scoreTasks.count(), 1)
  assert.match(await scoreTasks.innerText(), /Kontrolle fehlt/)
  assert.doesNotMatch(await download('CSV (1)'), /Pilotstatus/)
  await noOverflow()
  await scoreTasks.click()
  await page.waitForURL(url => url.searchParams.get('step') === 's0')
  const detail = page.locator('.detail-panel')
  await detail.getByText('Kontrolle fehlt', { exact: true }).waitFor()
  await detail.getByLabel('Kontrollmaßnahme', { exact: true }).fill('Vier-Augen-Prüfung')
  await detail.getByText('Kontrolle fehlt', { exact: true }).waitFor({ state: 'hidden' })
  await page.goBack()
  await page.getByLabel('Art des offenen Punkts').waitFor()
  assert.equal(await page.getByLabel('Art des offenen Punkts').inputValue(), 'score')
  assert.equal(await kpis.nth(4).textContent(), '100/100')
  assert.equal(await scoreTasks.count(), 0)
  assert.equal(await button('Lücken im Governance Score anzeigen').count(), 0)
  await button('Filter zurücksetzen').click()
  assert.equal(await scoreTasks.count(), 2)
  await page.reload()
  await page.getByText('201 von 201 Aktivitäten', { exact: false }).waitFor()
  assert.equal(await kpis.nth(4).textContent(), '100/100')
  await page.evaluate(() => localStorage.removeItem('safair-process-map-v5'))
  await page.reload()
  await page.waitForFunction(() => localStorage.getItem('safair-process-map-v5'))
  await page.evaluate(() => {
    const key = 'safair-process-map-v5'
    const template = JSON.parse(localStorage.getItem(key)!)
    const sample = template.processes[0]
    const processes = Array.from({ length: 31 }, (_, i) => ({
      ...sample, id: 'p' + i, name: 'Verfahren ' + (i === 2 ? 1 : i),
      steps: [], connections: [], relations: []
    }))
    const dataFlows = Array.from({ length: 61 }, (_, i) => ({
      ...template.dataFlows[0], id: 'f' + i, label: 'Transfer ' + i, sourceProcessId: 'p' + (i % 31),
      targetProcessId: undefined, sourceStepId: undefined, sensitivity: 'personal', owner: '',
      isExternal: false, controlStatus: 'review_required', monitoringStatus: i < 29 ? 'deviation' : 'expected',
      linkedPolicyIds: [i < 45 ? 'standard' : 'nur-pii'], linkedGuardrailIds: ['presidio', 'safair-guard']
    }))
    localStorage.setItem(key, JSON.stringify({ processes, dataFlows, bpmnDocuments: [], demoPreset: 'custom' }))
  })
  await page.reload()
  const processRows = page.locator('.process-row')
  const tasks = page.locator('.attention-item')
  const next = (section: string) => page.getByRole('navigation', { name: section }).getByRole('button', { name: 'Weiter' })
  await processRows.first().waitFor()
  assert.equal(await processRows.count(), 12)
  assert.equal(await tasks.count(), 4)
  assert.equal(await page.locator('.kpi-content strong').nth(1).textContent(), '–')
  const processSearch = page.getByLabel('Prozesse durchsuchen')
  const taskSearch = page.getByLabel('Offene Punkte durchsuchen')
  await processSearch.fill('p2')
  await processRows.getByText('Verfahren 1 · p2', { exact: true }).waitFor()
  await processSearch.fill('')
  await taskSearch.fill('f58')
  assert.equal(await tasks.count(), 1)
  assert.match(await tasks.getAttribute('href') ?? '', /flow=f58/)
  await taskSearch.fill('')
  await next('Seiten der Prozessabdeckung').click()
  await processRows.first().getByText('Verfahren 12', { exact: true }).waitFor()
  await page.getByLabel('Prozesse durchsuchen').fill('Verfahren 30')
  assert.equal(await processRows.count(), 1)
  await button('Mehr anzeigen (61 Punkte)').click()
  assert.equal(await tasks.count(), 12)
  await page.getByLabel('Art des offenen Punkts').selectOption('Datenfluss')
  await page.getByLabel('Nur hohe Priorität').check()
  await next('Seiten der offenen Punkte').click()
  await page.getByText('Seite 2 von 3').waitFor()
  const csv = await download('CSV (29)')
  assert.equal(csv.trim().split(/\r?\n/).length, 30)
  assert.match(csv, /"Policy-Abgleich der Karte"/)
  assert.match(csv, /"Abgeglichen"/)
  assert.match(csv, /Transfer 28/)
  assert.doesNotMatch(csv, /Transfer 29/)
  await noOverflow()
  await tasks.first().click()
  await page.waitForURL(url => url.pathname === '/process-map' && url.searchParams.has('flow'))
  const names = await page.locator('#process-picker-options option').evaluateAll(options => options.map(o => (o as HTMLOptionElement).value))
  assert.equal(new Set(names).size, 31, 'Auch gleichnamige Prozesse müssen einzeln auswählbar sein.')
  const picker = page.locator('.process-search-picker input')
  if (await picker.isVisible()) {
    await picker.fill(names[2]!)
    await picker.press('Tab')
  } else {
    await page.locator('.process-select').selectOption('p2')
  }
  await page.waitForURL(url => url.searchParams.get('process') === 'p2')
  await page.goBack()
  await page.getByText('Seite 2 von 3').waitFor()
  assert.equal(await page.getByLabel('Nur hohe Priorität').isChecked(), true)
  assert.equal(await page.getByLabel('Prozesse durchsuchen').inputValue(), 'Verfahren 30')
  await page.getByLabel('Offene Punkte durchsuchen').fill('Transfer 27')
  assert.equal(await tasks.count(), 1)
  await button('Filter zurücksetzen').click()
  await page.getByText('Seite 1 von 6').waitFor()

  async function checkRegister(count: number, reference: string) {
    await button('Im Register anzeigen (' + count + ')').click()
    await page.waitForURL(url => url.pathname === '/data-flows' && !url.search)
    await page.getByRole('heading', { name: count + ' von 61 Datenflüssen' }).waitFor()
    assert.equal(await page.getByLabel('Verknüpfung oder Status').inputValue(), reference)
    assert.equal(await page.locator('.entries li').count(), 25)
    await noOverflow()
  }
  await page.goto('/monitoring')
  await page.locator('.flow-groups button').filter({ hasText: 'Abweichung' }).click()
  await checkRegister(29, 'monitoring:deviation')
  await page.getByLabel('Register durchsuchen').fill('Transfer 28')
  await page.getByRole('heading', { name: '1 von 61 Datenflüssen' }).waitFor()
  await page.goto('/policies')
  await page.locator('summary').filter({ hasText: '45 verknüpfte Datenflüsse' }).click()
  await checkRegister(45, 'policy:standard')
  assert.equal((await download('CSV herunterladen (45)')).trim().split(/\r?\n/).length, 46)
  await page.getByLabel('Verknüpfung oder Status').selectOption('policy:nur-pii')
  await page.getByRole('heading', { name: '16 von 61 Datenflüssen' }).waitFor()
  await page.goto('/tools')
  // Mehrere Dienste haben hier gleich viele Verweise und laden unabhängig.
  const presidio = page.getByRole('article').filter({ has: page.locator('a[href="/pii?engine=presidio"]') })
  await presidio.getByText('61 Datenflüsse', { exact: true }).click()
  assert.equal(await page.locator('.flow-references:visible .reference').count(), 5)
  await checkRegister(61, 'tool:presidio')
  await page.goto('/pii')
  await page.locator('summary').filter({ hasText: '61 Datenflüsse mit Personenbezug' }).click()
  await checkRegister(61, '')
  assert.equal(await page.getByRole('combobox', { name: 'Schwerpunkt', exact: true }).inputValue(), 'personal')

  // Ein fehlender Katalog und ein Katalog ohne die verknüpften Policies
  // haben unterschiedliche Folgen für Trefferzahl, Seite und Export.
  const summary = /\/v1\/policies\?view=summary$/
  const inventory = { policies: [{ id: 'passthrough', name: 'Passthrough', revision: 1, builtin: true }] }
  const retry = Promise.withResolvers<void>()
  const firstReview = Promise.withResolvers<void>()
  let state = 'initial'
  await page.route(summary, async route => {
    if (state === 'initial') await firstReview.promise
    if (state === 'offline') return jsonReply(page)(route, {}, 503)
    if (state === 'pending') await retry.promise
    return jsonReply(page)(route, inventory)
  })
  await button('Policies aktualisieren').click()
  await page.getByText('Policy-Verknüpfungen werden geprüft …').waitFor()
  const firstLink = page.locator('.entries li').first().getByRole('link').first()
  const position = () => firstLink.evaluate(link => link.getBoundingClientRect().top + window.scrollY)
  const loadingTop = await position()
  firstReview.resolve()
  await page.locator('.entries li').first().getByText(/Policy fehlt/).waitFor()
  assert.ok(Math.abs((await position()) - loadingTop) < 1, 'Policy-Abgleich hat den Prozesslink verschoben')
  await page.getByRole('combobox', { name: 'Schwerpunkt', exact: true }).selectOption('unavailable')
  await next('Seiten im Datenflussregister').click()
  await next('Seiten im Datenflussregister').click()
  const last = page.getByRole('link', { name: 'Transfer 50 →', exact: true })
  await last.waitFor()
  state = 'offline'
  expectHttpError('/api/orchestrator/v1/policies', 503)
  await button('Policies aktualisieren').click()
  await page.getByText(/Policy-Abgleich nicht verfügbar/).waitFor()
  await page.getByRole('heading', { name: 'Policy-Abgleich ausstehend' }).waitFor()
  assert.equal(await page.getByText('0 von 61 Datenflüssen').count(), 0)
  assert.ok(await button('CSV herunterladen').isDisabled())
  state = 'pending'
  await button('Erneut versuchen').click()
  await page.getByText('Policy-Verknüpfungen werden geprüft …').waitFor()
  assert.ok(await button('CSV herunterladen').isDisabled())
  retry.resolve()
  await last.waitFor()
  await page.getByText('Seite 3 von 3').waitFor()
  assert.match(await download('CSV herunterladen (61)'), /Policy fehlt/)
  await page.unroute(summary)

  await page.getByLabel('Register durchsuchen').fill('Transfer 12')
  await page.getByRole('link', { name: 'Zur Prozesskarte' }).click()
  page.once('dialog', dialog => dialog.accept())
  await page.locator('.demo-picker select').selectOption('compact')
  await page.getByText('Demo · Kompakt').waitFor()
  await page.goBack()
  assert.equal(await page.getByLabel('Register durchsuchen').inputValue(), '')
  assert.equal(await page.getByRole('combobox', { name: 'Schwerpunkt', exact: true }).inputValue(), 'all')
})
