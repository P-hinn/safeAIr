import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'
import { mayLeave, byId, readMap, readyDesigner, runBrowsers } from './browser.ts'

declare global { interface Window { restoreWrite: () => void } }

const key = 'safair-process-map-v5'
await runBrowsers(async ({ page, button, login, download, noOverflow }) => {
  const local = () => page.evaluate(key => localStorage.getItem(key), key)
  const backup = async () => readMap(await download('Sicherung herunterladen'))
  const review = page.getByRole('dialog', { name: 'Sicherung prüfen' })
  const replace = review.getByRole('button', { name: 'Karte ersetzen' })
  async function upload(data: unknown) {
    await page.locator('.storage input[type=file]').setInputFiles({
      name: 'Sicherung.json', mimeType: 'application/json', buffer: Buffer.from('\uFEFF' + JSON.stringify(data))
    })
  }
  await login('/data-flows')
  await page.locator('.entries li').first().getByRole('link').click()
  const editor = page.locator('.flow-editor')
  const note = editor.getByLabel('Kontrollnotiz')
  const title = editor.getByLabel('Bezeichnung')
  await title.waitFor()
  await readyDesigner(page)
  const original = await backup()
  const address = page.url()
  const flow = byId(original.dataFlows, new URL(address).searchParams.get('flow'))
  const extra = 'Neue Notiz\nmit mehreren Zeilen 🙂'
  await editor.getByLabel(/Datenkategorien/).fill('Text, Freigabe, Text')
  await note.fill(extra)
  // Ohne Fokuswechsel müssen auch mehrzeilige Eingaben einen Reload überstehen.
  await page.reload()
  await note.waitFor()
  assert.equal(await note.inputValue(), extra)
  assert.equal(await editor.getByLabel(/Datenkategorien/).inputValue(), 'Text, Freigabe')

  const edited = await local()
  const future = structuredClone(original)
  Object.assign(future.dataFlows[0]!, { customField: 'Vertraulicher Zusatz' })
  await upload(future)
  await page.getByText(/nicht unterstützte Felder.*dataFlows\[0\]/).waitFor()
  assert.doesNotMatch(await page.locator('.storage').innerText(), /customField|Vertraulicher Zusatz/)
  assert.ok(!await review.count())
  assert.equal(await local(), edited)
  await upload({ ...original, dataFlows: [...original.dataFlows, flow] })
  await page.getByText('Doppelte IDs in der Prozesslandkarte.').waitFor()
  assert.ok(!await review.count())
  assert.equal(await local(), edited)
  await upload(original)
  await review.waitFor()
  assert.equal(await review.locator('.summary section').nth(1).locator('dd').nth(1).innerText(), '1')
  await review.locator('summary').first().click()
  assert.doesNotMatch(await review.innerText(), /Neue Notiz/)
  const { violations } = await new AxeBuilder({ page }).include('dialog[open]').analyze()
  assert.deepEqual(violations.map(item => item.id), [])
  assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  await review.waitFor({ state: 'hidden' })
  assert.equal(await local(), edited)

  await upload(original)
  const safetyCopy = readMap(await download('Aktuelle Karte sichern'))
  assert.equal(byId(safetyCopy.dataFlows, flow.id).controlNote, extra)
  await replace.click()
  await review.waitFor({ state: 'hidden' })
  await page.getByText('Sicherung wiederhergestellt.').filter({ visible: true }).waitFor()
  assert.deepEqual(readMap(await local()).dataFlows, original.dataFlows)
  await noOverflow()

  // Die beschädigte Datei bleibt auch bei einem abgebrochenen Import erhalten.
  await page.evaluate(key => localStorage.setItem(key, 'unlesbare Testdaten'), key)
  await page.reload()
  await button('Originaldaten herunterladen').waitFor()
  assert.equal(await download('Originaldaten herunterladen'), 'unlesbare Testdaten')
  await upload(original)
  await review.getByText(/Ein Vergleich ist nicht möglich/).waitFor()
  assert.equal(await local(), 'unlesbare Testdaten')
  await replace.click()
  await review.waitFor({ state: 'hidden' })
  await page.getByText('Sicherung wiederhergestellt.').filter({ visible: true }).waitFor()
  await page.reload()
  await page.getByText('Nur in diesem Browser gespeichert', { exact: true }).first().waitFor()
  assert.deepEqual((await backup()).dataFlows, original.dataFlows)

  // Unversionierte Originaldaten lassen sich prüfen und als reguläre
  // Sicherung herunterladen, ohne den einzigen lokalen Stand zu ersetzen.
  const raw = readMap(await local())
  raw.processes[0]!.owner = 'Kontakt\vVerantwortung'
  raw.processes[0]!.description = 'Erste\fZweite Zeile'
  const source = JSON.stringify(raw)
  await page.evaluate(({ key, source }) => localStorage.setItem(key, source), { key, source })
  await page.reload()
  await button('Originaldaten prüfen').click()
  await review.getByText(/Betroffene Textfelder · 2/).waitFor()
  assert.match(await review.innerText(), /processes\[0\]\.description/)
  assert.doesNotMatch(await review.innerText(), /Zweite Zeile/)
  const repaired = readMap(await download('Geprüfte Kopie herunterladen'))
  assert.equal(repaired.format, 'safair-process-map')
  assert.equal(repaired.processes[0]!.owner, 'Kontakt Verantwortung')
  assert.equal(repaired.processes[0]!.description, 'Erste\nZweite Zeile')
  assert.deepEqual(repaired.dataFlows, raw.dataFlows)
  assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth))
  const audit = await new AxeBuilder({ page }).include('dialog[open]').analyze()
  assert.deepEqual(audit.violations.map(item => item.id), [])
  await page.keyboard.press('Escape')
  await review.waitFor({ state: 'hidden' })
  assert.equal(await local(), source)
  assert.equal(await download('Originaldaten herunterladen'), source)
  await upload(raw)
  await review.getByText(/Betroffene Textfelder · 2/).waitFor()
  await page.keyboard.press('Escape')
  await review.waitFor({ state: 'hidden' })
  await upload(repaired)
  await review.waitFor()
  assert.equal(await review.getByText('Lokale Originaldaten').count(), 0)
  await replace.click()
  await review.waitFor({ state: 'hidden' })
  assert.equal(readMap(await local()).processes[0]!.owner, 'Kontakt Verantwortung')

  // Ältere Browserstände bleiben bei falschen Typen intakt. Reparierbare
  // Texte lassen sich als aktuelle Sicherung exportieren und später einlesen.
  const legacyKey = 'safair-process-map-v4'
  async function openLegacy(data: unknown) {
    const source = JSON.stringify(data)
    await page.evaluate(({ key, legacyKey, source }) => {
      localStorage.removeItem(key)
      localStorage.setItem(legacyKey, source)
    }, { key, legacyKey, source })
    await page.goto('/process-map')
    await button('Originaldaten prüfen').click()
    assert.equal(await local(), null)
    assert.equal(await page.evaluate(key => localStorage.getItem(key), legacyKey), source)
  }
  const broken = readMap(await local())
  Object.assign(broken.dataFlows[0]!, { isExternal: 'false' })
  await openLegacy(broken)
  await page.getByText('dataFlows[0].isExternal', { exact: false }).waitFor()
  assert.equal(await download('Originaldaten herunterladen'), JSON.stringify(broken))
  const { processes, dataFlows, bpmnDocuments } = structuredClone(original)
  const legacy = { processes, dataFlows, bpmnDocuments }
  legacy.processes[0]!.description = 'Absatz\vWechsel'
  await openLegacy(legacy)
  await review.getByText(/Betroffene Textfelder · 1/).waitFor()
  const converted = readMap(await download('Geprüfte Kopie herunterladen'))
  assert.equal(converted.processes[0]!.description, 'Absatz\nWechsel')
  assert.equal(await local(), null)
  await page.keyboard.press('Escape')
  await review.waitFor({ state: 'hidden' })
  await upload(converted)
  await replace.click()
  await review.waitFor({ state: 'hidden' })
  assert.equal(readMap(await local()).processes[0]!.description, 'Absatz\nWechsel')
  assert.equal(await page.evaluate(key => localStorage.getItem(key), legacyKey), JSON.stringify(legacy))

  // Ein vorübergehender Speicherfehler darf weder einen Entwurf verlieren
  // noch eine erneute Bearbeitung zum Auslösen des Speicherns erfordern.
  await page.goto(address)
  await title.waitFor()
  await page.evaluate(key => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('Test', 'QuotaExceededError')
      return write.call(this, name, value)
    }
    window.restoreWrite = () => { Storage.prototype.setItem = write }
  }, key)
  await title.fill('Änderung bei vollem Speicher')
  const retry = button('Speichern erneut versuchen')
  await retry.waitFor()
  assert.equal(await mayLeave(page), false)
  await retry.click()
  await page.getByText('Speichern ist weiterhin nicht möglich.').waitFor()
  assert.doesNotMatch((await local())!, /Änderung bei vollem Speicher/)
  await page.evaluate(() => window.restoreWrite())
  await retry.click()
  await page.getByText('Die Karte ist wieder im Browser gespeichert.').waitFor()
  assert.equal(await mayLeave(page), true)
  await page.reload()
  assert.equal(await title.inputValue(), 'Änderung bei vollem Speicher')
})
