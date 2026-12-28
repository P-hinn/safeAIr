import assert from 'node:assert/strict'
import { runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, button, login, width }) => {
  await login('/data-flows')
  const search = page.getByLabel('Register durchsuchen')
  const marker = 'Prüfung nach dem Wechsel'
  await search.fill(marker)
  // Zeitstempel können im selben Dokument um eine Millisekunde schwanken.
  const initialDocument = await page.evaluateHandle(() => document)
  const visit = async (path: string) => {
    if (width <= 980) await button('Navigation öffnen').click()
    await page.locator('.side-nav a[href="' + path + '"]').click()
    await page.waitForURL(url => url.pathname === path)
  }

  // Für jeden Seitenwechsel speichert Vue Router auch die Scrollposition.
  // Eine erzwungene volle Navigation würde den ungespeicherten Filter verlieren.
  for (let i = 0; i < 14; i++) {
    await visit('/policies')
    await visit('/tools')
    await visit('/monitoring')
    await visit('/data-flows')
    assert.equal(await search.inputValue(), marker)
  }
  await page.goBack()
  await page.locator('.monitoring-page').waitFor()
  await page.goForward()
  assert.equal(await search.inputValue(), marker)
  assert.ok(await initialDocument.evaluate(saved => saved === document))
}, [1440])
