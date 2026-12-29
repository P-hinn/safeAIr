<script setup lang="ts">
import { formatBpmnTimer } from '~/utils/bpmnTimer'
import { processFieldOptions } from '~/data/processFields'
import { landscapeGuide, designerGuide } from '~/data/processGuide'
import { codePointLength } from '~/utils/messageText'
import { readUtf8 } from '~/utils/files'
import { normalizeXmlInput } from '~/utils/xmlText'
import type BpmnDesigner from '~/components/BpmnDesigner.vue'
import type ProcessFlowList from '~/components/ProcessFlowList.vue'
import type { DataFlowPatch, DataFlowAiRole, DataFlowControlStatus, DataFlowDirection, DataSensitivity, ExecutionMode, LandscapeLayer, ProcessRelationType, ProcessStep } from '~/composables/useProcessMap'
import { calculateProcessMetrics, metricPercent, governanceIssues, isAiDataFlowStep, isBpmnActivity } from '~/composables/useProcessMap'
import { dataSensitivityLabel, dataFlowRoleLabel, dataFlowControlLabel } from '~/utils/flowRegister'
import { createBpmn, designerDiagram, exportBpmnDocument, parseBpmn } from '~/utils/bpmn'
import { materializeAiDraft, processDraftSchema, type AiProcessDraft } from '~/utils/processDraft'

definePageMeta({ scrollToTop: to => !to.query.step && !to.query.flow && !to.query.edge })
const route = useRoute()
const gateway = useGateway()
const router = useRouter()
const resetFilters = useWorkspaceFilterReset()
const { openTransfer } = useRegisterFilters()
const {
  processes,
  dataFlows,
  flowLabels,
  demoPreset,
  storageLoaded,
  savePending,
  storageProblem,
  tools,
  toggleTool,
  addDataFlow,
  updateDataFlow,
  removeDataFlow,
  addProcess,
  removeProcess,
  addImportedProcesses,
  attachBpmnProcess,
  getBpmnDocument,
  setBpmnDocument,
  updateProcessesFromDocument,
  addProcessRelation,
  renameProcessRelation,
  removeProcessRelation,
  loadDemoPreset,
  markCustom
} = useProcessMap()
const {
  reviewFor, portfolioGaps, transferIndex, complete: reviewComplete, pending: reviewPending
} = provideMapReviews(processes, dataFlows, flowLabels)

const selectedProcessId = ref('')
const viewMode = ref<'landscape' | 'workflow'>('landscape')
const stepPanel = ref<HTMLElement>()
const processHero = ref<HTMLElement>()
const flowPanel = ref<HTMLElement>()
const layoutBusy = ref(false)
let layoutRequest: AbortController | undefined
let localEditPath = ''
let aiRequest: AbortController | undefined
const governanceView = ref<'dataflows' | 'responsibility'>('dataflows')
const selectedStepId = ref('')
const selectedEdgeId = ref('')
const toolFilter = ref('Alle')
const processTour = ref<{ start: () => void }>()
const vModal = {
  mounted(element: HTMLDialogElement) {
    // Nach einer Umbenennung kann die Zeile aus der gefilterten Liste
    // verschwinden. Dann hat der Dialog kein natives Rücksprungziel mehr.
    const origin = document.activeElement
    const summary = origin?.closest('details')?.querySelector('summary')
    if (origin && summary) element.addEventListener('close', () => {
      if (!origin.isConnected && summary.isConnected && document.activeElement === document.body) summary.focus()
    }, { once: true })
    element.showModal()
  },
  beforeUnmount: (element: HTMLDialogElement) => element.close()
}
const createOpen = ref(false)
const newProcessName = ref('')
const newProcessOwner = ref('')
const newProcessLayer = ref<LandscapeLayer>('core')
const newProcessDomain = ref('')
const bpmnInput = ref<HTMLInputElement>()
const bpmnDesigner = ref<InstanceType<typeof BpmnDesigner>>()
const saveLabel = computed(() => {
  if (storageProblem.value || bpmnDesigner.value?.saveError) return ''
  if (bpmnDesigner.value?.editingLabel) return 'Eingabe offen'
  return savePending.value ? 'Speichert …' : 'Lokal gespeichert'
})
const designerWorkspace = ref<HTMLElement>()
const expandedWorkspace = useExpandedWorkspace()
const { active: designerFullscreen, toggle: toggleDesignerFullscreen, exit: exitDesignerFullscreen } =
  useWorkspaceFullscreen('designer', designerWorkspace)
const lastLayoutXml = ref('')
const processPickerName = ref('')
const transferNotice = ref<{ type: 'success' | 'error'; title: string; detail: string } | null>(null)
const relationOpen = ref(false)
const aiOpen = ref(false)
const desktop = useRuntimeConfig().public.desktop
const localAssistant = ref(desktop)
const descriptionLimit = computed(() => localAssistant.value ? 3_000 : 20_000)
const contextLimit = computed(() => localAssistant.value ? 1_000 : 8_000)
const aiDescription = ref('')
const aiCompanyContext = ref('')
const aiGenerating = ref(false)
const aiTranscribing = ref(false)
const { phase: recordingPhase, seconds: recordingSeconds, audio, previewUrl, error: recordingError,
  start: startRecording, stop: stopRecording, discard: discardRecording } = useVoiceNote(useTemplateRef<HTMLAudioElement>('player'))
const descriptionLength = computed(() => codePointLength(aiDescription.value.trim()))
const contextLength = computed(() => codePointLength(aiCompanyContext.value.trim()))
const aiBusy = computed(() => aiGenerating.value || aiTranscribing.value)
const canGenerate = computed(() => descriptionLength.value >= 20 && descriptionLength.value <= descriptionLimit.value
  && contextLength.value <= contextLimit.value && recordingPhase.value === 'idle' && !aiBusy.value)
const aiDraft = ref<AiProcessDraft>()
const aiMaterialized = ref<ReturnType<typeof materializeAiDraft>>()
const aiError = ref('')
const newRelationSource = ref('')
const newRelationTarget = ref('')
const newRelationType = ref<ProcessRelationType>('handoff')
const newRelationLabel = ref('')
const editingRelationId = ref('')
const relationDescription = ref<HTMLTextAreaElement>()
const newFlowExternal = ref(false)
const newFlowSourceSystem = ref('')
const newFlowTargetSystem = ref('')
const newFlowCategories = ref('')
const newFlowSensitivity = ref<DataSensitivity>('unclassified')
const newFlowDirection = ref<DataFlowDirection>('outbound')
const newFlowAiRole = ref<DataFlowAiRole>('ai_input')
const newFlowToolId = ref('')
const newFlowOwner = ref('')
const newFlowControlStatus = ref<DataFlowControlStatus>('review_required')
const selectedProcessFlowId = ref('')
const flowList = useTemplateRef<InstanceType<typeof ProcessFlowList>>('flowList')
let noticeTimer: ReturnType<typeof setTimeout> | undefined

const PROCESS_TOUR_STORAGE_KEY = 'safair:process-onboarding-tour'

const processLabels = computed(() => choiceLabels(processes.value, process => process.name))
const connectionLabels = computed(() => choiceLabels(processes.value, process =>
  [processLabels.value.get(process.id), process.domain].filter(Boolean).join(' · ')
))
const selectedProcess = computed(() => processes.value.find((process) => process.id === selectedProcessId.value))
const stepIndex = computed(() => new Map(selectedProcess.value?.steps.map(step => [step.id, step])))
const selectedStep = computed(() => stepIndex.value.get(selectedStepId.value))
const boundaryEvents = computed(() => {
  const events = selectedProcess.value?.steps.filter(step => step.boundary?.attachedToRef === selectedStepId.value) ?? []
  return choiceLabels(events, event => event.title)
})
const timer = computed(() => {
  const value = selectedStep.value?.boundary?.timer
  return value && formatBpmnTimer(value)
})
const selectedEdge = computed(() => selectedProcess.value?.connections.find((edge) => edge.id === selectedEdgeId.value))
const selectedMetrics = computed(() => selectedProcess.value ? calculateProcessMetrics([selectedProcess.value]) : calculateProcessMetrics([]))
const selectedDocument = computed(() => getBpmnDocument(selectedProcess.value))
const initialXml = shallowRef('')
const selectedBpmnXml = computed(() => selectedDocument.value?.xml || initialXml.value)
const sharedDocument = computed(() => !!selectedDocument.value && selectedDocument.value.processRefs.length > 1)
const linkedProcesses = computed(() => {
  const document = selectedDocument.value
  const members = document ? processes.value.filter(item => item.bpmnDocumentId === document.id)
    : selectedProcess.value ? [selectedProcess.value] : []
  return new Map(members.map(item => [item.bpmnProcessRef || item.id, item]))
})
const linkedProcessRefs = computed(() => [...linkedProcesses.value.keys()])
const selectedPoolRef = computed(() => bpmnDesigner.value?.selectedPoolRef || '')
const poolProcess = computed(() => linkedProcesses.value.get(selectedPoolRef.value))

async function attachSelectedPool() {
  const ref = selectedPoolRef.value
  if (!ref || layoutBusy.value) return
  try {
    await flushDesigner()
    const document = selectedDocument.value
    if (!document || ref !== selectedPoolRef.value) return
    const pool = parseBpmn(document.xml, { allowEmpty: true }).processes.find(item => item.bpmnProcessRef === ref)
    const id = pool && attachBpmnProcess(document, pool)
    if (!id) throw new Error()
    await selectProcess(id)
    showNotice('success', 'Pool übernommen', 'Der Prozess ist mit diesem BPMN-Dokument verknüpft. Prüfe Zuständigkeiten und Datenflüsse.')
  } catch {
    showNotice('error', 'Pool konnte nicht übernommen werden', 'Bitte prüfe das Diagramm und die letzte Änderung.')
  }
}

const categories = computed(() => ['Alle', ...new Set(tools.map((tool) => tool.category))])
const filteredTools = computed(() => toolFilter.value === 'Alle' ? tools : tools.filter((tool) => tool.category === toolFilter.value))

const executionModeMeta: Record<ExecutionMode, { label: string; shortLabel: string }> = {
  manual: { label: 'Manuell', shortLabel: 'MAN' },
  rule_automated: { label: 'Technisch automatisiert', shortLabel: 'AUT' },
  ai_assisted: { label: 'KI-assistiert', shortLabel: 'KI+' },
  ai_autonomous: { label: 'KI-autonom', shortLabel: 'KI AUTO' }
}

const designerActivities = computed(() => {
  const process = selectedProcess.value
  return process ? inFlowOrder(process.steps, process.connections).filter(isBpmnActivity) : []
})
const designerExecutionCounts = computed(() => designerActivities.value.reduce<Record<ExecutionMode, number>>((counts, step) => {
  counts[step.executionMode] += 1
  return counts
}, { manual: 0, rule_automated: 0, ai_assisted: 0, ai_autonomous: 0 }))

function activityTypeLabel(step: ProcessStep) {
  return step.bpmnElementType.replace('bpmn:', '').replace(/([a-z])([A-Z])/g, '$1 $2')
}

const selectedProcessFlows = computed(() => dataFlows.value.filter((flow) =>
  flow.sourceProcessId === selectedProcessId.value || flow.targetProcessId === selectedProcessId.value
))
const selectedProcessGaps = computed(() => {
  const related = new Set(selectedProcessFlows.value.map(flow => flow.id))
  return portfolioGaps.value.filter(gap => gap.processId === selectedProcessId.value || (gap.dataFlowId && related.has(gap.dataFlowId)))
})
const processReviewOpen = computed(() => !reviewComplete.value && selectedProcessFlows.value.some(flow => reviewFor(flow).unchecked))
const selectedProcessExternalFlows = computed(() => selectedProcessFlows.value.filter((flow) => flow.isExternal).length)
const selectedProcessOpenFlows = computed(() => selectedProcessFlows.value.filter(flow => reviewFor(flow).issues.length).length)
const selectedProcessFlow = computed(() => selectedProcessFlows.value.find((flow) => flow.id === selectedProcessFlowId.value))
const selectedStepFlows = computed(() => selectedStep.value
  ? selectedProcessFlows.value.filter((flow) => flow.sourceProcessId === selectedProcessId.value && flow.sourceStepId === selectedStep.value?.id)
  : [])

async function showStepFlows(id: string) {
  await exitDesignerFullscreen()
  governanceView.value = 'dataflows'
  await nextTick()
  await flowList.value?.filterByStep(id)
}

function dataFlowProcessLabel(id?: string) {
  return (id && processLabels.value.get(id)) || 'Ziel offen'
}

const issuesByStep = computed(() => {
  const issues = new Map<string, Set<string>>()
  for (const flow of selectedProcessFlows.value) {
    if (flow.sourceProcessId !== selectedProcessId.value || !flow.sourceStepId) continue
    const reasons = issues.get(flow.sourceStepId) ?? new Set<string>()
    for (const issue of reviewFor(flow).reasons) reasons.add(issue)
    issues.set(flow.sourceStepId, reasons)
  }
  return issues
})

function stepFlowIssues(stepId: string) {
  return [...(issuesByStep.value.get(stepId) ?? [])]
}

function createFlowForStep(step: ProcessStep) {
  if (!selectedProcess.value) return
  const usesAi = isAiDataFlowStep(step)
  const flow = addDataFlow({
    label: `${step.title} – Datenfluss`,
    sourceProcessId: selectedProcess.value.id,
    sourceStepId: step.id,
    sourceSystem: selectedProcess.value.name,
    targetSystem: '',
    aiToolId: step.toolIds.find((id) => tools.some((tool) => tool.id === id && tool.category === 'AI-Modell')),
    dataCategories: [],
    sensitivity: 'unclassified',
    direction: usesAi ? 'outbound' : 'internal',
    aiRole: usesAi ? 'ai_input' : 'tool_to_tool',
    isExternal: false,
    owner: step.owner,
    controlStatus: 'review_required',
    controlNote: '',
    linkedPolicyIds: [],
    linkedGuardrailIds: [],
    monitoringStatus: 'not_connected'
  })
  if (flow) void focusFlow(flow.id)
}

watch(() => processLabels.value.get(selectedProcessId.value), (name) => {
  processPickerName.value = name ?? ''
}, { immediate: true })

watch(selectedProcess, (process) => {
  layoutRequest?.abort()
  selectedStepId.value = ''
  selectedEdgeId.value = ''
  selectedProcessFlowId.value = selectedProcessFlows.value[0]?.id ?? ''
  lastLayoutXml.value = ''
  initialXml.value = process && !selectedDocument.value ? createBpmn([process]) : ''
}, { immediate: true })

// Bei einer Auswahl oder Rückmeldung des Modelers kein neues Kommando auslösen.
watch(selectedStep, (step, previous) => {
  if (!step || step !== previous) return
  markCustom()
  bpmnDesigner.value?.updateGovernance(step)
}, { deep: true })
watch(selectedEdge, (edge, previous) => {
  if (!edge || edge !== previous) return
  markCustom()
  bpmnDesigner.value?.updateConnection(edge)
}, { deep: true })

async function flushDesigner() {
  await nextTick()
  await bpmnDesigner.value?.flushChanges()
}

// Die letzte Feldänderung und das asynchrone saveXML müssen vor dem
// Abbau des Modelers dieselbe Version in Karte und Dokument hinterlassen.
async function finishEditing() {
  if (!bpmnDesigner.value) return true
  try {
    await flushDesigner()
    return true
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : 'Die letzten Änderungen konnten nicht gespeichert werden.'
    return confirm(message + ' Trotzdem wechseln und ungespeicherte BPMN-Änderungen verwerfen?')
  }
}

onBeforeRouteLeave(async () => {
  if (!await finishEditing()) return false
  await exitDesignerFullscreen()
})
onBeforeRouteUpdate((to, from) => {
  if (to.fullPath === localEditPath) return
  localEditPath = ''
  if (to.query.process !== from.query.process && to.query.process !== selectedProcessId.value) return finishEditing()
})

// Die letzte Auswahl übersteht das Neuladen. Lokale Änderungen der URL
// dürfen den Fokus beim Tippen nicht erneut ins Formular setzen. Die
// Begrenzung schneller History-Aufrufe übernimmt das Navigationsplugin.
function syncProcessRoute(process?: string, selection?: { step: string } | { edge: string } | { flow: string }) {
  const location = { path: route.path, query: process ? { process, ...selection } : {} }
  const path = router.resolve(location).fullPath
  if (path === localEditPath && path === route.fullPath) return
  localEditPath = path
  void router.replace(location)
}

async function returnToLandscape() {
  if (await finishEditing()) resetView()
}

async function revealDetails() {
  await nextTick()
  stepPanel.value?.focus({ preventScroll: true })
  stepPanel.value?.scrollIntoView({ block: 'start', inline: 'nearest' })
}

async function focusStep(id: string) {
  selectStep(id)
  await revealDetails()
}

async function focusFlow(id: string, fromRoute = false) {
  await exitDesignerFullscreen()
  if (!fromRoute) syncProcessRoute(selectedProcessId.value, { flow: id })
  governanceView.value = 'dataflows'
  selectedProcessFlowId.value = id
  await nextTick()
  flowList.value?.reveal(id)
  await nextTick()
  flowPanel.value?.focus({ preventScroll: true })
  flowPanel.value?.scrollIntoView({ block: 'start', inline: 'nearest' })
}

async function updateProcessFlow(id: string, patch: DataFlowPatch) {
  const flow = updateDataFlow(id, patch)
  if (!flow || !('targetProcessId' in patch) || flow.sourceProcessId === selectedProcessId.value
    || flow.targetProcessId === selectedProcessId.value) return
  // Nach dem Umhängen ist der bisherige Empfänger kein Beteiligter mehr.
  // Im Quellprozess bleibt derselbe Datensatz erreichbar, auch nach einem Reload.
  const previous = selectedProcessId.value
  const failure = await router.replace({ path: route.path, query: { process: flow.sourceProcessId, flow: id } })
  if (!failure) {
    showNotice('success', 'Ziel geändert', 'Du bearbeitest den Datenfluss jetzt im Quellprozess „' + dataFlowProcessLabel(flow.sourceProcessId) + '“.')
  } else if (selectedProcessId.value === previous && route.query.flow === id) {
    syncProcessRoute(previous)
  }
}

function resetView() {
  selectedProcessId.value = processes.value[0]?.id ?? ''
  selectedStepId.value = ''
  selectedEdgeId.value = ''
  viewMode.value = 'landscape'
  syncProcessRoute()
}

watch([
  storageLoaded, () => route.query.process, () => route.query.step, () => route.query.flow,
  () => route.query.edge, () => route.query.handoff
], async ([loaded, processId, stepId, flowId, edgeId, handoffId]) => {
  if (!loaded || route.fullPath === localEditPath) return
  if (!processId) {
    selectedProcessId.value = selectedProcess.value?.id ?? processes.value[0]?.id ?? ''
    viewMode.value = 'landscape'
    return
  }
  const process = processes.value.find(item => item.id === processId)
  if (!process) {
    showNotice('error', 'Prozess nicht gefunden', 'Dieser Prozess ist in der aktuellen lokalen Karte nicht vorhanden.')
    resetView()
    return
  }
  const transfer = !flowId && !stepId && !edgeId && typeof handoffId === 'string'
    ? process.relations.find(item => item.id === handoffId && item.type === 'handoff') : undefined
  if (transfer) {
    const match = transferIndex.value.transfers.get(process.id)?.get(transfer.targetId)
    if (match && match.count > 1) {
      await openTransfer(process.id, transfer.targetId)
      return
    }
    if (match) {
      await router.replace({ path: route.path, query: { process: process.id, flow: match.firstId } })
      return
    }
  }
  selectedProcessId.value = process.id
  viewMode.value = 'workflow'
  await nextTick()
  if (flowId && typeof flowId === 'string') {
    if (selectedProcessFlows.value.some(flow => flow.id === flowId)) await focusFlow(flowId, true)
    else showNotice('error', 'Datenfluss nicht gefunden', 'Bitte wähle einen Datenfluss im Register.')
  } else if (stepId && typeof stepId === 'string') {
    if (!process.steps.some(step => step.id === stepId)) {
      showNotice('error', 'Schritt nicht gefunden', 'Bitte wähle eine Aktivität in der Ablaufübersicht.')
      return
    }
    selectStep(stepId, true)
    await revealDetails()
  } else if (edgeId && typeof edgeId === 'string') {
    if (!process.connections.some(edge => edge.id === edgeId)) {
      showNotice('error', 'Verbindung nicht gefunden', 'Wähle die Verbindung im Diagramm aus.')
      return
    }
    selectEdge(edgeId, true)
    await revealDetails()
  } else if (typeof handoffId === 'string') {
    // Ein Direktlink füllt nur das Formular aus. Erst das Absenden legt den Datenfluss an.
    if (transfer) {
      openRelationModal('data')
      newRelationTarget.value = transfer.targetId
      newRelationLabel.value = transfer.label
      newFlowDirection.value = 'internal'
    } else {
      showNotice('error', 'Übergabe nicht gefunden', 'Diese Verknüpfung ist in der aktuellen Karte nicht vorhanden.')
    }
    await router.replace({ path: route.path, query: { process: process.id } })
  }
}, { immediate: true })

watch(newFlowExternal, external => {
  if (external && newFlowDirection.value === 'internal') newFlowDirection.value = 'outbound'
})

watch(newRelationSource, (sourceId, previousId) => {
  const previous = processes.value.find(process => process.id === previousId)
  const source = processes.value.find(process => process.id === sourceId)
  if (newFlowOwner.value === previous?.owner) newFlowOwner.value = source?.owner ?? ''
  if (newFlowSourceSystem.value === previous?.name) newFlowSourceSystem.value = source?.name ?? ''
  if (newRelationTarget.value === sourceId) {
    newRelationTarget.value = processes.value.find(process => process.id !== sourceId)?.id ?? ''
  }
})

const relationSource = computed(() => processes.value.find(process => process.id === newRelationSource.value))
const editingRelation = computed(() => editingRelationId.value
  ? relationSource.value?.relations.find(item => item.id === editingRelationId.value) : undefined)
const duplicateRelations = computed(() => {
  if (editingRelationId.value || newRelationType.value === 'data') return []
  return relationSource.value?.relations.filter(item =>
    item.targetId === newRelationTarget.value && item.type === newRelationType.value) ?? []
})
const relationIncomplete = computed(() => {
  if (!relationSource.value || duplicateRelations.value.length) return true
  if (editingRelationId.value) {
    const next = newRelationLabel.value.trim()
    return !editingRelation.value || !next || next === editingRelation.value.label
  }
  const validTarget = newRelationTarget.value && newRelationTarget.value !== newRelationSource.value
  return newRelationType.value === 'data'
    ? (newFlowExternal.value || !validTarget) && !newFlowTargetSystem.value.trim()
    : !validTarget
})

async function selectProcess(id: string) {
  if (!id) return
  if (viewMode.value === 'workflow' && selectedProcessId.value !== id && !await finishEditing()) return
  showProcess(id)
}

function showProcess(id: string) {
  const changed = selectedProcessId.value !== id || viewMode.value !== 'workflow'
  selectedProcessId.value = id
  viewMode.value = 'workflow'
  if (changed) syncProcessRoute(id)
  if (designerFullscreen.value) return
  nextTick(() => {
    processHero.value?.focus({ preventScroll: true })
    processHero.value?.scrollIntoView({ block: 'start' })
  })
}

function openNewProcess() {
  newProcessName.value = ''
  newProcessOwner.value = ''
  newProcessLayer.value = 'core'
  newProcessDomain.value = ''
  createOpen.value = true
}

async function createProcess() {
  if (!newProcessName.value.trim() || !await finishEditing() || !createOpen.value) return
  const id = addProcess(
    newProcessName.value.trim(),
    newProcessOwner.value.trim(),
    newProcessLayer.value,
    newProcessDomain.value.trim()
  )
  showProcess(id)
  createOpen.value = false
}

function showNotice(type: 'success' | 'error', title: string, detail: string) {
  transferNotice.value = { type, title, detail }
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { transferNotice.value = null }, 6500)
}

function notifyNormalized() {
  showNotice('success', 'Text für BPMN angepasst', 'Nicht unterstützte Steuerzeichen wurden durch Umbrüche, Leerzeichen oder das Ersatzzeichen � ersetzt.')
}

function normalizeField(event: Event) {
  const field = event.target
  const singleLine = field instanceof HTMLInputElement && field.type === 'text'
  if (!(field instanceof HTMLTextAreaElement || singleLine)) return
  const clean = normalizeXmlInput(field.value, singleLine)
  if (clean === field.value) return
  // Vor v-model anpassen, damit Karte, Dokument und Undo denselben Text sehen.
  const { selectionStart, selectionEnd } = field
  field.value = clean
  field.setSelectionRange(selectionStart, selectionEnd)
  notifyNormalized()
}

function triggerBpmnImport() {
  bpmnInput.value?.click()
}

async function handleBpmnImport(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const result = parseBpmn(await readUtf8(file))
    if (!await finishEditing()) return
    const importedIds = addImportedProcesses(result.processes, result.document)
    resetFilters()
    if (importedIds.length === 1) showProcess(importedIds[0]!)
    else resetView()
    const count = importedIds.length === 1 ? 'Ein Prozess' : `${importedIds.length} Prozesse`
    const warning = result.warnings.length ? ` ${result.warnings[0]}` : ''
    const remaining = result.warnings.length - 1
    const more = remaining > 0 ? ` (+${remaining} weitere)` : ''
    showNotice('success', 'BPMN erfolgreich importiert', `${count} aus „${file.name}“ hinzugefügt.${warning}${more}`)
  } catch (error) {
    showNotice('error', 'BPMN-Import fehlgeschlagen', error instanceof Error ? error.message : 'Die Datei konnte nicht verarbeitet werden.')
  }
}

async function exportBpmnFile() {
  try {
    await flushDesigner()
    const exportedProcesses = viewMode.value === 'workflow' && selectedProcess.value ? [selectedProcess.value] : processes.value
    const single = exportedProcesses.length === 1 ? exportedProcesses[0] : undefined
    const nativeDocument = single && getBpmnDocument(single)
    const members = nativeDocument ? processes.value.filter(p => p.bpmnDocumentId === nativeDocument.id) : []
    // Auch vor der ersten Änderung die sichtbare, ggf. ergänzte Ansicht
    // exportieren. Die Datei in der lokalen Prozesskarte bleibt unverändert.
    const xml = nativeDocument && single
      ? exportBpmnDocument(designerDiagram(nativeDocument.xml, single.bpmnProcessRef || single.id).xml, members)
      : createBpmn(exportedProcesses)
    const contextName = exportedProcesses.length === 1 ? exportedProcesses[0]?.name ?? 'prozess' : 'prozesslandschaft'
    const fileName = `${contextName.toLowerCase().replace(/[^a-z0-9äöüß]+/gi, '-').replace(/^-|-$/g, '') || 'prozesslandschaft'}.bpmn`
    downloadText(fileName, xml, 'application/xml')
    showNotice('success', 'BPMN exportiert', nativeDocument
      ? 'Das zugehörige BPMN-Dokument wurde mit der aktuellen Governance exportiert.'
      : 'Die Prozessübersicht wurde als BPMN exportiert. Die JSON-Sicherung enthält auch Originaldokumente und Datenflüsse.')
  } catch (error) {
    showNotice('error', 'BPMN-Export fehlgeschlagen', error instanceof Error ? error.message : 'Der Export konnte nicht erstellt werden.')
  }
}

function handleBpmnSelection(id: string) {
  if (id && (id === selectedStepId.value || id === selectedEdgeId.value)) return
  if (id && stepIndex.value.has(id)) selectStep(id)
  else if (id && selectedProcess.value?.connections.some(edge => edge.id === id)) selectEdge(id)
  else if (selectedStepId.value || selectedEdgeId.value) selectStep('')
}

function handleBpmnChange(xml: string, processId = selectedProcessId.value, kind: 'fields' | 'structure' | 'replay' = 'structure') {
  const process = processes.value.find(item => item.id === processId)
  if (!process) throw new Error('Der zugehörige Prozess fehlt in der Karte.')
  const current = kind === 'fields' && getBpmnDocument(process)
  if (current) {
    // Bei einer Eingabe im Detailpanel enthält die Karte die Änderung bereits.
    setBpmnDocument(process, xml, current.processRefs)
  } else {
    const parsed = parseBpmn(xml, { allowEmpty: true })
    const document = setBpmnDocument(process, parsed.document.xml, parsed.document.processRefs)
    updateProcessesFromDocument(document.id, parsed.processes, kind === 'replay')
  }
  if (process === selectedProcess.value) lastLayoutXml.value = ''
}

async function tidyProcess(undo = false) {
  const process = selectedProcess.value
  const designer = bpmnDesigner.value
  if (!process || !designer?.ready || layoutBusy.value) return
  const request = new AbortController()
  layoutRequest = request
  layoutBusy.value = true
  try {
    await flushDesigner()
    if (request.signal.aborted) return
    const before = selectedBpmnXml.value
    const subProcess = designer.activeSubProcess()
    const current = await designer.currentXml()
    const arranged = undo ? lastLayoutXml.value
      : await (await import('~/utils/bpmnLayout')).layoutBpmnXml(current, subProcess || process.bpmnProcessRef || process.id, request.signal)
    if (request.signal.aborted || designer !== bpmnDesigner.value || !arranged) return
    await flushDesigner()
    if (request.signal.aborted || designer !== bpmnDesigner.value) return
    if (before !== selectedBpmnXml.value || subProcess !== designer.activeSubProcess()) {
      showNotice('error', 'Diagramm geändert', 'Bitte starte das Aufräumen für die aktuelle Version erneut.')
      return
    }
    if (!await designer.importXml(arranged, subProcess) || designer !== bpmnDesigner.value) return
    handleBpmnChange(arranged, process.id)
    if (!undo) lastLayoutXml.value = current
    showNotice('success', undo ? 'Layout wiederhergestellt' : subProcess ? 'Teilprozess aufgeräumt' : 'Prozess aufgeräumt',
      undo ? 'Das Diagramm entspricht dem Stand vor dem Aufräumen.' : 'Das Layout lässt sich bis zur nächsten Änderung rückgängig machen.')
  } catch (error) {
    if (request.signal.aborted) return
    showNotice('error', 'Layout fehlgeschlagen', error instanceof Error ? error.message : 'Das Diagramm konnte nicht angeordnet werden.')
  } finally {
    layoutRequest = undefined
    layoutBusy.value = false
  }
}

async function chooseProcessByName() {
  const process = processes.value.find(item => processLabels.value.get(item.id) === processPickerName.value)
  if (process) await selectProcess(process.id)
  else if (processPickerName.value.trim()) showNotice('error', 'Prozess nicht gefunden', 'Wähle einen Prozess aus den Suchvorschlägen.')
  processPickerName.value = processLabels.value.get(selectedProcessId.value) ?? ''
}

async function chooseProcess(event: Event) {
  const select = event.target as HTMLSelectElement
  await selectProcess(select.value)
  select.value = selectedProcessId.value
}

function changeDemoPreset(event: Event) {
  const value = (event.target as HTMLSelectElement).value as 'compact' | 'complex'
  const picker = event.target as HTMLSelectElement
  picker.value = ''
  if (processes.value.length && !confirm(`Alle Prozesse und Datenflüsse durch die ${value === 'complex' ? 'komplexe' : 'kompakte'} Demo ersetzen? Sichere deine Karte bei Bedarf zuerst.`)) return
  loadDemoPreset(value)
  resetFilters()
  resetView()
}

function deleteProcess() {
  const process = selectedProcess.value
  if (!process) return
  const detail = sharedDocument.value ? ' Der Prozess bleibt im gemeinsamen BPMN-Originaldokument enthalten.' : ''
  if (!confirm(`„${process.name}“ mit allen Verknüpfungen und ${selectedProcessFlows.value.length} Datenflüssen aus der Karte löschen?${detail}`)) return
  removeProcess(process.id)
  resetView()
  showNotice('success', 'Prozess entfernt', `„${process.name}“ wurde aus der Karte entfernt.`)
}

function clearDraft() {
  aiDraft.value = undefined
  aiMaterialized.value = undefined
  aiError.value = ''
}
watch([aiDescription, aiCompanyContext, localAssistant], clearDraft)

function openAiGenerator() {
  clearDraft()
  localAssistant.value = desktop
  aiOpen.value = true
}

async function transcribeRecording() {
  const blob = audio.value
  if (aiBusy.value || !blob) return
  const request = aiRequest = new AbortController()
  aiTranscribing.value = true
  aiError.value = ''
  try {
    const form = new FormData()
    const extension = blob.type.includes('mp4') ? 'mp4' : 'webm'
    form.append('audio', blob, `prozess-sprachnotiz.${extension}`)
    const path = localAssistant.value ? 'desktop/transcribe' : 'audio/transcriptions'
    const body = localAssistant.value ? await (await import('~/utils/localVoice')).voiceSamples(blob) : form
    if (request.signal.aborted) return
    const payload = await gateway<{ text: string }>('/api/orchestrator/v1/' + path, {
      method: 'POST', body, signal: request.signal, timeout: 180_000
    })
    if (request.signal.aborted) return
    const transcript = typeof payload?.text === 'string' ? payload.text.trim() : ''
    if (!transcript) {
      aiError.value = 'Die Sprachnotiz enthielt kein verwertbares Transkript.'
      return
    }
    discardRecording()
    aiDescription.value = aiDescription.value.trim() ? `${aiDescription.value.trim()}\n\n${transcript}` : transcript
  } catch (error) {
    if (!request.signal.aborted) aiError.value = serviceError(error, 'Die Sprachnotiz konnte nicht transkribiert werden.')
  } finally {
    if (aiRequest === request) aiTranscribing.value = false
  }
}

function closeAiGenerator() {
  discardRecording()
  aiRequest?.abort()
  aiRequest = undefined
  aiGenerating.value = false
  aiTranscribing.value = false
  aiOpen.value = false
}

async function generateAiProcess() {
  if (!canGenerate.value) return
  const request = aiRequest = new AbortController()
  aiGenerating.value = true
  clearDraft()
  try {
    const path = localAssistant.value ? 'desktop/draft' : 'processes/generate'
    const payload = await gateway<unknown>('/api/orchestrator/v1/' + path, {
      method: 'POST', signal: request.signal, timeout: 180_000,
      body: { description: aiDescription.value.trim(), company_context: aiCompanyContext.value.trim() || null }
    })
    if (request.signal.aborted) return
    const draft = processDraftSchema.parse(payload)
    aiMaterialized.value = materializeAiDraft(draft)
    aiDraft.value = draft
  } catch (error) {
    if (!request.signal.aborted) aiError.value = serviceError(error, 'Der KI-Entwurf konnte nicht erzeugt werden.')
  } finally {
    if (aiRequest === request) aiGenerating.value = false
  }
}

async function acceptAiDraft() {
  const draft = aiMaterialized.value
  if (!canGenerate.value || !draft || !await finishEditing() || draft !== aiMaterialized.value) return
  const ids = addImportedProcesses([draft.process], draft.document)
  if (ids[0]) showProcess(ids[0])
  closeAiGenerator()
  showNotice('success', 'KI-Entwurf übernommen', 'Der Prozess wurde als natives BPMN-Dokument angelegt und kann jetzt fachlich geprüft und bearbeitet werden.')
}

function recordingTime(seconds: number) {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function openRelationModal(type: ProcessRelationType = 'handoff') {
  editingRelationId.value = ''
  const source = selectedProcess.value ?? processes.value[0]
  newRelationSource.value = source?.id ?? ''
  newRelationTarget.value = processes.value.find((process) => process.id !== source?.id)?.id ?? ''
  newRelationType.value = newRelationTarget.value ? type : 'data'
  newRelationLabel.value = ''
  newFlowExternal.value = false
  newFlowSourceSystem.value = source?.name ?? ''
  newFlowTargetSystem.value = ''
  newFlowCategories.value = ''
  newFlowSensitivity.value = 'unclassified'
  newFlowDirection.value = 'outbound'
  newFlowAiRole.value = 'ai_input'
  newFlowToolId.value = ''
  newFlowOwner.value = source?.owner ?? ''
  newFlowControlStatus.value = 'review_required'
  relationOpen.value = true
}

function editProcessRelation(sourceId: string, relationId: string, draft = '') {
  const source = processes.value.find(process => process.id === sourceId)
  const relation = source?.relations.find(item => item.id === relationId)
  if (!relation) return
  editingRelationId.value = relation.id
  newRelationSource.value = sourceId
  newRelationTarget.value = relation.targetId
  newRelationType.value = relation.type
  newRelationLabel.value = draft.trim() ? draft : relation.label
  relationOpen.value = true
  nextTick(() => relationDescription.value?.focus())
}

function saveProcessRelation() {
  if (relationIncomplete.value) return
  if (editingRelationId.value) {
    if (renameProcessRelation(newRelationSource.value, editingRelationId.value, newRelationLabel.value)) {
      relationOpen.value = false
      showNotice('success', 'Beschreibung geändert', 'Die Verbindung ist in beiden Prozessen aktualisiert.')
    }
    return
  }
  if (newRelationType.value === 'data') {
    const flow = addDataFlow({
      label: newRelationLabel.value.trim() || 'Neuer Datenfluss',
      sourceProcessId: newRelationSource.value,
      targetProcessId: newFlowExternal.value ? undefined : newRelationTarget.value || undefined,
      sourceSystem: newFlowSourceSystem.value.trim() || dataFlowProcessLabel(newRelationSource.value),
      targetSystem: newFlowTargetSystem.value.trim(),
      aiToolId: newFlowToolId.value || undefined,
      dataCategories: newFlowCategories.value.split(',').map((item) => item.trim()).filter(Boolean),
      sensitivity: newFlowSensitivity.value,
      direction: newFlowDirection.value,
      aiRole: newFlowAiRole.value,
      isExternal: newFlowExternal.value,
      owner: newFlowOwner.value.trim(),
      controlStatus: newFlowControlStatus.value,
      controlNote: '',
      linkedPolicyIds: [],
      linkedGuardrailIds: [],
      monitoringStatus: 'not_connected'
    })
    if (!flow) return
    relationOpen.value = false
    if (viewMode.value === 'workflow') {
      if (selectedProcessFlows.value.some(item => item.id === flow.id)) void focusFlow(flow.id)
      else void router.replace({ path: route.path, query: { process: flow.sourceProcessId, flow: flow.id } })
    }
    showNotice('success', 'Datenfluss gespeichert', 'Der Datenfluss ist in Karte, Prozessansicht und Gap-Analyse verfügbar.')
    return
  }
  if (!newRelationTarget.value || newRelationSource.value === newRelationTarget.value) return
  const relation = addProcessRelation(
    newRelationSource.value,
    newRelationTarget.value,
    newRelationType.value,
    newRelationLabel.value.trim()
  )
  if (!relation) return
  relationOpen.value = false
  showNotice('success', 'Prozesszusammenhang gespeichert', 'Die Verbindung ist in beiden Prozessen sichtbar.')
}

function deleteDataFlow(id: string) {
  if (!confirm('Diesen Datenfluss entfernen?')) return
  removeDataFlow(id)
  if (selectedProcessFlowId.value === id) {
    selectedProcessFlowId.value = selectedProcessFlows.value[0]?.id ?? ''
    if (viewMode.value === 'workflow') syncProcessRoute(selectedProcessId.value)
  }
}

function deleteProcessRelation(sourceId: string, relationId: string) {
  if (!confirm('Diesen Prozesszusammenhang entfernen?')) return
  removeProcessRelation(sourceId, relationId)
}

function selectStep(id: string, fromRoute = false) {
  selectedStepId.value = id
  selectedEdgeId.value = ''
  if (!fromRoute) syncProcessRoute(selectedProcessId.value, id ? { step: id } : undefined)
}

function selectEdge(id: string, fromRoute = false) {
  selectedEdgeId.value = id
  selectedStepId.value = ''
  if (!fromRoute) syncProcessRoute(selectedProcessId.value, { edge: id })
}

// Auch Löschen über die BPMN-Palette oder die Tastatur berücksichtigen.
watch([selectedStep, selectedEdge], () => {
  if ((selectedStepId.value && !selectedStep.value) || (selectedEdgeId.value && !selectedEdge.value)) selectStep('')
})

function deleteEdge() {
  if (!selectedEdge.value || !confirm('Diese Verbindung löschen?')) return
  if (bpmnDesigner.value?.removeElement(selectedEdge.value.id)) selectStep('')
  else showNotice('error', 'Verbindung konnte nicht gelöscht werden', 'Bitte warte, bis der Designer geladen ist.')
}

function deleteStep() {
  if (!selectedStep.value) return
  const nested = selectedProcess.value?.steps.some(item => item.parentSubProcessId === selectedStepId.value)
  const question = nested
    ? `Teilprozess „${selectedStep.value.title}“ einschließlich aller enthaltenen Schritte und Verbindungen löschen?`
    : `Prozessschritt „${selectedStep.value.title}“ löschen?`
  const count = boundaryEvents.value.size
  const attached = count ? ' Dabei ' + (count === 1 ? 'entfällt auch ein Randereignis.' : 'entfallen auch ' + count + ' Randereignisse.') : ''
  if (!confirm(question + attached + ' Bei einem direkten Ablauf werden Vorgänger und Nachfolger verbunden. Datenflüsse bleiben am Prozess erhalten.')) return
  if (bpmnDesigner.value?.removeElement(selectedStep.value.id)) selectStep('')
  else showNotice('error', 'Schritt konnte nicht gelöscht werden', 'Bitte warte, bis der Designer geladen ist.')
}

function stepTitle(id?: string) {
  return (id && stepIndex.value.get(id)?.title) || 'Unbekannter Schritt'
}

const statusLabel = (status: string) => status === 'active' ? 'Produktiv' : status === 'pilot' ? 'Pilot' : 'Geplant'
onMounted(() => {
  window.addEventListener('pagehide', closeAiGenerator)
})
onBeforeUnmount(() => {
  if (noticeTimer) clearTimeout(noticeTimer)
  layoutRequest?.abort()
  aiRequest?.abort()
  window.removeEventListener('pagehide', closeAiGenerator)
})
</script>

<template>
  <div class="process-page">
    <header class="page-head" :inert="!!expandedWorkspace">
      <div>
        <h1>Prozesslandkarte</h1>
        <a v-if="viewMode === 'landscape' && processes.length" class="process-jump tool-link" href="#prozesse">Direkt zu den Prozessen ↓</a>
        <a v-else-if="viewMode === 'workflow'" class="process-jump tool-link" href="#designer">Direkt zum Designer ↓</a>
      </div>
      <div class="page-actions" data-process-tour="process-actions">
        <button class="button-secondary process-tour-button" :disabled="!storageLoaded" @click="processTour?.start()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M9.7 9a2.5 2.5 0 0 1 4.8 1c0 2-2.5 2.1-2.5 4M12 18h.01"/></svg>
          {{ viewMode === 'workflow' ? 'Designer-Tour' : 'Prozess-Tour' }}
        </button>
        <button class="button-secondary" :disabled="!storageLoaded" @click="triggerBpmnImport">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/></svg>
          BPMN importieren
        </button>
        <button class="button-secondary" :disabled="!storageLoaded || !processes.length" @click="exportBpmnFile">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 15V3M7 8l5-5 5 5"/><path d="M5 21h14"/></svg>
          BPMN exportieren
        </button>
        <button class="ai-create-button" :disabled="!storageLoaded" data-process-tour="ai-create" @click="openAiGenerator">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3v3M5.6 5.6l2.1 2.1M3 12h3M18 12h3M16.3 7.7l2.1-2.1"/><rect x="7" y="8" width="10" height="11" rx="3"/><path d="M10 13h.01M14 13h.01M10 16h4"/></svg>
          Mit KI erstellen
        </button>
        <button :disabled="!storageLoaded" @click="openNewProcess">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
          Prozess hinzufügen
        </button>
        <input ref="bpmnInput" class="file-input" type="file" accept=".bpmn,.xml,application/xml,text/xml" @change="handleBpmnImport" />
      </div>
    </header>

    <ProcessStorage :designer-error="!!bpmnDesigner?.saveError" :editing-label="!!bpmnDesigner?.editingLabel" :inert="!!expandedWorkspace"
      :flush-changes="flushDesigner" @reset="resetFilters(); resetView()" />
    <section class="process-viewbar card" :inert="!!expandedWorkspace">
      <div class="view-tabs" data-process-tour="view-modes">
        <button :aria-pressed="viewMode === 'landscape'" :class="{ active: viewMode === 'landscape' }" @click="returnToLandscape">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
          Prozesslandschaft
        </button>
        <button :aria-pressed="viewMode === 'workflow'" :class="{ active: viewMode === 'workflow' }" :disabled="!selectedProcess" @click="selectProcess(selectedProcessId)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="5" cy="12" r="2"/><circle cx="19" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 12h4a4 4 0 0 0 4-4V6M11 12a4 4 0 0 1 4 4v2"/></svg>
          Workflow-Designer
        </button>
      </div>
      <span v-if="viewMode === 'landscape'" class="view-context">
        <strong>Portfolio-Sicht</strong>
        BPMN-Export umfasst alle Prozesse
      </span>
      <div v-else class="process-picker" data-process-tour="process-picker">
        <label v-if="processes.length > 12" class="process-search-picker">
          <span>Prozess suchen</span>
          <input v-model="processPickerName" list="process-picker-options" placeholder="Name oder Bereich" @change="chooseProcessByName" />
          <datalist id="process-picker-options">
            <option v-for="process in processes" :key="process.id" :value="processLabels.get(process.id)">{{ process.domain }}</option>
          </datalist>
        </label>
        <select :value="selectedProcessId" class="process-select" aria-label="Prozess auswählen" @change="chooseProcess">
          <option v-for="process in processes" :key="process.id" :value="process.id">{{ processLabels.get(process.id) }} · {{ statusLabel(process.status) }}</option>
        </select>
        <span>{{ sharedDocument ? 'Export des gemeinsamen BPMN-Dokuments' : 'BPMN-Export umfasst diesen Prozess' }}</span>
      </div>
      <div class="demo-controls">
        <label class="demo-picker" data-process-tour="demo-presets">
          <span>Demo · {{ demoPreset === 'complex' ? 'Komplex' : demoPreset === 'compact' ? 'Kompakt' : 'angepasst' }}</span>
          <select :value="''" :disabled="!!storageProblem || !storageLoaded" @change="changeDemoPreset">
            <option disabled selected value="">Demo laden …</option>
            <option value="compact">Kompakte Demo laden</option>
            <option value="complex">Komplexe Demo laden</option>
          </select>
        </label>
      </div>
    </section>

    <p v-if="!storageLoaded" class="tool-message" role="status">Lokale Prozesskarte wird geladen …</p>
    <section v-else-if="!processes.length" class="tool-empty card">
      <h2>Deine Karte ist leer</h2>
      <p class="tool-note">Beginne mit einem Geschäftsprozess oder übernimm ein bestehendes BPMN-Dokument.</p>
      <div class="tool-actions">
        <button :disabled="!storageLoaded" @click="openNewProcess">Prozess hinzufügen</button>
        <button class="button-secondary" :disabled="!storageLoaded" @click="triggerBpmnImport">BPMN importieren</button>
      </div>
    </section>
    <ProcessLandscape
      v-else-if="viewMode === 'landscape'"
      :processes="processes"
      :data-flows="dataFlows"
      :flow-labels="flowLabels"
      :tools="tools"
      @open-process="selectProcess"
      @create-relation="openRelationModal"
      @edit-relation="editProcessRelation"
      @remove-relation="deleteProcessRelation"
      @update-data-flow="updateDataFlow"
      @remove-data-flow="deleteDataFlow"
    />

    <template v-if="viewMode === 'workflow' && selectedProcess">
      <section ref="processHero" tabindex="-1" class="process-hero" :inert="designerFullscreen">
        <div class="process-heading">
          <div class="process-symbol">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 6h16M4 12h10M4 18h16"/><circle cx="17" cy="12" r="3"/></svg>
          </div>
          <div>
            <div class="process-name-line">
              <h2>{{ selectedProcess.name }}</h2>
              <select v-model="selectedProcess.status" aria-label="Prozessstatus" class="status-select" :class="`status-select--${selectedProcess.status}`" @change="markCustom">
                <option value="active">Produktiv</option>
                <option value="pilot">Pilot</option>
                <option value="planned">Geplant</option>
              </select>
            </div>
            <p v-if="selectedProcess.description">{{ selectedProcess.description }}</p>
            <span>Verantwortlich · <strong>{{ selectedProcess.owner || 'Noch nicht zugewiesen' }}</strong> {{ selectedProcess.volume ? ' · ' + selectedProcess.volume : '' }}</span>
            <details class="process-metadata">
              <summary data-process-tour="process-hero">Prozessdetails bearbeiten</summary>
              <div class="process-classification" @input.capture="normalizeField">
                <label><span>Prozessname</span><input v-model="selectedProcess.name" @input="markCustom" @change="selectedProcess.name = selectedProcess.name.trim() || 'Unbenannter Prozess'" /></label>
                <label><span>Prozessverantwortung</span><input v-model="selectedProcess.owner" @input="markCustom" /></label>
                <label><span>Beschreibung</span><textarea v-model="selectedProcess.description" rows="2" @input="markCustom" /></label>
                <label><span>Volumen</span><input v-model="selectedProcess.volume" placeholder="z. B. 100 / Monat" @input="markCustom" /></label>
              <label>
                <span>Federführende Abteilung</span>
                <input v-model="selectedProcess.domain" placeholder="z. B. Customer Operations" @input="markCustom" />
              </label>
              <label>
                <span>Prozessebene</span>
                <select v-model="selectedProcess.landscapeLayer" @change="markCustom">
                  <option value="management">Steuerungsprozess</option>
                  <option value="core">Kernprozess</option>
                  <option value="support">Unterstützungsprozess</option>
                </select>
              </label>
              </div>
              <button class="button-danger" @click="deleteProcess">Prozess löschen</button>
            </details>
          </div>
        </div>

        <div class="process-metrics">
          <div><strong>{{ metricPercent(selectedMetrics.automationRate, selectedMetrics.activities) }}</strong><span>Automatisierung</span></div>
          <div><strong>{{ metricPercent(selectedMetrics.aiShare, selectedMetrics.activities) }}</strong><span>KI-Anteil</span></div>
          <div><strong>{{ metricPercent(selectedMetrics.automationPotential, selectedMetrics.manualActivities) }}</strong><span>Potenzial</span></div>
          <div><strong>{{ selectedProcessFlows.length }}</strong><span>Datenflüsse</span></div>
          <div><strong>{{ processReviewOpen ? '–' : selectedProcessGaps.length }}</strong><span>Datenflusslücken</span></div>
          <div><strong>{{ metricPercent(selectedMetrics.humanOversight, selectedMetrics.aiActivities) }}</strong><span>KI mit Freigabe</span></div>
        </div>
      </section>

      <section id="designer" ref="designerWorkspace" tabindex="-1" class="map-layout designer-workspace" :class="{ 'map-layout--detail': selectedStep || selectedEdge, 'is-fullscreen': designerFullscreen }">
        <div class="map-column">
          <article class="card map-card">
            <div class="map-head">
              <div>
                <p class="section-kicker">Visueller Prozessaufbau</p>
                <h2>Workflow-Designer</h2>
              </div>
              <div class="designer-actions">
                <span class="map-legend" aria-label="Ausführungsarten im Prozess">
                  <span class="mode-legend mode-legend--manual"><i /><span class="mode-long">Manuell</span><span class="mode-short">MAN</span><b>{{ designerExecutionCounts.manual }}</b></span>
                  <span class="mode-legend mode-legend--automation"><i /><span class="mode-long">Technisch automatisiert</span><span class="mode-short">AUT</span><b>{{ designerExecutionCounts.rule_automated }}</b></span>
                  <span class="mode-legend mode-legend--ai-assisted"><i /><span class="mode-long">KI-assistiert</span><span class="mode-short">KI+</span><b>{{ designerExecutionCounts.ai_assisted }}</b></span>
                  <span class="mode-legend mode-legend--ai-autonomous"><i /><span class="mode-long">KI-autonom</span><span class="mode-short">KI AUTO</span><b>{{ designerExecutionCounts.ai_autonomous }}</b></span>
                </span>
                <div class="designer-tool-buttons" data-process-tour="designer-tools" role="group" aria-label="Designer-Werkzeuge">
                  <button class="button-secondary designer-icon-button" aria-label="BPMN-Änderung rückgängig machen"
                    title="BPMN-Änderung rückgängig machen" :disabled="layoutBusy || !bpmnDesigner?.canUndo" @click="bpmnDesigner?.replay('undo')">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5v7h7M4 12l5-5a7 7 0 1 1 1 11"/></svg>
                  </button>
                  <button class="button-secondary designer-icon-button" aria-label="BPMN-Änderung wiederholen"
                    title="BPMN-Änderung wiederholen" :disabled="layoutBusy || !bpmnDesigner?.canRedo" @click="bpmnDesigner?.replay('redo')">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 5v7h-7M20 12l-5-5a7 7 0 1 0-1 11"/></svg>
                  </button>
                  <button class="button-secondary designer-icon-button" aria-label="Diagramm vergrößern" title="Vergrößern" :disabled="!bpmnDesigner?.ready" @click="bpmnDesigner?.zoom(1.3)">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 12h16M12 4v16"/></svg>
                  </button>
                  <button class="button-secondary designer-icon-button" aria-label="Diagramm verkleinern" title="Verkleinern" :disabled="!bpmnDesigner?.ready" @click="bpmnDesigner?.zoom(1 / 1.3)">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 12h16"/></svg>
                  </button>
                  <button class="button-secondary designer-icon-button" aria-label="Gesamtes Diagramm anzeigen" title="Gesamtes Diagramm anzeigen" :disabled="!bpmnDesigner?.ready" @click="bpmnDesigner?.fitView()">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/><rect x="7" y="8" width="10" height="8" rx="1"/></svg>
                  </button>
                  <span v-if="layoutBusy" role="status">Diagramm wird angeordnet …</span>
                  <button class="button-secondary designer-icon-button" aria-label="BPMN aufräumen" title="BPMN automatisch anordnen" :disabled="layoutBusy || !bpmnDesigner?.ready" @click="tidyProcess()">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><path d="M6 9v9h9M9 6h9v9"/></svg>
                  </button>
                  <button v-if="lastLayoutXml" class="button-secondary" :disabled="layoutBusy || !bpmnDesigner?.ready" @click="tidyProcess(true)">Layout rückgängig</button>
                  <button class="button-secondary designer-icon-button" :aria-label="designerFullscreen ? 'Vollbild beenden' : 'Designer im Vollbild öffnen'" :title="designerFullscreen ? 'Vollbild beenden (Esc)' : 'Designer im Vollbild öffnen'" @click="toggleDesignerFullscreen">
                    <svg v-if="!designerFullscreen" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/></svg>
                    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 8h5V3M21 8h-5V3M3 16h5v5M21 16h-5v5"/></svg>
                  </button>
                </div>
              </div>
            </div>

            <div class="designer-step-strip" data-process-tour="workflow-builder" aria-label="Ablaufübersicht und Schrittauswahl">
              <div class="step-strip-intro">
                <strong>Ablaufübersicht</strong>
                <span>{{ designerActivities.length }} Aktivitäten · Schritt wählen zum Bearbeiten</span>
              </div>
              <div class="step-strip-list">
                <button
                  v-for="(step, index) in designerActivities"
                  :key="step.id"
                  :class="[`step-strip-item--${step.executionMode.replace('_', '-')}`, { active: selectedStepId === step.id, 'has-human': step.humanApproval }]"
                  :title="[step.parentSubProcessId && stepTitle(step.parentSubProcessId), step.title, executionModeMeta[step.executionMode].label].filter(Boolean).join(' · ')"
                  @click="focusStep(step.id)"
                >
                  <i />
                  <span>
                    <small>{{ String(index + 1).padStart(2, '0') }} · {{ step.parentSubProcessId ? 'Im Teilprozess' : activityTypeLabel(step) }}</small>
                    <strong>{{ step.title }}</strong>
                  </span>
                  <em>{{ executionModeMeta[step.executionMode].shortLabel }}</em>
                  <em v-if="step.executionMode === 'manual' && step.automationPotential !== 'none'" class="potential-flag" :title="step.automationPotential === 'full' ? 'Voll automatisierbar' : 'Teilweise automatisierbar'">↗</em>
                  <em v-if="step.humanApproval" class="human-flag" title="Manuelle Freigabe erforderlich">✓ Human</em>
                  <em v-if="stepFlowIssues(step.id).length" class="data-gap-flag" :title="`Datenfluss-Lücken: ${stepFlowIssues(step.id).join(', ')}`">! Daten</em>
                </button>
              </div>
            </div>

            <ClientOnly>
              <BpmnDesigner
                :key="selectedProcess.id"
                ref="bpmnDesigner"
                :process-id="selectedProcess.id"
                :process-ref="selectedProcess.bpmnProcessRef || selectedProcess.id"
                :linked-process-refs="linkedProcessRefs"
                :xml="selectedBpmnXml"
                :selected-element-id="selectedStepId || selectedEdgeId"
                :governance-steps="selectedProcess.steps"
                @selected="handleBpmnSelection"
                :commit="handleBpmnChange"
                @normalized="notifyNormalized"
              />
              <template #fallback><div class="canvas-loading">Workflow-Designer wird geladen …</div></template>
            </ClientOnly>

            <div v-if="selectedPoolRef" class="tool-head pool-info" role="status">
              <template v-if="poolProcess">
                <p>Der Pool gehört zum Prozess „{{ poolProcess.name }}“. Zum Entfernen zuerst unter <strong>Prozessdetails bearbeiten</strong> den Prozess aus der Karte löschen.</p>
                <button v-if="poolProcess.id !== selectedProcess.id" class="button-secondary" @click="selectProcess(poolProcess.id)">Zugehörigen Prozess öffnen</button>
              </template>
              <template v-else>
                <p>Dieser Pool ist nur im BPMN-Dokument enthalten. Übernimm ihn, um Schritte und Datenflüsse in der Prozesskarte zu pflegen.</p>
                <button class="button-secondary" :disabled="layoutBusy" @click="attachSelectedPool">Pool in Karte aufnehmen</button>
              </template>
            </div>

            <div class="map-insight">
              <span class="insight-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>
              </span>
              <div>
                <strong>{{ selectedProcessFlows.length }} {{ selectedProcessFlows.length === 1 ? 'Datenfluss' : 'Datenflüsse' }} dokumentiert</strong>
                <p aria-live="polite">
                  <PendingLabel :pending="processReviewOpen && reviewPending" message="Policy-Abgleich läuft …">
                    {{ selectedProcessExternalFlows }} extern · {{ processReviewOpen && !reviewPending ? 'bisher ' : '' }}{{ selectedProcessOpenFlows }} mit Prüfbedarf · {{ selectedProcessGaps.length }} {{ selectedProcessGaps.length === 1 ? 'offene Maßnahme' : 'offene Maßnahmen' }}
                  </PendingLabel>
                </p>
                <MapReviewNotice v-if="processReviewOpen && !reviewPending" />
              </div>
            </div>
          </article>

        </div>

        <aside v-if="selectedStep || selectedEdge" ref="stepPanel" tabindex="-1" aria-label="Details bearbeiten" class="card detail-panel" @input.capture="normalizeField">
          <p v-if="!bpmnDesigner?.ready" class="tool-message" role="status">
            {{ bpmnDesigner?.loadError ? 'Bearbeitung nicht verfügbar. Prüfe das Diagramm.' : 'Die Detailfelder werden mit dem Diagramm geladen …' }}
          </p>
          <div v-else-if="!bpmnDesigner.hasElement(selectedStepId || selectedEdgeId)" class="tool-message tool-message--warn">
            Dieses Element fehlt in der Diagrammansicht. Prüfe das BPMN-Dokument vor der Bearbeitung.
            <button type="button" class="button-ghost" @click="selectStep('')">Details schließen</button>
          </div>
          <template v-else-if="selectedStep">
          <div class="detail-head">
            <div>
              <p class="section-kicker">Prozessschritt konfigurieren</p>
              <h2>{{ selectedStep.title }}</h2>
            </div>
            <div class="detail-actions">
              <span v-if="saveLabel" class="autosave" :class="{ 'is-pending': bpmnDesigner?.editingLabel || savePending }">{{ saveLabel }}</span>
              <button class="delete-icon" aria-label="Details schließen" @click="selectStep('')">×</button>
              <button class="delete-icon" title="Prozessschritt löschen" @click="deleteStep">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6"/></svg>
              </button>
            </div>
          </div>

          <button v-if="selectedStep.parentSubProcessId" class="button-secondary parent-step" @click="focusStep(selectedStep.parentSubProcessId)">
            Zum Teilprozess · {{ stepTitle(selectedStep.parentSubProcessId) }}
          </button>
          <div v-if="selectedStep.boundary" class="boundary-detail">
            <p>{{ selectedStep.boundary.cancelActivity ? 'Dieses Randereignis unterbricht die Aktivität.' : 'Die Aktivität läuft nach dem Randereignis weiter.' }}</p>
            <p v-if="timer" :tabindex="timer.length > 60 ? 0 : undefined">{{ timer }}</p>
            <button type="button" class="button-secondary parent-step" @click="focusStep(selectedStep.boundary.attachedToRef)">
              Zur Aktivität · {{ stepTitle(selectedStep.boundary.attachedToRef) }}
            </button>
          </div>
          <button v-for="[id, title] in boundaryEvents" :key="id" type="button" class="button-secondary parent-step" @click="focusStep(id)">
            Zum Randereignis · {{ title }}
          </button>
          <p v-if="isBpmnActivity(selectedStep) && governanceIssues(selectedStep).length" class="tool-message tool-message--warn">{{ governanceIssues(selectedStep).join(' · ') }}</p>
          <div class="form-grid">
            <label class="field"><span>BPMN-Element</span>
              <input :value="selectedStep.bpmnElementType.replace('bpmn:', '')" disabled />
            </label>
            <label class="field"><span>Risikostufe</span>
              <select v-model="selectedStep.risk">
                <option v-for="(label, value) in processFieldOptions.risk" :key="value" :value="value">{{ label }}</option>
              </select>
            </label>
            <label class="field execution-field" :class="`execution-field--${selectedStep.executionMode.replace('_', '-')}`"><span>Aktuelle Ausführung</span>
              <select v-model="selectedStep.executionMode">
                <option v-for="(label, value) in processFieldOptions.executionMode" :key="value" :value="value">{{ label }}</option>
              </select>
            </label>
            <label class="field"><span>Automatisierungspotenzial</span>
              <select v-model="selectedStep.automationPotential">
                <option v-for="(label, value) in processFieldOptions.automationPotential" :key="value" :value="value">{{ label }}</option>
              </select>
            </label>
            <label class="field field--full"><span>Bezeichnung</span><textarea v-model="selectedStep.title" rows="2" /></label>
            <label class="field field--full"><span>Beschreibung</span><textarea v-model="selectedStep.description" rows="3" /></label>
            <label class="field"><span>Verantwortlich</span><input v-model="selectedStep.owner" /></label>
            <label class="field"><span>Bereich</span><input v-model="selectedStep.department" /></label>
            <label class="toggle-field">
              <span><strong>Human-in-the-Loop <em v-if="selectedStep.humanApproval" class="active-info-tag">Aktiv</em></strong><small>Manuelle Prüfung erforderlich</small></span>
              <input v-model="selectedStep.humanApproval" type="checkbox" />
              <i />
            </label>
            <label class="field field--full"><span>Kontrollmaßnahme</span><textarea v-model="selectedStep.control" rows="2" /></label>
          </div>

          <div v-if="isBpmnActivity(selectedStep)" class="data-flow-editor">
            <div class="data-flow-editor__head" data-process-tour="data-flow">
              <div>
                <p class="section-kicker">Governance am Datenstrom</p>
                <h3>Verknüpfte Datenflüsse</h3>
              </div>
              <span class="flow-status" :class="{
                'flow-status--gap': stepFlowIssues(selectedStep.id).length || (!selectedStepFlows.length && isAiDataFlowStep(selectedStep)),
                'flow-status--complete': selectedStepFlows.length && !stepFlowIssues(selectedStep.id).length && !selectedStepFlows.some(flow => reviewFor(flow).unchecked)
              }">
                {{ selectedStepFlows.length ? (selectedStepFlows.length === 1 ? '1 Datenfluss' : selectedStepFlows.length + ' Datenflüsse') : 'Nicht dokumentiert' }}
              </span>
            </div>
            <div v-if="selectedStepFlows.length" class="step-flow-list">
              <button v-for="flow in selectedStepFlows.slice(0, 5)" :key="flow.id" type="button" @click="focusFlow(flow.id)">
                <span><strong>{{ flowLabels.get(flow.id) }}</strong><small>{{ flow.sourceSystem }} → {{ flow.targetSystem || dataFlowProcessLabel(flow.targetProcessId) }}</small></span>
                <i :class="`is-${flow.controlStatus}`">{{ dataSensitivityLabel[flow.sensitivity] }} · {{ dataFlowControlLabel[flow.controlStatus] }}</i>
              </button>
            </div>
            <div v-else class="step-flow-empty">Mit dieser Aktivität ist noch kein Datenfluss verknüpft.</div>
            <button v-if="selectedStepFlows.length > 5" type="button" class="button-secondary add-step-flow" @click="showStepFlows(selectedStep.id)">Alle {{ selectedStepFlows.length }} Datenflüsse anzeigen</button>
            <button type="button" class="button-secondary add-step-flow" @click="createFlowForStep(selectedStep)">+ Datenfluss verknüpfen</button>
            <p class="guardrail-scope">Hier wird nur verknüpft. Quelle, Ziel, Sensitivität, Policies und Guardrails werden unten im gemeinsamen Register gepflegt und bleiben dadurch in allen Sichten konsistent.</p>
            <div v-if="stepFlowIssues(selectedStep.id).length" class="data-flow-gaps"><strong>Offen</strong><span v-for="gap in stepFlowIssues(selectedStep.id)" :key="gap">{{ gap }}</span></div>
          </div>

          <div class="tool-assignment">
            <div class="assignment-head">
              <div><h3>KI-Tools zuweisen</h3><span>{{ selectedStep.toolIds.length }} ausgewählt</span></div>
            </div>
            <div class="category-filter" role="group" aria-label="Werkzeuge nach Kategorie filtern">
              <button v-for="category in categories" :key="category" :aria-pressed="toolFilter === category" :class="{ active: toolFilter === category }" @click="toolFilter = category">{{ category }}</button>
            </div>
            <div class="tool-list">
              <label v-for="tool in filteredTools" :key="tool.id" class="tool-option" :class="{ 'tool-option--selected': selectedStep.toolIds.includes(tool.id) }">
                <input type="checkbox" :checked="selectedStep.toolIds.includes(tool.id)" @change="toggleTool(selectedStep, tool.id)" />
                <span class="tool-logo" :style="{ background: 'color-mix(in srgb, ' + tool.color + ' 76%, black)' }">{{ tool.initials }}</span>
                <span class="tool-info"><strong>{{ tool.name }}</strong><small>{{ tool.vendor }} · {{ tool.category }}</small></span>
                <span class="tool-status" :class="`tool-status--${tool.status}`">{{ statusLabel(tool.status) }}</span>
                <span class="custom-check">✓</span>
              </label>
            </div>
          </div>
          </template>

          <template v-else-if="selectedEdge">
            <div class="detail-head">
              <div>
                <p class="section-kicker">Workflow-Logik</p>
                <h2>Verbindung bearbeiten</h2>
              </div>
              <span v-if="saveLabel" class="autosave" :class="{ 'is-pending': bpmnDesigner?.editingLabel || savePending }">{{ saveLabel }}</span>
              <button class="delete-icon" aria-label="Details schließen" @click="selectStep('')">×</button>
            </div>
            <div class="edge-editor">
              <div class="edge-route">
                <span class="edge-node"><small>Von</small><strong>{{ stepTitle(selectedEdge?.source) }}</strong></span>
                <span class="edge-route-line"><i />→</span>
                <span class="edge-node"><small>Nach</small><strong>{{ stepTitle(selectedEdge?.target) }}</strong></span>
              </div>
              <label class="field"><span>Bedingung</span>
                <select v-model="selectedEdge.condition">
                  <option v-for="(label, value) in processFieldOptions.condition" :key="value" :value="value">{{ label }}</option>
                </select>
              </label>
              <label class="field"><span>Beschriftung</span><textarea v-model="selectedEdge.label" rows="2" placeholder="z. B. Freigegeben" /></label>
              <div class="logic-hint">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>
                <p>Die Bedingung dokumentiert die Verzweigung in safAIr. Sie ändert keine ausführbaren BPMN-Ausdrücke.</p>
              </div>
              <button class="button-danger edge-delete" @click="deleteEdge()">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14"/></svg>
                Verbindung löschen
              </button>
            </div>
          </template>
        </aside>
      </section>

      <article class="card responsibility-card" :inert="designerFullscreen">
        <div class="map-head governance-head">
          <div><p class="section-kicker">Governance-Nachweis</p><h2>{{ governanceView === 'dataflows' ? 'Daten & KI-Flüsse' : 'Verantwortungsmatrix' }}</h2></div>
          <button v-if="governanceView === 'dataflows'" class="button-secondary" @click="openRelationModal('data')">Datenfluss anlegen</button>
          <div class="governance-tabs" data-process-tour="responsibility" role="group" aria-label="Governance-Sicht wählen">
            <button :aria-pressed="governanceView === 'dataflows'" :class="{ active: governanceView === 'dataflows' }" @click="governanceView = 'dataflows'">Daten & KI-Flüsse <span>{{ selectedProcessFlows.length }}</span></button>
            <button :aria-pressed="governanceView === 'responsibility'" :class="{ active: governanceView === 'responsibility' }" @click="governanceView = 'responsibility'">Verantwortung</button>
          </div>
        </div>
        <div v-if="governanceView === 'dataflows'" class="data-flow-register">
          <div v-if="!selectedProcessFlows.length" class="data-flow-empty">
            <strong>Noch keine Daten- oder KI-Flüsse</strong>
            <span>Lege einen schlanken, zentralen Datenfluss an. Er erscheint anschließend automatisch in der Prozesskarte und Portfolioanalyse.</span>
          </div>
          <template v-else>
            <ProcessFlowList ref="flowList" :key="selectedProcessId" :process-id="selectedProcessId"
              :flows="selectedProcessFlows" :selected="selectedProcessFlow" :activities="designerActivities"
              :process-labels="processLabels" :flow-labels="flowLabels" @open="focusFlow" />
            <div v-if="selectedProcessFlow" ref="flowPanel" tabindex="-1" aria-label="Datenfluss bearbeiten" class="flow-maintenance">
              <div class="flow-maintenance__head">
                <div>
                  <p class="section-kicker">Zentraler Datensatz</p>
                  <h3>{{ flowLabels.get(selectedProcessFlow.id) }}</h3>
                  <button v-if="selectedProcessFlows.length > 6" type="button" class="button-ghost" @click="flowList?.returnToRow()">In Liste zeigen</button>
                </div>
                <button class="delete-icon" aria-label="Datenfluss löschen" title="Datenfluss löschen" @click="deleteDataFlow(selectedProcessFlow.id)">×</button>
              </div>
              <DataFlowEditor :flow="selectedProcessFlow" :processes="processes"
                @update="updateProcessFlow" />
            </div>
          </template>
        </div>
        <div v-else class="responsibility-table">
          <div class="responsibility-row responsibility-row--head"><span>Prozessschritt</span><span>Verantwortlich</span><span>Kontrolle</span><span>Freigabe</span></div>
          <button v-for="step in selectedProcess.steps" :key="step.id" type="button" class="responsibility-row" @click="focusStep(step.id)">
            <strong>{{ step.title || 'Unbenannt' }}</strong>
            <span>{{ step.owner || 'Offen' }}</span>
            <span class="control-text">{{ step.control || 'Keine Kontrolle dokumentiert' }}</span>
            <span><i :class="step.humanApproval ? 'check-yes' : 'check-no'">{{ step.humanApproval ? '✓' : '–' }}</i></span>
          </button>
        </div>
      </article>
    </template>

    <dialog v-if="createOpen" v-modal aria-label="Geschäftsprozess hinzufügen" @cancel.prevent="createOpen = false" class="modal-backdrop" @click.self="createOpen = false">
      <form class="create-modal" @input.capture="normalizeField" @submit.prevent="createProcess">
        <div class="modal-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 9h8M8 13h5"/></svg></div>
        <h2>Geschäftsprozess hinzufügen</h2>
        <p>Lege einen neuen Prozess an. Schritte und KI-Tools kannst du anschließend direkt in der Prozesslandkarte ergänzen.</p>
        <label class="field"><span>Prozessname</span><input v-model="newProcessName" autofocus placeholder="z. B. Rechnungsverarbeitung" /></label>
        <label class="field"><span>Process Owner</span><input v-model="newProcessOwner" placeholder="z. B. Leitung Finance" /></label>
        <div class="modal-field-row">
          <label class="field"><span>Ebene der Prozesslandkarte</span>
            <select v-model="newProcessLayer">
              <option value="management">Steuerungsprozess</option>
              <option value="core">Kernprozess</option>
              <option value="support">Unterstützungsprozess</option>
            </select>
          </label>
          <label class="field"><span>Prozessdomäne</span><input v-model="newProcessDomain" placeholder="z. B. Finance" /></label>
        </div>
        <div class="modal-actions"><button type="button" class="button-secondary" @click="createOpen = false">Abbrechen</button><button :disabled="!newProcessName.trim()" type="submit">Prozess anlegen</button></div>
      </form>
    </dialog>

    <dialog v-if="aiOpen" v-modal aria-label="KI-Prozessassistent" @cancel.prevent="closeAiGenerator" class="modal-backdrop ai-modal-backdrop" @click.self="closeAiGenerator">
      <section class="create-modal ai-process-modal">
        <header class="ai-modal-head">
          <div>
            <p class="section-kicker">KI-Prozessassistent</p>
            <h2>Aus Beschreibung einen BPMN-Entwurf bauen</h2>
            <span v-if="localAssistant">Beschreibung, Kontext und Aufnahmen bleiben auf diesem Gerät. Die lokale KI schlägt aus Fließtext einen einfachen Ablauf vor. Für eine genaue Reihenfolge schreibe pro Zeile eine Tätigkeit und lass den Kontext leer.</span>
            <span v-else>Entwürfe und Transkriptionen nutzen OpenAI. Die Aufnahme bleibt bis zum Klick auf „Zur Transkription senden“ in diesem Fenster. Beim Generieren werden Beschreibung und Kontext übertragen.{{ desktop ? ' Dafür ist ein Schlüssel in den Einstellungen nötig.' : '' }}</span>
          </div>
          <button class="delete-icon" aria-label="Dialog schließen" @click="closeAiGenerator">×</button>
        </header>

        <div class="ai-modal-grid" :class="{ 'has-preview': aiMaterialized }">
          <div class="ai-prompt-column">
            <label v-if="desktop" class="field"><span>Verarbeitung</span>
              <select v-model="localAssistant" :disabled="aiBusy || recordingPhase !== 'idle'">
                <option :value="true">Auf diesem Gerät · offline</option>
                <option :value="false">OpenAI · Cloud</option>
              </select>
            </label>
            <label class="field"><span>Prozessbeschreibung</span>
              <textarea v-model="aiDescription" :readonly="aiBusy" aria-describedby="description-limit" rows="9" placeholder="Beschreibe Auslöser, Beteiligte, Arbeitsschritte, Entscheidungen, Systeme, Risiken und gewünschtes Ergebnis …" />
            </label>
            <small id="description-limit" :class="{ 'limit-exceeded': descriptionLength > descriptionLimit }">
              {{ descriptionLength.toLocaleString('de-DE') }} von {{ descriptionLimit.toLocaleString('de-DE') }} Zeichen · mindestens 20
            </small>
            <div class="speech-controls">
              <button v-if="recordingPhase === 'idle'" class="button-secondary" :disabled="aiBusy" @click="aiError = ''; startRecording()">Sprachnotiz aufnehmen</button>
              <span v-else-if="recordingPhase === 'pending'" role="status">Mikrofon wird angefragt …</span>
              <template v-else-if="recordingPhase === 'recording'">
                <span class="recording-state"><i /> Aufnahme <span class="recording-clock">{{ recordingTime(recordingSeconds) }} / 05:00</span></span>
                <button @click="stopRecording">Aufnahme stoppen</button>
              </template>
              <span v-else-if="recordingPhase === 'stopping'" role="status">Aufnahme wird beendet …</span>
              <template v-else>
                <audio ref="player" preload="none" :src="previewUrl" controls aria-label="Sprachnotiz anhören" />
                <span v-if="aiTranscribing" class="transcribing-state" role="status">Transkript wird erstellt …</span>
                <button v-else @click="transcribeRecording">{{ localAssistant ? 'Lokal transkribieren' : 'Zur Transkription senden' }}</button>
              </template>
              <button v-if="recordingPhase !== 'idle' && !aiTranscribing" class="button-secondary" @click="discardRecording(); aiError = ''">Verwerfen</button>
            </div>
            <label class="field"><span>Unternehmenskontext (optional)</span>
              <textarea v-model="aiCompanyContext" :readonly="aiBusy" aria-describedby="context-limit" rows="4" placeholder="Branche, Organisationsbereiche, Richtlinien oder eingesetzte Systeme" />
            </label>
            <small id="context-limit" :class="{ 'limit-exceeded': contextLength > contextLimit }">
              {{ contextLength.toLocaleString('de-DE') }} von {{ contextLimit.toLocaleString('de-DE') }} Zeichen
            </small>
            <p v-if="descriptionLength > descriptionLimit || contextLength > contextLimit" class="ai-error" role="alert">Bitte kürze die markierten Texte vor dem Generieren.</p>
            <ServiceAlert v-if="aiError" :message="aiError" class="ai-error" />
            <p v-else-if="recordingError" class="ai-error" role="alert">{{ recordingError }}</p>
            <button class="ai-generate" :disabled="!canGenerate" @click="generateAiProcess">
              {{ aiGenerating ? 'Entwurf wird validiert …' : 'BPMN-Entwurf generieren' }}
            </button>
          </div>

          <div v-if="aiMaterialized && aiDraft" class="ai-preview-column">
            <div class="ai-preview-head">
              <div><span>Prüfbarer Entwurf</span><strong>{{ aiDraft.name }}</strong></div>
              <span>{{ aiDraft.activities.length }} Elemente · {{ aiDraft.lanes.length }} Lanes</span>
            </div>
            <div class="ai-bpmn-preview">
              <ClientOnly><BpmnDesigner :xml="aiMaterialized.document.xml" readonly /></ClientOnly>
            </div>
            <div v-if="aiDraft.assumptions.length || aiDraft.warnings.length" class="draft-notes">
              <div v-if="aiDraft.assumptions.length"><strong>Annahmen</strong><ul><li v-for="item in aiDraft.assumptions" :key="item">{{ item }}</li></ul></div>
              <div v-if="aiDraft.warnings.length" class="draft-warnings"><strong>Warnungen</strong><ul><li v-for="item in aiDraft.warnings" :key="item">{{ item }}</li></ul></div>
            </div>
            <div class="modal-actions ai-preview-actions">
              <button class="button-secondary" @click="clearDraft">Entwurf verwerfen</button>
              <button :disabled="!canGenerate" @click="acceptAiDraft">Entwurf übernehmen</button>
            </div>
          </div>
        </div>
      </section>
    </dialog>

    <dialog v-if="relationOpen" v-modal :aria-label="editingRelationId ? 'Verbindung bearbeiten' : 'Verknüpfung anlegen'" @cancel.prevent="relationOpen = false" class="modal-backdrop" @click.self="relationOpen = false">
      <form class="create-modal relation-modal" @input.capture="normalizeField" @submit.prevent="saveProcessRelation">
        <div class="modal-icon modal-icon--relation">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="5" cy="12" r="2"/><circle cx="19" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 12h4a4 4 0 0 0 4-4V6M11 12a4 4 0 0 1 4 4v2"/></svg>
        </div>
        <template v-if="editingRelationId">
          <h2>Verbindung bearbeiten</h2>
          <p>{{ processLabels.get(newRelationSource) }} → {{ processLabels.get(newRelationTarget) }}</p>
          <p>Aktuelle Beschreibung<br /><strong>{{ editingRelation?.label || 'Ohne Bezeichnung' }}</strong></p>
          <label class="field"><span>Neue Beschreibung</span>
            <textarea ref="relationDescription" v-model="newRelationLabel" rows="3" required />
          </label>
        </template>
        <template v-else>
          <h2>{{ newRelationType === 'data' ? 'Datenfluss anlegen' : 'Prozesszusammenhang anlegen' }}</h2>
          <p>{{ newRelationType === 'data' ? 'Dokumentiere Quelle, Ziel, Datentyp und Kontrolle als einen zentralen Datenfluss.' : 'Dokumentiere eine Übergabe, Steuerungsbeziehung oder Unterstützung zwischen zwei Geschäftsprozessen.' }}</p>
          <div class="relation-form-route">
            <ChoicePicker v-model="newRelationSource" :choices="connectionLabels" label="Quellprozess" filter-label="Quelle suchen" />
            <span>→</span>
            <label v-if="newRelationType === 'data' && newFlowExternal" class="field">
              <span>Zielprozess (nicht erforderlich)</span>
              <select disabled><option>Nur Zielsystem</option></select>
            </label>
            <ChoicePicker v-else v-model="newRelationTarget" :choices="connectionLabels" :exclude="newRelationSource"
              label="Zielprozess" filter-label="Ziel suchen"
              :empty-label="newRelationType === 'data' ? 'Nur Zielsystem' : !newRelationTarget ? 'Bitte Ziel wählen' : undefined" />
          </div>
          <p v-if="newRelationTarget && (newRelationType !== 'data' || !newFlowExternal)" class="relation-route-summary">
            {{ processLabels.get(newRelationSource) }} → {{ processLabels.get(newRelationTarget) }}
          </p>
          <label class="field relation-type-field"><span>Art des Zusammenhangs</span>
            <select v-model="newRelationType" :disabled="processes.length < 2">
              <option value="handoff">Übergabe – Ergebnis geht in den nächsten Prozess</option>
              <option value="governance">Governance – Vorgaben, Kontrolle oder Freigabe</option>
              <option value="support">Unterstützung – Fähigkeit oder Ressource bereitstellen</option>
              <option value="data">Datenfluss – Informationen oder Reporting übergeben</option>
            </select>
          </label>
          <label class="field"><span>Was wird übergeben oder bereitgestellt?</span><input v-model="newRelationLabel" placeholder="z. B. Freigegebene Kundendaten" /></label>
          <div v-if="duplicateRelations.length" class="existing-relation">
            <template v-if="duplicateRelations.length === 1">
              <p role="status">Diese Verbindung besteht bereits.<br /><strong>{{ duplicateRelations[0]!.label || 'Ohne Bezeichnung' }}</strong></p>
              <button type="button" class="button-secondary" @click="editProcessRelation(newRelationSource, duplicateRelations[0]!.id, newRelationLabel)">
                Bestehende Verbindung bearbeiten
              </button>
            </template>
            <p v-else role="status">Es gibt mehrere Verbindungen dieser Art. Wähle die gewünschte Verbindung in der Prozessliste aus.</p>
          </div>
        </template>
        <div v-if="newRelationType === 'data'" class="new-flow-fields">
          <label class="toggle-field"><span><strong>Externer Datenfluss</strong><small>Ziel liegt außerhalb der Organisation</small></span><input v-model="newFlowExternal" type="checkbox" /><i /></label>
          <div class="modal-field-row">
            <label class="field"><span>Quellsystem</span><input v-model="newFlowSourceSystem" placeholder="z. B. CRM" /></label>
            <label class="field"><span>{{ newFlowExternal || !newRelationTarget ? 'Zielsystem (erforderlich)' : 'Zielsystem' }}</span><input v-model="newFlowTargetSystem" :required="newFlowExternal || !newRelationTarget" placeholder="z. B. OpenAI API" /></label>
          </div>
          <label class="field"><span>Datenkategorien</span><input v-model="newFlowCategories" placeholder="z. B. Anfrage, Kundendaten" /></label>
          <div class="modal-field-row">
            <label class="field"><span>Sensitivität</span><select v-model="newFlowSensitivity"><option v-for="(label, value) in dataSensitivityLabel" :key="value" :value="value">{{ label }}</option></select></label>
            <label class="field"><span>Richtung</span><select v-model="newFlowDirection"><option value="inbound">Eingehend</option><option value="outbound">Ausgehend</option><option value="internal" :disabled="newFlowExternal">Intern</option></select></label>
          </div>
          <div class="modal-field-row">
            <label class="field"><span>AI-Rolle</span><select v-model="newFlowAiRole"><option v-for="(label, value) in dataFlowRoleLabel" :key="value" :value="value">{{ label }}</option></select></label>
            <label class="field"><span>KI-Tool</span><select v-model="newFlowToolId"><option value="">Nicht zugeordnet</option><option v-for="tool in tools.filter((item) => item.category === 'AI-Modell')" :key="tool.id" :value="tool.id">{{ tool.name }}</option></select></label>
          </div>
          <div class="modal-field-row">
            <label class="field"><span>Owner</span><input v-model="newFlowOwner" /></label>
            <label class="field"><span>Kontrollstatus</span><select v-model="newFlowControlStatus"><option v-for="(label, value) in dataFlowControlLabel" :key="value" :value="value">{{ label }}</option></select></label>
          </div>
        </div>
        <div class="modal-actions"><button type="button" class="button-secondary" @click="relationOpen = false">Abbrechen</button><button :disabled="relationIncomplete" type="submit">{{ editingRelationId ? 'Beschreibung speichern' : newRelationType === 'data' ? 'Datenfluss speichern' : 'Zusammenhang speichern' }}</button></div>
      </form>
    </dialog>

    <Teleport :to="designerFullscreen ? '#designer' : 'body'" :disabled="!designerFullscreen">
      <Transition name="notice">
        <div v-if="transferNotice" class="transfer-notice" :role="transferNotice.type === 'error' ? 'alert' : 'status'" :class="`transfer-notice--${transferNotice.type}`">
          <span class="notice-icon">
            <svg v-if="transferNotice.type === 'success'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 12 4 4 8-9"/><circle cx="12" cy="12" r="9"/></svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 8v5M12 17h.01"/><circle cx="12" cy="12" r="9"/></svg>
          </span>
          <span><strong>{{ transferNotice.title }}</strong><small>{{ transferNotice.detail }}</small></span>
          <button aria-label="Hinweis schließen" @click="transferNotice = null">×</button>
        </div>
      </Transition>
    </Teleport>

    <OnboardingTour
      ref="processTour"
      :steps="viewMode === 'landscape' ? landscapeGuide : designerGuide"
      :storage-key="PROCESS_TOUR_STORAGE_KEY"
      :auto-start="false"
      :version="7"
    />
  </div>
</template>

<style scoped>
.boundary-detail p { margin: 8px 16px; max-height: 9rem; overflow: auto; font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
.parent-step {
  display: block; width: fit-content; max-width: calc(100% - 32px); margin: 12px 16px; min-height: 34px;
  font-size: 12px; text-transform: none; white-space: normal; overflow-wrap: anywhere;
}
dialog.modal-backdrop { margin: 0; border: 0; width: 100%; max-width: none; height: 100dvh; max-height: none; overflow-y: auto; color: var(--ink); }
dialog.modal-backdrop::backdrop { background: transparent; }
dialog.modal-backdrop .create-modal { min-width: 0; overflow-wrap: anywhere; }
.existing-relation { margin-top: 16px; padding: 14px; background: var(--accent-soft); font-size: 14px; line-height: 1.5; }
.existing-relation p { margin: 0; }
.existing-relation button { margin-top: 10px; white-space: normal; }
.relation-modal .modal-actions { flex-wrap: wrap; }
.relation-modal button { white-space: normal; max-width: 100%; }
.relation-modal .field, .relation-form-route .picker { min-width: 0; }
.relation-modal .relation-route-summary { margin: 0 0 12px; color: var(--ink-soft); }
.relation-form-route .picker :deep(select) { min-width: 0; }

.process-metadata { margin-top: 12px; }
.process-metadata summary { cursor: pointer; color: var(--blue); font-size: 13px; font-weight: 700; }
.process-metadata .button-danger { margin-top: 14px; }
.process-metadata .process-classification { flex-wrap: wrap; }
.process-metadata .process-classification label { flex: 1 1 175px; min-width: 0; }
.process-metadata .process-classification textarea { min-height: 65px; width: 100%; font-size: 13px; }
.detail-panel:focus, .flow-maintenance:focus { outline: 2px solid var(--blue); outline-offset: -2px; }
.detail-panel .tool-message { margin: 12px 0; }
.process-hero h2, .process-hero p, .detail-panel h2 { overflow-wrap: anywhere; }

.process-page { min-width: 0; container-type: inline-size; }
.process-jump { display: none; }
.page-head { align-items: center; margin-bottom: 12px; padding-block: 12px; gap: 12px; }
.page-head h1 { font-size: clamp(29px, 3cqi, 38px); }
.page-actions { min-width: 0; display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 7px; }
.page-actions button { flex: 0 0 auto; padding-inline: clamp(9px, 1cqi, 16px); }
.process-page .storage { margin: 0 0 12px; }
.page-actions svg { width: 15px; }
.process-tour-button { border-style: dashed; }
.file-input { display: none; }
.process-viewbar { min-height: 58px; margin-bottom: 12px; padding: 6px 9px; display: flex; align-items: center; gap: 15px; }
.view-tabs { display: flex; padding: 3px; gap: 3px; border-radius: 9px; background: #f0f3f7; }.view-tabs button { min-height: 36px; padding: 0 13px; border-color: transparent; background: transparent; color: var(--muted); font-size: 9px; }.view-tabs button:hover { border-color: transparent; background: rgba(255,255,255,.65); color: var(--text); }.view-tabs button.active { border-color: #dbe3ee; background: #fff; color: var(--accent); box-shadow: 0 2px 7px rgba(20,34,56,.07); }.view-tabs button:disabled { opacity: .45; }.view-tabs svg { width: 14px; }
.view-context { min-width: 0; display: flex; flex-direction: column; color: var(--muted-light); font-size: 7.5px; }.view-context strong { margin-bottom: 2px; overflow: hidden; color: var(--text); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
.demo-controls { min-width: 0; margin-left: auto; display: flex; align-items: center; gap: 8px; }
.demo-picker { min-width: 0; display: flex; align-items: center; gap: 7px; color: var(--muted); font-size: 10px; white-space: nowrap; }
.demo-picker select { min-height: 36px; font-size: 12px; }
.process-picker { min-width: 0; flex: 1; display: grid; gap: 4px; }
.process-picker > span { color: var(--muted); font-size: 11px; }
.process-select, .process-search-picker input { width: 100%; min-width: 0; min-height: 40px; padding: 0 10px; font-size: 13px; }
.process-search-picker { display: flex; align-items: center; gap: 10px; min-width: 0; }
.process-search-picker span { color: var(--muted); font-size: 12px; white-space: nowrap; }
.process-search-picker + .process-select { display: none; }

.process-hero { margin-bottom: 20px; padding: 21px 23px; display: flex; align-items: center; justify-content: space-between; gap: 24px; border-radius: 14px; background: linear-gradient(110deg, #101f3d, #142b54); color: #fff; box-shadow: 0 9px 24px rgba(11,23,48,.16); }
.process-heading { min-width: 0; display: flex; align-items: center; gap: 15px; }
.process-symbol { width: 45px; height: 45px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 11px; background: rgba(255,255,255,.09); color: #8db4ff; }
.process-symbol svg { width: 23px; }
.process-name-line { display: flex; align-items: center; gap: 10px; }
.process-name-line h2 { margin: 0; font-size: 18px; }
.process-heading p { max-width: 600px; margin: 5px 0; color: #aebbd0; font-size: 10.5px; line-height: 1.45; }
.process-heading > div > span { color: #8091ab; font-size: 9.5px; }
.process-heading > div > span strong { color: #c8d3e4; }
.process-classification { margin-top: 10px; display: flex; gap: 7px; }.process-classification label { min-width: 150px; display: flex; flex-direction: column; gap: 3px; }.process-classification label > span { color: #7f91ad; font-size: 6.5px; font-weight: 700; letter-spacing: .45px; text-transform: uppercase; }.process-classification input, .process-classification select { min-height: 29px; padding: 0 8px; border-color: rgba(255,255,255,.13); background-color: rgba(255,255,255,.08); color: #dbe5f5; font-size: 8px; }.process-classification input::placeholder { color: #71829d; }.process-classification select option { color: var(--text); }
.status-select { min-height: 34px; padding: 0 22px 0 10px; border: 1px solid rgba(255,255,255,.12); border-radius: 999px; color: #fff; background: rgba(255,255,255,.08); font-size: 12px; font-weight: 700; }
.status-select option { color: var(--text); }
@media (max-width: 760px), (any-pointer: coarse) {
  .status-select, .demo-picker select { min-height: 40px; }
}
.process-metrics { display: flex; flex: 0 0 auto; }
.process-metrics > div { min-width: 79px; padding: 2px 15px; display: flex; flex-direction: column; border-left: 1px solid rgba(255,255,255,.1); }
.process-metrics strong { font-family: 'Manrope', sans-serif; font-size: 18px; }
.process-metrics span { margin-top: 3px; color: #8495af; font-size: 8px; white-space: nowrap; }

.map-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; align-items: start; }
.map-layout--detail { grid-template-columns: minmax(0, 1fr) 350px; }
.map-column { min-width: 0; display: grid; gap: 20px; }
.map-card { min-width: 0; padding: 0; overflow: hidden; container: designer / inline-size; }
.map-head { min-height: 67px; padding: 17px 20px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); }
.section-kicker { margin: 0; color: var(--muted-light); font-size: 8.5px; font-weight: 700; letter-spacing: .9px; text-transform: uppercase; }
.map-head h2 { margin: 3px 0 0; font-size: 15px; }
.designer-actions { min-width: 0; display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 10px; }.designer-actions button { min-height: 34px; padding: 0 10px; font-size: 10px; }
.designer-tool-buttons { padding-left: 10px; display: flex; align-items: center; gap: 5px; border-left: 1px solid var(--border-strong); }.designer-actions .designer-icon-button { width: 40px; min-width: 40px; min-height: 40px; padding: 0; }.designer-icon-button svg { width: 17px; }
.map-legend { padding: 3px; display: flex; align-items: center; flex-wrap: wrap; gap: 0; border: 1px solid var(--border-strong); background: var(--surface); color: var(--muted); font-size: 8.5px; font-weight: 600; }
.mode-legend { min-height: 29px; padding: 0 8px; display: inline-flex; align-items: center; gap: 5px; border: 0; border-left: 1px solid var(--border); background: transparent; white-space: nowrap; }.mode-legend:first-child { border-left: 0; }.mode-legend i { width: 8px; height: 8px; background: #55544e; }.mode-legend b { min-width: 15px; color: var(--text); text-align: right; }.mode-legend--automation i { background: #0f7049; }.mode-legend--ai-assisted i { background: #6544c2; }.mode-legend--ai-autonomous i { background: #354dcc; }.mode-short { display: none; }
.designer-step-strip { min-height: 86px; padding: 10px 12px; display: flex; align-items: stretch; gap: 12px; border-bottom: 1px solid var(--border-strong); background: #dcd9d0; }.step-strip-intro { width: 138px; flex: 0 0 auto; display: flex; justify-content: center; flex-direction: column; }.step-strip-intro strong { font-size: 11px; }.step-strip-intro span { margin-top: 3px; color: #55544e; font-size: 8.5px; line-height: 1.35; }.step-strip-list { min-width: 0; padding: 1px 2px 5px; display: flex; align-items: stretch; gap: 7px; overflow-x: auto; }.step-strip-list button { width: 192px; min-height: 62px; padding: 8px 8px 7px; position: relative; flex: 0 0 auto; display: grid; grid-template-columns: 4px minmax(0, 1fr) auto; align-items: center; gap: 8px; border: 1px solid #8f8d86; border-radius: 0; background: #fffef9; color: var(--text); text-align: left; box-shadow: 2px 2px 0 rgb(23 23 20 / 7%); }.step-strip-list button:hover { border-color: var(--ink); background: #fffef9; color: var(--text); }.step-strip-list button.active { border-color: var(--ink); box-shadow: 0 0 0 2px var(--acid); }.step-strip-list button > i { width: 4px; height: 100%; background: #55544e; }.step-strip-list button > span { min-width: 0; display: flex; flex-direction: column; }.step-strip-list small { color: #66655e; font-size: 7px; text-transform: uppercase; }.step-strip-list strong { margin-top: 4px; overflow: hidden; font-size: 9.5px; line-height: 1.25; text-overflow: ellipsis; white-space: nowrap; }.step-strip-list em { padding: 3px 4px; align-self: start; background: #55544e; color: #fff; font-size: 6.5px; font-style: normal; font-weight: 800; white-space: nowrap; }.step-strip-list .step-strip-item--rule-automated > i, .step-strip-list .step-strip-item--rule-automated > em { background: #0f7049; }.step-strip-list .step-strip-item--ai-assisted > i, .step-strip-list .step-strip-item--ai-assisted > em { background: #6544c2; }.step-strip-list .step-strip-item--ai-autonomous > i, .step-strip-list .step-strip-item--ai-autonomous > em { background: #354dcc; }.step-strip-list .potential-flag { min-width: 17px; padding-inline: 3px; position: absolute; right: 5px; bottom: 5px; background: var(--acid); color: var(--ink); text-align: center; }.step-strip-list button.has-human .potential-flag { right: 54px; }.step-strip-list .human-flag, .step-strip-list .step-strip-item--ai-assisted > .human-flag, .step-strip-list .step-strip-item--ai-autonomous > .human-flag, .step-strip-list .step-strip-item--rule-automated > .human-flag { padding-inline: 5px; position: absolute; right: 5px; bottom: 5px; background: #354dcc; color: #fff; }
.step-strip-list .data-gap-flag, .step-strip-list .step-strip-item--ai-assisted > .data-gap-flag, .step-strip-list .step-strip-item--ai-autonomous > .data-gap-flag { position: absolute; top: 5px; right: 49px; background: var(--err); color: #fff; }
.canvas-loading { height: 590px; display: grid; place-items: center; background: var(--surface-soft); color: var(--muted); font-size: 11px; }
.map-insight { margin: 0 20px 20px; padding: 12px 14px; display: flex; gap: 11px; border: 1px solid #dce7fb; border-radius: 9px; background: #f5f8ff; }
.insight-icon { width: 27px; height: 27px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 7px; background: #e4edff; color: var(--accent); }.insight-icon svg { width: 15px; }
.map-insight strong { font-size: 9.5px; }.map-insight p { margin: 3px 0 0; color: var(--muted); font-size: 8.5px; line-height: 1.45; }

.responsibility-card { margin-top: 20px; padding: 0; overflow: hidden; }
.governance-head { gap: 12px; flex-wrap: wrap; }
.governance-head > :first-child { margin-right: auto; }
.governance-tabs { padding: 3px; display: flex; border: 1px solid var(--border-strong); background: var(--surface); }.governance-tabs button { min-height: 32px; padding: 0 10px; border: 0; background: transparent; color: var(--muted); font-size: 9px; }.governance-tabs button:hover { background: var(--surface-soft); color: var(--text); }.governance-tabs button.active { background: var(--ink); color: var(--paper); }.governance-tabs span { margin-left: 4px; color: inherit; font-weight: 800; }
.data-flow-register { overflow-x: auto; }
.data-flow-empty { min-height: 150px; padding: 28px; display: flex; align-items: center; justify-content: center; flex-direction: column; text-align: center; }.data-flow-empty strong { font-size: 13px; }.data-flow-empty span { max-width: 470px; margin-top: 6px; color: var(--muted); font-size: 10px; line-height: 1.5; }.data-flow-empty button { margin-top: 12px; }
.flow-maintenance { min-width: 900px; padding: 18px 20px 22px; border-top: 3px solid var(--purple); background: #f4f1ff; }.flow-maintenance__head { display: flex; align-items: flex-start; justify-content: space-between; }.flow-maintenance__head h3 { margin: 3px 0 0; font-size: 14px; }
.responsibility-table { overflow-x: auto; }
.responsibility-row { min-width: 660px; min-height: 50px; padding: 9px 20px; display: grid; grid-template-columns: 1.1fr .9fr 1.7fr 55px; align-items: center; gap: 14px; border-top: 1px solid var(--border); color: var(--muted); font-size: 9px; cursor: pointer; }
.responsibility-row:hover { background: var(--surface-soft); }.responsibility-row--head { min-height: 34px; border-top: 0; background: #fafbfc; color: var(--muted-light); font-size: 7.5px; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; cursor: default; }
.responsibility-row strong { color: var(--text); font-size: 9.5px; }.control-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.check-yes, .check-no { width: 20px; height: 20px; display: grid; place-items: center; border-radius: 50%; font-size: 9px; font-style: normal; }.check-yes { color: var(--ok); background: var(--ok-soft); }.check-no { color: var(--muted); background: #f0f2f5; }

.detail-panel { position: sticky; top: 90px; padding: 0; overflow: hidden; }
.detail-head { padding: 18px 18px 15px; display: flex; align-items: flex-start; justify-content: space-between; border-bottom: 1px solid var(--border); }
.detail-head h2 { margin: 3px 0 0; font-size: 15px; }
.autosave { display: flex; align-items: center; gap: 5px; color: var(--ok); font-size: 10.5px; font-weight: 700; }
.autosave.is-pending { color: var(--ink-soft); }
.autosave::before { content: ''; flex: none; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.detail-actions { display: flex; align-items: center; gap: 7px; }
.delete-icon { width: 28px; min-height: 28px; padding: 0; border-color: transparent; background: transparent; color: var(--muted-light); }.delete-icon:hover { border-color: transparent; background: var(--err-soft); color: var(--err); }.delete-icon svg { width: 14px; }
.form-grid { padding: 16px 18px 5px; display: grid; grid-template-columns: 1fr 1fr; gap: 11px; }
.field { min-width: 0; display: flex; flex-direction: column; gap: 5px; }.field--full { grid-column: 1 / -1; }.field > span { color: var(--muted); font-size: 8.5px; font-weight: 700; }.field input, .field select, .field textarea { width: 100%; min-height: 34px; padding: 8px 9px; font-size: 9.5px; }.field textarea { resize: vertical; }
.execution-field { padding-left: 8px; border-left: 4px solid #55544e; }.execution-field--rule-automated { border-left-color: #0f7049; }.execution-field--rule-automated select { background-color: #e4f5ec; }.execution-field--ai-assisted { border-left-color: #6544c2; }.execution-field--ai-assisted select { background-color: #eee9ff; }.execution-field--ai-autonomous { border-left-color: #354dcc; }.execution-field--ai-autonomous select { background-color: #e6edff; }
.toggle-field { min-height: 48px; position: relative; display: flex; align-items: center; justify-content: space-between; gap: 8px; }.toggle-field > span { display: flex; flex-direction: column; }.toggle-field strong { font-size: 8.5px; }.toggle-field small { margin-top: 2px; color: var(--muted); font-size: 7.5px; }.active-info-tag { margin-left: 4px; padding: 2px 5px; display: inline-block; background: #354dcc; color: #fff; font-size: 7px; font-style: normal; text-transform: uppercase; }.toggle-field input { position: absolute; opacity: 0; }.toggle-field i { width: 31px; height: 17px; position: relative; flex: 0 0 auto; border-radius: 9px; background: #d7dde6; transition: 150ms; }.toggle-field i::after { content: ''; position: absolute; top: 3px; left: 3px; width: 11px; height: 11px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.18); transition: 150ms; }.toggle-field input:checked + i { background: var(--accent); }.toggle-field input:checked + i::after { transform: translateX(14px); }
.data-flow-editor { margin-top: 10px; padding: 16px 18px 18px; border-top: 3px solid var(--purple); border-bottom: 1px solid var(--border); background: #f4f1ff; }.data-flow-editor__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }.data-flow-editor__head h3 { margin: 3px 0 0; font-size: 12px; }.flow-status { padding: 5px 7px; font-size: 8px; font-weight: 800; white-space: nowrap; }.flow-status--complete { background: var(--ok-soft); color: var(--ok); }.flow-status--gap { background: var(--err-soft); color: var(--err); }
.step-flow-list { margin-top: 12px; display: grid; gap: 5px; }.step-flow-list button { width: 100%; min-height: 48px; padding: 8px; display: flex; align-items: center; justify-content: space-between; gap: 8px; border-color: #c9c1e8; background: var(--surface); color: var(--text); text-align: left; }.step-flow-list button:hover { border-color: var(--purple); background: #fff; color: var(--text); }.step-flow-list button > span { min-width: 0; display: flex; flex-direction: column; }.step-flow-list strong, .step-flow-list small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.step-flow-list strong { font-size: 9px; }.step-flow-list small { margin-top: 3px; color: var(--muted); font-size: 7.5px; }.step-flow-list i { padding: 4px 5px; background: var(--ok-soft); color: var(--ok); font-size: 7px; font-style: normal; font-weight: 800; white-space: nowrap; }.step-flow-list i.is-review_required { background: var(--warn-soft); color: var(--warn); }.step-flow-list i.is-blocked { background: var(--err-soft); color: var(--err); }.step-flow-empty { margin-top: 12px; padding: 10px; border: 1px dashed #b7add8; color: var(--muted); font-size: 8px; line-height: 1.5; }.add-step-flow { width: 100%; margin-top: 8px; }.guardrail-scope { margin: 11px 0 0; color: var(--muted); font-size: 8px; line-height: 1.5; }.data-flow-gaps { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 5px; }.data-flow-gaps strong, .data-flow-gaps span { padding: 4px 6px; font-size: 8px; }.data-flow-gaps strong { background: var(--err); color: #fff; }.data-flow-gaps span { background: var(--err-soft); color: var(--err); }
.tool-assignment { margin-top: 10px; padding: 15px 18px 18px; border-top: 1px solid var(--border); }.assignment-head > div { display: flex; align-items: center; justify-content: space-between; }.assignment-head h3 { margin: 0; font-size: 11px; }.assignment-head span { color: var(--muted); font-size: 8px; }
.category-filter { margin: 11px -2px 9px; padding-bottom: 3px; display: flex; flex-wrap: wrap; gap: 4px; }.category-filter button { min-height: 25px; padding: 0 7px; flex: 0 0 auto; border-color: transparent; background: transparent; color: var(--muted); font-size: 7.5px; }.category-filter button:hover { background: var(--surface-soft); color: var(--text); }.category-filter button.active { border-color: #cfddf6; background: var(--accent-soft); color: var(--accent); }
.tool-list { max-height: 286px; display: grid; gap: 5px; overflow-y: auto; }.tool-option { min-height: 47px; padding: 7px 8px; display: flex; align-items: center; gap: 8px; border: 1px solid var(--border); border-radius: 8px; cursor: pointer; transition: 140ms; }.tool-option:hover { border-color: #becde2; }.tool-option--selected { border-color: #a9c5fb; background: #f6f9ff; }.tool-option > input { position: absolute; opacity: 0; }.tool-logo { width: 28px; height: 28px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 7px; color: #fff; font-size: 7px; font-weight: 800; }.tool-info { min-width: 0; flex: 1; }.tool-info strong { display: block; font-size: 9px; }.tool-info small { margin-top: 2px; display: block; overflow: hidden; color: var(--muted); font-size: 7.5px; text-overflow: ellipsis; white-space: nowrap; }.tool-status { padding: 3px 5px; border-radius: 999px; font-size: 6.5px; font-weight: 700; }.tool-status--active { color: var(--ok); background: var(--ok-soft); }.tool-status--pilot { color: var(--warn); background: var(--warn-soft); }.tool-status--planned { color: var(--muted); background: #f0f2f5; }.custom-check { width: 17px; height: 17px; display: grid; place-items: center; border: 1px solid #cdd5e0; border-radius: 5px; color: transparent; font-size: 9px; }.tool-option--selected .custom-check { border-color: var(--accent); background: var(--accent); color: #fff; }

.edge-editor { padding: 18px; display: grid; gap: 15px; }
.edge-route { padding: 13px; display: grid; grid-template-columns: 1fr 35px 1fr; align-items: center; gap: 7px; border: 1px solid var(--border); border-radius: 9px; background: var(--surface-soft); }
.edge-node { min-width: 0; display: flex; flex-direction: column; }.edge-node small { color: var(--muted-light); font-size: 7px; font-weight: 700; text-transform: uppercase; }.edge-node strong { margin-top: 3px; overflow: hidden; font-size: 8.5px; text-overflow: ellipsis; white-space: nowrap; }
.edge-route-line { display: flex; align-items: center; color: var(--accent); font-size: 11px; }.edge-route-line i { width: 22px; height: 1px; background: #9db9ef; }
.logic-hint { padding: 10px; display: flex; gap: 8px; border-radius: 8px; background: var(--accent-soft); color: var(--accent); }.logic-hint svg { width: 15px; flex: 0 0 auto; }.logic-hint p { margin: 0; font-size: 7.8px; line-height: 1.5; }
.edge-delete { width: 100%; }.edge-delete svg { width: 14px; }

.modal-backdrop { position: fixed; z-index: 100; inset: 0; padding: 20px; display: grid; place-items: center; background: rgba(7,18,39,.58); backdrop-filter: blur(4px); }.create-modal { width: min(440px, 100%); padding: 28px; border-radius: 16px; background: #fff; box-shadow: 0 24px 60px rgba(0,0,0,.22); }.modal-icon { width: 42px; height: 42px; display: grid; place-items: center; border-radius: 11px; background: var(--accent-soft); color: var(--accent); }.modal-icon svg { width: 22px; }.create-modal h2 { margin: 16px 0 7px; font-size: 19px; }.create-modal > p { margin: 0 0 20px; color: var(--muted); font-size: 11px; line-height: 1.55; }.create-modal > .field { margin-top: 12px; }.create-modal > .field input { min-height: 40px; font-size: 11px; }.modal-actions { margin-top: 22px; display: flex; justify-content: flex-end; gap: 9px; }
.modal-field-row { margin-top: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }.modal-field-row input, .modal-field-row select { min-height: 40px; font-size: 9.5px; }
.modal-icon--relation { color: var(--purple); background: var(--purple-soft); }.relation-modal { width: min(640px, 100%); max-height: calc(100vh - 40px); overflow-y: auto; }.relation-form-route { margin: 16px 0 12px; display: grid; grid-template-columns: 1fr 25px 1fr; align-items: end; gap: 7px; }.relation-form-route > span { padding-bottom: 11px; color: var(--purple); font-size: 15px; text-align: center; }.relation-form-route select, .relation-type-field select, .relation-modal > .field input { min-height: 40px; font-size: 9px; }.relation-type-field { margin-bottom: 12px; }.new-flow-fields { margin-top: 14px; padding: 14px; border: 1px solid #c9c1e8; background: #f4f1ff; }.new-flow-fields > .field { margin-top: 12px; }.new-flow-fields .toggle-field { padding: 0 4px; }
.ai-create-button { background: var(--acid); color: var(--ink); }.ai-create-button:hover { background: var(--ink); color: var(--paper); }
.ai-modal-backdrop { padding: 24px; overflow-y: auto; }.ai-process-modal { width: min(1180px, 100%); max-height: calc(100vh - 48px); padding: 0; overflow-y: auto; }.ai-modal-head { padding: 22px 24px; display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; border-bottom: 1px solid var(--border-strong); background: var(--surface-soft); }.ai-modal-head h2 { margin: 4px 0 7px; }.ai-modal-head span { color: var(--muted); font-size: 11px; }.ai-modal-grid { display: grid; grid-template-columns: minmax(0, 620px); justify-content: center; }.ai-modal-grid.has-preview { grid-template-columns: minmax(320px, .8fr) minmax(520px, 1.4fr); }.ai-prompt-column { min-width: 0; padding: 22px 24px; display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 15px; }
.ai-prompt-column small { margin-top: -10px; font-size: 11px; color: var(--muted); }
.ai-prompt-column .limit-exceeded { color: var(--err); font-weight: 700; }
.speech-controls audio { width: 100%; min-width: 0; height: 40px; }
.recording-clock {
  font-family: ui-monospace, "SFMono-Regular", Consolas, monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ai-preview-column { overflow-wrap: anywhere; }
.ai-prompt-column textarea { min-height: 90px; font-size: 12px; line-height: 1.5; }.speech-controls { min-height: 42px; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }.speech-controls button { min-height: 36px; font-size: 9px; }.recording-state { display: inline-flex; align-items: center; gap: 7px; color: var(--err); font-size: 11px; font-weight: 700; }.recording-state i { width: 9px; height: 9px; border-radius: 50%; background: var(--err); animation: recording-pulse 1.2s infinite; }.transcribing-state { color: var(--purple); font-size: 11px; font-weight: 700; }.ai-generate { width: 100%; min-height: 45px; }.ai-error { margin: 0; padding: 11px 12px; border: 1px solid var(--err); background: var(--err-soft); color: var(--err); font-size: 11px; line-height: 1.5; }.ai-preview-column { min-width: 0; padding: 22px 24px; border-left: 1px solid var(--border-strong); background: var(--surface-muted); }.ai-preview-head { margin-bottom: 11px; display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }.ai-preview-head > div { display: flex; flex-direction: column; }.ai-preview-head span { color: var(--muted); font-size: 10px; }.ai-preview-head strong { margin-top: 3px; font-size: 16px; }.ai-bpmn-preview { height: 350px; overflow: hidden; border: 1px solid var(--ink); background: #fff; }.ai-bpmn-preview :deep(.bpmn-designer) { min-height: 350px; }.draft-notes { margin-top: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }.draft-notes > div { padding: 10px 12px; border: 1px solid var(--border); background: var(--surface); }.draft-notes strong { font-size: 11px; }.draft-notes ul { margin: 7px 0 0; padding-left: 17px; color: var(--muted); font-size: 10px; line-height: 1.5; }.draft-warnings { border-color: var(--warn) !important; background: var(--warn-soft) !important; }.ai-preview-actions { position: sticky; bottom: 0; padding-top: 14px; background: var(--surface-muted); }
@keyframes recording-pulse { 50% { opacity: .35; transform: scale(.8); } }
.transfer-notice { width: min(470px, calc(100vw - 34px)); min-height: 70px; position: fixed; z-index: 120; right: 22px; bottom: 22px; padding: 13px 13px 13px 15px; display: flex; align-items: center; gap: 11px; border: 1px solid #b9e0d0; border-radius: 12px; background: #fff; color: var(--ok); box-shadow: 0 16px 42px rgba(20,34,56,.18); }.transfer-notice--error { border-color: #f2bcbc; color: var(--err); }.notice-icon { width: 31px; height: 31px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 8px; background: var(--ok-soft); }.transfer-notice--error .notice-icon { background: var(--err-soft); }.notice-icon svg { width: 17px; }.transfer-notice > span:nth-child(2) { min-width: 0; display: flex; flex: 1; flex-direction: column; }.transfer-notice strong { color: var(--text); font-size: 9.5px; }.transfer-notice small { margin-top: 3px; color: var(--muted); font-size: 8px; line-height: 1.4; }.transfer-notice > button { width: 25px; min-height: 25px; padding: 0; border-color: transparent; background: transparent; color: var(--muted); font-size: 16px; }.transfer-notice > button:hover { border-color: transparent; background: var(--surface-soft); color: var(--text); }.notice-enter-active, .notice-leave-active { transition: opacity 180ms, transform 180ms; }.notice-enter-from, .notice-leave-to { opacity: 0; transform: translateY(12px); }

@media (max-width: 1280px) {
  .map-layout { grid-template-columns: 1fr; }
  .detail-panel { position: static; }
  .form-grid { grid-template-columns: repeat(3, 1fr); }.field--full { grid-column: auto; }.tool-list { max-height: none; grid-template-columns: repeat(2, 1fr); }
  .process-metrics > div { min-width: 68px; padding: 2px 10px; }
}
@media (max-width: 850px) {
  .process-hero { align-items: flex-start; flex-direction: column; }.process-metrics { width: 100%; }.process-metrics > div { flex: 1; }.process-metrics > div:first-child { border-left: 0; padding-left: 0; }
  .form-grid { grid-template-columns: 1fr 1fr; }.field--full { grid-column: 1 / -1; }
  .ai-modal-grid.has-preview { grid-template-columns: 1fr; }.ai-preview-column { border-top: 1px solid var(--border-strong); border-left: 0; }
  .designer-step-strip { flex-direction: column; }.step-strip-intro { width: auto; }.step-strip-list button { width: 176px; }
}
@media (max-width: 640px) {
  .process-heading { align-items: flex-start; }.process-symbol { display: none; }.process-name-line { align-items: flex-start; flex-direction: column; }.process-classification { align-items: stretch; flex-direction: column; }.process-classification label { min-width: 0; }.process-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 15px; }.process-metrics > div { padding: 0; border-left: 0; }
  .map-legend { display: none; }.form-grid { grid-template-columns: 1fr; }.field--full { grid-column: auto; }.tool-list { grid-template-columns: 1fr; }
  .governance-head { align-items: flex-start; flex-direction: column; }.governance-tabs { width: 100%; }.governance-tabs button { flex: 1; }
  .create-modal { padding: 22px; }.modal-field-row, .relation-form-route { grid-template-columns: 1fr; }.relation-form-route > span { padding: 0; transform: rotate(90deg); }.transfer-notice { right: 12px; bottom: 12px; }
}
.process-viewbar { border-color: var(--border-strong); }
.view-tabs { border: 1px solid var(--border-strong); border-radius: 0; background: transparent; }
.view-tabs button { border-radius: 0; }
.view-tabs button.active { border-color: var(--ink); background: var(--ink); color: var(--acid); box-shadow: none; }
.process-hero { border: 1px solid var(--ink); border-top: 3px solid var(--acid); border-radius: 0; background: var(--ink); box-shadow: none; }
.process-symbol { border: 1px solid rgba(241,239,232,.35); border-radius: 0; background: transparent; color: var(--acid); }
.process-metrics strong { font-family: 'Space Grotesk Variable', sans-serif; }
.map-insight { border-color: var(--ink); border-radius: 0; background: var(--acid); margin: 0; border-width: 1px 0 0; }
.insight-icon { border: 1px solid var(--ink); border-radius: 0; background: transparent; color: var(--ink); }
.responsibility-row--head { background: var(--surface-soft); }
.tool-option, .edge-route, .logic-hint { border-radius: 0; }
.tool-option--selected { border-color: var(--blue); background: var(--accent-soft); }
.tool-logo, .custom-check, .tool-status { border-radius: 0; }
.create-modal { border: 1px solid var(--ink); border-radius: 0; background: var(--paper); box-shadow: 12px 12px 0 rgba(23,23,20,.14); }
.modal-icon { border: 1px solid currentColor; border-radius: 0; background: transparent; }
.transfer-notice { border-radius: 0; background: var(--paper); box-shadow: 8px 8px 0 rgba(23,23,20,.12); }

/* Stronger information hierarchy and readable controls. */
.process-viewbar { background: var(--surface-soft); }
.view-tabs { padding: 4px; background: var(--surface); }
.view-tabs button { min-height: 42px; font-size: 11px; }
.view-context { color: #5d5b55; font-size: 10.5px; }
.view-context strong { font-size: 12px; }
.process-heading p { color: #c3cde0; font-size: 12.5px; }
.process-heading > div > span { color: #c3cde0; font-size: 11px; }
.process-classification label > span { color: #c3cde0; font-size: 9.5px; }
.process-classification input, .process-classification select { min-height: 38px; font-size: 13px; }
.process-metrics span { color: #c3cde0; font-size: 10.5px; }
.map-head, .detail-head { border-bottom-color: var(--border-strong); background: var(--surface-soft); }
.map-head h2, .detail-head h2 { font-size: 18px; }
.map-legend { color: #55544e; font-size: 10.5px; }
.map-insight strong { font-size: 13px; }
.map-insight p { font-size: 11.5px; line-height: 1.55; }
.responsibility-row { min-height: 60px; color: #55544e; font-size: 11px; }
.responsibility-row--head { min-height: 40px; background: #dcd9d0; color: #45443f; font-size: 9.5px; }
.responsibility-row strong { font-size: 12px; }
.governance-tabs button { min-height: 37px; font-size: 11px; }
.field > span { color: #55544e; font-size: 11px; }
.field input, .field select, .field textarea { min-height: 40px; font-size: 12px; }
.toggle-field strong { font-size: 11.5px; }
.toggle-field small { font-size: 10px; }
.data-flow-editor__head h3 { font-size: 14px; }.flow-status { font-size: 10px; }.guardrail-scope { font-size: 10px; }.data-flow-gaps strong, .data-flow-gaps span { font-size: 9.5px; }
.assignment-head h3 { font-size: 14px; }
.assignment-head span { font-size: 10.5px; }
.tool-option { min-height: 58px; padding: 9px; background: var(--surface-raised); }
.tool-logo { width: 34px; height: 34px; font-size: 9px; }
.tool-info strong { font-size: 11.5px; }
.tool-info small { font-size: 10px; }
.tool-status { font-size: 9px; }
.edge-node small { font-size: 9.5px; }
.edge-node strong { font-size: 11px; }
.logic-hint p { font-size: 10.5px; }
.create-modal > p { font-size: 13px; }
.create-modal > .field input, .modal-field-row input, .modal-field-row select,
.relation-form-route select, .relation-type-field select, .relation-modal > .field input { font-size: 12px; }
.transfer-notice strong { font-size: 12px; }
.transfer-notice small { font-size: 10.5px; }

@container (max-width: 1090px) {
  .page-head { align-items: stretch; flex-direction: column; }
  .page-head > div:first-child { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 16px; }
  .process-jump { display: inline-block; font-size: 14px; }
  .page-actions { width: 100%; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
  .page-actions button { width: 100%; padding-inline: 5px; }
}

@container (max-width: 900px) {
  .page-actions button { white-space: normal; }
  .page-actions button svg { display: none; }
  .process-viewbar { flex-wrap: wrap; gap: 8px; }
  .view-context, .process-picker { order: 3; flex-basis: 100%; }
  .view-context { display: block; padding: 0 4px 4px; }
  .view-context strong { margin-right: 10px; }
  .process-search-picker { display: none; }
  .process-search-picker + .process-select { display: block; }
}

@container (max-width: 640px) {
  .page-actions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .page-actions button { font-size: 10px; }
  .page-actions button:last-of-type { grid-column: 1 / -1; }
  .view-tabs { width: 100%; }
  .view-tabs button { flex: 1; }
  .view-context { display: none; }
  .demo-controls { width: 100%; margin-left: 0; align-items: stretch; flex-wrap: wrap; }
  .demo-picker { width: 100%; }
  .demo-picker select { min-width: 0; flex: 1; }
}

.process-metadata summary { color: var(--acid); }
.process-heading > div { min-width: 0; overflow-wrap: anywhere; }
.process-classification input, .process-classification select, .process-classification textarea { min-width: 0; width: 100%; border-color: #9a998d; color: var(--ink); background: var(--surface); padding: 7px; }
.process-metadata .process-classification label { flex-basis: 160px; }
.process-page .section-kicker { font-size: 10px; }
.process-page .flow-maintenance { min-width: 0; }
.process-page .flow-maintenance__head { gap: 12px; overflow-wrap: anywhere; }
.process-page .form-grid .field { min-width: 0; }
.process-page button.responsibility-row { width: 100%; text-align: left; text-transform: none; letter-spacing: normal; border: 0; border-top: 1px solid var(--border); background: var(--surface); border-radius: 0; overflow-wrap: anywhere; }
.process-page button.responsibility-row:hover { background: var(--surface-soft); }
@container (max-width: 965px) {
  .process-hero { align-items: flex-start; flex-direction: column; }
  .process-metrics { width: 100%; flex-wrap: wrap; }
  .process-metrics > div { flex: 1 1 100px; padding: 7px; }
  .flow-maintenance { padding: 14px; }
}
@container (max-width: 620px) {
  .process-page .process-metadata .process-classification label { flex-basis: auto; }
  .view-tabs button { white-space: normal; padding-inline: 5px; font-size: 10px; }
  .view-tabs svg { display: none; }
  .process-page .governance-tabs { flex-wrap: wrap; }
  .process-page .governance-tabs button { padding: 5px; white-space: normal; }
  .process-page .responsibility-row { min-width: 0; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
  .process-page .responsibility-row--head { display: none; }
  .process-page .responsibility-row strong { grid-column: 1 / -1; }
  .process-page .responsibility-row .control-text { grid-column: 1 / -1; grid-row: 3; white-space: normal; }
}
@container (max-width: 360px) {
  .page-actions svg { display: none; }
}
.process-hero:focus { outline: none; }
.category-filter button { font-size: 10.5px; min-height: 34px; }
.category-filter button.active { color: #273fbb; }
.designer-workspace .designer-tool-buttons { flex-wrap: wrap; padding: 0; border: 0; }
.designer-workspace .map-head { gap: 12px; }
.designer-workspace .designer-actions { gap: 9px 16px; }
.designer-workspace .map-head > div:first-child { flex-shrink: 0; }
.designer-workspace .step-flow-list { grid-template-columns: minmax(0, 1fr); }
.designer-workspace .step-flow-list button {
  min-width: 0; flex-direction: column; align-items: flex-start; border-radius: 0; padding: 12px;
  white-space: normal; text-transform: none; letter-spacing: normal;
}
.step-flow-list button > span { width: 100%; }
.step-flow-list button strong, .step-flow-list button small, .step-flow-list button i { white-space: normal; overflow-wrap: anywhere; }
.step-flow-list button strong { font-size: 12px; }
.step-flow-list button small, .step-flow-list button i, .step-flow-empty { font-size: 11px; }
@container designer (max-width: 970px) {
  .designer-workspace:not(.is-fullscreen) .map-head { flex-wrap: wrap; }
  .designer-workspace:not(.is-fullscreen) .designer-actions { display: contents; }
  .designer-workspace:not(.is-fullscreen) .map-legend { order: 3; }
}
@container designer (max-width: 570px) {
  .designer-workspace .map-head { padding: 14px; }
  .designer-workspace .map-legend { display: none; }
  .designer-workspace .designer-step-strip { flex-direction: column; }
  .designer-workspace .step-strip-intro { width: auto; }
}
.designer-workspace.is-fullscreen {
  position: fixed; z-index: 1000; inset: 0; width: 100%; height: 100dvh; padding: 12px;
  grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
  gap: 12px; background: var(--paper); overflow: hidden;
}
.designer-workspace.is-fullscreen.map-layout--detail { grid-template-columns: minmax(0, 1fr) clamp(320px, 35vw, 390px); }
.is-fullscreen .map-column { height: 100%; min-height: 0; grid-template-rows: minmax(0, 1fr); }
.is-fullscreen .map-card { height: 100%; min-height: 0; display: flex; flex-direction: column; }
.is-fullscreen :deep(.bpmn-container) { flex: 1 1 0; min-height: 0; }
.is-fullscreen :deep(.bpmn-designer) { height: 100%; }
.is-fullscreen .detail-panel { position: static; min-height: 0; max-height: 100%; overflow-y: auto; overscroll-behavior: contain; }
.is-fullscreen .map-insight, .is-fullscreen .map-head > div:first-child, .is-fullscreen .mode-long { display: none; }
.is-fullscreen .map-head { min-height: 0; flex: none; padding: 8px 10px; }
.is-fullscreen .designer-actions { width: 100%; justify-content: space-between; }
.is-fullscreen .mode-short { display: inline; }
.is-fullscreen .form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.is-fullscreen .field--full { grid-column: 1 / -1; }
.is-fullscreen .tool-list { grid-template-columns: 1fr; }
.is-fullscreen .pool-info { max-height: 28%; overflow-y: auto; }

@container designer (max-width: 760px) {
  .is-fullscreen .map-legend, .is-fullscreen .step-strip-intro { display: none; }
  .is-fullscreen .designer-step-strip { min-height: 0; flex: none; padding: 6px; }
  .is-fullscreen .step-strip-list { flex-direction: row; }
  .is-fullscreen .map-head { padding: 5px; }
  .is-fullscreen .designer-tool-buttons { width: 100%; gap: 2px; justify-content: space-between; }
}
@media (max-width: 760px) {
  .designer-workspace.is-fullscreen { padding: 6px; gap: 6px; }
  .designer-workspace.is-fullscreen.map-layout--detail {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1.4fr) minmax(0, 1fr);
  }
  .is-fullscreen .form-grid { grid-template-columns: minmax(0, 1fr); }
  .is-fullscreen .designer-actions .designer-icon-button { width: clamp(36px, 11vw, 40px); min-width: 36px; }
}
@media (max-height: 540px) {
  .is-fullscreen .designer-step-strip, .is-fullscreen .map-legend { display: none; }
}
.pool-info { padding: 14px; background: var(--surface-soft); border-block: 1px solid var(--border); }
.pool-info p { flex: 1 1 270px; margin: 0; font-size: 13px; overflow-wrap: anywhere; }
</style>
