import { computed, onBeforeUnmount, onMounted, watch, type Ref } from 'vue'

type Workspace = 'landscape' | 'designer'

// Ein Wechsel in das native Vollbild kann auch den mobilen Menümodus
// umschalten. Vue hält den Hintergrund in beiden Breiten gesperrt.
export function useExpandedWorkspace() {
  return useState<Workspace | null>('expanded-workspace', () => null)
}

// Auch in eingebetteten Ansichten ohne Fullscreen-API bleibt die Arbeitsfläche
// groß. Bei einem Ansichtswechsel darf keine Scroll- oder Tastatursperre bleiben.
export function useWorkspaceFullscreen(workspace: Workspace, target: Ref<HTMLElement | undefined>) {
  const expanded = useExpandedWorkspace()
  const active = computed(() => expanded.value === workspace)
  let previousOverflow = ''
  let pending: { element: HTMLElement; cancelled: boolean } | undefined

  function setActive(value: boolean) {
    if (value === active.value) return
    expanded.value = value ? workspace : null
    if (!value) {
      document.body.style.overflow = previousOverflow
      return
    }
    previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (!target.value?.contains(document.activeElement)) target.value?.focus({ preventScroll: true })
  }

  function sync() {
    // Der Browser kann das Ereignis noch vor der Auflösung des Promises
    // liefern. Ein bereits abgebrochener Wechsel darf den Fokus nicht stehlen.
    if (pending?.cancelled && document.fullscreenElement === pending.element) return
    setActive(!!target.value && document.fullscreenElement === target.value)
  }

  async function leaveNative(element?: HTMLElement) {
    if (!element || document.fullscreenElement !== element) return true
    try {
      await document.exitFullscreen()
    } catch {
      // Der Browser kann das Vollbild z. B. beim Tabwechsel selbst beenden.
      return document.fullscreenElement !== element
    }
    return true
  }

  function reset() {
    if (pending) pending.cancelled = true
    setActive(false)
  }

  async function exit() {
    if (pending) pending.cancelled = true
    if (await leaveNative(target.value)) setActive(false)
  }

  async function toggle() {
    const element = target.value
    if (!element) return
    if (active.value || pending) return exit()
    const request = pending = { element, cancelled: false }
    try {
      await element.requestFullscreen()
      if (request.cancelled || target.value !== element || !element.isConnected) {
        await leaveNative(element)
        return
      }
      sync()
    } catch {
      if (!request.cancelled && target.value === element && element.isConnected) setActive(true)
    } finally {
      pending = undefined
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if ((pending || active.value) && event.key === 'Escape' && !document.fullscreenElement && !event.defaultPrevented &&
      !document.querySelector('dialog[open]')) reset()
  }

  watch(target, reset)
  onMounted(() => {
    document.addEventListener('fullscreenchange', sync)
    window.addEventListener('keydown', onKeydown)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('fullscreenchange', sync)
    window.removeEventListener('keydown', onKeydown)
    reset()
  })

  return { active, toggle, exit }
}
