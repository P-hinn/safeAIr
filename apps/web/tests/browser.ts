import type { PreviewComparison } from '../app/utils/policyComparison'
import assert from 'node:assert/strict'
import type { ProcessSnapshot } from '../app/utils/processBackup'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit, type Browser, type Page, type Request, type Locator, type Route } from 'playwright'

interface BrowserTools {
  page: Page
  width: number
  button: (name: string) => Locator
  login: (path: string) => Promise<void>
  signIn: (tab: Page, path: string) => Promise<void>
  download: (name: string) => Promise<string>
  noOverflow: () => Promise<void>
  expectHttpError: (pathname: string, status: number) => void
}
type BrowserCheck = (tools: BrowserTools) => Promise<void>

const env = fileURLToPath(new URL('../../../.env', import.meta.url))
if ((!process.env.SITE_PASSWORD || !process.env.SMOKE_URL) && existsSync(env)) process.loadEnvFile(env)
const baseURL = process.env.SMOKE_URL || 'http://localhost:' + (process.env.WEB_PORT || '3000')
const loopback = (url: string | URL) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
assert.ok(loopback(baseURL), 'Nur lokale Testinstanzen verwenden.')
const password = process.env.SITE_PASSWORD
assert.ok(password, 'SITE_PASSWORD in .env oder in der Umgebung setzen.')

// Ein sofortiger Reload während des Schriftabrufs bricht in Firefox den
// Download der Werkzeugsymbole ab. Den tatsächlichen Ladestatus prüfen.
export async function readyDesigner(page: Page) {
  await page.locator('.bpmn-designer .djs-element').first().waitFor({ state: 'attached' })
  const loaded = await page.evaluate(async () => {
    const fonts = await document.fonts.load('24px bpmn')
    return fonts.some(font => font.status === 'loaded')
  })
  assert.ok(loaded, 'BPMN-Werkzeugsymbole fehlen')
}

export function mayLeave(page: Page) {
  return page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
}

export function readMap(raw: string | null): ProcessSnapshot & { format?: string } {
  assert.ok(raw, 'Keine Prozesskarte vorhanden')
  const map = JSON.parse(raw)
  assert.ok(Array.isArray(map.processes) && Array.isArray(map.dataFlows) && Array.isArray(map.bpmnDocuments))
  return map
}

export function readSeries(raw: string): {
  complete: boolean
  total: number
  selection?: { ids: string[]; complete: boolean }
  cases: { id: string; goal?: string; comparison?: PreviewComparison; policies: { assessment: string; draft: boolean }[] }[]
} {
  const report = JSON.parse(raw)
  assert.ok(Array.isArray(report.cases))
  return report
}

export function byId<T extends { id: string }>(records: T[], id?: string | null) {
  const record = records.find(item => item.id === id)
  assert.ok(record, 'Eintrag fehlt · ' + id)
  return record
}

export function jsonReply(page: Page) {
  return (route: Route, json: unknown, status = 200) => route.fulfill({
    json, status, headers: {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-credentials': 'true'
    }
  })
}

function allowed(request: Request) {
  const url = new URL(request.url())
  if (!loopback(url)) return false
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return true
  if (request.method() !== 'POST') return false
  if (['/auth/login', '/auth/logout'].includes(url.pathname)) return true
  // Auch bei eingerichteten Cloud-Zugängen nur mit den lokalen Beispielprüfungen arbeiten.
  if (!request.headers()['content-type']?.includes('application/json')) return false
  const body = request.postDataJSON()
  if (/^\/api\/pii\/v1\/(analyze|anonymize)$/.test(url.pathname)) return ['presidio', 'scrubadub'].includes(body.engine)
  if (/^\/api\/guardrails\/v1\/scan\/(prompt|output)$/.test(url.pathname)) return body.engine === 'heuristic'
  if (url.pathname !== '/api/orchestrator/v1/policies/preview') return false
  if (body.policy_id) return ['nur-pii', 'passthrough'].includes(body.policy_id)
  const config = body.config
  return !!config && ['prompt', 'output'].every(side =>
    !config['guardrails_' + side].enabled && !config['moderation_' + side].enabled &&
    config['pii_' + side].engine === 'presidio')
}

interface BrowserOptions {
  touch?: boolean
  timezoneId?: string
}

async function isolatedCheck(browser: Browser, width: number, check: BrowserCheck, { touch = false, timezoneId }: BrowserOptions) {
  const context = await browser.newContext({
    baseURL, locale: 'de-DE', viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block',
    timezoneId, hasTouch: touch, isMobile: touch && browser.browserType().name() !== 'firefox'
  })
  const errors: string[] = []
  const expectedFailures = new Map<string, { status: number; seen: number }>()
  function expectHttpError(pathname: string, status: number) {
    expectedFailures.set(pathname, { status, seen: 0 })
  }
  await context.route(/^https?:/, route => {
    const request = route.request()
    if (allowed(request)) return route.continue()
    const url = new URL(request.url())
    errors.push('Unerwarteter Aufruf ' + url.origin + url.pathname)
    return route.abort()
  })
  context.setDefaultTimeout(15_000)
  // Auch zusätzliche Tabs für Sitzungen oder Konfliktvergleiche überwachen.
  context.on('weberror', event => errors.push(event.error().message))
  context.on('console', message => {
    const url = message.location().url
    const failure = url?.startsWith('http') ? expectedFailures.get(new URL(url).pathname) : undefined
    if (failure && message.text().startsWith('Failed to load resource: the server responded with a status of ' + failure.status)) return
    if (message.type() === 'error' || /hydration.*mismatch/i.test(message.text())) errors.push(message.text())
  })
  context.on('response', res => {
    if (res.status() >= 400 && ['fetch', 'xhr'].includes(res.request().resourceType())) {
      const path = new URL(res.url()).pathname
      const failure = expectedFailures.get(path)
      if (failure && res.status() === failure.status) failure.seen++
      else errors.push(res.status() + ' ' + path)
    }
  })
  const page = await context.newPage()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  async function signIn(tab: Page, path: string) {
    await tab.locator('[name="password"]').fill(password!)
    await tab.locator('button[type="submit"]').click()
    await tab.waitForURL(new URL(path, baseURL).href)
  }
  async function login(path: string) {
    await page.goto(path)
    await signIn(page, path)
  }
  async function download(name: string) {
    const [file] = await Promise.all([page.waitForEvent('download'), button(name).click()])
    return readFile(await file.path(), 'utf8')
  }
  async function noOverflow() {
    const layout = await page.evaluate(() => {
      const clipped = [...document.querySelectorAll('.page-head, .data-flow-row')].filter(el =>
        el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      return { width: window.innerWidth, overflow: document.documentElement.scrollWidth - window.innerWidth,
        clipped: clipped.map(el => el.className) }
    })
    assert.ok(layout.overflow <= 0 && !layout.clipped.length,
      'Horizontaler Überlauf auf ' + page.url() + ' · ' + JSON.stringify(layout))
  }
  try {
    await check({ page, width, button, login, signIn, download, noOverflow, expectHttpError })
    for (const [path, { status, seen }] of expectedFailures) assert.equal(seen, 1, status + ' ' + path)
    assert.deepEqual(errors, [])
    console.log(browser.browserType().name(), width + ' px erfolgreich.')
  } finally {
    await context.close()
  }
}

export async function runBrowsers(check: BrowserCheck, defaults = [1440, 375], options: BrowserOptions = {}) {
  const browsers = { chromium, webkit, firefox }
  const names = (process.env.SMOKE_BROWSERS || 'chromium').split(',').map(name => name.trim())
  const widths = process.env.SMOKE_WIDTHS ? process.env.SMOKE_WIDTHS.split(',').map(Number) : defaults
  assert.ok(names.every((name): name is keyof typeof browsers => Object.hasOwn(browsers, name)), 'SMOKE_BROWSERS erlaubt chromium, firefox und webkit.')
  assert.ok(widths.every(width => Number.isInteger(width) && width >= 320 && width <= 4096), 'SMOKE_WIDTHS erlaubt 320 bis 4096 px.')
  for (const name of names) {
    const browser = await browsers[name].launch()
    try {
      for (const width of widths) await isolatedCheck(browser, width, check, options)
    } finally {
      await browser.close()
    }
  }
}
