// Kein echtes Mikrofon, keine Weiterleitung an einen Modellanbieter.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import draft from './fixtures/process-draft.json' with { type: 'json' }
import { jsonReply, readMap, runBrowsers } from './browser.ts'

declare global {
  interface Window {
    captures: { finish: () => void }[]
    stopped: number[]
    recordedFiles: Promise<string>[]
  }
}

// 300 ms Stille (Opus/WebM). Die erste Vorschau muss tatsächlich abspielbar sein.
const silence = await readFile(new URL('./fixtures/silence.webm', import.meta.url))

await runBrowsers(async ({ page, button, login, noOverflow, download }) => {
  const calls: unknown[] = []
  const uploads: string[] = []
  const reply = jsonReply(page)
  await page.route('**/v1/audio/transcriptions', route => {
    uploads.push(route.request().headers()['content-type'] ?? '')
    return reply(route, { text: 'Der Service prüft die Anfrage und versendet die Antwort.' })
  })
  await page.route('**/v1/processes/generate', route => {
    calls.push(route.request().postDataJSON())
    return reply(route, calls.length === 1 ? { ...draft, flows: [] } : draft)
  })
  await page.addInitScript(bytes => {
    const captures: Window['captures'] = []
    const stopped: number[] = []
    // WebKit lässt Dateiinhalte in Playwrights abgefangenem POST-Body aus.
    const recordedFiles: Promise<string>[] = []
    Object.assign(window, { captures, stopped, recordedFiles })
    const append = FormData.prototype.append
    FormData.prototype.append = function (...args: [string, string | Blob, string?]) {
      if (args[0] === 'audio' && args[1] instanceof Blob) recordedFiles.push(args[1].text())
      return Reflect.apply(append, this, args)
    }
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: async () => {
        const index = captures.length
        return { getTracks: () => [{ stop: () => stopped.push(index) }] }
      } }
    })
    class TestRecorder {
      readonly mimeType = 'audio/webm'
      readonly index = captures.length
      state = 'inactive'
      ondataavailable!: (event: { data: Blob }) => void
      onstop!: () => void
      finish!: () => void
      static isTypeSupported() { return true }
      constructor() { captures.push(this) }
      start() {
        this.state = 'recording'
        const { ondataavailable, onstop } = this
        this.finish = () => {
          this.state = 'inactive'
          const data = this.index === 1 ? new Uint8Array(bytes) : 'Testaufnahme-' + this.index
          ondataavailable({ data: new Blob([data], { type: this.mimeType }) })
          onstop()
        }
      }
      stop() { this.state = 'inactive' }
    }
    Object.defineProperty(window, 'MediaRecorder', { value: TestRecorder, configurable: true })
  }, [...silence])
  await login('/process-map')
  const dialog = page.getByRole('dialog', { name: 'KI-Prozessassistent' })
  const description = dialog.getByLabel('Prozessbeschreibung', { exact: true })
  const context = dialog.getByLabel('Unternehmenskontext (optional)', { exact: true })
  const generate = button('BPMN-Entwurf generieren')
  const accept = button('Entwurf übernehmen')
  const start = button('Sprachnotiz aufnehmen')
  const send = button('Zur Transkription senden')
  await button('Mit KI erstellen').click()
  await start.click()
  await button('Verwerfen').click()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await button('Mit KI erstellen').click()
  await start.click()
  await button('Aufnahme stoppen').waitFor()
  await page.evaluate(() => window.captures[0]!.finish())
  assert.deepEqual(await page.evaluate(() => window.stopped), [0])
  assert.equal(await button('Aufnahme stoppen').isEnabled(), true)
  await page.evaluate(() => window.captures[1]!.finish())
  await send.waitFor()
  await noOverflow()
  const player = dialog.locator('audio')
  assert.equal(await player.getAttribute('preload'), 'none')
  // Unabhängig vom Audioausgabegerät prüfen, ob der Browser die Aufnahme
  // von der angezeigten lokalen URL tatsächlich öffnen und dekodieren kann.
  const duration = await player.evaluate(async element => {
    const data = await (await fetch((element as HTMLAudioElement).src)).arrayBuffer()
    const decoder = new OfflineAudioContext(1, 48_000, 48_000)
    return (await decoder.decodeAudioData(data)).duration
  })
  assert.ok(Math.abs(duration - 0.3) < 0.02)
  assert.deepEqual(uploads, [])
  await button('Verwerfen').click()
  await description.fill('Vorgang erfassen.')
  assert.equal(await generate.isDisabled(), true)
  await start.click()
  await button('Aufnahme stoppen').click()
  await page.evaluate(() => window.captures[2]!.finish())
  await send.waitFor()
  assert.deepEqual(uploads, [])
  await send.click()
  await start.waitFor()
  assert.equal(uploads.length, 1)
  assert.match(uploads[0]!, /^multipart\/form-data;/)
  assert.deepEqual(await page.evaluate(() => Promise.all(window.recordedFiles)), ['Testaufnahme-2'])
  assert.deepEqual(await page.evaluate(() => window.stopped), [0, 1, 2])
  assert.match(await description.inputValue(), /^Vorgang erfassen\.\n\nDer Service/)
  await context.fill('X'.repeat(8001))
  assert.equal(await generate.isDisabled(), true)
  assert.equal((await context.inputValue()).length, 8001)
  await context.fill('Service')
  await generate.click()
  await dialog.getByRole('alert').filter({ hasText: /ungültige Antwort/ }).waitFor()
  assert.equal(await accept.count(), 0)
  await generate.click()
  await dialog.locator('.djs-element[data-element-id="Check"]').first().waitFor({ state: 'attached' })
  await dialog.getByText(draft.warnings[0]!).waitFor()
  await noOverflow()
  assert.deepEqual(calls[1], { description: await description.inputValue(), company_context: 'Service' })
  await description.fill('Eine geänderte Beschreibung braucht einen neuen Entwurf.')
  await accept.waitFor({ state: 'detached' })
  await generate.click()
  await accept.click()
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('heading', { name: draft.name }).first().waitFor()
  const backup = readMap(await download('Sicherung herunterladen'))
  const process = backup.processes.find(process => process.name === draft.name)
  assert.ok(process)
  assert.equal(process.steps[1]?.executionMode, 'ai_assisted')
  assert.equal(process.connections[0]?.condition, 'always')
  assert.equal(calls.length, 3)
  await page.reload()
  await page.getByRole('heading', { name: draft.name }).first().waitFor()
  await noOverflow()
})
