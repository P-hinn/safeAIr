import type { MonitoringSnapshot } from '../app/utils/monitoring'
import assert from 'node:assert/strict'
import { runBrowsers } from './browser.ts'

declare global { interface Window { copiedId?: string } }

function reading(id: string, status: 'up' | 'down' = 'up'): MonitoringSnapshot {
  const checkedAt = new Date().toISOString()
  const healthy = status === 'up'
  const sample = { checkedAt, status, latencyMs: 42 }
  return {
    status, checkedAt, durationMs: 43,
    checks: [{
      ...sample, id: id + '-health', service: id, name: 'Lokale Messung', path: '/beispiel/privat',
      kind: 'health', critical: true, statusCode: healthy ? 200 : 503,
      ...(!healthy && { error: 'Interner Fehlertext' })
    }],
    services: [{
      id, status, latencyMs: 42, name: 'Dienst ' + id, endpointsUp: Number(healthy), endpointsTotal: 1,
      capabilityIssues: 0, uptimePercent: healthy ? 100 : 0
    }],
    capabilities: [{
      id: 'provider-test', service: id, name: 'Interner Anbieter', category: 'AI Provider',
      sourceStatus: 'manual', status: 'manual', detail: 'Interne Beschreibung'
    }],
    history: { [id + '-health']: [sample] },
    summary: {
      servicesUp: Number(healthy), servicesTotal: 1, endpointsUp: Number(healthy), endpointsTotal: 1,
      capabilitiesAvailable: 0, capabilitiesTotal: 1, averageLatencyMs: 42, uptimePercent: healthy ? 100 : 0,
      activeIssues: Number(!healthy)
    }
  }
}

function inventory(size: number) {
  const snapshot = reading('chat')
  const provider = snapshot.capabilities[0]!
  Object.assign(provider, { sourceStatus: 'ready', status: 'available' })
  for (let i = 1; i <= size; i++) {
    snapshot.capabilities.push({
      ...provider, id: 'model-' + i, category: 'AI Model', parentId: provider.id,
      name: i === 11 ? 'M'.repeat(200) : 'Testmodell-' + i
    })
  }
  snapshot.summary.capabilitiesTotal = snapshot.summary.capabilitiesAvailable = 1 + size
  return snapshot
}

await runBrowsers(async ({ page, login, button, download, noOverflow }) => {
  let snapshot = reading('eins')
  let broken = true
  const calls: string[] = []
  await page.route(/\/api\/monitoring(?:\/refresh)?$/, route => {
    calls.push(route.request().method())
    const json = broken ? { ...snapshot, summary: { ...snapshot.summary, endpointsUp: 0 } } : snapshot
    return route.fulfill({ json, headers: {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-credentials': 'true'
    } })
  })
  await login('/monitoring')
  const alert = page.getByRole('alert')
  const banner = page.locator('.status-hero')
  const rows = page.locator('.endpoint-table tbody tr')
  await alert.getByText('Monitoring nicht verfügbar').waitFor()
  assert.equal(await banner.count(), 0)
  broken = false
  await button('Erneut versuchen').click()
  await banner.getByText('Alle kritischen Systeme erreichbar').waitFor()
  await page.locator('.service-row').first().click()
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'endpunkte')
  assert.equal(await button('Dienst eins').getAttribute('aria-pressed'), 'true')
  broken = true
  await button('Jetzt prüfen').click()
  await alert.getByText(/Aktualisierung fehlgeschlagen/).waitFor()
  assert.match(await banner.innerText(), /Letzte gültige Messung/)
  assert.equal(await page.locator('.status-hero--up').count(), 0)
  assert.equal(await rows.count(), 1)
  const stale = JSON.parse(await download('Messwerte herunterladen (1)'))
  assert.equal(stale.refreshFailed, true)
  assert.equal(stale.checkedAt, snapshot.checkedAt)
  await noOverflow()

  snapshot = reading('zwei', 'down')
  broken = false
  await button('Jetzt prüfen').click()
  await banner.getByText('Kritische Services nicht erreichbar').waitFor()
  assert.equal(await alert.count(), 0)
  assert.equal(await button('Alle').getAttribute('aria-pressed'), 'true')
  assert.equal(await rows.count(), 1)
  assert.match(await rows.first().innerText(), /Dienst zwei/)
  await page.locator('.issues-card').getByText(/Interner Fehlertext/).waitFor()
  const data = await download('Messwerte herunterladen (1)')
  assert.doesNotMatch(data, /privat|Intern|beispiel|Anbieter|Beschreibung|Fehlertext|provider-test/)
  const report = JSON.parse(data)
  assert.equal(report.refreshFailed, false)
  assert.equal(report.checks[0].statusCode, 503)
  assert.deepEqual(report.checks[0].history, snapshot.history['zwei-health'])
  assert.deepEqual(calls, ['GET', 'GET', 'POST', 'POST'])
  await noOverflow()

  snapshot = inventory(1509)
  const refresh = async () => {
    await button('Jetzt prüfen').click()
    await button('Jetzt prüfen').waitFor()
  }
  await refresh()
  const provider = page.locator('.provider-card')
  const models = provider.locator('.model-list button')
  assert.equal(await models.count(), 5)
  await button('Modelle durchsuchen (1509)').click()
  const search = provider.getByRole('searchbox')
  assert.ok(await search.evaluate(element => element === document.activeElement))
  assert.equal(await models.count(), 10)
  await provider.getByRole('button', { name: 'Weiter' }).click()
  await provider.getByText('Seite 2 von 151').waitFor()
  assert.equal(await models.first().innerText(), 'M'.repeat(200))
  await noOverflow()
  await search.fill('MODELL-1509')
  assert.equal(await models.count(), 1)
  await refresh()
  assert.equal(await search.inputValue(), 'MODELL-1509')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { window.copiedId = text } }
    })
  })
  await button('Testmodell-1509').click()
  assert.equal(await page.evaluate(() => window.copiedId), 'Testmodell-1509')
  await search.fill('fehlt')
  await provider.getByText('Keine Modelle gefunden.').waitFor()
  await search.fill('')
  await provider.getByText('Seite 1 von 151').waitFor()
  const file = await download('Messwerte herunterladen (1)')
  assert.doesNotMatch(file, /Testmodell|Intern|provider-test/)
  snapshot.capabilities.at(-1)!.parentId = 'unbekannt'
  await refresh()
  await alert.getByText(/Aktualisierung fehlgeschlagen/).waitFor()
  assert.equal(await models.count(), 10)
  snapshot = inventory(2)
  await refresh()
  assert.equal(await search.count(), 0)
  assert.equal(await models.count(), 2)
  await noOverflow()
})
