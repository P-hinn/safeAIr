import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { AxeBuilder } from '@axe-core/playwright'
import { readyDesigner, runBrowsers } from './browser.ts'

await runBrowsers(async ({ page, login, button, download, noOverflow }) => {
  const panel = page.locator('.detail-panel')
  const event = page.locator('.bpmn-designer .djs-element[data-element-id="Reminder"]').first()
  async function checkExport() {
    const xml = await download('BPMN exportieren')
    const result = await page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml')
      const bounds = (id: string) => {
        const node = doc.querySelector('[bpmnElement="' + id + '"]')?.firstElementChild
        if (!node) throw new Error('BPMN-Position fehlt · ' + id)
        const number = (key: string) => Number(node.getAttribute(key))
        return { x: number('x'), y: number('y'), width: number('width'), height: number('height') }
      }
      const event = doc.getElementById('Reminder')
      if (!event) throw new Error('Erinnerung fehlt')
      const host = bounds('Work')
      const timer = bounds('Reminder')
      return {
        host: event.getAttribute('attachedToRef'), cancel: event.getAttribute('cancelActivity'),
        duration: event.getElementsByTagNameNS('*', 'timeDuration')[0]?.textContent,
        below: bounds('Escalate').y > host.y + host.height,
        onHost: timer.y + timer.height / 2 === host.y + host.height
          && timer.x >= host.x && timer.x + timer.width <= host.x + host.width
      }
    }, xml)
    assert.deepEqual(result, { host: 'Work', cancel: 'false', duration: 'PT30M', onHost: true, below: true })
  }

  await login('/process-map')
  const [dialog] = await Promise.all([page.waitForEvent('filechooser'), button('BPMN importieren').click()])
  await dialog.setFiles(fileURLToPath(new URL('./fixtures/reminder.bpmn', import.meta.url)))
  await page.waitForURL(url => url.searchParams.get('process') === 'Request')
  await readyDesigner(page)
  await event.waitFor()
  await checkExport()
  await button('BPMN aufräumen').click()
  await button('Layout rückgängig').waitFor()
  await checkExport()
  await page.locator('.step-strip-list button').filter({ hasText: 'Inhalt klären' }).click()
  const open = button('Zum Randereignis · Frist')
  await open.press('Enter')
  await page.waitForURL(url => url.searchParams.get('step') === 'Reminder')
  assert.match(await panel.innerText(), /Aktivität läuft nach dem Randereignis weiter/)
  assert.match(await panel.innerText(), /30 Minuten \(PT30M\)/)
  const { violations } = await new AxeBuilder({ page }).include('.detail-panel').analyze()
  assert.deepEqual(violations.map(item => item.id), [])
  await panel.getByLabel('Verantwortlich', { exact: true }).fill('Vertrieb')
  await checkExport()
  await page.reload()
  await readyDesigner(page)
  assert.equal(await panel.getByLabel('Verantwortlich', { exact: true }).inputValue(), 'Vertrieb')
  await button('Zur Aktivität · Inhalt klären').click()
  await page.waitForURL(url => url.searchParams.get('step') === 'Work')
  let confirmation = ''
  page.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.accept() })
  await page.getByTitle('Prozessschritt löschen').click()
  await event.waitFor({ state: 'detached' })
  assert.match(confirmation, /Randereignis/)
  assert.doesNotMatch(await download('BPMN exportieren'), /id="Reminder"|attachedToRef="Work"/)
  await button('BPMN-Änderung rückgängig machen').click()
  await event.waitFor()
  await checkExport()
  await button('Prozesslandschaft').click()
  await page.waitForURL(url => !url.searchParams.get('process'))
  await checkExport()
  await noOverflow()
})
