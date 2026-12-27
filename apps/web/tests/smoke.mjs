// Für den lokal laufenden Compose-Stack. Alle Änderungen bleiben im isolierten Browserkontext.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const env = fileURLToPath(new URL('../../../.env', import.meta.url))
if (!process.env.SITE_PASSWORD && existsSync(env)) process.loadEnvFile(env)
const baseURL = process.env.SMOKE_URL || 'http://localhost:3000'
const loopback = url => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
assert.ok(loopback(baseURL), 'Nur lokale Testinstanzen verwenden.')
assert.ok(process.env.SITE_PASSWORD, 'SITE_PASSWORD in .env oder in der Umgebung setzen.')

async function check(browser, width) {
  const context = await browser.newContext({
    baseURL, locale: 'de-DE', viewport: { width, height: 900 }, reducedMotion: 'reduce'
  })
  const errors = []
  await context.route(/^https?:/, route => {
    const url = new URL(route.request().url())
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())
    const changesPolicy = write && /\/v1\/policies(\/|$)/.test(url.pathname) && !url.pathname.endsWith('/preview')
    if (loopback(url) && !url.pathname.endsWith('/chat') && !changesPolicy) return route.continue()
    errors.push('Unerwarteter Aufruf ' + url.origin + url.pathname)
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', res => {
    if (res.status() >= 400 && ['fetch', 'xhr'].includes(res.request().resourceType())) {
      errors.push(res.status() + ' ' + new URL(res.url()).pathname)
    }
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const download = async name => {
    const [file] = await Promise.all([page.waitForEvent('download'), button(name).click()])
    return readFile(await file.path(), 'utf8')
  }
  async function noOverflow() {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      'Horizontaler Überlauf bei ' + width + ' px auf ' + page.url())
  }
  try {
    await page.goto('/playground?policy=nur-pii')
    await page.locator('[name="password"]').fill(process.env.SITE_PASSWORD)
    await page.locator('button[type="submit"]').click()
    await page.waitForURL('**/playground?policy=nur-pii')
    await button('Test starten').waitFor()
    assert.equal(await page.getByRole('combobox', { name: 'Policy', exact: true }).inputValue(), 'nur-pii')
    await page.getByLabel('Vergleichen mit').selectOption('passthrough')
    await button('Policies vergleichen').click()
    await page.getByText('Maskiert und durchgelassen').waitFor()
    await page.getByText(/Eine Textstelle maskiert/).waitFor()
    await page.getByText('Ohne Prüfung durchgelassen').waitFor()
    const report = await download('Prüfbericht herunterladen')
    assert.doesNotMatch(report, /example\.org/)
    assert.equal(JSON.parse(report).policies.length, 2)
    await noOverflow()

    await page.goto('/policies')
    const template = page.locator('article.policy').filter({ hasText: 'Nur PII-Anonymisierung' }).first()
    const [file] = await Promise.all([
      page.waitForEvent('download'), template.getByRole('button', { name: 'JSON exportieren' }).click()
    ])
    const buffer = await readFile(await file.path())
    assert.equal(JSON.parse(buffer).format, 'safair-policy')
    await page.locator('input[type=file]').setInputFiles({ name: 'policy.json', mimeType: 'application/json', buffer })
    await page.getByText('Entwurf vor dem Speichern testen', { exact: true }).click()
    await button('Entwurf prüfen').click()
    await page.getByText('Ungespeicherter Entwurf', { exact: true }).waitFor()
    await page.getByText('Maskiert und durchgelassen').waitFor()
    await noOverflow()
    await button('Abbrechen').click()

    await page.goto('/pii?engine=presidio')
    await button('Anonymisieren').click()
    await page.getByText('Maskierter Text', { exact: true }).waitFor()
    const output = await page.locator('.output').innerText()
    assert.match(output, /<EMAIL_ADDRESS>/)
    assert.doesNotMatch(output, /example\.org/)
    await noOverflow()

    await page.goto('/')
    const tour = page.getByRole('dialog', { name: 'Willkommen im Arbeitsbereich' })
    await tour.waitFor()
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab']) {
      await page.keyboard.press(key)
      assert.ok(await tour.evaluate(panel => panel.contains(document.activeElement)))
    }
    await page.keyboard.press('Escape')
    await tour.waitFor({ state: 'hidden' })

    await page.goto('/process-map')
    if (width <= 700) {
      await page.locator('.directory-open').first().click()
    } else {
      const edge = page.locator('.vue-flow__edge[data-id^="flow::"]').first()
      await edge.press('Enter')
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Details schließen')
      await page.keyboard.press('Escape')
      await page.locator('.data-flow-detail').waitFor({ state: 'detached' })
      assert.ok(await edge.evaluate(el => document.activeElement === el))
      await page.locator('.vue-flow__node-landscapeProcess article').first().click()
    }
    await page.waitForURL(url => !!url.searchParams.get('process'))
    await page.locator('.bpmn-designer .djs-element').first().waitFor({ state: 'attached' })
    await page.locator('.step-strip-list button').first().click()
    const description = page.locator('.detail-panel').getByLabel('Beschreibung', { exact: true })
    await description.waitFor()
    await button('Gesamtes Diagramm anzeigen').click()
    const viewport = page.locator('.bpmn-designer svg > .viewport').first()
    const scale = () => viewport.evaluate(el => el.transform.baseVal.getItem(0).matrix.a)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const fitted = await scale()
    await button('Diagramm vergrößern').click()
    assert.ok(await scale() > fitted)
    await button('Diagramm verkleinern').click()
    assert.ok(Math.abs(await scale() - fitted) < 0.01)
    await button('BPMN aufräumen').click()
    await button('Layout rückgängig').click()
    await button('Layout rückgängig').waitFor({ state: 'detached' })
    await description.fill('')
    await description.pressSequentially('Zwei Wörter', { delay: 20 })
    const backup = JSON.parse(await download('Sicherung herunterladen'))
    assert.ok(backup.processes.some(p => p.steps.some(step => step.description === 'Zwei Wörter')))
    assert.ok(backup.bpmnDocuments.some(doc => doc.xml.includes('Zwei Wörter')))
    await page.reload()
    await page.locator('.step-strip-list button').first().click()
    assert.equal(await description.inputValue(), 'Zwei Wörter')
    await noOverflow()
    await button('Abmelden').click()
    await page.waitForURL('**/login')
    assert.deepEqual(errors, [])
    console.log('Anmeldung, Policy-Vergleich, Entwurf, PII, Prozesskarte und Sicherung erfolgreich bei ' + width + ' px.')
  } finally {
    await context.close()
  }
}

const browser = await chromium.launch()
try {
  for (const width of [1440, 375]) await check(browser, width)
} finally {
  await browser.close()
}
