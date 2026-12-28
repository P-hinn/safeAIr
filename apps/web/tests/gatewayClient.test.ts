// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref, watch, type Ref } from 'vue'
import { z } from 'zod'
import { useGateway, usePlatformHealth, useServiceData, useVisiblePolling } from '../app/composables/useGateway'
import { provideMapReviews, useMapReviews } from '../app/composables/useMapReviews'
import { usePolicyReview } from '../app/composables/usePolicySummary'
import { createDefaultDataFlows } from '../app/composables/useProcessMap'
import { policySummarySchema } from '../app/utils/policy'

const states = new Map<string, Ref<unknown>>()
const request = vi.fn()
const create = vi.fn((_options: Record<string, unknown>) => request)
let cleanup: (() => void) | undefined
beforeEach(() => {
  vi.stubGlobal('useState', (key: string, initial: () => unknown) => {
    if (!states.has(key)) states.set(key, ref(initial()))
    return states.get(key)
  })
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBase: 'http://localhost:8080///' } }))
  vi.stubGlobal('$fetch', { create })
  vi.stubGlobal('onMounted', (fn: () => void) => fn())
  vi.stubGlobal('onBeforeUnmount', (fn: () => void) => { cleanup = fn })
})

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  states.clear()
  request.mockReset()
  create.mockClear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Gateway im Browser', () => {
  it('sendet die Sitzung nur über den konfigurierten Client und markiert ausschließlich 401 als abgelaufen', () => {
    useGateway()
    const options = create.mock.calls[0]![0]
    expect(options).toMatchObject({ baseURL: 'http://localhost:8080', credentials: 'include', retry: 0, timeout: 15_000 })
    const onRequest = options.onRequest as (ctx: { options: object }) => void
    const onResponseError = options.onResponseError as (ctx: { options: object; response: { status: number } }) => void
    const ctx = { options: {} }
    onRequest(ctx)
    for (const status of [403, 409, 422, 429, 503]) onResponseError({ ...ctx, response: { status } })
    expect(states.get('session-expired')!.value).toBe(false)
    onResponseError({ ...ctx, response: { status: 401 } })
    expect(states.get('session-expired')!.value).toBe(true)
  })

  it('verbindet Seitenwechsel und Zeitlimit zum Abbruch einer laufenden Anfrage', () => {
    useGateway()
    const onRequest = create.mock.calls[0]![0].onRequest as (ctx: { options: { signal?: AbortSignal; timeout: number } }) => void
    for (const cancel of ['user', 'timeout']) {
      const timeout = new AbortController()
      const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
      const user = new AbortController()
      const options = { signal: user.signal, timeout: 913 }
      onRequest({ options })
      expect(timer).toHaveBeenCalledWith(913)
      expect(options.signal.aborted).toBe(false)
      if (cancel === 'user') user.abort('navigation')
      else timeout.abort('deadline')
      expect(options.signal.aborted).toBe(true)
      expect(options.signal.reason).toBe(cancel === 'user' ? 'navigation' : 'deadline')
      timer.mockRestore()
    }
    const options = { timeout: 5 }
    onRequest({ options })
    expect(options).not.toHaveProperty('signal')
  })

  it('lädt den Katalog erst clientseitig, gibt das Abbruchsignal weiter und prüft das Datenformat', async () => {
    const fetchData = vi.fn().mockReturnValue({ status: ref('idle'), error: ref(), refresh: vi.fn() })
    vi.stubGlobal('useAsyncData', fetchData)
    useServiceData('/api/inventory', z.object({ entries: z.array(z.string()) }))
    const [key, handler, options] = fetchData.mock.calls[0]!
    expect(key).toBe('/api/inventory')
    expect(options).toMatchObject({ lazy: true, server: false, deep: false })
    const signal = new AbortController().signal
    request.mockResolvedValueOnce({ entries: ['local'], extra: true }).mockResolvedValueOnce({ entries: [0] })
    await expect(handler(null, { signal })).resolves.toEqual({ entries: ['local'] })
    expect(request).toHaveBeenCalledWith(key, { signal })
    await expect(handler(null, { signal })).rejects.toBeInstanceOf(z.ZodError)
  })

  it('ignoriert verspätete 401 nach einer bestätigten Anmeldung, aber erkennt den nächsten Ablauf', async () => {
    const health = usePlatformHealth()
    const hooks = create.mock.calls[0]![0]
    const onRequest = hooks.onRequest as (ctx: { options: object }) => void
    const onError = hooks.onResponseError as (ctx: { options: object; response: { status: number } }) => void
    const first = { options: {}, response: { status: 401 } }
    const delayed = { options: {}, response: { status: 401 } }
    onRequest(first)
    onRequest(delayed)
    onError(first)
    expect(health.expired.value).toBe(true)
    request.mockResolvedValueOnce({ status: 'ok', services: { pii: { status: 'ok' } } })
    await health.refresh()
    onError(delayed)
    expect(health.expired.value).toBe(false)
    const next = { options: {}, response: { status: 401 } }
    onRequest(next)
    onError(next)
    expect(health.expired.value).toBe(true)
  })

  it.each(['early', 'late', 'unavailable', 'current', 'unmounted'])('lädt nur wegen der alten Sitzung fehlende Kataloge einmal nach (%s)', async mode => {
    const status = ref('pending')
    const refresh = vi.fn()
    const error = ref({ statusCode: mode === 'unavailable' ? 503 : 401 })
    const fetchData = vi.fn().mockReturnValue({ status, error, refresh })
    vi.stubGlobal('useAsyncData', fetchData)
    const scope = effectScope()
    scope.run(() => useServiceData('/api/inventory', z.string()))
    const [, load] = fetchData.mock.calls[0]!
    const health = usePlatformHealth()
    health.expired.value = true
    if (mode === 'early' || mode === 'unavailable') status.value = 'error'
    if (mode === 'unmounted') scope.stop()
    request.mockRejectedValueOnce(new Error('offline'))
    await health.refresh()
    expect(refresh).not.toHaveBeenCalled()
    request.mockResolvedValueOnce({ status: 'ok', services: { pii: { status: 'ok' } } })
    await health.refresh()
    if (mode === 'current') {
      request.mockResolvedValueOnce('current')
      await load({}, { signal: new AbortController().signal })
    }
    status.value = 'error'
    await nextTick()
    status.value = 'pending'
    await nextTick()
    status.value = 'error'
    await nextTick()
    expect(refresh).toHaveBeenCalledTimes(mode === 'early' || mode === 'late' ? 1 : 0)
    scope.stop()
  })

  it('unterscheidet beim Abgleich fehlende Verknüpfungen, Laden, Fehler und gültige Antworten', () => {
    const active = { id: 'a', name: 'Freigabe', revision: 1, builtin: false }
    const legacy = { ...active, id: 'b' }
    const status = ref('idle')
    const data = ref(policySummarySchema.parse({ policies: [active], invalid_policies: [legacy] }))
    const service = vi.fn(() => ({ status, data, refresh: vi.fn() }))
    vi.stubGlobal('useServiceData', service)
    const flow = { ...createDefaultDataFlows()[0]!, linkedPolicyIds: [] as string[] }
    const flows = ref([flow])
    const check = usePolicyReview(flows)
    expect(service).toHaveBeenCalledWith('/api/orchestrator/v1/policies?view=summary', policySummarySchema)
    expect(check.review.value).toBe('unlinked')
    expect(check.complete.value).toBe(true)
    expect(check.pending.value).toBe(false)
    flows.value[0]!.linkedPolicyIds.push('a', 'b')
    expect(check.pending.value).toBe(true)
    status.value = 'success'
    expect(check.review.value).toBe('checked')
    expect(check.policies.value?.valid.get('a')).toBe('Freigabe · a')
    expect(check.policies.value?.invalid.get('b')).toBe('Freigabe · b')
    // Nuxt kann während des Ladens noch die vorherigen Daten enthalten.
    status.value = 'pending'
    expect(check.policies.value).toBeUndefined()
    expect(check.complete.value).toBe(false)
    expect(check.pending.value).toBe(true)
    status.value = 'error'
    expect(check.review.value).toBe('unavailable')
    expect(check.policies.value).toBeUndefined()
    expect(check.pending.value).toBe(false)
    data.value = policySummarySchema.parse({ policies: [legacy] })
    status.value = 'success'
    expect(check.policies.value?.valid.get('b')).toBe('Freigabe')
    expect(check.policies.value?.valid.has('a')).toBe(false)
    expect(check.policies.value?.invalid.size).toBe(0)
    expect(check.complete.value).toBe(true)
  })

  it('verwendet im Designer pro Datensatz nur eine Bewertung und erkennt ersetzte Datensätze mit derselben ID', () => {
    const scope = effectScope()
    const flows = ref(createDefaultDataFlows().slice(0, 2))
    const status = ref('pending')
    const data = ref(policySummarySchema.parse({ policies: [{ id: 'standard', name: 'Standard', revision: 1, builtin: true }] }))
    const refresh = vi.fn()
    vi.stubGlobal('useServiceData', () => ({ status, data, refresh }))
    vi.stubGlobal('watch', watch)
    const provide = vi.fn()
    vi.stubGlobal('provide', provide)
    vi.stubGlobal('inject', (key: symbol) => provide.mock.calls.find(args => args[0] === key)?.[1])
    vi.useFakeTimers()
    const view = scope.run(() => provideMapReviews(ref([]), flows, computed(() => new Map(
      flows.value.map(flow => [flow.id, flow.label])
    ))))!
    try {
      const first = flows.value[0]!
      const second = flows.value[1]!
      expect(useMapReviews()).toBe(view)
      expect(view.reviewHint(first)).toBe('Policy-Abgleich offen')
      expect(view.reviewFor(first).unavailable).toBe(false)
      status.value = 'success'
      const original = view.reviewFor(first)
      expect(view.reviewHint(first)).toBe('Policy nicht verfügbar')
      expect(view.portfolioGaps.value.some(gap => gap.type === 'policy_unavailable' && gap.dataFlowId === first.id)).toBe(true)
      second.owner = 'Neue Zuständigkeit'
      expect(view.reviewFor(first)).toBe(original)
      first.controlNote = 'Eigene Notiz'
      expect(view.reviewFor(first)).toBe(original)
      first.linkedPolicyIds = []
      expect(view.reviewHint(first)).toBe('')
      first.owner = ''
      expect(view.reviewHint(first)).toBe('Prüfbedarf')
      flows.value[0] = { ...first, owner: 'Aktuelles Team' }
      expect(view.reviewFor(flows.value[0]!).reasons).toEqual([])
      expect(view.reviewFor(first).reasons).toEqual(['Owner fehlt'])

      vi.advanceTimersByTime(29_999)
      view.refreshIfStale()
      expect(refresh).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      view.refreshIfStale()
      expect(refresh).toHaveBeenCalledOnce()
      status.value = 'pending'
      vi.advanceTimersByTime(31_000)
      view.refreshIfStale()
      expect(refresh).toHaveBeenCalledOnce()
    } finally {
      scope.stop()
    }
  })

  it('teilt parallele Statusabfragen und wechselt von Warnung über Fehler zurück zu erreichbar', async () => {
    const header = usePlatformHealth()
    const dashboard = usePlatformHealth()
    const services = { pii: { status: 'down' } }
    request.mockResolvedValueOnce({ status: 'degraded', services })
      .mockResolvedValueOnce({ status: 'ok', services })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ status: 'ok', services: { pii: { status: 'ok' } } })
    expect(header.state.value).toBe('pending')
    await Promise.all([header.refresh(), dashboard.refresh()])
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('/health', { timeout: 6000 })
    expect(dashboard.state.value).toBe('warn')
    await dashboard.refresh()
    expect(header.data.value).toBeNull()
    expect(header.state.value).toBe('error')
    await header.refresh()
    expect(dashboard.label.value).toContain('nicht erreichbar')
    await dashboard.refresh()
    expect(header.state.value).toBe('ok')
  })

  it('bestätigt eine erneuerte Sitzung erst durch eine neue und gültige Statusantwort', async () => {
    const header = usePlatformHealth()
    const expired = states.get('session-expired')!
    const ok = { status: 'ok', services: { pii: { status: 'ok' } } }
    request.mockResolvedValueOnce(ok)
    const pending = header.refresh()
    expired.value = true
    await pending
    expect(expired.value).toBe(true)
    expect(header.label.value).toBe('Sitzung abgelaufen')
    request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({})
      .mockResolvedValueOnce({ status: 'degraded', services: { pii: { status: 'down' } } })
    await header.refresh()
    await header.refresh()
    expect(expired.value).toBe(true)
    await header.refresh()
    expect(expired.value).toBe(false)
    expect(header.state.value).toBe('warn')
    expect(request.mock.calls.map(args => args[0])).toEqual(Array(4).fill('/health'))
  })

  it.each([true, false])('aktualisiert nur sichtbare Tabs und entfernt den Timer beim Verlassen (anfangs verborgen = %s)', hidden => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
    const refresh = vi.fn()
    useVisiblePolling(refresh)
    vi.advanceTimersByTime(60_000)
    expect(refresh).toHaveBeenCalledTimes(hidden ? 0 : 2)
    refresh.mockClear()
    visibility.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(60_000)
    expect(refresh).not.toHaveBeenCalled()
    visibility.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(refresh).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(30_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    cleanup?.()
    cleanup = undefined
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(30_000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })
})
