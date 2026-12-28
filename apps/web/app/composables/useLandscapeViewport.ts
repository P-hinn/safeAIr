import { computed, nextTick, ref, shallowRef, watch, type Ref } from 'vue'
import type { VueFlowInstance } from '@xyflow/vue'
import type { DepartmentTarget, LandscapeNode } from '~/types/landscape'

type Layout = { width: number; height: number; nodes: LandscapeNode[] }
type MapStore = VueFlowInstance<LandscapeNode>

export function useLandscapeViewport(
  shell: Readonly<Ref<HTMLElement | null>>,
  layout: Readonly<Ref<Layout>>,
  fullscreen: Readonly<Ref<boolean>>
) {
  let store: MapStore | undefined
  let zoomFrame = 0
  let refitTimer: ReturnType<typeof setTimeout> | undefined
  const fitted = ref(true)
  const viewportZoom = ref(1)
  const minZoom = .25
  const size = shallowRef({ width: 0, height: 0 })

  // Wenn selbst die kleinste Zoomstufe nicht ausreicht, hat der Einstieg
  // über die Prozesse Vorrang vor den einzeln erreichbaren Systemkarten.
  const fitOptions = computed(() => {
    const { width, height } = size.value
    const map = layout.value
    const padding = 8
    const fits = map.width * minZoom <= width - padding * 2 && map.height * minZoom <= height - padding * 2
    const nodes = width && height && !fits ? map.nodes.filter(node => node.type === 'department') : undefined
    return { nodes, padding, maxZoom: fullscreen.value ? 1.14 : 1 }
  })

  function handleFlowInit(instance: MapStore) {
    // Vue Flow passt die erste Ansicht bereits an. Ein zweites Einpassen
    // würde einen unmittelbar gewählten Zoom wieder zurücksetzen.
    store = instance
    fitted.value = true
  }

  function handleViewportChange({ zoom }: { zoom: number }) {
    // Die Knoten erst nach dem aktuellen ResizeObserver aktualisieren.
    cancelAnimationFrame(zoomFrame)
    zoomFrame = requestAnimationFrame(() => { viewportZoom.value = zoom })
  }

  function cancelRefit() {
    clearTimeout(refitTimer)
  }

  function refitMap(animate = true) {
    if (!store) return
    cancelRefit()
    refitTimer = setTimeout(() => {
      fitted.value = true
      void store?.fitView({
        ...fitOptions.value,
        duration: animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 260 : 0
      })
    }, animate ? 180 : 90)
  }

  function measure(element: HTMLElement) {
    const width = element.clientWidth, height = element.clientHeight
    const before = size.value
    if (!width || !height) return
    const changed = width !== before.width || height !== before.height
    if (changed) size.value = { width, height }
    if (!store || !before.width) return

    const active = document.activeElement?.closest<HTMLElement>('.vue-flow__node')
    const id = active && element.contains(active) ? active.dataset.id : undefined
    const node = id ? store.getInternalNode(id) : undefined
    if (node?.measured.width && node.measured.height) {
      // Bei einem Formatwechsel kann auch die ganze Karte unter die
      // Bildschirmkante rutschen, etwa durch eine mehrzeilige Werkzeugleiste.
      cancelRefit()
      fitted.value = false
      const { zoom } = store.getViewport()
      const { x, y } = node.internals.positionAbsolute
      void store.setCenter(x + node.measured.width / 2, y + node.measured.height / 2, { zoom })
      const centerY = element.getBoundingClientRect().top + height / 2
      const margin = node.measured.height * zoom / 2 + 4
      const inset = fullscreen.value ? 0 : parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
      if (centerY - margin < inset || centerY + margin > window.innerHeight)
        element.scrollIntoView({ block: 'center', behavior: 'instant' })
    } else if (changed && fitted.value) {
      refitMap(false)
    } else if (changed) {
      // Nach einem manuellen Zoom den gleichen Ausschnitt zentriert halten.
      const viewport = store.getViewport()
      void store.setViewport({
        x: viewport.x + (width - before.width) / 2,
        y: viewport.y + (height - before.height) / 2,
        zoom: viewport.zoom
      })
    }
  }

  watch(shell, (element, _, cleanup) => {
    if (!element) return
    measure(element)
    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => measure(element))
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    window.addEventListener('resize', schedule)
    cleanup(() => {
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      cancelAnimationFrame(frame)
      cancelAnimationFrame(zoomFrame)
      cancelRefit()
      store = undefined
      viewportZoom.value = 1
      fitted.value = true
    })
  }, { flush: 'post' })

  async function zoomToDepartment(target: DepartmentTarget) {
    const current = store
    const pane = shell.value
    if (!current || !pane) return
    cancelRefit()
    fitted.value = false
    // Bei großen Bereichen den Anfang zeigen, damit die erste Karte auch
    // auf schmalen Geräten und mit der Tastatur erreichbar bleibt.
    const width = pane.clientWidth, height = pane.clientHeight
    const zoom = Math.min(1.05, Math.max(.8, Math.min(width / (target.width + 40), height / (target.height + 40))))
    const x = target.x + Math.min(target.width / 2, width / (2 * zoom) - 12)
    const y = target.y + Math.min(target.height / 2, height / (2 * zoom) - 12)
    await current.setCenter(x, y, { zoom })
    if (current !== store) return
    viewportZoom.value = current.getViewport().zoom
    await nextTick()
    const first = pane.querySelector<HTMLElement>(`.vue-flow__node[data-id="${CSS.escape(target.first)}"]`)
    first?.focus({ preventScroll: true })
  }

  return {
    fitted, fitOptions, minZoom, viewportZoom, cancelRefit, refitMap,
    handleFlowInit, handleViewportChange, zoomToDepartment
  }
}
