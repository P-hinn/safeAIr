import assert from 'node:assert/strict'
import { readyDesigner, runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, login, width, button, noOverflow }) => {
  await page.setViewportSize({ width, height: width <= 390 ? 680 : 900 })
  await login('/data-flows')
  const register = page.getByLabel('Register durchsuchen')
  const marker = 'Kundenservice'
  await register.fill(marker)
  const open = button('Navigation öffnen')
  const close = button('Navigation schließen')
  const link = (path: string) => page.locator('.side-nav a[href="' + path + '"]')
  const workspace = page.locator('.workspace')

  if (width <= 980) {
    await open.tap()
    await close.waitFor()
    assert.ok(await workspace.evaluate(el => el.hasAttribute('inert')))
    assert.ok(await page.locator('.skip-main').evaluate(el => el.hasAttribute('inert')))
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'hidden')
    // Auch beim Antippen der bereits geöffneten Seite muss das Menü schließen.
    await link('/data-flows').tap()
    await open.waitFor()
    await page.waitForFunction(() => document.activeElement?.classList.contains('mobile-menu'))
    assert.equal(await register.inputValue(), marker)
    await open.tap()
    await close.tap()
    await open.waitFor()
    assert.equal(await workspace.evaluate(el => el.hasAttribute('inert')), false)
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'hidden')
    await open.tap()
  }
  await link('/process-map').tap()
  await page.waitForURL(url => url.pathname === '/process-map')
  await page.locator('.storage-bar').waitFor()
  await noOverflow()

  await page.goto('/process-map?process=customer-service&step=cs-draft')
  await readyDesigner(page)
  const details = page.locator('.process-metadata summary')
  await details.tap()
  const owner = page.locator('.detail-panel').getByLabel('Verantwortlich', { exact: true })
  await owner.waitFor()
  async function checkFields() {
    const sizes = await page.locator('.process-page input:visible, .process-page textarea:visible, .process-page select:visible')
      .evaluateAll(items => items.filter(item => !item.matches(':disabled, [type=checkbox], [type=file], [type=radio]'))
        .map(item => parseFloat(getComputedStyle(item).fontSize)))
    assert.ok(sizes.length > 4)
    assert.ok(sizes.every(size => size >= 16), 'Schriftgröße der Eingabefelder ' + sizes.join(', '))
    await noOverflow()
  }
  await checkFields()
  if (width <= 600) {
    await page.setViewportSize({ width: 844, height: width })
    await checkFields()
    await page.setViewportSize({ width, height: 680 })
  }
  await details.tap()
  await owner.tap()
  await owner.fill('Team Mobil')
  await button('Details schließen').tap()
  await page.locator('.step-strip-list button').filter({ hasText: 'Antwort entwerfen' }).tap()
  assert.equal(await owner.inputValue(), 'Team Mobil')
  await button('Designer im Vollbild öffnen').tap()
  await button('Vollbild beenden').tap()
  await button('Designer im Vollbild öffnen').waitFor()
  await noOverflow()
}, [390], { touch: true })
