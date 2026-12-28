declare global { interface Window { finishFullscreen: (approved: boolean) => void } }

import assert from 'node:assert/strict'
import { runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, login, width, button, noOverflow }) => {
  await page.setViewportSize({ width, height: width <= 375 ? 568 : 768 })
  await login('/process-map')

  async function checkWorkspace(selector: string) {
    await button('Vollbild beenden').waitFor()
    await page.waitForFunction(selector => {
      const area = document.querySelector(selector)?.getBoundingClientRect()
      const close = document.querySelector('[aria-label="Vollbild beenden"]')
      if (!area || !close || area.width < 220 || area.height < 120 || area.bottom > innerHeight + 1) return false
      const rect = close.getBoundingClientRect()
      return close.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    }, selector)
    assert.equal(await page.locator('.sidebar').evaluate(el => el.hasAttribute('inert')), true)
  }

  async function checkExit() {
    await page.waitForFunction(() => !document.fullscreenElement && !document.body.style.overflow &&
      !document.querySelector('[aria-label="Vollbild beenden"]') && !document.querySelector('.page-head')?.hasAttribute('inert'))
    await noOverflow()
  }

  if (width <= 700) {
    await page.locator('.process-jump').click()
    await page.waitForFunction(() => document.activeElement?.id === 'prozesse')
    await button('Karte').click()
  }
  await page.locator('.vue-flow__node-landscapeProcess').first().waitFor()
  await button('Landkarte im Vollbild öffnen').click()
  await checkWorkspace('.map-shell')
  await button('Verbindung').click()
  const modal = page.getByRole('dialog', { name: 'Verknüpfung anlegen' })
  await modal.waitFor()
  await button('Abbrechen').click()
  await modal.waitFor({ state: 'hidden' })
  await button('Vollbild beenden').click()
  await checkExit()

  await page.goto('/process-map?process=customer-service&step=cs-classify')
  await page.locator('.data-flow-editor').waitFor()
  const open = button('Designer im Vollbild öffnen')
  await open.click()
  await checkWorkspace('.bpmn-designer')
  await button('Vollbild beenden').click()
  await checkExit()

  // Einbettungen und manche Mobilbrowser bieten kein natives Vollbild.
  await page.evaluate(() => {
    Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined, configurable: true })
  })
  await open.click()
  await checkWorkspace('.bpmn-designer')
  await page.keyboard.press('Escape')
  await checkExit()
  await open.click()
  await checkWorkspace('.bpmn-designer')
  await page.locator('.step-flow-list button').first().click()
  await checkExit()
  await page.waitForFunction(() => document.activeElement?.classList.contains('flow-maintenance'))
  await button('Prozesslandschaft').click()
  if (width <= 700) await button('Karte').click()
  await page.locator('.vue-flow__node-landscapeProcess').first().waitFor()
  await button('Landkarte im Vollbild öffnen').click()
  await checkWorkspace('.map-shell')
  await button('Verbindung').click()
  await modal.waitFor()
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  await checkWorkspace('.map-shell')
  await page.keyboard.press('Escape')
  await checkExit()
  await button('Landkarte im Vollbild öffnen').click()
  await checkWorkspace('.map-shell')
  await page.locator('.vue-flow__node-landscapeProcess').first().press('Enter')
  await open.waitFor()
  await checkExit()

  // Vollbild kann sich erst nach einer Berechtigungsabfrage öffnen.
  // Eine spätere Antwort darf eine inzwischen getroffene Wahl nicht überholen.
  await page.goto('/process-map?process=customer-service&step=cs-classify')
  const linkedFlow = page.locator('.step-flow-list button').first()
  await linkedFlow.waitFor()
  await page.evaluate(() => {
    let current: Element | null = null
    Object.defineProperty(document, 'fullscreenElement', { get: () => current, configurable: true })
    Object.defineProperty(Element.prototype, 'requestFullscreen', {
      configurable: true,
      value(this: Element) {
        return new Promise<void>((resolve, reject) => {
          window.finishFullscreen = approved => {
            if (!approved) return reject(new Error('Abgelehnt'))
            current = this
            document.dispatchEvent(new Event('fullscreenchange'))
            resolve()
          }
        })
      }
    })
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      async value() {
        current = null
        document.dispatchEvent(new Event('fullscreenchange'))
      }
    })
  })
  await open.click()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.finishFullscreen(false))
  await checkExit()
  await open.click()
  await open.click()
  await page.evaluate(() => window.finishFullscreen(true))
  await checkExit()
  await open.click()
  await linkedFlow.click()
  await page.waitForFunction(() => document.activeElement?.classList.contains('flow-maintenance'))
  await page.evaluate(() => window.finishFullscreen(true))
  await checkExit()
  assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('flow-maintenance')))
}, [1440, 320])
