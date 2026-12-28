// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, shallowRef, type EffectScope } from 'vue'
import { useLandscapeViewport } from '../app/composables/useLandscapeViewport'
import type { LandscapeNode } from '../app/types/landscape'

let scope: EffectScope
async function mount() {
  vi.useFakeTimers()
  const disconnect = vi.fn()
  let resize!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(run: () => void) { resize = run }
    observe() {}
    disconnect = disconnect
  })
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => window.setTimeout(run, 16))
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => window.clearTimeout(frame))
  vi.stubGlobal('matchMedia', () => ({ matches: true }))

  const shell = shallowRef<HTMLElement | null>(null)
  const element = document.body.appendChild(document.createElement('div'))
  const rect = { width: 900, height: 600 }
  Object.defineProperties(element, {
    clientWidth: { get: () => rect.width },
    clientHeight: { get: () => rect.height }
  })
  element.scrollIntoView = vi.fn()
  const nodes: LandscapeNode[] = [{
    id: 'group', type: 'department', position: { x: 0, y: 0 },
    data: { name: 'Technik', count: 1, color: '#000', initials: 'T' }
  }, {
    id: 'system', type: 'externalSystem', position: { x: 1300, y: 300 },
    data: { label: 'System', tool: 'Suche', external: false, inbound: false, status: 'covered' }
  }]
  const store = {
    fitView: vi.fn(),
    setViewport: vi.fn(),
    setCenter: vi.fn(),
    getViewport: () => ({ zoom: 1.1, x: -30, y: -70 }),
    getInternalNode: (id: string) => id === 'system' ? {
      measured: { width: 154, height: 58 }, internals: { positionAbsolute: nodes[1]!.position }
    } : undefined
  }
  scope = effectScope()
  const view = scope.run(() => useLandscapeViewport(shell, shallowRef({ width: 1500, height: 1300, nodes }), ref(false)))!
  shell.value = element
  await nextTick()
  view.handleFlowInit(store as unknown as Parameters<typeof view.handleFlowInit>[0])
  function resizeTo(width: number, height: number) {
    Object.assign(rect, { width, height })
    resize()
    vi.advanceTimersByTime(20)
  }
  return { view, shell, element, store, resizeTo, disconnect }
}

afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('Kartenausschnitt', () => {
  it('passt nur nach einer echten Größenänderung ein und fasst mehrere Änderungen zusammen', async () => {
    const { view, resizeTo, store } = await mount()
    resizeTo(900, 600)
    vi.advanceTimersByTime(500)
    expect(store.fitView).not.toHaveBeenCalled()
    resizeTo(710, 530)
    resizeTo(640, 520)
    resizeTo(320, 500)
    vi.advanceTimersByTime(500)
    expect(store.fitView).toHaveBeenCalledOnce()
    expect(view.fitOptions.value.nodes?.map(n => n.id)).toEqual(['group'])
    expect(store.fitView).toHaveBeenCalledWith({ ...view.fitOptions.value, duration: 0 })
    resizeTo(920, 610)
    expect(view.fitOptions.value.nodes).toBeUndefined()
    view.cancelRefit()
    vi.advanceTimersByTime(500)
    expect(store.fitView).toHaveBeenCalledOnce()
  })

  it('behält nach manuellem Verschieben die Bildmitte und den Zoom bei', async () => {
    const { view, resizeTo, store } = await mount()
    view.fitted.value = false
    resizeTo(0, 0)
    resizeTo(320, 800)
    vi.advanceTimersByTime(500)
    expect(store.setViewport).toHaveBeenCalledExactlyOnceWith({ x: -320, y: 30, zoom: 1.1 })
    expect(store.fitView).not.toHaveBeenCalled()
  })

  it('hält die fokussierte Systemkarte bei einem Formatwechsel im Blick', async () => {
    const { view, element, resizeTo, store } = await mount()
    const active = element.appendChild(document.createElement('button'))
    active.className = 'vue-flow__node'
    active.dataset.id = 'system'
    active.focus()
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 880, 320, 500))
    resizeTo(320, 500)
    expect(store.setCenter).toHaveBeenCalledWith(1377, 329, { zoom: 1.1 })
    expect(view.fitted.value).toBe(false)
    expect(element.scrollIntoView).toHaveBeenCalledOnce()
    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(20)
    expect(store.setCenter).toHaveBeenCalledTimes(2)
    expect(store.fitView).not.toHaveBeenCalled()
  })

  it('verwirft verspätete Änderungen nach dem Umschalten zur Liste', async () => {
    const { view, shell, store, disconnect } = await mount()
    view.handleViewportChange({ zoom: .3 })
    vi.advanceTimersByTime(20)
    expect(view.viewportZoom.value).toBe(.3)
    view.refitMap()
    view.handleViewportChange({ zoom: .4 })
    window.dispatchEvent(new Event('resize'))
    shell.value = null
    await nextTick()
    vi.advanceTimersByTime(500)
    expect(disconnect).toHaveBeenCalledOnce()
    expect(view.viewportZoom.value).toBe(1)
    expect(store.fitView).not.toHaveBeenCalled()
    expect(store.setViewport).not.toHaveBeenCalled()
  })

  it('holt den Fokus nicht in eine inzwischen geschlossene Karte zurück', async () => {
    const { view, shell, store } = await mount()
    let finish!: () => void
    store.setCenter.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    const operation = view.zoomToDepartment({ first: 'p1', x: 10, y: 30, width: 230, height: 300 })
    shell.value = null
    await nextTick()
    finish()
    await operation
    expect(store.setCenter).toHaveBeenCalledWith(125, 180, { zoom: 1.05 })
    expect(view.viewportZoom.value).toBe(1)
  })
})
