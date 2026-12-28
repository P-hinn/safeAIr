import assert from 'node:assert/strict'
import { runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, login, width, button, noOverflow }) => {
  const panel = page.getByRole('dialog')
  const advance = async (label: string, steps: string[]) => {
    const url = page.url()
    const launch = button(label)
    await launch.focus()
    await launch.press('Enter')
    for (let index = 0; index < steps.length; index++) {
      await panel.getByText((index + 1) + ' von ' + steps.length, { exact: true }).waitFor()
      await page.waitForFunction(id => {
        const target = document.querySelector('[data-process-tour="' + id + '"]')?.getBoundingClientRect()
        const frame = document.querySelector('.tour-highlight')?.getBoundingClientRect()
        const dialog = document.querySelector('.tour-panel')?.getBoundingClientRect()
        if (!target || !frame || !dialog || target.width === 0 || target.height === 0) return false
        const adjacent = dialog.top >= target.bottom || dialog.bottom <= target.top ||
          dialog.left >= target.right || dialog.right <= target.left
        return adjacent && Math.abs(frame.top + 7 - target.top) < 2 && Math.abs(frame.left + 7 - target.left) < 2 &&
          target.bottom > 0 && target.top < window.innerHeight && dialog.top >= 0 &&
          dialog.bottom <= window.innerHeight + 1 && dialog.left >= 0 && dialog.right <= window.innerWidth + 1
      }, steps[index])
      await noOverflow()
      if (index === steps.length - 1) await button('Tour abschließen').click()
      else await page.keyboard.press('ArrowRight')
    }
    await panel.waitFor({ state: 'hidden' })
    assert.equal(page.url(), url)
    assert.ok(await launch.evaluate(element => element === document.activeElement))
  }

  await page.setViewportSize({ width, height: width <= 375 ? 568 : 768 })
  await login('/process-map')
  await page.locator('.filter-toggle').waitFor()
  await page.waitForLoadState('networkidle')
  if (width >= 1280) {
    const map = await page.locator('.map-shell').boundingBox()
    assert.ok(map && map.y < 680, 'Die Karte muss auf einem Laptop direkt sichtbar sein.')
  }
  const filters = page.locator('.filter-toggle')
  await filters.click()
  await page.getByLabel('Status filtern').selectOption('active')
  await filters.click()
  assert.match(await filters.innerText(), /\(1\)/)
  const steps = ['process-actions', 'ai-create', 'demo-presets', 'portfolio-kpis', 'landscape-map', 'map-views']
  if (width > 700) steps.push('relations')
  await advance('Prozess-Tour', [...steps, 'view-modes'])
  assert.equal(await page.getByLabel('Status filtern').inputValue(), 'active')
  await button('Filter zurücksetzen').click()

  await page.goto('/process-map?process=customer-service&step=cs-classify')
  const field = page.locator('.detail-panel').getByLabel('Bezeichnung', { exact: true })
  const original = await field.inputValue()
  await field.fill('Nachfrage zuordnen')
  const undo = button('BPMN-Änderung rückgängig machen')
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('[aria-label="BPMN-Änderung rückgängig machen"]')?.disabled === false)
  await advance('Designer-Tour', ['process-picker', 'process-hero', 'designer-tools', 'workflow-builder', 'data-flow', 'responsibility'])
  assert.equal(await field.inputValue(), 'Nachfrage zuordnen')
  await undo.click()
  await page.waitForFunction(name => document.querySelector('.detail-head h2')?.textContent === name, original)
  assert.equal(await field.inputValue(), original)

  await button('Designer-Tour').click()
  await panel.waitFor()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.ok(await button('BPMN-Änderung wiederholen').isEnabled())
}, [1366, 320])
