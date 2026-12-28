// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, shallowRef } from 'vue'
import { useWorkspaceFullscreen } from '../app/composables/useWorkspaceFullscreen'

let dispose: () => void

function mountWorkspace() {
  const target = shallowRef<HTMLElement>()
  const expanded = ref<string | null>(null)
  vi.stubGlobal('useState', () => expanded)
  let current: HTMLElement | null = null
  const change = (element: HTMLElement | null) => {
    current = element
    document.dispatchEvent(new Event('fullscreenchange'))
  }
  const exit = vi.fn(async () => { change(null) })
  Object.defineProperties(document, {
    fullscreenElement: { configurable: true, get: () => current },
    exitFullscreen: { configurable: true, value: exit }
  })
  document.body.style.overflow = 'auto'
  const root = document.body.appendChild(document.createElement('main'))
  const element = root.appendChild(document.createElement('section'))
  element.tabIndex = -1
  const action = element.appendChild(document.createElement('button'))
  const request = vi.fn(async () => { change(element) })
  element.requestFullscreen = request
  target.value = element
  let controls!: ReturnType<typeof useWorkspaceFullscreen>
  const app = createApp({
    setup() {
      controls = useWorkspaceFullscreen('designer', target)
      return () => h('div')
    }
  })
  app.mount(root.appendChild(document.createElement('div')))
  dispose = () => {
    app.unmount()
    dispose = () => {}
  }
  function press(key = 'Escape', handled = false) {
    const event = new KeyboardEvent('keydown', { key, cancelable: true })
    if (handled) event.preventDefault()
    window.dispatchEvent(event)
  }
  return { ...controls, element, action, target, request, exitNative: exit, press, change, expanded }
}

afterEach(() => {
  dispose()
  Reflect.deleteProperty(document, 'fullscreenElement')
  Reflect.deleteProperty(document, 'exitFullscreen')
  document.body.replaceChildren()
  document.body.style.overflow = ''
  vi.unstubAllGlobals()
})

describe('Vollbild und Browserereignisse', () => {
  it('bewahrt den Fokus im Arbeitsbereich und reagiert auf einen Ausstieg über den Browser', async () => {
    const { action, toggle, active, expanded, press, change, exitNative } = mountWorkspace()
    action.focus()
    await toggle()
    expect(document.activeElement).toBe(action)
    expect(expanded.value).toBe('designer')
    expect(document.body.style.overflow).toBe('hidden')
    press()
    expect(active.value).toBe(true)
    change(null)
    expect(active.value).toBe(false)
    expect(document.body.style.overflow).toBe('auto')
    expect(exitNative).not.toHaveBeenCalled()
  })

  it('respektiert Dialoge und bereits behandelte Tasten im Vollbild ohne Browserunterstützung', async () => {
    const { element, request, toggle, active, press } = mountWorkspace()
    request.mockRejectedValue(new Error('Nicht verfügbar'))
    await toggle()
    expect(document.activeElement).toBe(element)
    const dialog = element.appendChild(document.createElement('dialog'))
    dialog.open = true
    press()
    expect(active.value).toBe(true)
    dialog.open = false
    press('Enter')
    press('Escape', true)
    expect(active.value).toBe(true)
    press()
    expect(active.value).toBe(false)
    expect(document.body.style.overflow).toBe('auto')
    await toggle()
    await toggle()
    expect(active.value).toBe(false)
  })

  it.each(['Escape', 'erneuter Klick', 'anderes Element', 'Verlassen'])(
    'räumt auch eine erst nach dem Abbruch eintreffende Bestätigung auf (%s)', async action => {
      const { request, element, target, press, active, toggle, change, exitNative } = mountWorkspace()
      const delayed = Promise.withResolvers<void>()
      request.mockReturnValueOnce(delayed.promise)
      const pending = toggle()
      if (action === 'Escape') press()
      if (action === 'erneuter Klick') await toggle()
      if (action === 'anderes Element') target.value = undefined
      if (action === 'Verlassen') dispose()
      await nextTick()
      change(element)
      expect(active.value).toBe(false)
      delayed.resolve()
      await pending
      expect(exitNative).toHaveBeenCalledOnce()
      expect(active.value).toBe(false)
      expect(document.body.style.overflow).toBe('auto')
      expect(document.activeElement).not.toBe(element)
    })

  it('ignoriert verspätete Ablehnungen und fehlende Ziele', async () => {
    const { request, target, press, active, toggle } = mountWorkspace()
    const delayed = Promise.withResolvers<void>()
    request.mockReturnValueOnce(delayed.promise)
    const pending = toggle()
    press()
    delayed.reject(new Error('Abbruch'))
    await pending
    target.value = undefined
    await toggle()
    expect(request).toHaveBeenCalledOnce()
    expect(active.value).toBe(false)
  })

  it('gibt die Scrollsperre erst nach dem Ende des nativen Vollbilds frei', async () => {
    const { exitNative, active, toggle, exit, change } = mountWorkspace()
    await toggle()
    exitNative.mockRejectedValueOnce(new Error('Noch offen'))
    await exit()
    expect(active.value).toBe(true)
    expect(document.body.style.overflow).toBe('hidden')
    exitNative.mockImplementationOnce(async () => {
      change(null)
      throw new Error('Bereits beendet')
    })
    await exit()
    expect(active.value).toBe(false)
    expect(document.body.style.overflow).toBe('auto')
  })

  it('entfernt die Ereignisbehandlung beim Verlassen', async () => {
    const { toggle, press, change, active, element } = mountWorkspace()
    await toggle()
    dispose()
    change(element)
    press()
    expect(active.value).toBe(false)
    expect(document.body.style.overflow).toBe('auto')
  })
})
