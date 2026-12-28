import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'
import { runBrowsers } from './browser.ts'

const routes = [
  '/', '/data-flows', '/process-map', '/monitoring', '/policies', '/playground',
  '/pii', '/guardrails', '/moderation', '/tools', '/redteam'
]

await runBrowsers(async ({ page, login, noOverflow, width }) => {
  const issues: string[] = []
  async function audit(label: string) {
    await page.waitForLoadState('networkidle')
    await noOverflow()
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze()
    for (const violation of violations) {
      const targets = violation.nodes.slice(0, 3).map(node => node.target.join(' ')).join(', ')
      issues.push(label + ' · ' + violation.id + ' · ' + targets + ' · ' + violation.helpUrl)
    }
  }

  await page.goto('/login')
  await audit('Anmeldung')
  await login('/')
  const guide = page.getByRole('dialog', { name: 'Willkommen im Arbeitsbereich' })
  await guide.waitFor()
  await audit('Einführung')
  await page.keyboard.press('Escape')
  await guide.waitFor({ state: 'hidden' })
  for (const path of routes) {
    await page.goto(path)
    await page.getByRole('heading', { level: 1 }).first().waitFor()
    await audit(path)
    if (path === '/data-flows') {
      // Rückwärts durch das Formular navigieren, wenn die Suche am
      // oberen Fensterrand von der festen Kopfzeile verdeckt ist.
      const search = page.getByRole('searchbox', { name: 'Register durchsuchen' })
      await page.getByLabel('Beteiligter Prozess').focus()
      await search.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - 5))
      await page.keyboard.press('Shift+Tab')
      assert.ok(await search.evaluate(el => el === document.activeElement))
      // WebKit scrollt erst nach dem Fokuswechsel. Auf die tatsächliche
      // Sichtbarkeit warten, auch bei einer langsamen Zeichenoperation.
      await page.waitForFunction(() => {
        const el = document.activeElement
        if (!(el instanceof HTMLInputElement) || el.type !== 'search') return false
        const rect = el.getBoundingClientRect()
        return el === document.elementFromPoint(rect.x + 15, rect.y + 10)
      })
    }
    if (width === 1440) {
      for (const size of [320, 640, 641, 700, 720, 721, 980, 981, 1150, width]) {
        await page.setViewportSize({ width: size, height: 900 })
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
        await noOverflow()
      }
    }
  }
  assert.deepEqual(issues, [])
})
