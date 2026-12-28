// Messe Eingaben mit echten Vue-Komponenten, der BPMN-Engine und dem Browserspeicher.
import assert from 'node:assert/strict'
import type { Locator, Page } from 'playwright'
import type { ProcessSnapshot } from '../app/utils/processBackup'
import { readMap, runBrowsers } from './browser.ts'

declare global {
  interface Window { counts: { writes: number; parses: number } }
}

const key = 'safair-process-map-v5'
function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(values.length / 2)
  return ((sorted[middle]! + sorted[Math.ceil(values.length / 2) - 1]!) / 2).toFixed(1)
}

async function change(field: Locator, input: string, append = false) {
  return field.evaluate(async (element, { input, append }) => {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) throw new Error('Eingabefeld fehlt')
    const start = performance.now()
    element.value = (append ? element.value : '') + input
    element.dispatchEvent(new InputEvent('input', { data: input, bubbles: true }))
    // Nächste Aufgabe nach den synchronen Handlern und Vues Aktualisierung.
    await new Promise(resolve => setTimeout(resolve, 0))
    return performance.now() - start
  }, { input, append })
}

function createMap({ key, template, count, steps, flows }: {
  key: string; template: ProcessSnapshot; count: number; steps: number; flows: number
}) {
  const sample = template.processes[0]!
  const activity = sample.steps.find(step => step.bpmnElementType.includes('Task'))
  const processes = Array.from({ length: count }, (_, i) => ({
    ...sample, id: 'p' + i, name: 'Verfahren ' + i, domain: 'Bereich ' + (i % 8),
    relations: [{ id: 'r' + i, type: 'handoff', targetId: 'p' + ((i + 1) % count), label: 'Übergabe ' + i }],
    steps: Array.from({ length: steps }, (_, j) => ({ ...activity, id: 's' + j, position: { x: 120 + 220 * j, y: 120 } })),
    connections: Array.from({ length: steps - 1 }, (_, j) => ({
      id: 'c' + j, source: 's' + j, target: 's' + (j + 1), condition: 'always'
    }))
  }))
  const dataFlows = Array.from({ length: count * flows }, (_, i) => ({
    ...template.dataFlows[0], id: 'f' + i, label: 'Transfer ' + i, sourceProcessId: 'p' + (i % count),
    targetProcessId: 'p' + ((i + 1) % count), sourceStepId: 's0', sensitivity: 'internal',
    controlStatus: 'covered', isExternal: false, aiRole: 'ai_input'
  }))
  if (count === 15) {
    Object.assign(dataFlows[0]!, { isExternal: true, direction: 'outbound', targetProcessId: undefined, targetSystem: 'Externes System' })
  }
  localStorage.setItem(key, JSON.stringify({ processes, dataFlows, bpmnDocuments: [], demoPreset: 'custom' }))
}

async function checkParallelFlows(page: Page) {
  // 45 Datenflüsse, davon einer mit eigenem System. Die anderen verteilen
  // sich auf 15 gerichtete Prozesspaare mit je einer zusätzlichen Übergabe.
  const paths = page.locator('.vue-flow__edge[data-id^="flow::"]')
  assert.equal(await paths.count(), 16)
  const arrow = page.locator('.vue-flow__edge[data-id="flow::f1"]')
  assert.match(await arrow.getAttribute('aria-label') ?? '', /3 Datenflüsse.*Verfahren 1.*Verfahren 2/)
  await arrow.press('Enter')
  const panel = page.locator('.relation-detail')
  const select = panel.getByRole('combobox', { name: 'Verbindung wählen (4)' })
  await select.selectOption('flow::f31')
  await panel.getByLabel('Verantwortung', { exact: true }).fill('Nur letzter Transfer')
  await select.focus()
  await select.selectOption('flow::f1')
  assert.notEqual(await panel.getByLabel('Verantwortung', { exact: true }).inputValue(), 'Nur letzter Transfer')
  await select.selectOption('relation::["p1","r1"]')
  await panel.getByText('Übergabe 1', { exact: true }).waitFor()
  await select.selectOption('flow::f31')
  assert.equal(await panel.getByLabel('Verantwortung', { exact: true }).inputValue(), 'Nur letzter Transfer')
  assert.match(await panel.getByRole('link', { name: /Im Prozess bearbeiten/ }).getAttribute('href') ?? '', /flow=f31$/)
  assert.ok(await select.evaluate(el => document.activeElement === el))
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
  assert.ok(await arrow.evaluate(el => document.activeElement === el))
}

// Echte Mausklicks an den gezeichneten Linien. Tastaturzugriff allein
// deckt von anderen Pfeilen oder Prozesskarten verdeckte Ziele nicht auf.
async function checkDemoArrows(page: Page) {
  const shell = page.locator('.map-shell')
  await page.waitForFunction(() => document.querySelectorAll('.vue-flow__edge-path').length === 10)
  await shell.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const targets = await shell.evaluate(root => {
    const boxes = Array.from(root.querySelectorAll('.landscape-node, .external-system-node, .department-island header'),
      el => el.getBoundingClientRect())
    return Array.from(root.querySelectorAll<SVGPathElement>('.vue-flow__edge-path'), path => {
      const arrow = path.closest('.vue-flow__edge')!
      const matrix = path.getScreenCTM()!
      const length = path.getTotalLength()
      const hits: { x: number; y: number }[] = []
      for (let d = 2; d < length; d += 5) {
        const point = path.getPointAtLength(d).matrixTransform(matrix)
        const x = Math.round(point.x), y = Math.round(point.y)
        if (boxes.some(b => x > b.left + 1 && x < b.right - 1 && y > b.top + 1 && y < b.bottom - 1)) {
          throw new Error('Verdeckter Pfeil · ' + arrow.getAttribute('aria-label'))
        }
        if (document.elementFromPoint(x, y)?.closest('.vue-flow__edge') === arrow) hits.push({ x, y })
      }
      return { id: arrow.getAttribute('data-id'), point: hits[Math.floor(hits.length / 2)] }
    })
  })
  const panel = page.locator('.relation-detail')
  async function checkTarget(id: string | null, point: { x: number; y: number } | undefined) {
    assert.ok(point && id, 'Verbindung mit der Maus nicht erreichbar · ' + id)
    await page.mouse.click(point.x, point.y)
    await panel.waitFor()
    assert.equal(await page.locator('.vue-flow__edge.animated').getAttribute('data-id'), id)
    await panel.getByRole('button', { name: 'Details schließen' }).click()
    await panel.waitFor({ state: 'detached' })
  }
  for (const { id, point } of targets) await checkTarget(id, point)

  const toggle = page.getByRole('button', { name: 'Pfeiltexte', exact: true })
  await toggle.click()
  await shell.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const labels = await shell.evaluate(root => {
    const boxes = Array.from(root.querySelectorAll('.landscape-node, .external-system-node, .department-island header'),
      el => el.getBoundingClientRect())
    return Array.from(root.querySelectorAll('.map-route-label'), el => {
      const b = el.getBoundingClientRect()
      if (boxes.some(r => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top))
        throw new Error('Verdeckte Beschriftung · ' + el.textContent)
      boxes.push(b)
      const y = Math.round(b.top + b.height / 2)
      for (const part of [.25, .5, .75]) {
        if (document.elementFromPoint(Math.round(b.left + b.width * part), y) !== el)
          throw new Error('Falsches Klickziel · ' + el.textContent)
      }
      return { id: el.getAttribute('data-id'), point: { x: Math.round(b.left + b.width / 2), y } }
    })
  })
  assert.deepEqual(labels.map(t => t.id).sort(), targets.map(t => t.id).sort())
  for (const { id, point } of labels) await checkTarget(id, point)
  await toggle.click()
}

async function checkDemoViewport(page: Page) {
  const size = page.viewportSize()!
  const shell = page.locator('.map-shell')
  await page.setViewportSize({ width: 768, height: 900 })
  await shell.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await page.waitForFunction(() => {
    const pane = document.querySelector('.landscape-flow')!.getBoundingClientRect()
    const systems = document.querySelectorAll('.vue-flow__node-externalSystem')
    return systems.length === 4 && Array.from(systems).every(el => {
      const box = el.getBoundingClientRect()
      return box.left >= pane.left && box.right <= pane.right
    })
  })

  await page.getByRole('button', { name: 'Vergrößern', exact: true }).click()
  await page.getByRole('button', { name: 'Direkt zu den Prozessen' }).press('Enter')
  const seen = new Set<string>()
  for (let i = 0; i < 8; i++) {
    if (i) await page.keyboard.press('Tab')
    await page.waitForFunction(() => {
      const target = document.activeElement!
      if (!target.matches('.vue-flow__node-landscapeProcess,.vue-flow__node-externalSystem')) return false
      const pane = target.closest('.landscape-flow')!.getBoundingClientRect()
      const box = target.getBoundingClientRect()
      return box.left >= pane.left && box.right <= pane.right && box.top >= pane.top && box.bottom <= pane.bottom &&
        target.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })
    seen.add(await page.evaluate(() => document.activeElement!.getAttribute('data-id')!))
  }
  assert.equal(seen.size, 8)
  const selected = page.locator('.vue-flow__node-externalSystem:focus')
  const before = await selected.boundingBox()
  assert.ok(before)
  await page.setViewportSize({ width: 320, height: 680 })
  await page.waitForFunction(() => {
    const el = document.querySelector('.vue-flow__node-externalSystem:focus')
    if (!el) return false
    const box = el.getBoundingClientRect()
    const pane = el.closest('.landscape-flow')!.getBoundingClientRect()
    return Math.abs(box.left + box.width / 2 - pane.left - pane.width / 2) < 2 &&
      el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })
  const after = await selected.boundingBox()
  assert.ok(after && Math.abs(after.width - before.width) < 1, 'Manueller Zoom ging beim Drehen verloren')
  await page.setViewportSize(size)
}

async function checkMapZoom(page: Page) {
  const overview = page.locator('.map-shell--domains')
  const process = page.locator('.vue-flow__node-landscapeProcess').first()
  const system = page.locator('.vue-flow__node-externalSystem').first()
  const edge = page.locator('.vue-flow__edge[data-id="flow::f0"]')
  await edge.locator('.vue-flow__edge-path').waitFor({ state: 'attached' })
  await system.waitFor({ state: 'attached' })
  assert.equal(await process.evaluate(el => getComputedStyle(el).position), 'absolute')

  async function zoom(out: boolean) {
    const control = page.getByRole('button', { name: out ? 'Verkleinern' : 'Vergrößern', exact: true })
    for (let i = 0; i < 10 && await overview.isVisible() !== out; i++) {
      if (await control.isEnabled()) await control.click()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    }
    await overview.waitFor({ state: out ? 'visible' : 'detached' })
  }

  await zoom(true)
  for (const node of [process, system]) {
    assert.ok(await node.isHidden(), 'Ausgeblendete Knoten dürfen keine Klicks abfangen.')
    assert.ok(await node.evaluate(el => el.tabIndex < 0))
  }
  const line = edge.locator('.vue-flow__edge-path')
  assert.ok(await line.evaluate(el => Number(getComputedStyle(el).opacity) > 0 && el.getBoundingClientRect().width > 0))
  const hint = page.locator('.map-edge-hint')
  await edge.evaluate(el => el.dispatchEvent(new MouseEvent('mouseenter', { clientX: 120, clientY: 100 })))
  await hint.waitFor()
  assert.equal(await hint.textContent(), await edge.getAttribute('aria-label'))
  await edge.evaluate(el => el.dispatchEvent(new MouseEvent('mouseleave')))
  await hint.waitFor({ state: 'detached' })
  await edge.focus()
  await hint.waitFor()
  assert.equal(await hint.textContent(), await edge.getAttribute('aria-label'))
  await edge.press('Enter')
  await page.locator('.data-flow-detail').waitFor()
  await hint.waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await page.locator('.data-flow-detail').waitFor({ state: 'detached' })
  assert.ok(await edge.evaluate(el => document.activeElement === el))

  const area = overview.getByRole('button', { name: /Bereich 0.*vergrößern/i })
  const skip = page.getByRole('button', { name: 'Direkt zu den Bereichen' })
  assert.ok(await skip.evaluate(el => {
    const firstEdge = document.querySelector('.vue-flow__edge')!
    return Boolean(el.compareDocumentPosition(firstEdge) & Node.DOCUMENT_POSITION_FOLLOWING)
  }))
  await skip.press('Enter')
  assert.ok(await area.evaluate(el => document.activeElement === el))
  await page.keyboard.press('Enter')
  await overview.waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-id') === 'process::p0')
  assert.ok(await process.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    const canvas = el.closest('.landscape-flow')!.getBoundingClientRect()
    return bounds.left >= canvas.left && bounds.right <= canvas.right && bounds.top >= canvas.top && bounds.bottom <= canvas.bottom
  }))
  await page.getByRole('button', { name: 'Zur Kartensteuerung', exact: true }).press('Enter')
  assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('vue-flow__controls-button')))
  await zoom(true)
  await zoom(false)
  for (const node of [process, system]) {
    await node.waitFor()
    assert.ok(await node.evaluate(el => el.tabIndex === 0))
  }
}

await runBrowsers(async ({ page, login, button, noOverflow, width }) => {
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem
    const parse = DOMParser.prototype.parseFromString
    window.counts = { writes: 0, parses: 0 }
    Storage.prototype.setItem = function (id, value) {
      if (id === key) window.counts.writes++
      return setItem.call(this, id, value)
    }
    DOMParser.prototype.parseFromString = function (text, type) {
      if (type === 'application/xml') window.counts.parses++
      return parse.call(this, text, type)
    }
  }, key)
  await login('/process-map')
  await button('Sicherung herunterladen').waitFor()
  await page.waitForFunction(key => localStorage.getItem(key) !== null, key)
  const template = readMap(await page.evaluate(key => localStorage.getItem(key), key))
  if (width >= 1280) {
    await checkDemoArrows(page)
    await checkDemoViewport(page)
  }
  for (const [count, steps, flows] of [[15, 5, 3], [200, 5, 5], [420, 5, 5], [10, 90, 10]] as const) {
    await page.evaluate(createMap, { key, template, count, steps, flows })
    await page.reload()
    await button('Liste').waitFor()
    if (count > 100) assert.equal(await button('Liste').getAttribute('aria-pressed'), 'true')
    if (count === 15) {
      await button('Karte').click()
      await checkMapZoom(page)
      await checkParallelFlows(page)
    }
    if (count <= 100) await button('Liste').click()
    const rows = page.locator('.directory-row')
    await rows.first().waitFor()
    assert.equal(await rows.count(), Math.min(25, count))
    const search = page.getByLabel('Prozess oder Abteilung suchen')
    const searches = []
    for (const word of ['Ver', 'Verf', 'Verfa', 'Verfah', 'Verfahr', 'Verfahren']) {
      searches.push(await change(search, word))
    }
    if (count > 25) {
      const pager = page.getByRole('navigation', { name: 'Seiten der Prozessliste' })
      await pager.getByRole('button', { name: 'Weiter' }).click()
      assert.match(await rows.first().innerText(), /Verfahren 25\b/)
      const target = pager.getByLabel('Zu Seite')
      await target.fill(String(Math.ceil(count / 25)))
      await pager.getByRole('button', { name: 'Los', exact: true }).click()
      assert.match(await rows.last().innerText(), new RegExp('Verfahren ' + (count - 1) + '\\b'))
      assert.equal(await target.inputValue(), '')
      await search.fill('Verfahren 19')
      assert.match(await rows.first().innerText(), /Verfahren 19\b/)
      assert.equal(await target.count(), 0)
      await search.fill('')
      await rows.first().locator('summary').filter({ hasText: 'Datenflüsse (' }).click()
      await rows.first().getByRole('link').first().waitFor()
    }
    if (count === 420) {
      // Die Suche in der langen Auswahlliste darf weder den ersten
      // Prozess ersetzen noch das Formular versehentlich absenden.
      await button('Verbindung').click()
      const modal = page.getByRole('dialog', { name: 'Verknüpfung anlegen' })
      const source = modal.getByRole('combobox', { name: 'Quellprozess' })
      const target = modal.getByRole('combobox', { name: 'Zielprozess' })
      const field = modal.getByLabel('Quelle suchen')
      assert.equal(await source.locator('option').count(), 40)
      await field.fill('p419')
      await field.press('Enter')
      assert.ok(await modal.isVisible())
      assert.ok(await source.evaluate(el => el === document.activeElement))
      assert.equal(await source.inputValue(), 'p0')
      await source.selectOption('p419')
      assert.equal(await field.inputValue(), '')
      assert.equal(await source.inputValue(), 'p419')
      const filter = modal.getByLabel('Ziel suchen')
      await filter.fill('p419')
      assert.equal(await target.locator('option[value="p419"]').count(), 0)
      await filter.press('Enter')
      assert.ok(await filter.evaluate(el => el === document.activeElement))
      await filter.press('Escape')
      assert.equal(await filter.inputValue(), '')
      await filter.fill('p418')
      await target.selectOption('p418')
      assert.equal(await target.inputValue(), 'p418')
      await button('Abbrechen').click()
      await modal.waitFor({ state: 'hidden' })
    }
    await page.locator('.directory-open').first().click()
    await page.locator('.bpmn-designer .djs-element').first().waitFor({ state: 'attached' })
    await page.locator('.step-strip-list button').first().click()
    const field = page.locator('.detail-panel').getByLabel('Beschreibung', { exact: true })
    await field.fill('Test')
    const waitForSave = (text: string) => page.waitForFunction(({ key, text }) => {
      const snapshot = JSON.parse(localStorage.getItem(key)!) as ProcessSnapshot
      return snapshot.processes[0]?.steps[0]?.description === text && snapshot.bpmnDocuments[0]?.xml.includes(text)
    }, { key, text }, { polling: 80 })
    await waitForSave('Test')
    await page.evaluate(() => { window.counts = { writes: 0, parses: 0 } })
    const typing = []
    for (const char of ' text editor') typing.push(await change(field, char, true))
    assert.equal(await field.inputValue(), 'Test text editor')
    await waitForSave('Test text editor')
    const { writes, parses } = await page.evaluate(() => window.counts)
    // Strukturelle Grenzen bleiben aussagekräftig, auch wenn die Testmaschine langsamer ist.
    assert.equal(parses, 0, 'Reine Textänderungen dürfen das BPMN nicht neu einlesen.')
    assert.ok(writes > 0 && writes < typing.length, 'Änderungen müssen zusammengefasst gespeichert werden.')
    await noOverflow()
    console.log({ processes: count, steps, flows: count * flows, searchMedianMs: median(searches), inputMedianMs: median(typing), writes, parses })
    await page.goto('/process-map')
    await button('Liste').waitFor()
  }

  // Auch wenn viele Systeme am selben Prozess hängen, muss beim
  // Einpassen der Prozess sichtbar und jede Systemkarte erreichbar sein.
  await page.evaluate(({ key, template }) => {
    const sample = template.processes[0]!
    const label = 'StabsstelleFinanzbuchhaltungUndRechnungswesen'.repeat(3)
    const process = {
      ...sample, name: label, relations: [], domain: '👩🏽‍💻 Team' + label,
      steps: sample.steps.map((step, i) => ({ ...step, department: label + i }))
    }
    const dataFlows = Array.from({ length: 100 }, (_, i) => ({
      ...template.dataFlows[0]!, id: 'outside-' + i, label: 'Austausch ' + i,
      sourceProcessId: process.id, sourceStepId: undefined, targetProcessId: undefined,
      targetSystem: 'System ' + i, isExternal: true, direction: 'outbound'
    }))
    localStorage.setItem(key, JSON.stringify({ processes: [process], dataFlows, bpmnDocuments: [], demoPreset: 'custom' }))
  }, { key, template })
  await page.reload()
  await button('Karte').click()
  const systems = page.locator('.vue-flow__node-externalSystem')
  await systems.nth(99).waitFor()
  const processVisible = () => page.waitForFunction(() => {
    const box = document.querySelector('.vue-flow__node-landscapeProcess')?.getBoundingClientRect()
    const pane = document.querySelector('.landscape-flow')?.getBoundingClientRect()
    return box && pane && box.left >= pane.left && box.top >= pane.top && box.right <= pane.right && box.bottom <= pane.bottom
  })
  await processVisible()
  const department = page.locator('.department-island header')
  assert.equal(await department.locator('span').textContent(), '👩🏽‍💻T')
  const labels = page.locator('.node-departments')
  assert.ok(await labels.locator('span').count() >= 2)
  for (const row of [department, labels, page.locator('.landscape-node footer')]) {
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Beschriftungen müssen in der Karte bleiben.')
  }
  assert.ok(await page.locator('.landscape-node').evaluate(el => el instanceof HTMLElement && el.offsetHeight <= 134))
  assert.ok(await systems.evaluateAll(items => new Set(items.map(item => item.getBoundingClientRect().left)).size > 1))
  await systems.last().press('Enter')
  await page.locator('.data-flow-detail header').getByText('Austausch 99').waitFor()
  const source = page.locator('.data-flow-detail label').filter({ hasText: 'Aktivität im Quellprozess' })
  assert.ok(await source.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.keyboard.press('Escape')
  await page.locator('.vue-flow__controls-fitview').click()
  await processVisible()
  await button('Liste').click()

  // Gegenprobe zur großen Karte mit vielen kleinen Prozessen. Hier liegt
  // die Last fast vollständig auf einer einzigen Aktivität.
  await page.evaluate(({ key, template }) => {
    const dataFlows = Array.from({ length: 2100 }, (_, i) => ({
      ...template.dataFlows[0], id: 'F' + i, label: i === 2090 ? 'Sonderprüfung' : 'Übergabe ' + i,
      targetSystem: 'System ' + i, owner: 'Team ' + (i % 6), controlStatus: i % 10 ? 'covered' : 'review_required',
      direction: ['inbound', 'outbound', 'internal'][i % 3], aiRole: i % 3 ? 'tool_to_tool' : 'ai_input'
    }))
    Object.assign(dataFlows[0]!, { sourceProcessId: 'marketing-content', sourceStepId: 'mk-create', targetProcessId: 'customer-service' })
    localStorage.setItem(key, JSON.stringify({ ...template, dataFlows, demoPreset: 'custom' }))
  }, { key, template })
  await page.reload()
  const group = page.locator('.directory-row').first()
  await group.locator('summary').filter({ hasText: 'Datenflüsse (2100)' }).click()
  const links = group.getByRole('link')
  await links.first().waitFor()
  assert.equal(await links.count(), 12)
  const filter = group.getByLabel('Datenflüsse durchsuchen')
  await filter.fill('Sonderprüfung System')
  assert.equal(await links.count(), 1)
  assert.match(await links.getAttribute('href') ?? '', /flow=F2090/)
  await filter.fill('')
  const jump = group.getByLabel('Zu Seite')
  await jump.fill('175')
  await jump.press('Enter')
  await group.getByText('Seite 175 von 175').waitFor()
  assert.equal(await links.count(), 12)
  assert.match(await links.last().getAttribute('href') ?? '', /flow=F2099/)
  await noOverflow()
  await links.last().click()
  await page.waitForURL(url => url.searchParams.get('flow') === 'F2099')
  const rows = page.locator('.data-flow-row')
  const editor = page.locator('.flow-editor')
  const title = editor.getByLabel('Bezeichnung')
  const pager = page.getByRole('navigation', { name: 'Seiten der Datenflüsse im Prozess' })
  const directory = page.locator('.flow-directory')
  await pager.getByText('Seite 175 von 175').waitFor()
  assert.equal(await title.inputValue(), 'Übergabe 2099')
  assert.match(await directory.locator('button.active').innerText(), /Übergabe 2099/)
  await page.locator('.step-strip-list button').filter({ hasText: 'Anliegen klassifizieren' }).click()
  const showAll = button('Alle 2099 Datenflüsse anzeigen')
  await showAll.waitFor()
  assert.equal(await rows.count(), 12)
  assert.equal(await page.locator('.step-flow-list button').count(), 5)
  await showAll.click()
  await directory.getByText('2099 von 2100 Datenflüssen').waitFor()
  assert.equal(await directory.getByLabel('Quellaktivität in diesem Prozess').inputValue(), 'cs-classify')
  await pager.getByRole('button', { name: 'Weiter' }).click()
  await pager.getByText('Seite 2 von 175').waitFor()
  const destination = pager.getByLabel('Zu Seite')
  for (const invalid of ['0', '176', '1.5', '12a']) {
    await destination.fill(invalid)
    await destination.press('Enter')
    assert.equal(await destination.getAttribute('aria-invalid'), 'true')
    assert.ok(await pager.getByRole('button', { name: 'Los', exact: true }).isDisabled())
    await pager.getByText('Seite 2 von 175').waitFor()
  }
  await destination.fill('175')
  await destination.press('Enter')
  await pager.getByText('Seite 175 von 175').waitFor()
  assert.ok(await directory.locator('.result-count').evaluate(el => el === document.activeElement))
  assert.equal(await rows.count(), 11)
  await destination.fill('10')
  await directory.getByLabel('Nur mit Prüfbedarf').check()
  await directory.getByText('209 von 2100 Datenflüssen').waitFor()
  await pager.getByText('Seite 1 von 18').waitFor()
  assert.equal(await destination.inputValue(), '')
  const query = directory.getByLabel('Datenflüsse durchsuchen')
  await query.fill('Sonderprüfung System')
  assert.equal(await rows.count(), 1)
  await rows.click()
  await page.waitForURL(url => url.searchParams.get('flow') === 'F2090')
  await title.fill('Freigegebener Bericht')
  assert.equal(await rows.count(), 0)
  assert.equal(await title.inputValue(), 'Freigegebener Bericht')
  await button('In Liste zeigen').click()
  await page.waitForFunction(() => document.activeElement?.classList.contains('data-flow-row'))
  assert.match(await directory.locator('button.active').innerText(), /Freigegebener Bericht/)
  assert.equal(await query.inputValue(), '')
  await noOverflow()
  await page.reload()
  assert.equal(await title.inputValue(), 'Freigegebener Bericht')
  assert.match(await directory.locator('button.active').innerText(), /Freigegebener Bericht/)
}, [390])
