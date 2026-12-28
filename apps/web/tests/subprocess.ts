import type { ProcessSnapshot } from '../app/utils/processBackup'
import assert from 'node:assert/strict'
import { byId, readMap, readyDesigner, runBrowsers } from './browser.ts'
import { expanded, separate } from './fixtures/subprocess.ts'

await runBrowsers(async ({ page, width, login, button, download, noOverflow }) => {
  const designer = page.locator('.bpmn-designer')
  const shape = (id: string) => designer.locator('.djs-element[data-element-id="' + id + '"]').first()
  const activity = page.locator('.step-strip-list button').filter({ hasText: 'Vorschlag erstellen' })
  const field = (name: string) => page.locator('.detail-panel').getByLabel(name, { exact: true })
  const snapshot = async () => readMap(await download('Sicherung herunterladen'))
  const request = (data: ProcessSnapshot) => byId(data.processes, 'Request')
  const documentOf = (data: ProcessSnapshot) => byId(data.bpmnDocuments, request(data).bpmnDocumentId)
  const flow = (data: ProcessSnapshot) => {
    const item = data.dataFlows.find(entry => entry.sourceProcessId === 'Request')
    assert.ok(item)
    return item
  }
  async function restore(data: ProcessSnapshot) {
    await page.locator('.storage input[type=file]').setInputFiles({
      name: 'Sicherung.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
    })
    const review = page.getByRole('dialog', { name: 'Sicherung prüfen' })
    await review.getByRole('button', { name: 'Karte ersetzen' }).click()
    await review.waitFor({ state: 'hidden' })
    await page.waitForURL(url => !url.searchParams.has('process'))
  }
  async function positions() {
    return page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml')
      const x = (id: string) => doc.querySelector('[bpmnElement="' + id + '"]')?.firstElementChild?.getAttribute('x')
      return { outer: x('Review'), inner: x('Assist') }
    }, await download('BPMN exportieren'))
  }

  await login('/process-map')
  const [dialog] = await Promise.all([page.waitForEvent('filechooser'), button('BPMN importieren').click()])
  // Auf schmalen Bildschirmen zusätzlich eine unvollständige zweite Ansicht.
  const source = width < 600 ? separate.replace(/<d:BPMNShape id="ApproveShape"[^]*?<\/d:BPMNShape>/, '') : separate
  await dialog.setFiles({
    name: 'Kundenanfrage.bpmn', mimeType: 'application/xml', buffer: Buffer.from(source)
  })
  await page.waitForURL(url => url.searchParams.get('process') === 'Request')
  await readyDesigner(page)
  const initial = await snapshot()
  assert.equal(request(initial).steps.length, 7)
  assert.equal(request(initial).connections.length, 5)
  await button('Teilprozess öffnen · Antwort erstellen').click()
  await shape('Assist').waitFor()
  const start = await positions()
  if (width < 600) {
    assert.equal(documentOf(initial).xml, source)
    assert.match(await download('BPMN exportieren'), /bpmnElement="Approve"/)
    assert.equal(documentOf(await snapshot()).xml, source)
  }
  await button('BPMN aufräumen').click()
  await page.getByText('Teilprozess aufgeräumt', { exact: true }).waitFor()
  await shape('Assist').waitFor()
  const arranged = await positions()
  assert.notEqual(arranged.inner, start.inner)
  assert.equal(arranged.outer, start.outer)
  await button('Layout rückgängig').click()
  await page.getByText('Layout wiederhergestellt', { exact: true }).waitFor()
  await shape('Assist').waitFor()
  assert.deepEqual(await positions(), start)
  const back = designer.getByRole('link', { name: 'Kundenanfrage', exact: true })
  const inside = await back.evaluate(link => {
    const box = link.getBoundingClientRect()
    const area = link.closest('.bpmn-designer')!.getBoundingClientRect()
    return box.top >= area.top && box.bottom <= area.bottom && box.left >= area.left && box.right <= area.right
  })
  assert.ok(inside, 'Rückweg zum Hauptprozess muss innerhalb der Zeichenfläche liegen')
  await back.press('Enter')
  await shape('Review').waitFor()
  await activity.click()
  await shape('Assist').waitFor()
  await field('Verantwortlich').fill('Team West')
  await button('+ Datenfluss verknüpfen').click()
  const linked = await snapshot()
  assert.equal(flow(linked).sourceStepId, 'Assist')
  await activity.click()
  await page.waitForURL(url => url.searchParams.get('step') === 'Assist')
  await page.reload()
  await readyDesigner(page)
  await shape('Assist').waitFor()
  assert.equal(await field('Verantwortlich').inputValue(), 'Team West')
  await noOverflow()
  await button('Zum Teilprozess · Antwort erstellen').click()
  await shape('Review').waitFor()
  let warning = ''
  page.once('dialog', async dialog => {
    warning = dialog.message()
    await dialog.accept()
  })
  await page.getByTitle('Prozessschritt löschen').click()
  await activity.waitFor({ state: 'detached' })
  assert.match(warning, /einschließlich aller enthaltenen Schritte/)
  const deleted = await snapshot()
  assert.equal(flow(deleted).sourceStepId, undefined)
  assert.ok(!documentOf(deleted).xml.includes('"Assist"'))
  assert.doesNotMatch(documentOf(deleted).xml, /bpmnElement="Review"/)
  await button('BPMN-Änderung rückgängig machen').click()
  await activity.waitFor()
  const undone = await snapshot()
  assert.equal(flow(undone).sourceStepId, 'Assist')
  assert.match(documentOf(undone).xml, /id="DetailPlane"/)
  assert.match(documentOf(undone).xml, /custom:assignee="Team Ost"/)
  assert.match(documentOf(undone).xml, /safair:owner="Team West"/)
  // Nach dem ersten Undo behält die aktive Ebene auch bei einer zweiten
  // Ansicht ihre Position. Ein weiteres Redo/Undo darf keine IDs verdoppeln.
  await button('BPMN-Änderung wiederholen').click()
  await activity.waitFor({ state: 'detached' })
  assert.doesNotMatch(documentOf(await snapshot()).xml, /bpmnElement="Review"/)
  await button('BPMN-Änderung rückgängig machen').click()
  await activity.waitFor()
  const repeated = await snapshot()
  assert.equal(flow(repeated).sourceStepId, 'Assist')
  assert.match(documentOf(repeated).xml, /id="DetailPlane"/)
  await restore(repeated)
  assert.equal(flow(await snapshot()).sourceStepId, 'Assist')

  // Frühere Sicherungen enthielten die inneren Aufgaben nur im Originaldokument.
  const legacy = request(initial)
  legacy.steps = legacy.steps.filter(step => !step.parentSubProcessId)
  legacy.connections = legacy.connections.filter(edge => !edge.id.startsWith('Internal'))
  documentOf(initial).xml = expanded
  await restore(initial)
  assert.equal(request(await snapshot()).steps.length, 7)
  await page.goto('/process-map?process=Request')
  await readyDesigner(page)
  await shape('Review').waitFor()
  await shape('Assist').click()
  await page.waitForURL(url => url.searchParams.get('step') === 'Assist')
  assert.equal(await field('Beschreibung').inputValue(), 'Kundenwunsch zusammenfassen')
  await noOverflow()
})
