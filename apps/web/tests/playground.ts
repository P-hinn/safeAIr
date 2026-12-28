import type { Policy } from '../app/utils/policy'
import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'
import { jsonReply, byId, runBrowsers } from './browser.ts'

type Submission = {
  provider: string
  model: string
  policy_revision: number
  history: { role: string; content: string }[]
}

const step = (step: string, status: string, data = {}) => ({ step, status, duration_ms: 3, detail: 'Testergebnis', data })

// Antworten für den Chat entstehen ausschließlich im Test. Ein nicht abgefangener
// Chat-Aufruf wird vom gemeinsamen Browserkontext abgelehnt.
await runBrowsers(async ({ page, login, button, download, noOverflow, expectHttpError }) => {
  const sent: Submission[] = []
  function latest() {
    const message = sent.at(-1)
    assert.ok(message)
    return message
  }
  const answer = jsonReply(page)
  const { promise: pause, resolve: finish } = Promise.withResolvers<void>()
  let policies: Policy[] = []
  let unavailable = false
  await page.route('**/v1/policies', async route => {
    if (unavailable) return answer(route, {}, 503)
    if (!policies.length) {
      const inventory: { policies: Policy[] } = await (await route.fetch()).json()
      policies = inventory.policies.filter(policy => policy.builtin)
    }
    return answer(route, { policies })
  })
  let delayProvider: Promise<void> | undefined
  let providerUnavailable = false
  const models = ['llama3.2', ...Array.from({ length: 1_508 }, (_, index) => 'beispiel-' + (index + 1))]
  await page.route('**/v1/providers', async route => {
    if (delayProvider) await delayProvider
    if (providerUnavailable) return answer(route, {}, 503)
    return answer(route, {
      providers: [
        { name: 'ollama', title: 'Testanbieter', models, status: 'ready', detail: 'Simuliert' },
        { name: 'openai', title: 'Anderer Anbieter', models: ['extern'], status: 'ready', detail: 'Simuliert' }
      ]
    })
  })
  let invalidMask = false
  await page.route('**/v1/chat', async route => {
    const body = route.request().postDataJSON()
    sent.push(body)
    const { config, revision } = byId(policies, body.policy_id)
    if (body.policy_revision !== revision) {
      return answer(route, { detail: { error: { code: 'policy_conflict', message: 'Diese Policy wurde inzwischen geändert.' } } }, 409)
    }
    if (body.message === 'Abbrechen') await pause
    const check = (key: 'guardrails_prompt' | 'moderation_prompt' | 'guardrails_output' | 'moderation_output' | 'pii_output') =>
      step(key, config[key].enabled ? 'ok' : 'skipped')
    if (body.history.some((entry: Submission['history'][number]) => entry.content === 'Antwort für diesen Beitrag')) {
      return answer(route, {
        blocked: true, blocked_step: 'moderation_history', blocked_reason: 'rule',
        processed_prompt: '', reply: 'Gesperrt', trace: [step('moderation_history', 'blocked')]
      })
    }
    const email = 'test@example.org'
    const start = body.message.indexOf(email)
    const trace = body.history.length ? [step('history', 'ok')] : []
    const failedPii = body.message === 'Prüffehler test@example.org'
    if (failedPii) trace.push(step('pii_prompt', 'error'))
    else if (start >= 0) {
      const blocked = config.pii_prompt.mode === 'block'
      trace.push(step('pii_prompt', blocked ? 'blocked' : 'modified', {
        findings: [{ start, end: start + email.length, entity_type: 'EMAIL_ADDRESS', score: 1 }]
      }))
      if (blocked) return answer(route, {
        blocked: true, blocked_step: 'pii_prompt', blocked_reason: 'rule', processed_prompt: '', reply: 'Gesperrt', trace
      })
    } else trace.push(step('pii_prompt', 'ok'))
    const failed = body.message === 'Modellfehler'
    trace.push(check('guardrails_prompt'), check('moderation_prompt'), step('llm', failed ? 'error' : 'ok'))
    if (!failed) trace.push(check('guardrails_output'), check('moderation_output'), check('pii_output'))
    return answer(route, {
      blocked: failed, blocked_step: failed ? 'llm' : null, blocked_reason: failed ? 'model_error' : null,
      processed_prompt: invalidMask || failedPii ? body.message : body.message.replace(email, '<EMAIL_ADDRESS>'),
      reply: failed ? 'Keine Modellantwort' : body.message === 'Nur einmal' ? 'Antwort für diesen Beitrag' : 'Antwort ' + sent.length, trace
    })
  })
  await login('/playground?policy=nur-pii&provider=ollama')
  const history = page.getByRole('checkbox', { name: 'Chatverlauf mitsenden' })
  const input = page.getByRole('textbox', { name: 'Nachricht', exact: true })
  const turns = page.getByRole('log').locator('article')
  const long = 'a'.repeat(100_000) + '🙂'
  await input.fill(long)
  await page.getByText(/Nachricht zu lang/).waitFor()
  assert.equal(await input.inputValue(), long)
  assert.ok(await button('Senden').isDisabled())
  await input.press('Control+Enter')
  assert.equal(sent.length, 0)
  // Die Schaltfläche darf unter dem Zeiger nicht aus dem Klickbereich springen.
  await input.fill('Test mit Maus')
  const submit = button('Senden')
  await page.mouse.move(0, 0)
  await submit.scrollIntoViewIfNeeded()
  const bounds = await submit.boundingBox()
  assert.ok(bounds)
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 1)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal((await submit.boundingBox())?.y, bounds.y)
  assert.ok(await submit.evaluate(element => element.matches(':hover')))

  async function send(text: string) {
    const count = await turns.count()
    await input.fill(text)
    await button('Senden').click()
    await turns.nth(count).waitFor()
    return latest()
  }
  assert.equal((await send('An test@example.org')).history.length, 0)
  assert.ok(await history.isChecked())
  await history.uncheck()
  assert.equal((await send('Einzelfrage')).history.length, 0)
  await history.check()
  const sanitized = [{ role: 'user', content: 'An <EMAIL_ADDRESS>' }, { role: 'assistant', content: 'Antwort 1' }]
  assert.deepEqual((await send('Modellfehler')).history, sanitized)
  assert.deepEqual((await send('Weiter')).history, sanitized)
  assert.equal((await turns.count()), 4)
  assert.match(await turns.nth(1).innerText(), /Ohne Verlauf/)
  assert.match(await turns.nth(2).innerText(), /Modellaufruf fehlgeschlagen/)
  await noOverflow()
  const { violations } = await new AxeBuilder({ page }).analyze()
  assert.deepEqual(violations.map(item => item.id), [])

  await input.fill('Abbrechen')
  await Promise.all([page.waitForRequest('**/v1/chat'), button('Senden').click()])
  assert.ok(await history.isDisabled())
  assert.equal(await input.isEditable(), false)
  assert.ok(await page.getByRole('combobox', { name: 'Policy', exact: true }).isDisabled())
  assert.ok(await button('Policy testen').isDisabled())
  await button('Abbrechen').click()
  finish()
  await button('Senden').waitFor()
  assert.equal(await turns.count(), 4)
  assert.equal(await input.inputValue(), 'Abbrechen')
  await button('Chat leeren').click()
  assert.equal(await turns.count(), 0)
  assert.equal(await input.inputValue(), '')

  // Eine komplette Zeile abgeschlossener Vergleiche bleibt exportierbar.
  await button('Policy testen').click()
  await page.getByRole('combobox', { name: 'Vergleichen mit', exact: true }).selectOption('passthrough')
  const rules = page.locator('details.rules')
  await rules.getByText(/Regeln vergleichen/).click()
  assert.match(await rules.locator('dl .different').first().innerText(), /presidio · Maskieren/)
  await noOverflow()
  await rules.locator('summary').click()
  let requests = 0
  const { promise: pending, resolve: release } = Promise.withResolvers<void>()
  await page.route('**/v1/policies/preview', async route => {
    const index = ++requests
    if (index <= 2) return route.fallback()
    await pending
    return route.abort()
  })
  await button('Alle 3 Beispiele testen').click()
  await page.getByText(/Beispiel 2 von 3/).waitFor()
  await button('Abbrechen').click()
  release()
  await page.getByText('1 von 3 Beispielen ausgewertet').waitFor()
  assert.ok(requests >= 2 && requests <= 4)
  const report = JSON.parse(await download('Prüfbericht herunterladen'))
  assert.equal(report.complete, false)
  assert.equal(report.cases.length, 1)
  assert.equal(report.cases[0].policies.length, 2)
  assert.equal(sent.length, 5)

  // Bei einem Konflikt in der zweiten Runde keine weiteren Beispiele
  // senden. Das bereits geprüfte Paar und der genaue Grund bleiben sichtbar.
  await page.unroute('**/v1/policies/preview')
  let seriesCalls = 0
  expectHttpError('/api/orchestrator/v1/policies/preview', 409)
  await page.route('**/v1/policies/preview', async route => {
    if (++seriesCalls !== 3) return route.fallback()
    return answer(route, { detail: { error: { code: 'policy_conflict', message: 'Geänderte Testversion zuerst laden.' } } }, 409)
  })
  await button('Alle 3 Beispiele testen').click()
  await page.getByText('Geänderte Testversion zuerst laden.').waitFor()
  await page.getByText(/Die Testreihe ist unvollständig/).waitFor()
  assert.equal(seriesCalls, 4)
  const interrupted = JSON.parse(await download('Prüfbericht herunterladen'))
  assert.equal(interrupted.complete, false)
  assert.equal(interrupted.cases.length, 2)
  assert.deepEqual(interrupted.cases[1].comparison, { outcome: 'unavailable' })
  await page.getByText('Vergleich offen', { exact: true }).waitFor()
  assert.doesNotMatch(JSON.stringify(interrupted), /Geänderte Testversion|example\.org/)
  await page.unroute('**/v1/policies/preview')

  // Die Änderung aus einem zweiten Tab darf weder den Entwurf löschen noch
  // eine Nachricht automatisch mit geänderten Regeln erneut versenden.
  const refresh = button('Policies aktualisieren')
  const prompt = page.getByRole('textbox', { name: 'Eingabe', exact: true })
  const reply = page.getByRole('textbox', { name: /Beispielantwort/ })
  await prompt.fill('Eigener Text')
  await reply.fill('Beispiel behalten')
  await button('Chat').click()
  await send('Vorher')
  await history.uncheck()
  await input.fill('Dieser Entwurf bleibt')
  const selected = byId(policies, 'nur-pii')
  assert.ok(selected.revision)
  selected.revision++
  selected.config.pii_prompt.mode = 'block'
  expectHttpError('/api/orchestrator/v1/chat', 409)
  await button('Senden').click()
  await page.getByText('Diese Policy wurde inzwischen geändert.').waitFor()
  unavailable = true
  expectHttpError('/api/orchestrator/v1/policies', 503)
  await refresh.click()
  await page.getByText(/Aktualisierung fehlgeschlagen/).waitFor()
  assert.equal(await input.inputValue(), 'Dieser Entwurf bleibt')
  assert.equal(await turns.count(), 1)
  assert.ok(await button('Senden').isDisabled())
  await input.press('Control+Enter')
  unavailable = false
  policies = policies.filter(p => p.id !== 'passthrough')
  await refresh.click()
  await page.getByText(/Ein neuer Chatverlauf beginnt/).waitFor()
  assert.equal(await turns.count(), 0)
  assert.equal(await input.inputValue(), 'Dieser Entwurf bleibt')
  assert.ok(!(await history.isChecked()))
  await rules.getByText(/Versionen vergleichen · 1 Unterschied/).click()
  const changed = rules.locator('dl .different')
  await changed.first().waitFor()
  assert.equal(await changed.count(), 1)
  assert.match(await changed.innerText(), /Blockieren[\s\S]*Maskieren/)
  await noOverflow()
  await rules.locator('summary').click()
  assert.equal(sent.length, 7)
  await button('Senden').click()
  await turns.first().waitFor()
  assert.equal(latest().policy_revision, selected.revision)
  assert.deepEqual(latest().history, [])
  await refresh.click()
  await page.getByText(/auf dem aktuellen Stand/).waitFor()
  assert.equal(await turns.count(), 1)
  await send('An test@example.org')
  assert.match(await turns.last().innerText(), /Blockiert/)
  await button('Policy testen').click()
  assert.equal(await prompt.inputValue(), 'Eigener Text')
  assert.equal(await reply.inputValue(), 'Beispiel behalten')
  assert.equal(await page.getByRole('combobox', { name: 'Vergleichen mit', exact: true }).inputValue(), '')
  policies = policies.filter(p => p.id !== selected.id)
  await refresh.click()
  await page.getByText(/Diese Policy wurde nicht gefunden/).waitFor()
  assert.equal(await button('Test starten').count(), 0)
  await page.getByRole('combobox', { name: 'Policy', exact: true }).selectOption('standard')
  assert.equal(await prompt.inputValue(), 'Eigener Text')
  await noOverflow()

  await button('Chat').click()
  await history.check()
  // Eine zunächst erlaubte Antwort kann erst im Verlauf die nächste Frage
  // blockieren. Nur das betreffende Paar abwählen und den Entwurf erneut senden.
  await send('An test@example.org')
  const allowed = (await send('Nur einmal')).history
  assert.equal(allowed[0]?.content, 'An <EMAIL_ADDRESS>')
  const blockedQuestion = 'Meine nächste Frage'
  assert.equal((await send(blockedQuestion)).history.length, 4)
  assert.equal(await input.inputValue(), blockedQuestion)
  const hint = page.getByText('Die Prüfung des Verlaufs hat deine Frage gestoppt.', { exact: false })
  await hint.waitFor()
  const context = page.locator('details.context')
  const pick = (n: number) => page.getByRole('checkbox', { name: 'Beitrag ' + n + ' mitsenden', exact: true })
  const beforeSelection = sent.length
  await context.locator('summary').click()
  await pick(1).waitFor()
  assert.equal(await context.getByRole('checkbox').count(), 2)
  await button('Text anzeigen · Beitrag 1').click()
  assert.match(await context.innerText(), /An <EMAIL_ADDRESS>/)
  assert.doesNotMatch(await context.innerText(), /test@example/)
  await pick(2).focus()
  await page.keyboard.press('Space')
  assert.ok(!await pick(2).isChecked())
  await noOverflow()
  await history.uncheck()
  assert.equal(await context.count(), 0)
  await history.check()
  await context.locator('summary').click()
  assert.ok(!await pick(2).isChecked())
  assert.equal(sent.length, beforeSelection)
  await input.press('Control+Enter')
  await turns.nth(3).waitFor()
  await hint.waitFor({ state: 'hidden' })
  assert.deepEqual(latest().history, allowed)
  assert.equal(await input.inputValue(), '')
  const turnReport = JSON.parse(await download('Chatbericht herunterladen'))
  assert.deepEqual(turnReport.turns[2].historyTurns, [1, 2])
  assert.deepEqual(turnReport.turns[3].historyTurns, [1])
  await send('Prüffehler test@example.org')
  await turns.last().getByText(/Wegen eines PII-Prüffehlers/).waitFor()
  const afterError = await send('Weiter ohne Rohdaten')
  assert.equal(afterError.history.length, 4)
  assert.doesNotMatch(JSON.stringify(afterError.history), /test@example|Nur einmal/)
  await button('Chat leeren').click()

  // Die angezeigte Seite verändert weder den versendeten Kontext noch den Bericht.
  async function nextTurn(number: number) {
    await input.fill('Testnachricht ' + number)
    await input.press('Control+Enter')
    await page.getByRole('article', { name: 'Beitrag ' + number, exact: true }).waitFor()
    assert.equal(latest().history.length, 2 * Math.min(number - 1, 25))
  }
  for (let i = 1; i <= 51; i++) await nextTurn(i)
  assert.equal(await turns.count(), 25)
  await page.getByText('Beiträge 27–51 von 51').waitFor()
  await button('Ältere Beiträge').click()
  await page.getByText('Beiträge 2–26 von 51').waitFor()
  await button('Ältere Beiträge').click()
  assert.equal(await turns.count(), 1)
  await turns.first().getByText('Testnachricht 1', { exact: true }).waitFor()
  assert.ok(await button('Ältere Beiträge').isDisabled())
  const trace = turns.first().locator('details.trace')
  assert.equal(await trace.locator('li').count(), 0)
  await trace.locator('summary').click()
  await trace.locator('li').first().waitFor()
  assert.equal(await trace.locator('li').count(), 5)
  await trace.getByRole('button', { name: '2 übersprungene Schritte zeigen' }).click()
  assert.equal(await trace.locator('li').count(), 7)
  await trace.locator('summary').click()
  await trace.locator('li').first().waitFor({ state: 'detached' })
  await button('Zum neuesten Beitrag').click()
  await page.getByText('Beiträge 27–51 von 51').waitFor()
  await button('Ältere Beiträge').click()
  await nextTurn(52)
  await page.getByText('Beiträge 28–52 von 52').waitFor()
  assert.equal(latest().history[0]?.content, 'Testnachricht 27')
  assert.equal(latest().history.at(-2)?.content, 'Testnachricht 51')
  const chat = await download('Chatbericht herunterladen')
  assert.doesNotMatch(chat, /Testnachricht|Testergebnis|Antwort \d|llama3.2/)
  const entries = JSON.parse(chat).turns
  assert.equal(entries.length, 52)
  assert.equal(entries[0].historyPairs, 0)
  assert.equal(entries.at(-1).historyPairs, 25)
  await noOverflow()
  await button('Chat leeren').click()
  assert.equal(await turns.count(), 0)
  assert.equal(await button('Chatbericht herunterladen').count(), 0)

  // Ein im Katalog gewählter Anbieter darf nach manueller Änderung
  // nicht beim nächsten Policy-Wechsel erneut ausgewählt werden.
  const baseline = sent.length
  const strict = byId(policies, 'strikt')
  strict.config.llm = { provider: 'openai', model: 'extern' }
  await page.goto('/playground?provider=openai')
  const policy = page.getByRole('combobox', { name: 'Policy', exact: true })
  const provider = page.getByRole('combobox', { name: 'Anbieter', exact: true })
  const model = page.getByLabel('Modell', { exact: true })
  const suggestions = page.locator('#chat-models option')
  await provider.locator('option[value="ollama"]').waitFor({ state: 'attached' })
  assert.equal(await provider.inputValue(), 'openai')
  await provider.selectOption('ollama')
  await model.fill('')
  assert.equal(await suggestions.count(), 30)
  await model.fill('BEISPIEL-1508')
  assert.equal(await suggestions.count(), 1)
  assert.equal(await suggestions.first().getAttribute('value'), 'beispiel-1508')
  await model.fill('beispiel-1508')
  await input.fill('Dieser Text gehört zum lokalen Modell')
  await policy.selectOption('strikt')
  await page.waitForURL(url => url.searchParams.get('policy') === 'strikt' && url.searchParams.get('provider') === 'ollama')
  assert.doesNotMatch(page.url(), /beispiel|Text|lokalen/)
  await button('Policy-Vorgabe übernehmen').waitFor()
  assert.equal(await provider.inputValue(), 'ollama')
  assert.equal(await model.inputValue(), 'beispiel-1508')
  await noOverflow()

  const providerGate = Promise.withResolvers<void>()
  delayProvider = providerGate.promise
  const loadProviders = button('Anbieter neu laden')
  await Promise.all([page.waitForRequest('**/v1/providers'), loadProviders.click()])
  await page.getByText('Anbieter werden geprüft …').waitFor()
  assert.ok(await button('Senden').isDisabled())
  await input.press('Control+Enter')
  providerGate.resolve()
  await page.getByText('Anbieter werden geprüft …').waitFor({ state: 'hidden' })
  providerUnavailable = true
  expectHttpError('/api/orchestrator/v1/providers', 503)
  await loadProviders.click()
  await page.getByText(/Anbieterliste konnte nicht geladen/).waitFor()
  assert.ok(await button('Senden').isDisabled())
  await input.press('Control+Enter')
  providerUnavailable = false
  await loadProviders.click()
  await page.getByText(/Anbieterliste konnte nicht geladen/).waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), 'Dieser Text gehört zum lokalen Modell')
  assert.equal(sent.length, baseline)
  await button('Senden').click()
  await turns.first().waitFor()
  assert.deepEqual([latest().provider, latest().model, latest().history], ['ollama', 'beispiel-1508', []])
  // Der Link für die Tastatur darf weder die individuelle Modellwahl
  // noch den Verlauf zurücksetzen, auch nicht beim Sprung zurück.
  const beforeJump = page.url()
  await input.fill('Entwurf beim Sprung zum Inhalt')
  await page.getByRole('link', { name: 'Zum Inhalt', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(beforeJump + '#main-content')
  await page.waitForFunction(() => document.activeElement?.id === 'main-content')
  assert.equal(await model.inputValue(), 'beispiel-1508')
  assert.equal(await turns.count(), 1)
  await page.goBack()
  await page.waitForURL(beforeJump)
  assert.equal(await input.inputValue(), 'Entwurf beim Sprung zum Inhalt')
  assert.equal(await model.inputValue(), 'beispiel-1508')
  assert.equal(await turns.count(), 1)
  await input.fill('')
  await button('Policy-Vorgabe übernehmen').click()
  await page.waitForURL(url => url.searchParams.get('mode') === 'chat' && !url.searchParams.has('provider'))
  assert.equal(await provider.inputValue(), 'openai')
  assert.equal(await model.inputValue(), 'extern')
  assert.equal(await turns.count(), 0)
  await button('Policy testen').click()
  const compare = page.getByRole('combobox', { name: 'Vergleichen mit', exact: true })
  await compare.selectOption('standard')
  await page.waitForURL(url => url.searchParams.get('compare') === 'standard')
  await page.reload()
  await button('Policies vergleichen').waitFor()
  assert.equal(await policy.inputValue(), 'strikt')
  assert.equal(await compare.inputValue(), 'standard')
  await policy.selectOption('standard')
  assert.equal(await compare.inputValue(), '')
  await button('Chat').click()
  await input.fill('Offener Entwurf mit Standardvorgabe')
  await policy.selectOption('strikt')
  await button('Policy-Vorgabe übernehmen').waitFor()
  assert.equal(await provider.inputValue(), 'ollama')
  assert.equal(await model.inputValue(), 'llama3.2')
  assert.equal(await input.inputValue(), 'Offener Entwurf mit Standardvorgabe')
  assert.equal(sent.length, baseline + 1)
  await noOverflow()

  // Ein langer Beitrag soll das Ergebnis direkt zeigen. Im Tastaturbetrieb
  // bleibt der Fokus für die nächste Eingabe erhalten.
  await input.fill('Lange Nachricht mit mehreren Absätzen.\n'.repeat(50))
  await input.press('Control+Enter')
  const outcome = turns.last().locator('strong.tool-message')
  await outcome.waitFor()
  assert.ok(await input.evaluate(element => element === document.activeElement))
  await page.waitForFunction(() => {
    const log = document.querySelector('.chat-feed')
    const result = log?.querySelector('article:last-child strong.tool-message')?.getBoundingClientRect()
    if (!result || !log) return false
    const view = log.getBoundingClientRect()
    const top = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0
    return result.top >= Math.max(view.top, top) - 1 && result.bottom <= Math.min(innerHeight, view.bottom) + 1
  })
  await history.uncheck()
  assert.equal(await history.isChecked(), false)

  // Eine widersprüchliche Maskierung darf auch in der nächsten Anfrage
  // nicht als freigegebener Kontext auftauchen.
  await history.check()
  invalidMask = true
  const draft = 'An test@example.org'
  await input.fill(draft)
  await button('Senden').click()
  await page.getByText(/Der Dienst lieferte eine ungültige Antwort/).waitFor()
  assert.equal(await input.inputValue(), draft)
  assert.equal(await turns.count(), 1)
  invalidMask = false
  const retry = await send('Weiter ohne fehlerhafte Antwort')
  assert.equal(retry.history.length, 2)
  assert.doesNotMatch(JSON.stringify(retry.history), /test@example/)
  assert.equal(await turns.count(), 2)
})
