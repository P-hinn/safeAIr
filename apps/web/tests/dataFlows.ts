import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'
import { byId, readMap, readyDesigner, runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, login, button, width, download, noOverflow }) => {
  const id = 'flow-cs-governance-reporting'
  const snapshot = async () => readMap(await download('Sicherung herunterladen'))
  const editor = page.locator('.flow-editor')
  const target = editor.getByLabel(/Zielprozess/)
  const external = editor.getByLabel('Externer Datenfluss')
  const direction = editor.getByRole('combobox', { name: 'Richtung', exact: true })
  const categories = editor.getByLabel(/Datenkategorien/)
  const jump = async (label: string, name: string) => {
    await editor.getByRole('button', { name: label, exact: true }).click()
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), name)
  }
  await login('/process-map?process=ai-governance&flow=' + id)

  // Der Empfänger ist nach der Korrektur kein Beteiligter mehr.
  await target.selectOption('marketing-content')
  const sourceUrl = '/process-map?process=customer-service&flow=' + id
  await page.waitForURL(sourceUrl)
  await readyDesigner(page)
  await page.reload()
  assert.equal(await target.inputValue(), 'marketing-content')
  assert.equal(await page.locator('.transfer-notice').count(), 0)
  await button('Workflow-Designer').click()
  assert.ok(page.url().endsWith(sourceUrl))

  page.once('dialog', dialog => dialog.dismiss())
  await external.click()
  assert.equal(await external.isChecked(), false)
  assert.equal(await target.inputValue(), 'marketing-content')
  assert.equal(await direction.inputValue(), 'internal')
  page.once('dialog', dialog => dialog.accept())
  await external.check()
  assert.ok(await target.isDisabled())
  assert.equal(await direction.inputValue(), 'outbound')
  assert.ok(await direction.locator('option[value="internal"]').isDisabled())
  const changed = byId((await snapshot()).dataFlows, id)
  assert.equal(changed.targetProcessId, undefined)
  assert.equal(changed.isExternal, true)
  assert.equal(changed.targetSystem, 'Governance Workspace')

  // Offene Punkte führen auch bei langer Feldliste direkt zur passenden Eingabe.
  await editor.getByLabel('Verantwortung').fill('')
  await jump('Owner fehlt', 'owner')
  await editor.getByLabel('Verantwortung').fill('Qualitätssicherung')
  await editor.getByLabel('Sensitivität').selectOption('personal')
  await jump('PII-Schutz fehlt', 'linkedGuardrailIds')
  await editor.getByLabel('Prüfdienste zuordnen').selectOption('presidio')
  await editor.getByLabel(/Monitoring-Status/).selectOption('deviation')
  await jump('Abweichung im Monitoring prüfen', 'monitoringStatus')
  await editor.getByLabel('Kontrollstatus').selectOption('blocked')
  await editor.getByLabel(/Blockiergrund/).fill('')
  await jump('Blockiergrund fehlt', 'controlNote')
  await noOverflow()
  const { violations } = await new AxeBuilder({ page }).include('.flow-editor').analyze()
  assert.deepEqual(violations.map(item => item.id), [])

  // Beim Anlegen darf ein zuvor ausgewählter Prozess nicht als externes Ziel erscheinen.
  await button('Datenfluss anlegen').click()
  const dialog = page.getByRole('dialog', { name: 'Verknüpfung anlegen' })
  await dialog.getByLabel('Richtung').selectOption('internal')
  await dialog.getByText('Externer Datenfluss', { exact: true }).click()
  assert.equal(await dialog.getByLabel('Richtung').inputValue(), 'outbound')
  assert.equal(await dialog.getByLabel(/Zielprozess/).evaluate(el => (el as HTMLSelectElement).selectedOptions[0]?.text), 'Nur Zielsystem')
  assert.ok(await button('Datenfluss speichern').isDisabled())
  await dialog.getByRole('textbox', { name: /Zielsystem/ }).fill('Partnerportal')
  await button('Datenfluss speichern').click()
  await page.waitForURL(url => url.searchParams.has('flow') && url.searchParams.get('flow') !== id)
  await jump('Datenkategorien fehlen', 'dataCategories')
  await categories.fill('Bericht')
  const added = (await snapshot()).dataFlows.at(-1)
  assert.ok(added)
  assert.equal(added.targetSystem, 'Partnerportal')
  assert.equal(added.targetProcessId, undefined)
  assert.equal(added.isExternal, true)
  assert.deepEqual(added.dataCategories, ['Bericht'])

  // Auch eine neue Datei mit denselben IDs muss offene Formulare vollständig ersetzen.
  await button('Prozesslandschaft').click()
  if (width <= 700) await button('Karte').click()
  const edge = page.locator('.vue-flow__edge[data-id="flow::flow-cs-crm-input"]')
  await edge.press('Enter')
  await categories.waitFor()
  const next = await snapshot()
  byId(next.dataFlows, 'flow-cs-crm-input').dataCategories = ['Neue Einstufung']
  await page.locator('.storage input[type=file]').setInputFiles({
    name: 'Korrektur.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(next))
  })
  const review = page.getByRole('dialog', { name: 'Sicherung prüfen' })
  await review.getByRole('button', { name: 'Karte ersetzen' }).click()
  // Erst nach dem Speichern gibt der modale Dialog die Tastatur wieder frei.
  await review.waitFor({ state: 'hidden' })
  await editor.waitFor({ state: 'detached' })
  if (width <= 700) await button('Karte').click()
  await edge.press('Enter')
  assert.equal(await categories.inputValue(), 'Neue Einstufung')
  await categories.focus()
  await categories.evaluate(el => {
    const field = el as HTMLInputElement
    field.setSelectionRange(field.value.length, field.value.length)
  })
  await categories.pressSequentially(', Freigabe')
  const restored = byId((await snapshot()).dataFlows, 'flow-cs-crm-input')
  assert.deepEqual(restored.dataCategories, ['Neue Einstufung', 'Freigabe'])
  await noOverflow()
})
