import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import { usePlaygroundSelection } from '../app/composables/usePlaygroundSelection'

type Query = Record<string, string | undefined>
let dispose: () => void

function open(query: Query) {
  function resolve({ path, query }: { path: string; query: Query }) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) if (value) params.set(key, value)
    return { fullPath: path + (params.size ? '?' + params : '') }
  }
  const route = reactive({ path: '/playground', query, fullPath: resolve({ path: '/playground', query }).fullPath })
  const navigate = (query: Query, hash = '', path = '/playground') => {
    Object.assign(route, { path, query, fullPath: resolve({ path, query }).fullPath + hash })
  }
  const replace = vi.fn(({ query, path }: { query: Query; path: string }) => navigate(query, '', path))
  const scope = effectScope()
  dispose = () => scope.stop()
  for (const [key, fn] of Object.entries({ watch, ref, shallowRef })) vi.stubGlobal(key, fn)
  vi.stubGlobal('useRoute', () => route)
  vi.stubGlobal('useRouter', () => ({ replace, resolve }))
  return { ...scope.run(usePlaygroundSelection)!, navigate, replace, route }
}

afterEach(() => {
  dispose()
  vi.unstubAllGlobals()
})

describe('Playground-Links', () => {
  it('übernimmt nur gültige Anbieter, ignoriert den Modellparameter und vergleicht nie mit sich selbst', () => {
    const { policyId, mode, target, compareId, replace } = open({
      policy: 'nur-pii', compare: 'nur-pii', provider: 'unbekannt', model: 'Fremder Vorschlag'
    })
    expect([policyId.value, compareId.value, mode.value, target.value]).toEqual(['nur-pii', '', 'test', undefined])
    expect(replace).not.toHaveBeenCalled()
  })

  it('bewahrt die lokale Modellwahl bei Sprungmarken und Änderungen außerhalb der Auswahl', async () => {
    const query = { provider: 'ollama', policy: 'strikt' }
    const { mode, target, replace, navigate } = open(query)
    expect(mode.value).toBe('chat')
    const selected = { provider: 'ollama', model: 'Auswahl' } as const
    target.value = selected
    await nextTick()
    for (const hash of ['#main-content', '']) {
      navigate({ ...query }, hash)
      await nextTick()
      expect(target.value).toBe(selected)
    }
    navigate({ ...query, ref: 'auswahl' })
    await nextTick()
    expect(target.value).toBe(selected)
    expect(replace).not.toHaveBeenCalled()
  })

  it('hält das Modell beim Anpassen des Vergleichs und überspielt keinen neuen Anbieter', async () => {
    const { mode, target, navigate, compareId } = open({ provider: 'ollama' })
    target.value = { provider: 'ollama', model: 'Manuell' }
    navigate({ provider: 'ollama', compare: 'strikt' })
    await nextTick()
    expect(target.value?.model).toBe('Manuell')
    expect(compareId.value).toBe('strikt')
    navigate({ provider: 'openai' })
    await nextTick()
    expect(target.value).toEqual({ provider: 'openai' })
    navigate({ mode: 'chat' })
    await nextTick()
    expect(mode.value).toBe('chat')
    expect(target.value).toBeUndefined()
  })

  it('behält ein explizites Ziel beim Wechsel in den Test und übernimmt nur den Anbieter in den Chat-Link', async () => {
    const { mode, policyId, compareId, target, route } = open({ mode: 'chat' })
    expect(policyId.value).toBe('standard')
    target.value = { provider: 'anthropic', model: 'Nur lokal' }
    await nextTick()
    expect(route.fullPath).toBe('/playground?provider=anthropic')
    mode.value = 'test'
    policyId.value = 'ID mit Leerzeichen'
    compareId.value = 'strikt'
    await nextTick()
    expect(route.fullPath).toBe('/playground?policy=ID+mit+Leerzeichen&compare=strikt')
    mode.value = 'chat'
    await nextTick()
    expect(route.fullPath).toBe('/playground?policy=ID+mit+Leerzeichen&compare=strikt&provider=anthropic')
    expect(target.value?.model).toBe('Nur lokal')
  })

  it('überschreibt bei einem Seitenwechsel keine Parameter des Ziels', async () => {
    const { navigate, route, replace } = open({ policy: 'strikt', provider: 'ollama' })
    navigate({ process: 'auftrag', flow: 'eingang' }, '', '/process-map')
    await nextTick()
    expect(route.fullPath).toBe('/process-map?process=auftrag&flow=eingang')
    expect(replace).not.toHaveBeenCalled()
  })
})
