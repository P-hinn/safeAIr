import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'
import type { Locator } from 'playwright'
import type { DataFlow } from '../app/composables/useProcessMap'
import { byId, jsonReply, readMap, readyDesigner, runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, login, button, noOverflow, expectHttpError }) => {
  const key = 'safair-process-map-v5'
  await login('/data-flows')
  // Ein sofortiger Seitenwechsel bricht in Firefox noch laufende Schriftabrufe ab.
  await page.locator('.entries li').first().waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  await page.waitForFunction(key => localStorage.getItem(key) !== null, key)
  const demo = readMap(await page.evaluate(key => localStorage.getItem(key), key))
  const summary = /\/v1\/policies\?view=summary$/
  // Während des Ladens darf kein anderer Link unter den Zeiger rutschen.
  async function stablePosition(url: string, status: string, ...targets: Locator[]) {
    const release = Promise.withResolvers<void>()
    await page.route(summary, async route => {
      await release.promise
      await route.continue()
    })
    await page.goto(url)
    if (url.includes('?process=')) await readyDesigner(page)
    const pending = page.getByText(status, { exact: true }).first()
    await pending.waitFor()
    const positions = () => Promise.all(targets.map(target => target.evaluate(async element => {
      await document.fonts.ready
      const { left, top } = element.getBoundingClientRect()
      return { x: left + window.scrollX, y: top + window.scrollY }
    })))
    const before = await positions()
    release.resolve()
    await pending.waitFor({ state: 'hidden' })
    const after = await positions()
    for (const [index, { x, y }] of before.entries()) {
      assert.ok(Math.abs(after[index]!.y - y) < 1 && Math.abs(after[index]!.x - x) < 1,
        'Position nach dem Policy-Abgleich · ' + targets[index])
    }
    await page.unroute(summary)
  }
  await stablePosition('/', 'Policy-Prüfung ausstehend', page.getByLabel('Offene Punkte durchsuchen'))
  await stablePosition('/data-flows', 'Policy-Verknüpfungen werden geprüft …', page.locator('.entries li:last-child .flow a'))
  await stablePosition('/process-map', 'Policy-Abgleich läuft …', page.getByLabel('Prozess oder Abteilung suchen'))
  await stablePosition('/process-map?process=customer-service&flow=flow-cs-crm-input', 'Policy-Abgleich läuft …',
    button('Datenfluss löschen'), page.locator('.flow-controls .explanation button'), page.getByLabel('Kontrollnotiz'))
  const process = { ...byId(demo.processes, 'customer-service'), relations: [] }
  const base = { ...byId(demo.dataFlows, 'flow-cs-crm-input'), linkedPolicyIds: ['standard'], controlNote: 'Lokale Notiz 49715' }
  const differences: Partial<DataFlow>[] = [
    { linkedPolicyIds: ['verloren'] },
    { linkedPolicyIds: ['alt', 'standard'], isExternal: true, direction: 'outbound' },
    { linkedPolicyIds: ['alt', 'verloren'] },
    { monitoringStatus: 'deviation' }, { controlStatus: 'review_required' }, { controlStatus: 'blocked', controlNote: '' },
    { dataCategories: [], sensitivity: 'unclassified' }, {}, {}
  ]
  const flows = differences.map((patch, i) => ({ ...base, ...patch, id: 'F' + i, label: 'Verarbeitung ' + i }))
  const snapshot = { processes: [process], dataFlows: flows, bpmnDocuments: [], demoPreset: 'custom' }
  await page.evaluate(({ key, snapshot }) => localStorage.setItem(key, JSON.stringify(snapshot)), { key, snapshot })

  const reply = jsonReply(page)
  let calls = 0
  let offline = false
  expectHttpError('/api/orchestrator/v1/policies', 503)
  await page.route(summary, route => {
    calls++
    if (offline) return reply(route, {}, 503)
    return reply(route, {
      policies: [{ id: 'standard', name: 'Standard', builtin: true, revision: 1 }],
      invalid_policies: [{ id: 'alt', name: 'Alte Regel', builtin: false, revision: 1 }]
    })
  })
  await page.goto('/data-flows')
  await page.getByRole('combobox', { name: 'Schwerpunkt', exact: true }).selectOption('open')
  await page.getByRole('heading', { name: '7 von 9 Datenflüssen' }).waitFor()
  assert.equal(await page.locator('.entries li').count(), 7)
  await page.evaluate(() => document.fonts.ready.then(() => true))

  // Ohne Katalog sind nur vier lokale Probleme bestätigt. Keine gültige Zuordnung vortäuschen.
  offline = true
  calls = 0
  await page.goto('/process-map?process=customer-service&flow=F0')
  await readyDesigner(page)
  const directory = page.locator('.flow-directory')
  const editor = page.locator('.flow-editor')
  const issues = editor.getByRole('group', { name: 'Offene Punkte im Datenfluss' })
  await button('Policies neu laden').waitFor()
  assert.equal(await directory.locator('button.active .is-complete').count(), 0)
  await directory.getByLabel('Nur mit Prüfbedarf').check()
  await directory.getByText('4 von 9 Datenflüssen').waitFor()
  offline = false
  await button('Policies neu laden').click()
  await directory.getByText('7 von 9 Datenflüssen').waitFor()
  assert.equal(calls, 2)
  await issues.getByRole('button', { name: 'Policy fehlt · verloren' }).click()
  assert.ok(await editor.getByRole('combobox', { name: 'Policies zuordnen' }).evaluate(el => el === document.activeElement))
  await button('Zuordnung verloren entfernen').click()
  await directory.getByText('6 von 9 Datenflüssen').waitFor()
  await page.locator('.step-strip-list button').filter({ hasText: 'Anliegen klassifizieren' }).click()
  const step = page.locator('.detail-panel .data-flow-gaps')
  await step.getByText('Policy gesperrt · Alte Regel', { exact: true }).waitFor()
  await step.getByText('Abweichung im Monitoring prüfen', { exact: true }).waitFor()
  await noOverflow()

  await button('Prozesslandschaft').click()
  const toggle = page.locator('.kpi-disclosure-toggle')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await toggle.click()
  const panel = page.locator('#portfolio-kpis')
  const rows = panel.locator('.portfolio-gap-list button')
  const search = panel.getByLabel('Offene Kontrollen durchsuchen')
  const filter = panel.getByLabel('Lückentyp filtern')
  await filter.selectOption('policy_unavailable')
  assert.equal(await rows.count(), 2)
  await search.fill('F2 AltE')
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /Verarbeitung 2 · Policy gesperrt · Alte Regel · Policy fehlt · verloren/)
  assert.doesNotMatch(await panel.innerText(), /49715/)
  await noOverflow()
  const audit = await new AxeBuilder({ page }).include('#portfolio-kpis').analyze()
  assert.deepEqual(audit.violations.map(issue => issue.id), [])
  assert.equal(calls, 2)

  // Der Hinweis muss auch bei einer aktiven Kartensuche den richtigen Datensatz öffnen.
  await button('Karte').click()
  await page.locator('.vue-flow__node-landscapeProcess').first().waitFor({ state: 'attached' })
  await page.getByLabel('Prozess oder Abteilung suchen').fill('Kundenservice')
  await rows.click()
  await page.locator('.data-flow-detail').waitFor()
  assert.equal(await editor.getByLabel('Bezeichnung').inputValue(), 'Verarbeitung 2')
  await button('Details schließen').click()
  await page.waitForFunction(() => document.activeElement?.closest('.portfolio-gap-list'))
  assert.equal(await page.getByLabel('Prozess oder Abteilung suchen').inputValue(), 'Kundenservice')
  await button('Liste').click()
  await rows.click()
  await page.waitForURL(url => url.searchParams.get('flow') === 'F2')
  await issues.getByRole('button', { name: 'Policy gesperrt · Alte Regel' }).waitFor()
  await button('Prozesslandschaft').click()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await search.inputValue(), 'F2 AltE')
  assert.equal(await filter.inputValue(), 'policy_unavailable')
  await button('Hinweisfilter zurücksetzen').click()
  assert.equal(await rows.count(), 6)
  assert.equal(calls, 2)
  await noOverflow()
})
