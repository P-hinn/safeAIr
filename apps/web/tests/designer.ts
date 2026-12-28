import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { AxeBuilder } from '@axe-core/playwright'
import type { Download } from 'playwright'
import type { ProcessSnapshot } from '../app/utils/processBackup'
import { byId, readMap, runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, button, login, noOverflow, download }) => {
  await login('/process-map')
  await page.waitForFunction(() => localStorage.getItem('safair-process-map-v5') !== null)
  await page.waitForLoadState('networkidle')
  const selectTask = () => page.locator('.step-strip-list button').first().click()
  // Ein langsamer Modulabruf darf Änderungen an der lokalen Karte erst zulassen,
  // wenn die korrespondierenden BPMN-Elemente tatsächlich bearbeitet werden können.
  const gate = Promise.withResolvers<void>()
  await page.route(/\/_nuxt\/[^/?]+\.js(?:\?.*)?$/, async route => {
    await gate.promise
    await route.continue()
  }, { times: 1 })
  try {
    const [dialog] = await Promise.all([page.waitForEvent('filechooser'), button('BPMN importieren').click()])
    await dialog.setFiles(fileURLToPath(new URL('./fixtures/approval.bpmn', import.meta.url)))
    await page.waitForURL(url => url.searchParams.get('process') === 'Review')
    await selectTask()
    await page.locator('.detail-panel').getByText(/Detailfelder werden/).waitFor()
    assert.equal(await page.locator('.detail-panel textarea').count(), 0)
    assert.equal(await button('BPMN aufräumen').isDisabled(), true)
  } finally {
    gate.resolve()
  }
  const element = (id: string) => page.locator('.bpmn-designer .djs-element[data-element-id="' + id + '"]').first()
  for (const id of ['Input', 'Output', 'Request', 'Send', 'Transfer']) await element(id).waitFor({ state: 'attached' })
  const undo = button('BPMN-Änderung rückgängig machen')
  const redo = button('BPMN-Änderung wiederholen')
  const field = (name: string) => page.locator('.detail-panel').getByLabel(name, { exact: true })
  const backup = async () => readMap(await download('Sicherung herunterladen'))
  assert.equal(await field('Beschreibung').inputValue(), 'Erste Zeile')
  // Eine abgebrochene Projektion aus dem Modeler darf keinen scheinbar
  // erfolgreichen Export erlauben. Die ursprüngliche Eingabe bleibt editierbar.
  await page.evaluate(() => {
    const parse = DOMParser.prototype.parseFromString
    DOMParser.prototype.parseFromString = function (xml, mime) {
      if (mime === 'application/xml' && xml.includes('Unterbrochene Änderung')) {
        DOMParser.prototype.parseFromString = parse
        throw new Error('Simulierter Lesefehler')
      }
      return parse.call(this, xml, mime)
    }
  })
  await field('Beschreibung').fill('Unterbrochene Änderung')
  const retry = button('Änderung erneut speichern')
  await retry.waitFor()
  await page.getByText('BPMN-Änderung nicht gespeichert', { exact: true }).waitFor()
  const downloads: string[] = []
  const track = (file: Download) => downloads.push(file.suggestedFilename())
  page.on('download', track)
  await button('Sicherung herunterladen').click()
  await page.getByText(/Die Sicherung konnte nicht erstellt werden/).waitFor()
  await button('BPMN exportieren').click()
  await page.getByText('BPMN-Export fehlgeschlagen').waitFor()
  let warning = ''
  page.once('dialog', async dialog => {
    warning = dialog.message()
    await dialog.dismiss()
  })
  await button('Prozesslandschaft').click()
  assert.match(warning, /ungespeicherte BPMN-Änderungen verwerfen/)
  assert.equal(await field('Beschreibung').inputValue(), 'Unterbrochene Änderung')
  page.off('download', track)
  assert.deepEqual(downloads, [])
  await retry.click()
  await retry.waitFor({ state: 'detached' })
  assert.match(await download('BPMN exportieren'), /Unterbrochene Änderung/)
  // Ein bewusst gelöschter Bereich ist vom fehlenden Attribut einer fremden Datei zu unterscheiden.
  assert.equal(await field('Bereich').inputValue(), 'Service')
  await field('Bereich').fill('')
  await undo.click()
  assert.equal(await field('Bereich').inputValue(), 'Service')
  await redo.click()
  assert.equal(await field('Bereich').inputValue(), '')
  await field('Beschreibung').fill('Neuer Text')
  await field('Kontrollmaßnahme').evaluate(input => {
    if (!(input instanceof HTMLTextAreaElement)) throw new Error('Kontrollmaßnahme fehlt')
    input.value = 'Freigabe\vmit Prüfung'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.getByText('Text für BPMN angepasst').waitFor()
  assert.equal(await field('Kontrollmaßnahme').inputValue(), 'Freigabe\nmit Prüfung')
  await field('Verantwortlich').fill('Team Service')
  await field('Bezeichnung').fill('Antrag klären')
  const exported = await download('BPMN exportieren')
  const metadata = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    const note = doc.getElementById('Note')
    return {
      format: note?.getAttribute('textFormat'), lang: note?.getAttributeNS('urn:vendor', 'lang'),
      text: note?.textContent, other: doc.getElementById('Translation')?.textContent,
      assignee: doc.getElementById('Request')?.getAttributeNS('urn:vendor', 'assignee'),
      setting: doc.getElementsByTagNameNS('urn:vendor', 'settings')[0]?.getAttribute('value'),
      original: doc.getElementById('SendShape')?.firstElementChild?.getAttribute('x')
    }
  }, exported)
  assert.deepEqual(metadata, {
    format: 'text/markdown', lang: 'de', text: 'Neuer Text', other: 'First line',
    assignee: 'Vertrieb', setting: 'intern', original: '600'
  })
  await page.reload()
  await element('Request').waitFor({ state: 'attached' })
  await selectTask()
  assert.equal(await field('Kontrollmaßnahme').inputValue(), 'Freigabe\nmit Prüfung')
  assert.equal(await field('Verantwortlich').inputValue(), 'Team Service')
  assert.equal(await field('Bezeichnung').inputValue(), 'Antrag klären')
  assert.equal(await field('Beschreibung').inputValue(), 'Neuer Text')
  assert.equal(await field('Bereich').inputValue(), '')
  assert.equal(await undo.isDisabled(), true)
  await button('+ Datenfluss verknüpfen').click()
  const flow = (await backup()).dataFlows.find(flow => flow.sourceProcessId === 'Review')
  assert.ok(flow)
  const flowId = flow.id
  assert.equal(flow.sourceStepId, 'Request')
  assert.equal(flow.direction, 'internal')
  assert.equal(flow.aiRole, 'tool_to_tool')
  assert.equal(flow.owner, 'Team Service')

  async function checkStep(present: boolean) {
    await element('Request').waitFor({ state: present ? 'attached' : 'detached' })
    const snapshot = await backup()
    const process = byId(snapshot.processes, 'Review')
    const document = byId(snapshot.bpmnDocuments, process.bpmnDocumentId)
    assert.equal(process.steps.some(step => step.id === 'Request'), present)
    assert.equal(document.xml.includes('id="Request"'), present)
    assert.equal(snapshot.dataFlows.find(item => item.id === flowId)?.sourceStepId, present ? 'Request' : undefined)
  }
  await selectTask()
  page.once('dialog', dialog => dialog.accept())
  await page.getByTitle('Prozessschritt löschen').click()
  await checkStep(false)
  await undo.click()
  await checkStep(true)
  await redo.click()
  await checkStep(false)
  await undo.click()
  await checkStep(true)
  assert.match(await page.locator('.step-strip-list button').first().textContent() ?? '', /Antrag klären/)
  // „Send“ ist auch in der importierten Teilansicht dargestellt.
  await page.locator('.step-strip-list button').filter({ hasText: 'Bestätigung senden' }).click()
  page.once('dialog', dialog => dialog.accept())
  await page.getByTitle('Prozessschritt löschen').click()
  await element('Send').waitFor({ state: 'detached' })
  assert.doesNotMatch(await download('BPMN exportieren'), /bpmnElement="Send"/)
  await selectTask()
  await field('Beschreibung').fill('Weitere Änderung')
  assert.doesNotMatch(await download('BPMN exportieren'), /bpmnElement="Send"/)
  await undo.click()
  await undo.click()
  await element('Send').waitFor({ state: 'attached' })
  assert.match(await download('BPMN exportieren'), /id="SendShape"/)
  await noOverflow()
  await page.reload()
  await checkStep(true)

  // Eine Sicherung mit abweichenden Metadaten darf ihren Inhalt beim
  // nächsten Aufräumen weder heimlich verlieren noch alte Werte exportieren.
  const file = await backup()
  const request = (snapshot: ProcessSnapshot) => byId(byId(snapshot.processes, 'Review').steps, 'Request')
  const original = request(file).title
  request(file).title = 'Vorgang abstimmen'
  request(file).control = 'Kontrolle aus der Karte'
  const dialog = page.locator('dialog[open]')
  const replace = dialog.getByRole('button', { name: 'Karte ersetzen' })
  async function review(snapshot: ProcessSnapshot) {
    await page.locator('.storage input[type=file]').setInputFiles({
      name: 'Sicherung.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(snapshot))
    })
    await dialog.waitFor()
  }
  // Die Quelle einzelner Felder kann von der Standardquelle abweichen.
  // Auch eine gemischte Kopie muss ohne Übernahme erneut einlesbar sein.
  const mixed = structuredClone(file)
  const connection = (data: ProcessSnapshot) => byId(byId(data.processes, 'Review').connections, 'Transfer')
  const saved = await backup()
  Object.assign(request(mixed), {
    description: request(file).description + '  ', owner: 'Team West', department: 'Vertrieb',
    humanApproval: !request(file).humanApproval, toolIds: ['lokal', 'zwei']
  })
  Object.assign(connection(mixed), { label: 'Sonderfall', condition: 'fallback' })
  await review(mixed)
  assert.doesNotMatch((await dialog.textContent())!, /Kontrolle aus der Karte|Team West|Sonderfall/)
  assert.match(await dialog.innerText(), /Kontrollmaßnahme/)
  const inspect = dialog.getByRole('button', { name: 'Werte vergleichen' })
  await inspect.click()
  await dialog.getByText(/Erste Abweichung.*Leerzeichen/).waitFor()
  const owner = dialog.getByRole('combobox', { name: /Quelle für Verantwortlich/ })
  await owner.selectOption('bpmn')
  assert.ok(await replace.isDisabled())
  await dialog.getByRole('radio', { name: /Angaben der Prozesskarte/ }).check()
  const pager = dialog.getByRole('navigation', { name: 'Abweichende Felder' })
  await pager.getByRole('button', { name: 'Weiter' }).click()
  assert.match(await dialog.innerText(), /Kontrolle aus der Karte/)
  const condition = dialog.getByRole('combobox', { name: /Quelle für Bedingung/ })
  await condition.selectOption('bpmn')
  const search = dialog.getByRole('searchbox', { name: 'Abweichungen suchen' })
  await search.fill('Transfer')
  assert.equal(await dialog.getByRole('combobox').count(), 2)
  assert.equal(await condition.inputValue(), 'bpmn')
  const selected = dialog.getByRole('checkbox', { name: 'Nur einzeln gewählte Felder' })
  await selected.check()
  assert.equal(await dialog.getByRole('combobox').count(), 1)
  await search.clear()
  assert.equal(await dialog.getByRole('combobox').count(), 2)
  assert.equal(await owner.inputValue(), 'bpmn')
  await selected.uncheck()
  await pager.getByRole('button', { name: 'Weiter' }).click()
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
  const { violations } = await new AxeBuilder({ page }).include('dialog[open]').analyze()
  assert.deepEqual(violations.map(item => item.id), [])
  await pager.getByRole('button', { name: 'Zurück' }).click()
  assert.equal(await owner.inputValue(), 'bpmn')
  await dialog.getByRole('button', { name: 'Werte ausblenden' }).click()
  assert.doesNotMatch((await dialog.textContent())!, /Kontrolle aus der Karte|Team West|Sonderfall/)
  const copy = readMap(await download('Geprüfte Kopie herunterladen'))
  assert.equal(request(copy).owner, request(saved).owner)
  assert.equal(request(copy).title, request(file).title)
  assert.equal(request(copy).control, request(file).control)
  assert.equal(connection(copy).label, 'Sonderfall')
  assert.equal(connection(copy).condition, connection(saved).condition)
  await dialog.getByRole('button', { name: 'Einzelauswahl zurücksetzen' }).click()
  assert.equal(request(readMap(await download('Geprüfte Kopie herunterladen'))).owner, 'Team West')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual((await backup()).processes, saved.processes)
  await review(copy)
  assert.ok(await replace.isEnabled())
  assert.equal(await inspect.count(), 0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  for (const [source, title] of [['Prozesskarte', 'Vorgang abstimmen'], ['BPMN-Dokument', original]] as const) {
    await review(file)
    await dialog.getByText(/Widersprüchliche Angaben/).waitFor()
    assert.ok(await replace.isDisabled())
    assert.doesNotMatch((await dialog.textContent())!, /Kontrolle aus der Karte/)
    assert.equal(await inspect.getAttribute('aria-expanded'), 'false')
    await inspect.click()
    assert.match(await dialog.innerText(), /Kontrolle aus der Karte/)
    assert.equal(await dialog.getByRole('combobox', { name: /Quelle für Bezeichnung/ }).inputValue(), '')
    await dialog.getByRole('radio', { name: new RegExp(source) }).check()
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
    await replace.click()
    await dialog.waitFor({ state: 'hidden' })
    await page.goto('/process-map?process=Review&step=Request')
    assert.equal(await field('Bezeichnung').inputValue(), title)
    await button('BPMN aufräumen').click()
    await button('Layout rückgängig').waitFor()
    const updated = await backup()
    assert.equal(request(updated).title, title)
    const xml = await download('BPMN exportieren')
    assert.ok(xml.includes('name="' + title + '"'))
    assert.match(xml, /id="Translation"/)
    assert.match(xml, /assignee="Vertrieb"/)
    await review(updated)
    assert.ok(await replace.isEnabled())
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }

  // Dieselbe Unstimmigkeit kann auch vom Browser einer älteren Version
  // stammen. Die originale Kopie darf erst nach Bestätigung ersetzt werden.
  const key = 'safair-process-map-v5'
  const local = JSON.stringify(Object.fromEntries((['processes', 'bpmnDocuments', 'dataFlows', 'demoPreset'] as const).map(key => [key, file[key]])))
  await page.getByText('Nur in diesem Browser gespeichert', { exact: true }).first().waitFor()
  await page.evaluate(({ key, local }) => localStorage.setItem(key, local), { key, local })
  await page.reload()
  await button('Originaldaten prüfen').click()
  await dialog.getByText(/Widersprüchliche Angaben/).waitFor()
  const saveCopy = button('Geprüfte Kopie herunterladen')
  assert.ok(await replace.isDisabled())
  assert.ok(await saveCopy.isDisabled())
  await dialog.getByRole('radio', { name: /Angaben der Prozesskarte/ }).check()
  const recovered = readMap(await download('Geprüfte Kopie herunterladen'))
  assert.equal(request(recovered).title, 'Vorgang abstimmen')
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), local)
  await dialog.getByRole('radio', { name: /Angaben aus dem BPMN/ }).check()
  await replace.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.reload()
  await page.getByText('Nur in diesem Browser gespeichert', { exact: true }).first().waitFor()
  assert.equal(request(await backup()).title, original)
  await noOverflow()
})
