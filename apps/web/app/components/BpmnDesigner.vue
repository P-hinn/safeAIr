<script setup lang="ts">
import type CommandStack from 'diagram-js/lib/command/CommandStack'
import type Selection from 'diagram-js/lib/features/selection/Selection'
import translate from 'diagram-js/lib/i18n/translate/translate'
import type { ProcessStep, WorkflowConnection } from '~/composables/useProcessMap'
import { designerDiagram, stepProperties } from '~/utils/bpmn'
import { normalizeXmlInput, validXmlText } from '~/utils/xmlText'
import { definitionsForExport, prioritizeSubprocessDiagrams } from '~/utils/bpmnViews'
import { activityBpmnTypes, subProcessTypes } from '~/utils/bpmnTypes'
import safairModdle from '~/utils/safair-moddle'

const props = withDefaults(defineProps<{
  xml: string
  commit?: (xml: string, processId: string | undefined, kind: 'fields' | 'structure' | 'replay') => void
  processId?: string
  processRef?: string
  linkedProcessRefs?: string[]
  selectedElementId?: string
  governanceSteps?: ProcessStep[]
  readonly?: boolean
}>(), {
  selectedElementId: '',
  linkedProcessRefs: () => [],
  governanceSteps: () => [],
  readonly: false
})

const emit = defineEmits<{
  selected: [elementId: string]
  normalized: []
}>()

const canvasElement = ref<HTMLDivElement>()
let instance: any
const ready = ref(false)
const loadError = ref('')
const selectedPoolRef = ref('')
const linkedRefs = computed(() => new Set(props.linkedProcessRefs))

class DiagramError extends Error {}

interface DiagramItem {
  id: string
  businessObject?: { id?: string; $type?: string; processRef?: { id: string } }
}

function poolRef(item?: DiagramItem) {
  const model = item?.businessObject
  return model?.$type === 'bpmn:Participant' ? model.processRef?.id || '' : ''
}

function protectLinkedPools() {
  // bpmn-js entfernt beim Löschen und Einklappen eines Pools auch dessen Prozess.
  // Das würde Schritte und Datenflüsse in der Karte ohne Quelldokument zurücklassen.
  instance.on('commandStack.elements.delete.canExecute', 2000, ({ context }: { context: { elements: DiagramItem[] } }) => {
    if (context.elements.some(element => linkedRefs.value.has(poolRef(element)))) return false
  })
  instance.on('commandStack.shape.replace.canExecute', 2000, ({ context }: { context: { element: DiagramItem } }) => {
    if (linkedRefs.value.has(poolRef(context.element))) return false
  })
}
let revision = 0
let saving: Promise<void> = Promise.resolve()
const saveError = shallowRef<Error>()
const editingLabel = ref(false)
watch([saveError, editingLabel], ([reason, editing], _, onCleanup) => {
  if (!reason && !editing) return
  const warn = (event: BeforeUnloadEvent) => event.preventDefault()
  window.addEventListener('beforeunload', warn)
  onCleanup(() => window.removeEventListener('beforeunload', warn))
})
let updatingFields = false
let projectionNeeded = true
let replayPending = false
const canUndo = ref(false)
const canRedo = ref(false)
let disposed = false
let resizeObserver: ResizeObserver | undefined
let fitFrame = 0
let lastXml = ''

const executionModes = {
  manual: { label: 'Manuell', className: 'manual' },
  rule_automated: { label: 'Technisch automatisiert', className: 'rule-automated' },
  ai_assisted: { label: 'KI-assistiert', className: 'ai-assisted' },
  ai_autonomous: { label: 'KI-autonom', className: 'ai-autonomous' }
} as const

const executionMarkers = Object.values(executionModes).map((mode) => `safair-mode-${mode.className}`)

function isBpmnActivity(businessObject: any) {
  if (typeof businessObject?.$instanceOf === 'function') return businessObject.$instanceOf('bpmn:Activity')
  return activityBpmnTypes.has(businessObject?.$type)
}

function service<T = any>(name: string): T | undefined {
  try {
    return instance?.get(name) as T
  } catch {
    return undefined
  }
}

function renderOverlays() {
  const overlays = service<any>('overlays')
  const registry = service<any>('elementRegistry')
  const canvas = service<any>('canvas')
  if (!overlays || !registry || !canvas) return
  overlays.remove({ type: 'safair-governance' })
  const governanceById = new Map(props.governanceSteps.map((step) => [step.id, step]))
  for (const element of registry.getAll()) {
    // Eine eigene Teilprozessebene ist keine weitere Aktivität.
    if (!element.parent) continue
    const businessObject = element.businessObject
    const governance = governanceById.get(element.id)
    executionMarkers.forEach((marker) => canvas.removeMarker(element.id, marker))
    if (!businessObject || element.labelTarget || !isBpmnActivity(businessObject)) continue

    const modeKey = String(governance?.executionMode || businessObject.executionMode || 'manual') as keyof typeof executionModes
    const mode = executionModes[modeKey] ?? executionModes.manual
    const automationPotential = governance?.automationPotential ?? businessObject.automationPotential
    const humanApproval = governance?.humanApproval ?? businessObject.humanApproval === true
    const riskLevel = governance?.risk ?? businessObject.risk
    canvas.addMarker(element.id, `safair-mode-${mode.className}`)

    const badge = document.createElement('span')
    badge.className = `safair-bpmn-state safair-bpmn-state--${mode.className}`

    const modeLabel = document.createElement('span')
    modeLabel.className = 'safair-bpmn-state__mode'
    modeLabel.textContent = mode.label
    badge.append(modeLabel)

    if (modeKey === 'manual' && automationPotential && automationPotential !== 'none') {
      const potential = document.createElement('span')
      potential.className = 'safair-bpmn-state__flag is-potential'
      potential.textContent = '↗'
      potential.title = automationPotential === 'full' ? 'Voll automatisierbar' : 'Teilweise automatisierbar'
      badge.append(potential)
    }
    if (humanApproval) {
      const approval = document.createElement('span')
      approval.className = 'safair-bpmn-state__flag is-approval'
      approval.textContent = '✓ Human'
      approval.title = 'Manuelle Freigabe erforderlich'
      badge.append(approval)
    }
    if (riskLevel === 'high') {
      const risk = document.createElement('span')
      risk.className = 'safair-bpmn-state__flag is-risk'
      risk.textContent = '!'
      risk.title = 'Hohes Risiko'
      badge.append(risk)
    }

    const detail = [
      `Ausführung: ${mode.label}`,
      automationPotential && automationPotential !== 'none' ? `Automatisierungspotenzial: ${automationPotential}` : '',
      humanApproval ? 'Manuelle Freigabe' : '',
      riskLevel ? `Risiko: ${riskLevel}` : ''
    ].filter(Boolean)
    badge.title = detail.join(' · ')
    overlays.add(element, 'safair-governance', {
      position: { top: -20, left: 5 }, html: badge,
      show: { minZoom: 0.42 }, scale: { min: 0.55, max: 1.2 }
    })
  }
}

async function currentXml() {
  if (!instance || !ready.value) return props.xml
  if (linkedRefs.value.size) {
    const roots = instance.getDefinitions().rootElements as { id: string; $type: string }[]
    const available = new Set(roots.filter(root => root.$type === 'bpmn:Process').map(root => root.id))
    if (props.linkedProcessRefs.some(ref => !available.has(ref))) {
      throw new DiagramError('Ein verknüpfter Prozess fehlt im Diagramm. Bitte mache die letzte Änderung rückgängig.')
    }
  }
  const result = await instance.saveXML({ format: true })
  if (!validXmlText(result.xml)) throw new DiagramError('Das Diagramm enthält ein ungültiges XML-Zeichen. Bitte korrigiere die letzte Eingabe.')
  return result.xml as string
}

function replay(action: 'undo' | 'redo') {
  if (!ready.value || props.readonly || disposed) return
  service<CommandStack>('commandStack')?.[action]()
}

function notifyChange(event: { trigger: string }) {
  if (!ready.value || props.readonly || disposed) return
  const stack = service<CommandStack>('commandStack')
  canUndo.value = !!stack?.canUndo()
  canRedo.value = !!stack?.canRedo()
  if (event.trigger === 'undo' || event.trigger === 'redo') replayPending = true
  // Strukturänderungen und Undo/Redo müssen auch bei einem direkt
  // nachfolgenden Eingabefeld vollständig in die Karte übernommen werden.
  if (!updatingFields) {
    projectionNeeded = true
    prioritizeSubprocessDiagrams(instance.getDefinitions(), service('canvas').getRootElements())
  }
  const version = ++revision
  saving = currentXml().then(xml => {
    if (disposed || version !== revision) return
    // Erst wenn auch die Karte aktualisiert ist, darf ein Export oder ein
    // Ansichtswechsel die Änderung als erfolgreich gespeichert behandeln.
    if (!props.commit) throw new DiagramError('Das Diagramm konnte keiner Prozesskarte zugeordnet werden.')
    props.commit(xml, props.processId, replayPending ? 'replay' : projectionNeeded ? 'structure' : 'fields')
    saveError.value = undefined
    lastXml = xml
    // Beim Anfügen einer Aufgabe wählt der Modeler die neue ID bereits vor
    // saveXML aus. Erst jetzt ist sie auch in der Prozesskarte vorhanden.
    if (projectionNeeded) reportSelection()
    replayPending = false
    projectionNeeded = false
  }).catch(reason => {
    if (disposed || version !== revision) return
    saveError.value = reason instanceof DiagramError
      ? reason : new Error('Die Änderung konnte nicht mit der Prozesskarte abgeglichen werden. Bitte versuche es erneut oder mache die Änderung rückgängig.')
  })
}

async function flushChanges() {
  if (ready.value && !props.readonly) service('directEditing')?.complete()
  let pending
  do {
    pending = saving
    await pending
  } while (pending !== saving)
  if (saveError.value) throw saveError.value
}

function activeSubProcess(): string | undefined {
  const root: DiagramItem | undefined = service('canvas')?.getRootElement()
  const element = root?.businessObject
  return element?.$type && subProcessTypes.has(element.$type) ? element.id : undefined
}

async function importXml(xml: string, subProcessId?: string) {
  if (!instance || !xml) return
  ready.value = false
  selectedPoolRef.value = ''
  loadError.value = ''
  canUndo.value = false
  canRedo.value = false
  replayPending = false
  try {
    const diagram = designerDiagram(xml, props.processRef)
    await instance.importXML(diagram.xml, diagram.diagramId)
    if (disposed) return false
    lastXml = xml
    projectionNeeded = true
    renderOverlays()
    if (props.selectedElementId) {
      selectElement(props.selectedElementId)
    } else if (subProcessId) {
      // Der Pfeil öffnet eine eigene Ebene auch ohne ausgewählte Aufgabe.
      const canvas = service('canvas')
      const root = canvas.getRootElements().find((element: DiagramItem) => element.businessObject?.id === subProcessId)
      if (root) canvas.setRootElement(root)
    }
    fitView()
    ready.value = true
    return true
  } catch (error) {
    if (!disposed) loadError.value = error instanceof Error ? error.message : 'BPMN-Dokument konnte nicht geladen werden.'
    return false
  }
}

function fitView() {
  cancelAnimationFrame(fitFrame)
  fitFrame = requestAnimationFrame(() => {
    const canvas = service('canvas')
    if (!canvas || !canvasElement.value || !ready.value || disposed) return
    canvas.resized()
    const { inner, outer } = canvas.viewbox(false)
    if (!inner.width || !inner.height || !outer.width || !outer.height) return
    // Die Werkzeugleiste liegt innerhalb des Canvas und darf den Start nicht verdecken.
    const palette = canvasElement.value.querySelector<HTMLElement>('.djs-palette')
    const left = palette ? palette.offsetLeft + palette.offsetWidth : 0
    const pad = outer.width < 500 ? 10 : 24
    const path = canvasElement.value.querySelector<HTMLElement>('.bjs-breadcrumbs')
    const top = path?.offsetHeight ? path.offsetHeight + path.offsetTop : 0
    const scale = Math.min(1, (outer.width - left - 2 * pad) / inner.width, (outer.height - top - 70) / inner.height)
    if (scale <= 0) return
    canvas.viewbox({
      x: inner.x + (inner.width - (outer.width + left) / scale) / 2,
      y: inner.y + (inner.height - (outer.height + top) / scale) / 2,
      width: outer.width / scale, height: outer.height / scale
    })
  })
}

function zoom(factor: number) {
  const canvas = service('canvas')
  if (!canvas || !ready.value) return
  const element = service('elementRegistry')?.get(props.selectedElementId)
  const box = canvas.viewbox()
  const center = element?.width ? {
    x: (element.x + element.width / 2 - box.x) * box.scale,
    y: (element.y + element.height / 2 - box.y) * box.scale
  } : undefined
  canvas.zoom(Math.min(4, Math.max(.02, box.scale * factor)), center)
}

let pendingClick: ReturnType<typeof setTimeout> | undefined
let clickedAt: { x: number; y: number } | undefined
let directEdit = false
let switchingPlane = false

function stopWaiting() {
  clearTimeout(pendingClick)
  pendingClick = undefined
  clickedAt = undefined
}

function reportSelection() {
  stopWaiting()
  const selection = service<Selection>('selection')?.get() ?? []
  const item: DiagramItem | undefined = selection.length === 1 ? selection[0] : undefined
  selectedPoolRef.value = poolRef(item)
  if (!ready.value || disposed || props.readonly) return
  const type = item?.businessObject?.$type
  const id = item && type !== 'bpmn:Lane' && type !== 'bpmn:Participant' ? item.id : ''
  emit('selected', id)
}

// Der erste Klick markiert die Aufgabe sofort im Modeler. Die Detailspalte
// darf sie vor dem zweiten Klick aber nicht unter dem Mauszeiger verschieben.
function bindSelection() {
  instance.on('element.click', 1500, ({ originalEvent, element }: { originalEvent: MouseEvent; element: DiagramItem }) => {
    stopWaiting()
    if (!originalEvent?.detail || originalEvent.shiftKey || originalEvent.button !== 0) return
    // Beim Wechsel zwischen zwei Aufgaben bleibt die Spaltenbreite gleich.
    if (props.selectedElementId && props.selectedElementId !== element.id && element.businessObject?.$type?.endsWith('Task')) return
    clickedAt = { x: originalEvent.clientX, y: originalEvent.clientY }
    pendingClick = setTimeout(reportSelection, 400)
  })
  instance.on('element.dblclick', 1500, ({ element }: { element: DiagramItem }) => {
    if (!pendingClick || !element || element === service('canvas').getRootElement()) return
    // Der Modeler schaltet die Auswahl bei jedem Einzelklick um.
    const selection = service('selection')
    if (!selection.isSelected(element)) selection.select(element)
  })
  instance.on('selection.changed', () => {
    if (!switchingPlane && !pendingClick && !directEdit) reportSelection()
  })
  instance.on('directEditing.activate', () => {
    directEdit = !!pendingClick
    stopWaiting()
  })
  instance.on('directEditing.deactivate', () => {
    editingLabel.value = false
    if (!directEdit) return
    directEdit = false
    queueMicrotask(() => { if (!disposed) reportSelection() })
  })
}

function releaseOnMove(event: PointerEvent) {
  if (clickedAt && Math.hypot(event.clientX - clickedAt.x, event.clientY - clickedAt.y) > 8) reportSelection()
}

function markLabelEdit(event: Event) {
  if ((event.target as HTMLElement).isContentEditable) editingLabel.value = true
}

function selectElement(id: string, previousId?: string) {
  stopWaiting()
  const selection = service<Selection>('selection')
  if (!selection) return
  const items = selection.get()
  if (!id) {
    // Beim Schließen der Details nur die bisherige Einzelauswahl lösen.
    // Eine inzwischen gebildete Mehrfachauswahl bleibt im Diagramm erhalten.
    if (items.length === 1 && items[0].id === previousId) selection.select([])
    return
  }
  const element = service('elementRegistry')?.get(id)
  if (!element) return
  const canvas = service('canvas')
  const root = canvas.findRoot(element)
  if (root && canvas.getRootElement() !== root) {
    // Beim Öffnen einer anderen Ebene setzt der Modeler die Auswahl kurz
    // zurück. Nur die endgültige Auswahl an die Prozesskarte melden.
    switchingPlane = true
    try {
      canvas.setRootElement(root)
      fitView()
    } finally {
      switchingPlane = false
    }
  }
  if (!selection.isSelected(element) || selection.get().length !== 1) selection.select(element)
}

function updateFields(element: unknown, fields: Record<string, unknown>) {
  updatingFields = true
  try {
    service('modeling').updateProperties(element, fields)
  } finally {
    updatingFields = false
  }
}

function updateGovernance(step: ProcessStep) {
  if (props.readonly || !ready.value) return
  const element = service<any>('elementRegistry')?.get(step.id)
  const modeling = service<any>('modeling')
  const moddle = service<any>('moddle')
  if (!element || !modeling || !moddle) return
  const businessObject = element.businessObject
  const properties = { name: step.title, ...stepProperties(step) }
  const documentationText = businessObject.documentation?.[0]?.text ?? ''
  const unchanged = Object.entries(properties).every(([key, value]) => businessObject[key] === value)
    && documentationText === step.description
  if (unchanged) return
  if (documentationText === step.description) {
    updateFields(element, properties)
  } else {
    // Ein eigenes Objekt für den Undo-Schritt anlegen und herstellerabhängige
    // Attribute, ID, Textformat und weitere Sprachversionen beibehalten.
    const previous = businessObject.documentation?.[0]
    const documentation = moddle.create('bpmn:Documentation', {
      ...previous?.$attrs, id: previous?.id, textFormat: previous?.textFormat, text: step.description
    })
    documentation.$parent = businessObject
    updateFields(element, { ...properties, documentation: [documentation, ...(businessObject.documentation?.slice(1) ?? [])] })
  }
}

function updateConnection(edge: WorkflowConnection) {
  if (props.readonly || !ready.value) return
  const element = service('elementRegistry')?.get(edge.id)
  if (element) updateFields(element, { name: edge.label || undefined, condition: edge.condition })
}

function removeElement(id: string) {
  const element = service('elementRegistry')?.get(id)
  if (!element || !ready.value || props.readonly) return false
  service('modeling').removeElements([element])
  return true
}

function hasElement(id: string) {
  return ready.value && Boolean(service('elementRegistry')?.get(id))
}

async function createDesigner() {
  if (!canvasElement.value) return
  const module = props.readonly
    ? await import('bpmn-js/lib/NavigatedViewer')
    : await import('bpmn-js/lib/Modeler')
  if (disposed || !canvasElement.value) return
  const Constructor = module.default
  instance = new Constructor({
    container: canvasElement.value,
    // Der Pfeil zum Teilprozess bleibt auch bei stark verkleinerter Ansicht bedienbar.
    overlays: { defaults: { scale: false } },
    additionalModules: [{
      translate: ['value', (text: string, values?: Record<string, string>) =>
        translate(text === 'Open {element}' ? 'Teilprozess öffnen · {element}' : text, values)]
    }],
    moddleExtensions: { safair: safairModdle }
  })
  const visited = new WeakSet<DiagramItem>()
  instance.on('root.set', ({ element }: { element: DiagramItem }) => {
    // Bei der Rückkehr stellt bpmn-js den zuletzt gewählten Bildausschnitt wieder her.
    if (ready.value && !visited.has(element)) fitView()
    visited.add(element)
  })
  if (!props.readonly) {
    bindSelection()
    protectLinkedPools()
    instance.on('commandStack.element.updateLabel.preExecute', 2000, ({ context }: { context: { newLabel?: string } }) => {
      if (!context.newLabel) return
      const clean = normalizeXmlInput(context.newLabel)
      if (clean === context.newLabel) return
      context.newLabel = clean
      emit('normalized')
    })
    instance.on('commandStack.changed', notifyChange)
    instance.on('saveXML.start', definitionsForExport)
  }
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(fitView)
    resizeObserver.observe(canvasElement.value)
  }
}

async function openDesigner() {
  loadError.value = ''
  try {
    if (!instance) await createDesigner()
    if (!disposed) await importXml(props.xml)
  } catch {
    if (!disposed) loadError.value = 'Der BPMN-Designer konnte nicht geladen werden. Bitte prüfe die Verbindung.'
  }
}

onMounted(openDesigner)

watch(() => props.xml, async (xml) => {
  if (!instance || !xml || xml === lastXml) return
  await importXml(xml)
})

watch(() => props.selectedElementId, (id, previous) => selectElement(id, previous))

watch(() => props.governanceSteps.map(step => [
  step.id, step.executionMode, step.automationPotential, step.humanApproval, step.risk
]), renderOverlays)

onBeforeUnmount(() => {
  disposed = true
  stopWaiting()
  resizeObserver?.disconnect()
  cancelAnimationFrame(fitFrame)
  instance?.destroy()
  instance = undefined
})

defineExpose({ ready, loadError, saveError, editingLabel, selectedPoolRef, hasElement, activeSubProcess,
  canUndo, canRedo, replay, currentXml, flushChanges, importXml, fitView, zoom, updateGovernance, updateConnection, removeElement })
</script>

<template>
  <div class="bpmn-container">
    <div v-if="saveError" role="alert" class="bpmn-save-error tool-message tool-message--error">
      <span>{{ saveError.message }}</span>
      <button type="button" class="button-secondary" @click="notifyChange({ trigger: 'retry' })">Änderung erneut speichern</button>
    </div>
    <div ref="canvasElement" class="bpmn-designer" :class="{ 'is-readonly': readonly }" :inert="!ready"
      @pointermove="releaseOnMove" @input.capture="markLabelEdit" />
    <div v-if="!ready" class="bpmn-placeholder">
      <template v-if="loadError">
        <p role="alert">{{ loadError }}</p>
        <button type="button" class="button-secondary" @click="openDesigner">Erneut versuchen</button>
      </template>
      <p v-else role="status">Workflow-Designer wird geladen …</p>
    </div>
  </div>
</template>

<style>
@import 'bpmn-js/dist/assets/diagram-js.css';
@import 'bpmn-js/dist/assets/bpmn-js.css';
@import 'bpmn-js/dist/assets/bpmn-font/css/bpmn.css';

.bpmn-container { position: relative; min-width: 0; }
.bpmn-save-error { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.bpmn-save-error span { flex: 1 1 240px; }
.bpmn-placeholder {
  position: absolute; inset: 0; display: grid; place-content: center; justify-items: center;
  padding: 18px; gap: 12px; text-align: center; overflow-wrap: anywhere;
  color: var(--muted); background: var(--surface-soft); font-size: 13px;
}
.bpmn-designer {
  width: 100%;
  height: clamp(440px, 62vh, 720px);
  background: #f1efe8;
}

.bpmn-designer.is-readonly { min-height: 300px; }
.bpmn-designer .djs-palette {
  top: 12px; left: 12px; max-height: calc(100% - 24px); overflow: auto; overscroll-behavior: contain;
  border: 1px solid #171714; border-radius: 0; background: #fffef9; box-shadow: 4px 4px 0 rgb(23 23 20 / 10%);
}
.bpmn-designer .djs-palette.open { width: 42px; }
.bpmn-designer .djs-palette .entry { width: 100%; height: 38px; line-height: 38px; font-size: 24px; color: #45443f; }
.bpmn-designer .djs-palette .entry:hover { background: #d9ff43; color: #171714; }
.bpmn-designer .djs-container .bjs-breadcrumbs {
  top: 12px; left: 68px; max-width: calc(100% - 80px); max-height: 25%;
  overflow: auto; overscroll-behavior: contain; z-index: 1;
  background: var(--surface-raised); border: 1px solid var(--ink); border-radius: 0;
  font: 600 13px/1.5 'DM Sans Variable', sans-serif;
}
.bpmn-designer .bjs-breadcrumbs li { max-width: 100%; min-width: 0; }
.bpmn-designer .bjs-breadcrumbs .bjs-crumb { min-width: 0; max-width: 220px; line-height: 24px; }
.bpmn-designer .bjs-breadcrumbs a.bjs-crumb { color: #354dcc; text-decoration: underline; text-underline-offset: 3px; }
.bpmn-designer .bjs-drilldown {
  min-height: 24px; width: 24px; margin-left: -24px; border-radius: 2px;
  background: #354dcc; fill: white;
}
.bpmn-designer .bjs-drilldown:hover { background: var(--ink); }
.bpmn-designer :is(.bjs-crumb, .bjs-drilldown):focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.bpmn-designer .djs-container svg { font-family: 'DM Sans Variable', sans-serif; }
.bpmn-designer .djs-label { fill: #171714 !important; font-size: 12px !important; font-weight: 600; }
.bpmn-designer .djs-connection .djs-visual > path { stroke: #66655e !important; stroke-width: 1.8px !important; }
.bpmn-designer .djs-element.safair-mode-manual .djs-visual > :first-child { fill: #fffef9 !important; stroke: #55544e !important; stroke-width: 2.4px !important; }
.bpmn-designer .djs-element.safair-mode-rule-automated .djs-visual > :first-child { fill: #e4f5ec !important; stroke: #0f7049 !important; stroke-width: 2.8px !important; }
.bpmn-designer .djs-element.safair-mode-ai-assisted .djs-visual > :first-child { fill: #eee9ff !important; stroke: #6544c2 !important; stroke-width: 2.8px !important; }
.bpmn-designer .djs-element.safair-mode-ai-autonomous .djs-visual > :first-child { fill: #e6edff !important; stroke: #354dcc !important; stroke-width: 3.2px !important; }
.bpmn-designer .djs-element.selected .djs-outline { stroke: #171714 !important; stroke-width: 2px !important; stroke-dasharray: 4 3; }
.safair-bpmn-state { height: 22px; display: inline-flex; align-items: stretch; overflow: hidden; border: 1px solid #fffef9; border-radius: 0; background: #55544e; color: #fff; box-shadow: 2px 2px 0 rgb(23 23 20 / 14%); font: 800 8px/1 'DM Sans Variable', sans-serif; letter-spacing: .035em; text-transform: uppercase; white-space: nowrap; }
.safair-bpmn-state__mode { padding: 0 7px; display: inline-flex; align-items: center; }
.safair-bpmn-state--rule-automated { background: #0f7049; }
.safair-bpmn-state--ai-assisted { background: #6544c2; }
.safair-bpmn-state--ai-autonomous { background: #354dcc; }
.safair-bpmn-state__flag { min-width: 20px; display: grid; place-items: center; border-left: 1px solid rgb(255 255 255 / 48%); background: rgb(255 255 255 / 16%); font-size: 10px; }
.safair-bpmn-state__flag.is-potential { color: #d9ff43; }
.safair-bpmn-state__flag.is-approval { padding: 0 6px; background: #354dcc; color: #fff; font-size: 8px; }
.safair-bpmn-state__flag.is-risk { background: #b72f3f; color: #fff; }
</style>
