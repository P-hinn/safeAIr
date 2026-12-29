<script setup lang="ts">
type TourStep = {
  eyebrow: string
  title: string
  description: string
  target?: string
}

type StoredTourState = {
  version: number
  status: 'completed' | 'skipped'
  seenAt: string
}

const props = withDefaults(defineProps<{
  steps?: TourStep[]
  storageKey?: string
  version?: number
  autoStart?: boolean
  autoStartDelay?: number
}>(), {
  steps: undefined,
  storageKey: 'safair:onboarding-tour',
  version: 2,
  autoStart: true,
  autoStartDelay: 650
})

const emit = defineEmits<{
  navigationVisibility: [visible: boolean]
}>()

const desktop = useRuntimeConfig().public.desktop
const defaultSteps: TourStep[] = [
  {
    eyebrow: 'Willkommen bei safAIr',
    title: 'Willkommen im Arbeitsbereich',
    description: 'Diese kurze Tour zeigt dir, wie du Prozesse erfasst, offene Kontrollen findest und eine Policy testest. Du kannst sie jederzeit überspringen.'
  },
  {
    eyebrow: '01 · Übersicht',
    title: 'Wo besteht Handlungsbedarf?',
    description: 'Das Dashboard bündelt offene Punkte. Du kannst sie als CSV exportieren oder direkt zur betroffenen Aktivität oder zum Datenfluss springen.',
    target: '[data-onboarding="dashboard-link"]'
  },
  {
    eyebrow: '02 · Prozesse',
    title: 'Deine eigene Prozesskarte',
    description: 'Starte mit Beispielen, einer leeren Karte oder einem BPMN-Import. Änderungen werden lokal gespeichert. Lade eine Sicherung für andere Geräte herunter.',
    target: '[data-onboarding="process-map-link"]'
  },
  {
    eyebrow: '03 · Betrieb',
    title: 'Dienste im Blick behalten',
    description: 'Das Monitoring zeigt, welche Dienste erreichbar sind, welche Probleme auftreten und welche optionalen Komponenten noch fehlen.',
    target: '[data-onboarding="monitoring-link"]'
  },
  {
    eyebrow: '04 · Datenflüsse',
    title: 'Was ist von einer Änderung betroffen?',
    description: 'Filtere das Register nach Policy, Werkzeug oder Monitoring-Status. Du kannst die Treffer als CSV mitnehmen oder den betroffenen Datenfluss direkt in der Karte öffnen.',
    target: '[data-onboarding="register-link"]'
  },
  {
    eyebrow: '05 · Governance',
    title: 'Regeln festlegen',
    description: 'Kopiere eine vorhandene Policy und lege für Eingaben und Antworten fest, wann Inhalte maskiert, gemeldet oder blockiert werden.',
    target: '[data-onboarding="governance-group"]'
  },
  {
    eyebrow: '06 · Playground',
    title: desktop ? 'Lokal testen und chatten' : 'Testen ohne Chat-Modell',
    description: desktop ? 'Vergleiche Policies oder öffne „Chat“. Mit der Policy „Lokal“ antwortet das eingebaute Modell ohne Internetverbindung.'
      : 'Vergleiche zwei Policies mit einer eigenen Eingabe oder der Beispielreihe. Du siehst, welche Schritte den Text ändern oder die Anfrage stoppen.',
    target: '[data-onboarding="playground-link"]'
  },
  {
    eyebrow: '07 · Entwicklung',
    title: 'API-Dokumentation',
    description: 'In der interaktiven Dokumentation findest du die Schnittstellen für deine eigenen Integrationen.',
    target: '[data-onboarding="api-docs-link"]'
  },
  {
    eyebrow: 'Geschafft',
    title: 'Jederzeit wiederholen',
    description: 'Über „Einführung starten“ kannst du diese Tour erneut öffnen. In der Prozesslandkarte findest du eine eigene Anleitung zum Designer.',
    target: '[data-onboarding="onboarding-restart"]'
  }
]

const tourSteps = shallowRef<TourStep[]>(defaultSteps)

const active = ref(false)
const currentIndex = ref(0)
const panel = ref<HTMLElement>()
const highlightStyle = ref<Record<string, string>>({})
const panelStyle = ref<Record<string, string>>({
  width: 'min(390px, calc(100vw - 32px))',
  left: '50%',
  top: '50%',
  transform: 'translate(-50%, -50%)'
})
const hasTarget = ref(false)
let panelObserver: ResizeObserver | undefined
let startTimer: ReturnType<typeof setTimeout> | undefined
let previousFocus: HTMLElement | null = null
let transition = 0
let positionFrame = 0
let initialScroll = 0

const currentStep = computed(() => tourSteps.value[currentIndex.value] ?? tourSteps.value[0]!)
const isLastStep = computed(() => currentIndex.value === tourSteps.value.length - 1)
const progressLabel = computed(() => `${currentIndex.value + 1} von ${tourSteps.value.length}`)

function readStoredState() {
  try {
    const raw = localStorage.getItem(props.storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredTourState>
    return parsed.version === props.version && (parsed.status === 'completed' || parsed.status === 'skipped')
      ? parsed
      : null
  } catch {
    return null
  }
}

function storeState(status: StoredTourState['status']) {
  try {
    localStorage.setItem(props.storageKey, JSON.stringify({
      version: props.version,
      status,
      seenAt: new Date().toISOString()
    } satisfies StoredTourState))
  } catch {
    // The tour still works when storage is unavailable (for example in private mode).
  }
}

function targetElement() {
  if (!currentStep.value.target) return null
  return document.querySelector<HTMLElement>(currentStep.value.target)
}

function updatePosition(scrollTarget = false) {
  if (!active.value || !panel.value) return
  const target = targetElement()
  const margin = 16
  const gap = 18
  const width = Math.min(390, window.innerWidth - margin * 2)
  const height = panel.value.offsetHeight
  const maxTop = Math.max(margin, window.innerHeight - height - margin)
  const maxLeft = window.innerWidth - width - margin
  let left = (window.innerWidth - width) / 2
  let top = (window.innerHeight - height) / 2

  hasTarget.value = Boolean(target)
  if (target) {
    if (scrollTarget) {
      // Bei schmalen Ansichten Platz für die Anleitung unter dem Ziel lassen.
      if (target.closest('.sidebar')) {
        target.scrollIntoView({ behavior: 'instant', block: window.innerWidth > 700 ? 'center' : 'start' })
      } else {
        const rect = target.getBoundingClientRect()
        const header = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0
        const preferred = Math.max(header + gap, (maxTop - gap - rect.height + header) / 2)
        window.scrollBy({ top: rect.top - preferred, behavior: 'instant' })
      }
    }
    const rect = target.getBoundingClientRect()
    const padding = 7
    highlightStyle.value = {
      width: `${rect.width + padding * 2}px`,
      height: `${rect.height + padding * 2}px`,
      left: `${rect.left - padding}px`,
      top: `${rect.top - padding}px`
    }
    if (rect.right + gap <= maxLeft || rect.left - gap >= width + margin) {
      left = rect.right + gap <= maxLeft ? rect.right + gap : rect.left - width - gap
      top = rect.top
    } else {
      if (window.innerWidth > 700) left = rect.left
      const below = window.innerHeight - rect.bottom
      top = below >= height + gap + margin || below >= rect.top
        ? rect.bottom + gap
        : rect.top - height - gap
    }
  }
  panelStyle.value = {
    width: `${width}px`,
    left: `${Math.min(maxLeft, Math.max(margin, left))}px`,
    top: `${Math.min(maxTop, Math.max(margin, top))}px`
  }
}

function stepUsesNavigation() {
  return Boolean(currentStep.value.target && targetElement()?.closest('.sidebar'))
}

async function showStep(index: number) {
  const id = ++transition
  currentIndex.value = Math.min(Math.max(index, 0), tourSteps.value.length - 1)
  await nextTick()
  if (id !== transition) return
  const navigationStep = stepUsesNavigation()
  emit('navigationVisibility', navigationStep)
  if (panel.value) {
    panel.value.scrollTop = 0
    panel.value.focus({ preventScroll: true })
  }
  if (navigationStep) await new Promise((resolve) => window.setTimeout(resolve, 220))
  if (id !== transition) return
  updatePosition(true)
}

function start() {
  clearTimeout(startTimer)
  if (active.value) return
  // Nur sichtbare Bereiche der aktuellen Ansicht erklären. Die Tour darf
  // keinen Prozess wechseln oder den Undo-Verlauf des Designers verwerfen.
  tourSteps.value = props.steps?.filter(step => !step.target || document.querySelector(step.target)?.getClientRects().length) ?? defaultSteps
  if (!tourSteps.value.length) return
  currentIndex.value = 0
  initialScroll = window.scrollY
  previousFocus = document.activeElement as HTMLElement | null
  active.value = true
  nextTick(() => {
    panelObserver?.disconnect()
    if (panel.value && typeof ResizeObserver !== 'undefined') {
      panelObserver = new ResizeObserver(handleViewportChange)
      panelObserver.observe(panel.value)
    }
    void showStep(0)
  })
}

function finish(status: StoredTourState['status']) {
  transition++
  storeState(status)
  active.value = false
  panelObserver?.disconnect()
  emit('navigationVisibility', false)
  nextTick(() => {
    window.scrollTo({ top: initialScroll, behavior: 'instant' })
    if (previousFocus?.isConnected && !previousFocus.closest('[inert]')) previousFocus.focus({ preventScroll: true })
    else document.getElementById('main-content')?.focus({ preventScroll: true })
  })
}

function next() {
  if (isLastStep.value) {
    finish('completed')
    return
  }
  void showStep(currentIndex.value + 1)
}

function previous() {
  if (currentIndex.value > 0) void showStep(currentIndex.value - 1)
}

function handleKeydown(event: KeyboardEvent) {
  if (!active.value) return
  event.stopPropagation()
  if (event.key === 'Tab' && panel.value) {
    // Safari kann Schaltflächen bei der systemweiten Tab-Navigation überspringen.
    event.preventDefault()
    const buttons = Array.from(panel.value.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const index = buttons.findIndex(button => button === document.activeElement)
    const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length
    buttons[next]?.focus()
    return
  }
  if (['Escape', 'ArrowRight', 'ArrowLeft'].includes(event.key)) event.preventDefault()
  if (event.key === 'Escape') finish('skipped')
  if (event.key === 'ArrowRight') next()
  if (event.key === 'ArrowLeft') previous()
}

function handleViewportChange() {
  if (!active.value || positionFrame) return
  positionFrame = requestAnimationFrame(() => {
    positionFrame = 0
    updatePosition()
  })
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown, true)
  window.addEventListener('resize', handleViewportChange)
  window.addEventListener('scroll', handleViewportChange, true)

  if (props.autoStart && !readStoredState()) startTimer = setTimeout(() => {
    if (props.autoStart && document.activeElement === document.body && !document.querySelector('dialog[open], .tour')) start()
  }, props.autoStartDelay)
})

onBeforeUnmount(() => {
  transition++
  cancelAnimationFrame(positionFrame)
  clearTimeout(startTimer)
  window.removeEventListener('keydown', handleKeydown, true)
  window.removeEventListener('resize', handleViewportChange)
  window.removeEventListener('scroll', handleViewportChange, true)
  panelObserver?.disconnect()
})

defineExpose({ start })
</script>

<template>
  <Teleport to="body">
    <Transition name="tour-fade">
      <div v-if="active" class="tour" aria-live="polite">
        <div class="tour-capture" :class="{ 'tour-capture--centered': !hasTarget }" @click.stop />
        <div v-if="hasTarget" class="tour-highlight" :style="highlightStyle" aria-hidden="true" />

        <section
          ref="panel"
          class="tour-panel"
          :style="panelStyle"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tour-title"
          aria-describedby="tour-description"
          tabindex="-1"
        >
          <div class="tour-meta">
            <span>{{ currentStep.eyebrow }}</span>
            <span>{{ progressLabel }}</span>
          </div>
          <h2 id="tour-title">{{ currentStep.title }}</h2>
          <p id="tour-description">{{ currentStep.description }}</p>

          <div class="tour-progress" aria-hidden="true">
            <i v-for="(_, index) in tourSteps" :key="index" :class="{ active: index <= currentIndex }" />
          </div>

          <div class="tour-actions">
            <button class="tour-skip" @click="finish('skipped')">Überspringen</button>
            <div>
              <button v-if="currentIndex > 0" class="tour-back" aria-label="Vorheriger Schritt" @click="previous">Zurück</button>
              <button class="tour-next" @click="next">
                {{ isLastStep ? 'Tour abschließen' : 'Weiter' }}
                <span aria-hidden="true">{{ isLastStep ? '✓' : '→' }}</span>
              </button>
            </div>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.tour { position: fixed; z-index: 2000; inset: 0; }
.tour-capture { position: fixed; z-index: 1; inset: 0; background: transparent; cursor: default; }
.tour-capture--centered { background: rgba(16, 16, 14, .72); backdrop-filter: blur(3px); }
.tour-highlight {
  position: fixed;
  z-index: 2;
  border: 2px solid var(--acid);
  border-radius: 4px;
  box-shadow: 0 0 0 9999px rgba(16, 16, 14, .72), 0 0 0 5px rgba(216, 255, 85, .22);
  pointer-events: none;
  transition: top 180ms ease, left 180ms ease, width 180ms ease, height 180ms ease;
}
.tour-panel {
  position: fixed;
  z-index: 3;
  max-height: calc(100vh - 32px);
  padding: 22px;
  overflow-y: auto;
  border: 1px solid var(--ink);
  border-top: 5px solid var(--blue);
  background: var(--surface-raised);
  color: var(--ink);
  box-shadow: 0 28px 90px rgba(0, 0, 0, .32);
  outline: none;
  overscroll-behavior: contain;
}
.tour-meta { display: flex; align-items: center; justify-content: space-between; gap: 18px; color: #354dcc; font-size: 10px; font-weight: 800; letter-spacing: .11em; text-transform: uppercase; }
.tour-meta span:last-child { color: var(--ink-soft); letter-spacing: .04em; }
.tour-panel h2 { margin: 20px 0 12px; color: var(--ink); overflow-wrap: anywhere; font-size: 28px; font-weight: 560; line-height: 1.05; letter-spacing: -.055em; }
.tour-panel > p { margin: 0; color: var(--ink-soft); font-size: 14px; line-height: 1.65; }
.tour-progress { margin: 18px 0; display: flex; gap: 5px; }
.tour-progress i { flex: 1; }
.tour-progress i { height: 3px; background: var(--surface-soft); transition: background 160ms ease; }
.tour-progress i.active { background: var(--blue); }
.tour-actions { margin: 0 -8px -8px; padding: 13px 8px 8px; position: sticky; z-index: 2; bottom: -1px; display: flex; align-items: center; justify-content: space-between; gap: 14px; border-top: 1px solid var(--border); background: var(--surface-raised); }
.tour-actions > div { display: flex; gap: 8px; }
.tour-panel button { min-height: 38px; padding: 0 13px; font-size: 10px; }
.tour-skip { padding-left: 0 !important; border-color: transparent !important; background: transparent !important; color: var(--ink-soft) !important; }
.tour-skip:hover { color: var(--ink) !important; }
.tour-back { border-color: var(--border-strong) !important; background: transparent !important; color: var(--ink) !important; }
.tour-next span { font-size: 15px; }
.tour-fade-enter-active, .tour-fade-leave-active { transition: opacity 180ms ease; }
.tour-fade-enter-from, .tour-fade-leave-to { opacity: 0; }

@media (max-width: 700px) {
  .tour-panel { padding: 16px; }
  .tour-panel h2 { margin-top: 14px; font-size: 25px; }
  .tour-panel > p { font-size: 13px; }
  .tour-actions { align-items: stretch; flex-direction: column-reverse; }
  .tour-actions > div { display: grid; grid-template-columns: auto 1fr; }
  .tour-actions > div .tour-next:only-child { grid-column: 1 / -1; }
  .tour-skip { align-self: center; }
}

@media (max-height: 660px) {
  .tour-highlight + .tour-panel { max-height: min(calc(100dvh - 32px), max(180px, 100dvh - 245px)); }
}

@media (prefers-reduced-motion: reduce) {
  .tour-highlight, .tour-fade-enter-active, .tour-fade-leave-active { transition: none; }
}
</style>
