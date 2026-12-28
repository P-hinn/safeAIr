import assert from 'node:assert/strict'
import type { Locator } from 'playwright'
import { runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, login, button }) => {
  // Vor dem Wechsel auf Sommerzeit beginnt der Kalendertag in Berlin
  // eine Stunde vor UTC, nach dem Wechsel zwei Stunden davor.
  await page.clock.install({ time: new Date('2027-03-27T22:59:00Z') })
  await login('/')
  const guide = page.getByRole('dialog', { name: 'Willkommen im Arbeitsbereich' })
  await guide.waitFor()
  await page.keyboard.press('Escape')
  await guide.waitFor({ state: 'hidden' })
  const date = page.locator('.report-date')
  const actions = page.getByRole('button', { name: /^CSV \(/ })
  await actions.waitFor()

  async function filename(trigger: Locator) {
    const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()])
    return file.suggestedFilename()
  }

  assert.equal(await date.textContent(), 'Samstag, 27. März 2027')
  await page.clock.fastForward(65_000)
  assert.equal(await date.textContent(), 'Sonntag, 28. März 2027')
  assert.equal(await filename(actions), 'safair-aufgaben-2027-03-28.csv')
  await page.clock.fastForward(23 * 60 * 60 * 1000)
  assert.equal(await date.textContent(), 'Montag, 29. März 2027')
  await page.goto('/data-flows')
  const csv = page.getByRole('button', { name: /^CSV herunterladen/ })
  assert.equal(await filename(csv), 'safair-datenfluesse-2027-03-29.csv')
  await page.goto('/process-map')
  assert.equal(await filename(button('Sicherung herunterladen')), 'safair-prozesskarte-2027-03-29.json')
}, [390], { timezoneId: 'Europe/Berlin' })
