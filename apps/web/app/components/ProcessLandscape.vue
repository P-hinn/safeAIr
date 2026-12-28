<script setup lang="ts">
import type { Node } from '@xyflow/vue'
import { dataSensitivityLabel, dataFlowRoleLabel, dataFlowControlLabel } from '~/utils/flowRegister'
import type { DepartmentTarget, LandscapeEdge as Edge, LandscapeNode } from '~/types/landscape'
import { createLabelPlacer, createMapRouter, pathThrough, type MapObstacle } from '~/utils/landscapeRoutes'
import { landscapeGrid, systemGrid } from '~/utils/landscapeLayout'
import { connectionsBetween, dataFlowArrows } from '~/utils/landscapeConnections'
import type {
  AiTool,
  BusinessProcess,
  DataFlow,
  DataFlowPatch,
  LandscapeLayer,
  ProcessRelation,
  ProcessRelationType
} from '~/composables/useProcessMap'
import type { DataFlowGap } from '~/utils/flowReview'
import { calculateProcessMetrics, metricPercent, flowMonitoringLabels, flowsByProcess, linksByProcess, hasOwner } from '~/composables/useProcessMap'

const props = defineProps<{
  processes: BusinessProcess[]
  dataFlows: DataFlow[]
  flowLabels: ReadonlyMap<string, string>
  tools: AiTool[]
}>()
const emit = defineEmits<{
  openProcess: [id: string]
  createRelation: []
  editRelation: [sourceId: string, relationId: string]
  removeRelation: [sourceId: string, relationId: string]
  updateDataFlow: [id: string, patch: DataFlowPatch]
  removeDataFlow: [id: string]
}>()

const {
  search, departmentFilter, statusFilter, layerFilter, flowQuestionFilter,
  listPreference, sections, page
} = useProcessFilters()
const { reviewFor, reviewHint, transferIndex, complete } = useMapReviews()
const relationFilter = ref<'all' | ProcessRelationType>('all')
const showConnections = ref(true)
const smallScreen = import.meta.client && window.matchMedia('(max-width: 700px)').matches
const largeMap = computed(() => props.processes.length > 100 || props.dataFlows.length > 500)
const listView = computed(() => listPreference.value ?? (smallScreen || largeMap.value))
const filtersOpen = ref(false)
const filterCount = computed(() => [statusFilter, layerFilter, flowQuestionFilter]
  .filter(filter => filter.value !== 'all').length + (departmentFilter.value ? 1 : 0))
const canvas = shallowRef<typeof import('./LandscapeCanvas.vue')['default']>()
const canvasError = ref(false)
let loadingCanvas = false

async function loadCanvas() {
  if (!import.meta.client || loadingCanvas || canvas.value) return
  canvasError.value = false
  loadingCanvas = true
  try {
    canvas.value = (await import('./LandscapeCanvas.vue')).default
  } catch {
    canvasError.value = true
  } finally {
    loadingCanvas = false
  }
}

const densityMode = ref<'overview' | 'detail'>(props.processes.length > 12 ? 'overview' : 'detail')
const selectedRelationId = ref('')
const detailClose = ref<HTMLButtonElement>()
let detailOrigin: HTMLElement | SVGElement | undefined
const showRelationLabels = ref(false)
const mapCard = ref<HTMLElement>()
const { active: isFullscreen, toggle: toggleFullscreen, exit: exitFullscreen } = useWorkspaceFullscreen('landscape', mapCard)

watch(() => props.processes.length, (count) => {
  densityMode.value = count > 12 ? 'overview' : 'detail'
})

const layerMeta: Array<{ id: LandscapeLayer; name: string; hint: string; number: string }> = [
  { id: 'management', name: 'Steuerungsprozesse', hint: 'Strategie, Governance und Kontrolle', number: '01' },
  { id: 'core', name: 'Kernprozesse', hint: 'Direkte Wertschöpfung und Kundenwirkung', number: '02' },
  { id: 'support', name: 'Unterstützungsprozesse', hint: 'People, Technologie und Enabler', number: '03' }
]

const relationTypes: Array<{ id: ProcessRelationType; label: string; color: string }> = [
  { id: 'handoff', label: 'Übergabe', color: '#246bfd' },
  { id: 'governance', label: 'Governance', color: '#7557d3' },
  { id: 'support', label: 'Unterstützung', color: '#168a5b' },
  { id: 'data', label: 'Datenfluss', color: '#147d96' }
]

const departmentColors = ['#246bfd', '#7557d3', '#168a5b', '#d98212', '#147d96', '#c45473', '#5c718f']
const processById = computed(() => new Map(props.processes.map(process => [process.id, process])))
const processLabels = computed(() => choiceLabels(props.processes, process => process.name))
const flowIndex = computed(() => flowsByProcess(props.dataFlows))
const participantsById = computed(() => new Map(props.processes.map(process => [process.id, participatingDepartments(process)])))
const departments = computed(() => [...new Set(props.processes.flatMap(process =>
  [process.domain, ...participantsById.value.get(process.id)!]
))].filter(Boolean).sort((a, b) => a.localeCompare(b, 'de')))
const metricsById = computed(() => new Map(props.processes.map(process => [process.id, calculateProcessMetrics([process])])))

function relatedDataFlows(processId: string) {
  return flowIndex.value.get(processId) ?? []
}

function matchesFlowQuestion(flow: DataFlow) {
  if (flowQuestionFilter.value === 'external') return flow.isExternal
  if (flowQuestionFilter.value === 'personal') return flow.sensitivity === 'personal'
  if (flowQuestionFilter.value === 'open') return reviewFor(flow).issues.length > 0
  if (flowQuestionFilter.value === 'ai') return Boolean(flow.aiToolId)
  if (flowQuestionFilter.value === 'owner_missing') return !hasOwner(flow.owner)
  return true
}

const searchable = computed(() => new Map(props.processes.map(process => [process.id, [
  process.name, process.domain, process.owner, ...participantsById.value.get(process.id)!,
  ...process.steps.flatMap(step => [step.title, step.owner])
].join(' ').toLowerCase()])))
const visibleProcesses = computed<BusinessProcess[]>(previous => {
  const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const next = props.processes.filter(process => {
    if (statusFilter.value !== 'all' && process.status !== statusFilter.value) return false
    if (layerFilter.value !== 'all' && process.landscapeLayer !== layerFilter.value) return false
    const participants = participantsById.value.get(process.id)!
    if (departmentFilter.value && process.domain !== departmentFilter.value && !participants.includes(departmentFilter.value)) return false
    if (terms.some(term => !searchable.value.get(process.id)!.includes(term))) return false
    return flowQuestionFilter.value === 'all' || relatedDataFlows(process.id).some(matchesFlowQuestion)
  })
  // Gleiche Treffer benötigen weder ein neues Layout noch eine neue Zoomstufe.
  return previous?.length === next.length && next.every((process, i) => previous[i] === process) ? previous : next
})

interface RelationView {
  id: string
  source: BusinessProcess
  target: BusinessProcess
  relation: ProcessRelation
}

// Fachliche IDs dürfen z. B. „layer-core“ oder „flow“ heißen. Auf der
// Zeichenfläche haben Knoten, Verbindungen und Datenflüsse eigene Schlüssel.
const processPrefix = 'process::'
const processNodeId = (id: string) => processPrefix + id

const allRelations = computed<RelationView[]>(() => props.processes.flatMap((source) => source.relations.flatMap((relation) => {
  if (relation.type === 'data') return []
  const target = processById.value.get(relation.targetId)
  return target ? [{ id: 'relation::' + JSON.stringify([source.id, relation.id]), source, target, relation }] : []
})))

interface DataFlowView {
  id: string
  source: BusinessProcess
  target?: BusinessProcess
  flow: DataFlow
}

const allDataFlows = computed<DataFlowView[]>(() => props.dataFlows.flatMap((flow) => {
  const source = processById.value.get(flow.sourceProcessId)
  if (!source) return []
  return [{ id: `flow::${flow.id}`, source, target: flow.targetProcessId ? processById.value.get(flow.targetProcessId) : undefined, flow }]
}))

const visibleRelations = computed(() => {
  if (!showConnections.value) return []
  const processIds = new Set(visibleProcesses.value.map((process) => process.id))
  return allRelations.value.filter((item) => processIds.has(item.source.id)
    && processIds.has(item.target.id)
    && (relationFilter.value === 'all' || item.relation.type === relationFilter.value))
})

const visibleDataFlows = computed(() => {
  if (!showConnections.value) return []
  const processIds = new Set(visibleProcesses.value.map((process) => process.id))
  return allDataFlows.value.filter((item) => processIds.has(item.source.id)
    && (!item.target || processIds.has(item.target.id))
    && matchesFlowQuestion(item.flow)
    && (relationFilter.value === 'all' || relationFilter.value === 'data'))
})

const flowArrows = computed(() => dataFlowArrows(visibleDataFlows.value))

const processListComplete = computed(() => flowQuestionFilter.value !== 'open' || complete.value)
const { pages, currentPage, visible: listProcesses, goTo } = useListPage(visibleProcesses, page, 'listHeading', 25, processListComplete)
const relationsByProcess = computed(() => linksByProcess(allRelations.value, item => item.source.id, item => item.target.id))
const listItems = computed(() => listProcesses.value.map(process => ({
  process,
  name: processLabels.value.get(process.id)!,
  flows: relatedDataFlows(process.id).filter(matchesFlowQuestion),
  relations: relationsByProcess.value.get(process.id) ?? [],
  metrics: metricsById.value.get(process.id)!
})))

function flowText(flow: DataFlow) {
  return [props.flowLabels.get(flow.id), flow.id, flow.owner, flow.sourceSystem, flow.targetSystem,
    processLabels.value.get(flow.sourceProcessId), processLabels.value.get(flow.targetProcessId ?? ''),
    dataFlowControlLabel[flow.controlStatus], ...flow.dataCategories, ...reviewFor(flow).reasons].join(' ')
}

function transferLabel({ source, target }: RelationView) {
  const count = transferIndex.value.transfers.get(source.id)?.get(target.id)?.count ?? 0
  if (count > 1) return count + ' Datenflüsse im Register'
  return count ? 'Datenfluss öffnen' : 'Datenfluss anlegen'
}

function transferRoute({ source, relation }: RelationView) {
  return { path: '/process-map', query: { process: source.id, handoff: relation.id } }
}

function relationText({ relation, source, target }: RelationView) {
  return [relation.label, relation.id, relationLabel(relation.type),
    processLabels.value.get(source.id), processLabels.value.get(target.id)].join(' ')
}

// Auch bei identischen IDs gehören Auswahl und Eingaben zur bisherigen Karte.
watch(() => props.processes, () => {
  sections.value.clear()
  selectedRelationId.value = ''
  detailOrigin = undefined
  relationFilter.value = 'all'
  showConnections.value = true
})

const selectedRelation = computed(() => selectedRelationId.value
  ? allRelations.value.find(item => item.id === selectedRelationId.value) : undefined)
const selectedDataFlow = computed(() => selectedRelationId.value
  ? allDataFlows.value.find(item => item.id === selectedRelationId.value) : undefined)
const connectionChoices = computed(() => {
  const selected = selectedRelation.value ?? selectedDataFlow.value
  const choices = new Map<string, string>()
  if (!selected?.target) return choices
  const between = connectionsBetween(selected, [...visibleRelations.value, ...visibleDataFlows.value])
  for (const item of between) {
    const route = processLabels.value.get(item.source.id) + ' → ' + processLabels.value.get(item.target!.id)
    const name = 'flow' in item
      ? 'Datenfluss · ' + props.flowLabels.get(item.flow.id)
      : relationLabel(item.relation.type) + ' · ' + item.relation.label + ' · ' + item.relation.id
    choices.set(item.id, name + ' · ' + route)
  }
  return choices
})

// Beim Sprung aus der Hinweisliste darf das Zurücksetzen des Filters
// nicht nachträglich die gerade geöffnete Detailansicht schließen.
watch([search, departmentFilter, statusFilter, layerFilter, flowQuestionFilter], () => {
  page.value = 1
  selectedRelationId.value = ''
}, { flush: 'sync' })
watch(departments, names => {
  if (departmentFilter.value && !names.includes(departmentFilter.value)) departmentFilter.value = ''
}, { immediate: true })
function participatingDepartments(process: BusinessProcess) {
  return [...new Set(process.steps.map((step) => step.department).filter((department) => department && department !== process.domain))]
}

function dataFlowStats(processId: string) {
  const flows = relatedDataFlows(processId)
  return {
    total: flows.length,
    external: flows.filter((flow) => flow.isExternal).length,
    open: !complete.value && flows.some(flow => reviewFor(flow).unchecked)
      ? null : flows.filter(flow => reviewFor(flow).issues.length).length
  }
}

function departmentColor(department: string) {
  const index = departments.value.indexOf(department)
  return departmentColors[Math.max(0, index) % departmentColors.length] ?? '#246bfd'
}

function edgeColor(type: ProcessRelationType) {
  return relationTypes.find((item) => item.id === type)?.color ?? '#246bfd'
}

const sensitivityColors: Record<DataFlow['sensitivity'], string> = {
  unclassified: '#77756f',
  public: '#168a5b',
  internal: '#246bfd',
  confidential: '#d98212',
  personal: '#c23b54'
}

function toolLabel(id?: string) {
  return props.tools.find((tool) => tool.id === id)?.name || id || 'Kein AI-Tool'
}

interface LayoutResult {
  width: number
  height: number
  nodes: LandscapeNode[]
  obstacles: MapObstacle[]
}

const layout = computed<LayoutResult>(() => {
  const compact = densityMode.value === 'overview'
  const groupsByLayer = layerMeta.map((layer) => {
    const layerProcesses = visibleProcesses.value.filter((process) => process.landscapeLayer === layer.id)
    const grouped = new Map<string, BusinessProcess[]>()
    for (const process of layerProcesses) {
      const group = grouped.get(process.domain) ?? []
      group.push(process)
      grouped.set(process.domain, group)
    }
    return [...grouped].sort(([a], [b]) => a.localeCompare(b, 'de')).map(([department, members]) => ({
      department, processes: members.sort((a, b) => a.name.localeCompare(b.name, 'de'))
    }))
  })
  const systems = visibleDataFlows.value.filter(item => !item.target)
  const grid = landscapeGrid(
    groupsByLayer.map(groups => groups.map(group => group.processes.length)),
    compact,
    systems.length > 0
  )
  const nodes: LandscapeNode[] = []
  const obstacles: MapObstacle[] = []
  const processPositions = new Map<string, { x: number; y: number }>()

  layerMeta.forEach((layer, layerIndex) => {
    const band = grid.bands[layerIndex]!
    obstacles.push({ id: layer.id, kind: 'header', x: 14, y: band.y + 10, width: 252, height: 32 })
    groupsByLayer[layerIndex]!.forEach((group, i) => {
      const box = band.groups[i]!
      const { x, y, width, height } = box
      obstacles.push({ ...box, id: group.department, kind: 'header', height: 48 })
      const departmentData = {
        name: group.department,
        count: group.processes.length,
        color: departmentColor(group.department),
        initials: departmentInitials(group.department)
      }
      nodes.push({
        id: `department-${layer.id}-${group.department}`,
        type: 'department',
        position: { x, y },
        data: departmentData,
        selectable: false,
        draggable: false,
        connectable: false,
        focusable: false,
        zIndex: -1,
        style: { pointerEvents: 'none', width: `${width}px`, height: `${height}px` }
      })
      nodes.push({
        id: `department-label-${layer.id}-${group.department}`,
        type: 'departmentLabel',
        position: { x: x + width / 2, y: y + height / 2 },
        data: {
          ...departmentData,
          layer: layer.name,
          target: { ...box, first: processNodeId(group.processes[0]!.id) }
        },
        selectable: false,
        draggable: false,
        connectable: false,
        focusable: false,
        style: { pointerEvents: 'none' },
        zIndex: 6
      })

      group.processes.forEach((process, processIndex) => {
        const position = grid.position(box, processIndex)
        const processKpis = metricsById.value.get(process.id)!
        const stats = dataFlowStats(process.id)
        processPositions.set(process.id, position)
        obstacles.push({ ...position, ...grid.card, id: processNodeId(process.id), kind: 'process' })
        nodes.push({
          id: processNodeId(process.id),
          type: 'landscapeProcess',
          position,
          style: { width: grid.card.width + 'px', height: grid.card.height + 'px' },
          data: {
            process,
            automationRate: metricPercent(processKpis.automationRate, processKpis.activities),
            aiShare: metricPercent(processKpis.aiShare, processKpis.activities),
            dataFlows: stats.total,
            externalFlows: stats.external,
            openFlows: stats.open,
            departments: participantsById.value.get(process.id)!,
            compact
          },
          domAttributes: { role: 'button' },
          draggable: false,
          zIndex: 4
        })
      })
    })
    nodes.push({
      id: `layer-${layer.id}`,
      type: 'landscapeLayer',
      position: { x: 0, y: band.y },
      data: layer,
      selectable: false,
      draggable: false,
      connectable: false,
      focusable: false,
      zIndex: -3,
      style: { pointerEvents: 'none', width: `${grid.width}px`, height: `${band.height}px` }
    })
  })

  const lanes = systemGrid(grid, systems.map(item => processPositions.get(item.source.id)!.y + 18))
  systems.forEach((item, index) => {
    const position = lanes.positions[index]!
    obstacles.push({ ...position, width: 154, height: 58, id: `system::${item.flow.id}`, kind: 'system' })
    nodes.push({
      id: `system::${item.flow.id}`,
      type: 'externalSystem',
      position,
      data: {
        label: item.flow.direction === 'inbound' ? item.flow.sourceSystem : item.flow.targetSystem,
        tool: toolLabel(item.flow.aiToolId),
        status: item.flow.controlStatus,
        inbound: item.flow.direction === 'inbound',
        external: item.flow.isExternal
      },
      draggable: false,
      selectable: false,
      connectable: false,
      zIndex: 4,
      domAttributes: { role: 'button' },
      style: { width: '154px', height: '58px' }
    })
  })

  return { nodes, obstacles, width: lanes.width, height: lanes.height }
})

const shell = useTemplateRef<HTMLElement>('shell')
const {
  fitted, fitOptions, minZoom, viewportZoom, cancelRefit, refitMap,
  handleFlowInit, handleViewportChange, zoomToDepartment
} = useLandscapeViewport(shell, layout, isFullscreen)
const isDomainZoom = computed(() => visibleProcesses.value.length > 6 && viewportZoom.value < 0.58)
const semanticLabelScale = computed(() => Math.max(1, 1 / Math.max(viewportZoom.value, minZoom)).toFixed(2))
const layerCounts = computed(() => Object.fromEntries(layerMeta.map((layer) => [layer.id, props.processes.filter((process) => process.landscapeLayer === layer.id).length])) as Record<LandscapeLayer, number>)

watch(visibleProcesses, () => { if (!listView.value) refitMap() })

// SVG unterscheidet „tabindex“ vom HTML-Property „tabIndex“, das Vue Flow setzt.
const focusableEdge = { tabindex: 0, 'aria-roledescription': 'Verbindung' }
const connections = computed<Edge[]>(() => {
  const relationEdges = visibleRelations.value.map<Edge>(item => {
    const color = edgeColor(item.relation.type)
    return {
      id: item.id,
      ariaLabel: item.relation.label || 'Prozessverbindung öffnen',
      domAttributes: focusableEdge,
      source: processNodeId(item.source.id),
      target: processNodeId(item.target.id),
      type: 'smoothstep',
      label: showRelationLabels.value ? item.relation.label : undefined,
      markerEnd: { type: 'arrowclosed', color, width: 16, height: 16 },
      style: { stroke: color, strokeWidth: 1.8, opacity: .88 },
      labelStyle: { fill: color, fontSize: 7.5, fontWeight: 700 },
      labelBgStyle: { fill: '#fff', fillOpacity: .96, stroke: color, strokeWidth: .4 },
      labelBgPadding: [6, 4],
      labelBgBorderRadius: 6,
      pathOptions: { offset: 18, borderRadius: 8 },
      zIndex: 2
    }
  })
  const dataFlowEdges = flowArrows.value.groups.map<Edge>(group => {
    const { first: item, count, sensitivity, external, review, blocked } = group
    const color = sensitivity ? sensitivityColors[sensitivity] : edgeColor('data')
    const isInboundSystem = !item.target && item.flow.direction === 'inbound'
    const processNode = processNodeId(item.source.id)
    const otherNode = item.target ? processNodeId(item.target.id) : `system::${item.flow.id}`
    const source = isInboundSystem ? otherNode : processNode
    const target = isInboundSystem ? processNode : otherNode
    const multiple = count > 1 ? count + ' Datenflüsse' : ''
    const indicators = [external && 'EXT', review && 'PRÜFEN', blocked && 'BLOCKIERT'].filter(Boolean).join(' · ')
    const description = multiple
      ? [multiple, processLabels.value.get(item.source.id) + ' → ' + processLabels.value.get(item.target!.id), indicators].filter(Boolean).join(' · ')
      : props.flowLabels.get(item.flow.id)
    const label = showRelationLabels.value ? description : [multiple, indicators].filter(Boolean).join(' · ') || undefined
    return {
      id: item.id,
      ariaLabel: description,
      domAttributes: focusableEdge,
      source,
      target,
      targetHandle: isInboundSystem ? 'target-right' : undefined,
      type: 'smoothstep',
      label,
      markerEnd: { type: 'arrowclosed', color, width: 17, height: 17 },
      style: {
        stroke: color,
        strokeWidth: review || blocked ? 2.6 : 2,
        strokeDasharray: external ? '6 3' : undefined,
        opacity: .94
      },
      labelStyle: { fill: color, fontSize: 7.5, fontWeight: 800 },
      labelBgStyle: { fill: '#fffef9', fillOpacity: .98, stroke: color, strokeWidth: .7 },
      labelBgPadding: [6, 4],
      labelBgBorderRadius: 0,
      pathOptions: { offset: 22, borderRadius: 6 },
      zIndex: 3
    }
  })
  return [...relationEdges, ...dataFlowEdges]
})

// Reine Texteingaben oder die Legende verändern die Linienführung nicht.
const routes = computed<{
  obstacles: MapObstacle[]
  edges: Edge[]
  paths: Array<ReturnType<typeof pathThrough> | undefined>
}>(previous => {
  const edges = connections.value
  const obstacles = layout.value.obstacles
  if (previous?.obstacles === obstacles && previous.edges.length === edges.length && edges.every((edge, i) =>
    previous.edges[i]!.source === edge.source && previous.edges[i]!.target === edge.target
  )) return previous
  const route = createMapRouter(obstacles)
  const paths = edges.map(({ source, target }) => {
    const points = route(source, target)
    return points && pathThrough(points)
  })
  return { obstacles, edges, paths }
})
const baseEdges = computed<Edge[]>(() => {
  const { paths, obstacles } = routes.value
  const place = createLabelPlacer(obstacles, layout.value)
  return connections.value.map((edge, i) => {
    const route = paths[i]
    if (!route) return edge
    const badge = typeof edge.label === 'string' && edge.label ? place(route.points, edge.label) : undefined
    return { ...edge, type: 'routed', zIndex: route.zIndex, data: { path: route.path, badge } }
  })
})

// Beim Öffnen der Details nur die gewählte Verbindung ersetzen. Vue Flow
// kann alle übrigen Pfade samt ihrer Beschriftungen weiterverwenden.
const edges = computed(() => {
  const base = baseEdges.value
  const id = selectedRelationId.value
  if (!id) return base
  const arrowId = flowArrows.value.arrowFor.get(id) ?? id
  const index = base.findIndex(edge => edge.id === arrowId)
  const edge = base[index]
  if (!edge) return base
  const label = selectedDataFlow.value ? props.flowLabels.get(selectedDataFlow.value.flow.id) : edge.ariaLabel
  return base.with(index, { ...edge, animated: true, label: label ?? edge.label, zIndex: 5 })
})

const relationLabel = (type: ProcessRelationType) => relationTypes.find((item) => item.id === type)?.label ?? type

async function openProcess(id: string) {
  // Vor dem Entfernen der Karte das native Vollbild geordnet verlassen.
  await exitFullscreen()
  emit('openProcess', id)
}

onBeforeRouteLeave(() => exitFullscreen())

// Beim Verkleinern keinen Fokus auf einem nun unsichtbaren Knoten lassen.
watch(isDomainZoom, overview => {
  const active = document.activeElement
  if (overview && active?.closest('.vue-flow__node') && mapCard.value?.contains(active)) {
    mapCard.value.focus({ preventScroll: true })
  }
})

function openDepartment(target: DepartmentTarget) {
  if (!isDomainZoom.value) return
  selectedRelationId.value = ''
  detailOrigin = undefined
  void zoomToDepartment(target)
}

function handleNodeClick(event: { node: Node }) {
  detailOrigin = undefined
  selectedRelationId.value = ''
  if (event.node.type === 'landscapeProcess') openProcess(event.node.id.slice(processPrefix.length))
  if (event.node.type === 'externalSystem') selectedRelationId.value = event.node.id.replace(/^system::/, 'flow::')
}

function focusMapStart() {
  const selector = isDomainZoom.value ? '.department-map-label' : '.vue-flow__node-landscapeProcess'
  mapCard.value?.querySelector<HTMLElement>(selector)?.focus()
}

function focusMapControls() {
  mapCard.value?.querySelector<HTMLButtonElement>('.vue-flow__controls-button:enabled')?.focus()
}

function activateMapItem(event: KeyboardEvent) {
  cancelRefit()
  if (event.key !== 'Enter' && event.key !== ' ') return
  const element = event.target as HTMLElement | SVGElement
  const id = element.getAttribute('data-id')
  if (!id) return
  if (element.classList.contains('vue-flow__node-landscapeProcess')) openProcess(id.slice(processPrefix.length))
  else if (element.classList.contains('vue-flow__node-externalSystem')) selectedRelationId.value = id.replace(/^system::/, 'flow::')
  else if (element.classList.contains('vue-flow__edge')) selectedRelationId.value = id
  else return
  event.preventDefault()
  event.stopPropagation()
  if (selectedRelationId.value && !element.classList.contains('vue-flow__node-landscapeProcess')) {
    detailOrigin = element
    nextTick(() => detailClose.value?.focus())
  }
}

function closeDetails() {
  const origin = detailOrigin
  detailOrigin = undefined
  selectedRelationId.value = ''
  nextTick(() => {
    if (origin?.isConnected) origin.focus({ preventScroll: true })
    if (!origin || document.activeElement !== origin) mapCard.value?.focus({ preventScroll: true })
  })
}

function resetFilters() {
  search.value = ''
  departmentFilter.value = ''
  statusFilter.value = 'all'
  layerFilter.value = 'all'
  flowQuestionFilter.value = 'all'
  relationFilter.value = 'all'
  selectedRelationId.value = ''
}

function changeView(list: boolean) {
  selectedRelationId.value = ''
  listPreference.value = list
}

function handleEdgeClick(id: string) {
  detailOrigin = undefined
  selectedRelationId.value = id
}

function tidyMap() {
  selectedRelationId.value = ''
  nextTick(refitMap)
}

function setDensity(mode: 'overview' | 'detail') {
  if (densityMode.value === mode) return
  densityMode.value = mode
  selectedRelationId.value = ''
  nextTick(refitMap)
}

// Beim Abbrechen bleibt die Auswahl samt Tastaturfokus bestehen.
watch([selectedRelation, selectedDataFlow], ([relation, flow]) => {
  if (selectedRelationId.value && !relation && !flow) {
    closeDetails()
  }
})

function editListedRelation(event: MouseEvent, item: RelationView) {
  const button = event.currentTarget as HTMLButtonElement
  button.focus({ preventScroll: true })
  emit('editRelation', item.source.id, item.relation.id)
}

async function removeListedRelation(event: MouseEvent, item: RelationView) {
  const button = event.currentTarget as HTMLButtonElement
  const row = button.closest('.directory-row')
  const summary = button.closest('details')?.querySelector('summary')
  emit('removeRelation', item.source.id, item.relation.id)
  await nextTick()
  if (button.isConnected) return
  const target = summary?.isConnected ? summary : row?.querySelector<HTMLButtonElement>('.directory-open')
  target?.focus({ preventScroll: true })
}

function focusGap(gap: DataFlowGap, origin: HTMLButtonElement) {
  // Bei mehreren unklassifizierten Flüssen gehört der Hinweis zur
  // gesamten Übergabe. Das Register zeigt alle betroffenen Datensätze.
  if (gap.relationId) {
    return navigateTo({ path: '/process-map', query: { process: gap.processId, handoff: gap.relationId } })
  }
  if (!gap.dataFlowId) return openProcess(gap.processId)
  if (listView.value) {
    return navigateTo({ path: '/process-map', query: { process: gap.processId, flow: gap.dataFlowId } })
  }
  const id = 'flow::' + gap.dataFlowId
  showConnections.value = true
  if (!visibleDataFlows.value.some(item => item.id === id)) resetFilters()
  detailOrigin = origin
  selectedRelationId.value = id
  nextTick(() => {
    refitMap()
    detailClose.value?.focus({ preventScroll: true })
    mapCard.value?.scrollIntoView({ block: 'start' })
  })
}

watch(listView, list => {
  if (!list) void loadCanvas()
}, { immediate: true })
</script>

<template>
  <div class="landscape-view">
    <ProcessGaps :inert="isFullscreen" :process-labels="processLabels" @open="focusGap" />

    <article ref="mapCard" id="prozesse" tabindex="-1" class="card visual-map-card" :class="{ 'visual-map-card--fullscreen': isFullscreen }">
      <header class="visual-map-head">
        <div class="map-title">
          <h2>Prozesse und Datenflüsse</h2>
          <span role="status">{{ visibleProcesses.length }} von {{ processes.length }} Prozessen</span>
          <button v-if="visibleProcesses.length && (filterCount || search)" class="button-ghost" @click="resetFilters">Filter zurücksetzen</button>
          <NuxtLink to="/data-flows" class="tool-link">Datenflussregister und CSV-Export →</NuxtLink>
        </div>
        <div class="map-actions">
          <label class="map-search" data-process-tour="landscape-map">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>
            <input v-model="search" type="search" aria-label="Prozess oder Abteilung suchen" placeholder="Prozess, Aktivität, Abteilung …" />
          </label>
          <button type="button" class="button-secondary filter-toggle" :aria-expanded="filtersOpen" aria-controls="landscape-filters" @click="filtersOpen = !filtersOpen">
            Filter{{ filterCount ? ' (' + filterCount + ')' : '' }} {{ filtersOpen ? '−' : '+' }}
          </button>
          <div v-show="filtersOpen" id="landscape-filters" class="map-filter-tools">
            <select v-model="departmentFilter" aria-label="Abteilung filtern">
              <option value="">Alle Abteilungen</option>
              <option v-for="department in departments" :key="department" :value="department">{{ department }}</option>
            </select>
            <select v-model="statusFilter" aria-label="Status filtern">
              <option value="all">Alle Status</option>
              <option value="active">Produktiv</option>
              <option value="pilot">Pilot</option>
              <option value="planned">Geplant</option>
            </select>
            <select v-model="layerFilter" aria-label="Prozessebene filtern">
              <option value="all">Alle Ebenen · {{ processes.length }}</option>
              <option value="management">Steuerung · {{ layerCounts.management }}</option>
              <option value="core">Kernprozesse · {{ layerCounts.core }}</option>
              <option value="support">Unterstützung · {{ layerCounts.support }}</option>
            </select>
            <select v-model="flowQuestionFilter" aria-label="Governance-Frage filtern">
              <option value="all">Alle Datenflüsse</option>
              <option value="external">Nur externe Ziele</option>
              <option value="personal">Nur personenbezogene Daten</option>
              <option value="open">Nur offene Kontrollen</option>
              <option value="ai">Nur mit AI-Tool</option>
              <option value="owner_missing">Nur ohne Owner</option>
            </select>
          </div>
          <div class="map-command-tools" :class="{ 'list-commands': listView }">
            <div v-if="!isFullscreen" class="density-switch view-switch" data-process-tour="map-views" role="group" aria-label="Ansicht">
              <button :class="{ active: !listView }" :aria-pressed="!listView" @click="changeView(false)">Karte</button>
              <button :class="{ active: listView }" :aria-pressed="listView" @click="changeView(true)">Liste</button>
            </div>
            <div v-if="!listView" class="density-switch" role="group" aria-label="Darstellungsdichte">
              <button :aria-pressed="densityMode === 'overview'" :class="{ active: densityMode === 'overview' }" title="Reduzierte Karten für große Portfolios" @click="setDensity('overview')">Kompakt</button>
              <button :aria-pressed="densityMode === 'detail'" :class="{ active: densityMode === 'detail' }" title="Alle Prozessdetails direkt auf den Karten" @click="setDensity('detail')">Detail</button>
            </div>
            <button v-if="!listView" class="button-secondary" :aria-pressed="showConnections" @click="showConnections = !showConnections">{{ showConnections ? 'Pfeile aus' : 'Pfeile an' }}</button>
            <div v-if="!listView" class="map-icon-tools" role="group" aria-label="Kartenwerkzeuge">
              <button class="button-secondary icon-tool-button" aria-label="Landkarte aufräumen" title="Landkarte automatisch anordnen" @click="tidyMap">
                <span class="broom-icon" aria-hidden="true">🧹</span>
              </button>
              <button class="button-secondary icon-tool-button fullscreen-button" :aria-label="isFullscreen ? 'Vollbild beenden' : 'Landkarte im Vollbild öffnen'" :title="isFullscreen ? 'Vollbild beenden (Esc)' : 'Landkarte im Vollbild öffnen'" @click="toggleFullscreen">
                <svg v-if="!isFullscreen" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/></svg>
                <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 8h5V3M21 8h-5V3M3 16h5v5M21 16h-5v5"/></svg>
              </button>
            </div>
            <button @click="emit('createRelation')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
              Verbindung
            </button>
          </div>
        </div>
      </header>

      <div v-if="listView" ref="listHeading" tabindex="-1" class="process-directory">
        <p v-if="largeMap && listPreference === null" class="tool-note large-list">Große Karten öffnen sich als Liste. Über „Karte“ kannst du die gefilterte Auswahl grafisch anzeigen.</p>
        <div v-if="!listItems.length" class="tool-empty">
          <strong>{{ processListComplete ? 'Keine passenden Prozesse gefunden.' : 'Die Zuordnungen zu Policies sind noch nicht geprüft.' }}</strong>
          <button class="button-secondary" @click="resetFilters">Filter zurücksetzen</button>
        </div>
        <div v-for="{ process, name, flows, relations, metrics } in listItems" :key="process.id" class="directory-row">
          <button class="directory-open" @click="openProcess(process.id)">
            <span>
              <strong>{{ name }}</strong>
              <small>{{ process.domain }} · {{ process.owner || 'Verantwortung offen' }}</small>
              <small>{{ metrics.activities }} Aktivitäten · {{ metricPercent(metrics.aiShare, metrics.activities) }} KI-Anteil</small>
            </span>
            <span aria-hidden="true">→</span>
          </button>
          <div v-if="flows.length || relations.length" class="directory-links">
            <ProcessDirectorySection v-if="flows.length" v-slot="{ item: flow }" label="Datenflüsse"
              :process-id="process.id" :process-name="name" :items="flows" :search-text="flowText">
              <NuxtLink class="tool-link" :to="{ path: '/process-map', query: { process: process.id, flow: flow.id } }">
                {{ flowLabels.get(flow.id) }} · {{ dataFlowControlLabel[flow.controlStatus] }}
                <template v-if="reviewHint(flow)"> · {{ reviewHint(flow) }}</template>
              </NuxtLink>
            </ProcessDirectorySection>
            <ProcessDirectorySection v-if="relations.length" v-slot="{ item }" label="Prozessverbindungen"
              :process-id="process.id" :process-name="name" :items="relations" :search-text="relationText">
              <div class="directory-relation">
                <span>
                  {{ relationLabel(item.relation.type) }}
                  <template v-if="item.source.id === process.id">an
                    <NuxtLink class="tool-link" :to="{ path: '/process-map', query: { process: item.target.id } }">{{ processLabels.get(item.target.id) }}</NuxtLink>
                  </template>
                  <template v-else>von
                    <NuxtLink class="tool-link" :to="{ path: '/process-map', query: { process: item.source.id } }">{{ processLabels.get(item.source.id) }}</NuxtLink>
                  </template>
                </span>
                <strong>{{ item.relation.label || 'Ohne Bezeichnung' }}</strong>
                <div class="tool-actions">
                  <NuxtLink v-if="item.relation.type === 'handoff'" class="tool-link"
                    :to="transferRoute(item)">
                    {{ transferLabel(item) }}
                  </NuxtLink>
                  <button type="button" class="button-secondary" @click="editListedRelation($event, item)">Verbindung bearbeiten</button>
                  <button type="button" class="button-ghost" @click="removeListedRelation($event, item)">Verbindung entfernen</button>
                </div>
              </div>
            </ProcessDirectorySection>
          </div>
        </div>
        <ListPager :page="currentPage" :pages="pages" label="Seiten der Prozessliste" @go="goTo" />
      </div>
      <div v-if="!listView" class="relation-legend" role="group" aria-label="Verbindungen filtern" data-process-tour="relations">
        <span class="zoom-state" :class="{ 'zoom-state--domains': isDomainZoom }">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M3 12h3m12 0h3M12 3v3m0 12v3"/></svg>
          {{ isDomainZoom ? 'Bereichsansicht' : 'Prozessansicht' }}
        </span>
        <span v-if="densityMode === 'overview'" class="overview-note"><b>Übersichtsmodus</b> · {{ visibleProcesses.length }} Prozesse · Details per Klick</span>
        <button :aria-pressed="relationFilter === 'all'" :class="{ active: relationFilter === 'all' }" @click="relationFilter = 'all'">Alle Verbindungen <b>{{ allRelations.length + allDataFlows.length }}</b></button>
        <button v-for="type in relationTypes" :key="type.id" :aria-pressed="relationFilter === type.id" :class="{ active: relationFilter === type.id }" :style="{ '--relation-color': type.color }" @click="relationFilter = type.id">
          <i /> {{ type.label }} <b>{{ type.id === 'data' ? allDataFlows.length : allRelations.filter((item) => item.relation.type === type.id).length }}</b>
        </button>
        <button class="label-toggle" :class="{ active: showRelationLabels }" :aria-pressed="showRelationLabels" @click="showRelationLabels = !showRelationLabels">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 6h16M4 12h10M4 18h7"/></svg>
          Pfeiltexte
        </button>
        <span>Pfeil wählen für Details · freie Fläche ziehen · scrollen zum Zoomen</span>
      </div>

      <div
        v-if="!listView"
        ref="shell"
        class="map-shell"
        :class="{
          'map-shell--detail': selectedRelation || selectedDataFlow,
          'map-shell--overview': densityMode === 'overview' && visibleProcesses.length > 12,
          'map-shell--domains': isDomainZoom
        }"
        :style="{ '--semantic-label-scale': semanticLabelScale }"
        @keydown.capture="activateMapItem"
        @pointerdown.capture="cancelRefit"
        @wheel.capture.passive="cancelRefit"
      >
        <div v-if="canvas && visibleProcesses.length" class="map-skip">
          <button v-if="edges.length" type="button" @click="focusMapStart">
            {{ isDomainZoom ? 'Direkt zu den Bereichen' : 'Direkt zu den Prozessen' }}
          </button>
          <button type="button" @click="focusMapControls">Zur Kartensteuerung</button>
        </div>
        <component
          :is="canvas"
          v-if="canvas"
          :nodes="layout.nodes"
          v-model:fitted="fitted"
          :fit-options="fitOptions"
          :min-zoom="minZoom"
          :edges="edges"
          :nodes-focusable="!isDomainZoom"
          @init="handleFlowInit"
          @open-department="openDepartment"
          @viewport-change="handleViewportChange"
          @node-click="handleNodeClick"
          @open-edge="handleEdgeClick"
          @pane-click="selectedRelationId = ''"
        />
        <div v-else-if="canvasError" class="map-loading tool-stack" role="alert">
          <span>Die Kartenansicht konnte nicht geladen werden. Die Liste bleibt verfügbar.</span>
          <button class="button-secondary" @click="loadCanvas">Erneut versuchen</button>
        </div>
        <div v-else class="map-loading" role="status">Prozesslandkarte wird geladen …</div>

        <div v-if="canvas && !visibleProcesses.length" class="map-empty">
          <strong>Keine Prozesse gefunden</strong><button class="button-secondary" @click="resetFilters">Filter zurücksetzen</button>
        </div>

        <aside v-if="selectedRelation || selectedDataFlow" class="relation-detail"
          :class="{ 'data-flow-detail': selectedDataFlow }" @keydown.esc.stop.prevent="closeDetails">
          <header>
            <div v-if="selectedRelation">
              <span :style="{ color: edgeColor(selectedRelation.relation.type) }">{{ relationLabel(selectedRelation.relation.type) }}</span>
              <strong>Prozessverbindung</strong>
            </div>
            <div v-else-if="selectedDataFlow">
              <span :style="{ color: sensitivityColors[selectedDataFlow.flow.sensitivity] }">Datenfluss · {{ dataSensitivityLabel[selectedDataFlow.flow.sensitivity] }}</span>
              <strong>{{ flowLabels.get(selectedDataFlow.flow.id) }}</strong>
            </div>
            <button ref="detailClose" aria-label="Details schließen" @click="closeDetails">×</button>
          </header>
          <ChoicePicker
            v-if="connectionChoices.size > 1 && connectionChoices.has(selectedRelationId)"
            v-model="selectedRelationId"
            class="connection-choices"
            :label="'Verbindung wählen (' + connectionChoices.size + ')'"
            filter-label="Verbindung nach Name oder ID filtern"
            :choices="connectionChoices"
          />
          <template v-if="selectedRelation">
            <button class="detail-process" @click="openProcess(selectedRelation.source.id)"><small>Von · {{ selectedRelation.source.domain }}</small><strong>{{ processLabels.get(selectedRelation.source.id) }}</strong></button>
            <div class="detail-arrow" :style="{ color: edgeColor(selectedRelation.relation.type) }"><i />↓</div>
            <div class="detail-handoff"><small>Übergabe / Wirkung</small><strong>{{ selectedRelation.relation.label }}</strong></div>
            <div class="detail-arrow" :style="{ color: edgeColor(selectedRelation.relation.type) }"><i />↓</div>
            <button class="detail-process" @click="openProcess(selectedRelation.target.id)"><small>Nach · {{ selectedRelation.target.domain }}</small><strong>{{ processLabels.get(selectedRelation.target.id) }}</strong></button>
            <NuxtLink v-if="selectedRelation.relation.type === 'handoff'" class="tool-link transfer-link"
              :to="transferRoute(selectedRelation)">{{ transferLabel(selectedRelation) }}</NuxtLink>
            <button class="edit-relation button-secondary" @click="emit('editRelation', selectedRelation.source.id, selectedRelation.relation.id)">Verbindung bearbeiten</button>
            <button class="delete-relation" @click="emit('removeRelation', selectedRelation.source.id, selectedRelation.relation.id)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14"/></svg>
              Verbindung entfernen
            </button>
          </template>
          <template v-else-if="selectedDataFlow">
            <NuxtLink class="tool-link" :to="{ path: '/process-map', query: { process: selectedDataFlow.source.id, flow: selectedDataFlow.flow.id } }">Im Prozess bearbeiten →</NuxtLink>
            <div class="flow-detail-route">
              <span><small>Quelle</small><strong>{{ selectedDataFlow.flow.sourceSystem || selectedDataFlow.source.name }}</strong></span>
              <i>→</i>
              <span><small>{{ selectedDataFlow.flow.isExternal ? 'Externes Ziel' : 'Ziel' }}</small><strong>{{ selectedDataFlow.flow.targetSystem || selectedDataFlow.target?.name || 'Noch offen' }}</strong></span>
            </div>

            <div class="flow-detail-summary">
              <span><small>Daten</small><strong>{{ selectedDataFlow.flow.dataCategories.join(', ') || 'Noch nicht klassifiziert' }}</strong></span>
              <span><small>AI-Rolle</small><strong>{{ dataFlowRoleLabel[selectedDataFlow.flow.aiRole] }}</strong></span>
              <span><small>AI-Tool</small><strong>{{ toolLabel(selectedDataFlow.flow.aiToolId) }}</strong></span>
              <span><small>Owner</small><strong>{{ selectedDataFlow.flow.owner || 'Fehlt' }}</strong></span>
            </div>

            <DataFlowEditor :key="selectedDataFlow.flow.id" :flow="selectedDataFlow.flow" :processes="processes"
              @update="(id, patch) => emit('updateDataFlow', id, patch)" />

            <div class="flow-control-state" :class="`flow-control-state--${selectedDataFlow.flow.controlStatus}`">
              <strong>Dokumentierter Status · {{ dataFlowControlLabel[selectedDataFlow.flow.controlStatus] }}</strong>
              <span>{{ selectedDataFlow.flow.controlNote || 'Kontrollnachweis noch ergänzen.' }}</span>
              <small>{{ flowMonitoringLabels[selectedDataFlow.flow.monitoringStatus] }}</small>
            </div>
            <button class="delete-relation" @click="emit('removeDataFlow', selectedDataFlow.flow.id)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14"/></svg>
              Datenfluss entfernen
            </button>
          </template>
        </aside>
      </div>
    </article>
  </div>
</template>

<style scoped>
.landscape-view { min-width: 0; display: grid; gap: 12px; container-type: inline-size; }
.visual-map-card { min-width: 0; padding: 0; overflow: hidden; container-type: inline-size; }
.visual-map-head { padding: 12px 16px; display: grid; gap: 10px; border-bottom: 1px solid var(--border-strong); background: var(--surface-soft); }
.map-title { min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 4px 14px; }
.map-title h2 { margin: 0; font-size: 20px; }
.map-title span { font-size: 12px; color: var(--muted); }
.map-title .tool-link { margin-left: auto; }
.map-title button { min-height: 28px; font-size: 10.5px; padding: 0 8px; }
.map-actions { min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 8px; }
.map-search { min-width: 0; min-height: 40px; padding: 0 9px; display: flex; align-items: center; gap: 6px; border: 1px solid var(--border-strong); background: var(--surface-raised); }
.map-search svg { width: 14px; flex: 0 0 auto; color: var(--muted); }
.map-search input { width: 100%; min-width: 0; min-height: 34px; padding: 0; border: 0; font-size: 13px; background: transparent; }
.filter-toggle { padding-inline: 12px; font-size: 11px; min-height: 40px; }
.map-filter-tools { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.map-filter-tools select { width: 100%; min-width: 0; min-height: 40px; padding-inline: 10px; font-size: 13px; background: var(--surface-raised); }
.map-command-tools { grid-area: 1 / 3; min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.map-command-tools > button { min-height: 40px; padding: 0 10px; font-size: 10.5px; white-space: nowrap; }
.map-command-tools > button svg { width: 13px; }
.map-icon-tools { display: flex; align-items: center; gap: 4px; }
.map-command-tools .icon-tool-button { width: 40px; min-width: 40px; min-height: 40px; padding: 0; }
.map-command-tools .icon-tool-button svg { width: 17px; }
.map-actions .fullscreen-button { border-color: var(--ink); background: transparent; color: var(--text); }
.map-actions .fullscreen-button:hover { border-color: var(--ink); background: var(--ink); color: var(--paper); }
.density-switch { min-height: 34px; padding: 3px; display: flex; align-items: center; border: 1px solid var(--border-strong); background: var(--surface-raised); }.density-switch button { min-height: 32px; padding: 0 9px; border: 0; background: transparent; color: var(--muted); font-size: 7.7px; }.density-switch button:hover { border: 0; background: var(--surface-muted); color: var(--text); }.density-switch button.active { background: var(--ink); color: var(--acid); }
.relation-legend { min-height: 42px; padding: 6px 12px; display: flex; align-items: center; gap: 4px; border-bottom: 1px solid var(--border); background: #ebe8df; overflow-x: auto; }.relation-legend button { min-height: 27px; padding: 0 8px; flex: 0 0 auto; border-radius: 0; border-color: transparent; background: transparent; color: var(--muted); font-size: 6.7px; }.relation-legend button:hover { border-color: transparent; background: var(--paper); color: var(--text); }.relation-legend button.active { border-color: var(--ink); background: var(--ink); color: var(--paper); box-shadow: none; }.relation-legend button i { width: 13px; height: 2px; display: inline-block; background: var(--relation-color, #64748b); vertical-align: middle; }.relation-legend button b { margin-left: 3px; }.relation-legend .label-toggle { margin-left: 4px; border-left: 1px solid var(--border); border-radius: 0; }.relation-legend .label-toggle svg { width: 11px; }.relation-legend > span { margin-left: auto; flex: 0 0 auto; color: var(--muted-light); font-size: 6.3px; }.relation-legend .zoom-state { min-height: 28px; margin: 0 8px 0 0; padding: 0 8px; display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font-weight: 800; white-space: nowrap; }.relation-legend .zoom-state svg { width: 12px; }.relation-legend .zoom-state--domains { border-color: var(--blue); background: var(--accent-soft); color: #354dcc; }.relation-legend .overview-note { margin: 0 8px 0 0; padding-right: 12px; border-right: 1px solid var(--border-strong); color: var(--text); }.overview-note b { color: #354dcc; }
.map-shell { height: 700px; position: relative; display: grid; grid-template-columns: minmax(0, 1fr); background: #f1efe8; transition: 180ms; }
.map-shell--overview { height: 960px; }
.map-skip { position: absolute; z-index: 7; top: 10px; left: 10px; max-width: calc(100% - 20px); display: flex; flex-wrap: wrap; gap: 6px; }
.map-skip:not(:focus-within) { width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
/* Nur Vue Flow verschiebt den Ausschnitt. overflow: hidden würde die
   Zeichenfläche bei Tastaturfokus ein zweites Mal scrollen. */
.landscape-flow { min-width: 0; width: 100%; height: 100%; overflow: clip; }
.landscape-flow :deep(.vue-flow__node) { width: auto; padding: 0; border: 0; background: transparent; box-shadow: none; }
.landscape-flow :deep(.vue-flow__node-landscapeProcess), .landscape-flow :deep(.vue-flow__node-externalSystem) { transition: opacity 180ms; }
.landscape-flow :deep(.vue-flow__node.selected) { box-shadow: none; }
.landscape-flow :deep(.vue-flow__edge-path) { filter: none; }
.landscape-flow :deep(.vue-flow__edge-text) { font-family: 'DM Sans Variable', sans-serif; }
.landscape-flow :deep(.vue-flow__controls) { overflow: hidden; border: 1px solid var(--ink); border-radius: 0; box-shadow: none; }
.landscape-flow :deep(.vue-flow__controls-button) { width: 28px; height: 28px; border-color: var(--border); background: var(--paper); color: var(--text); }
.landscape-flow :deep(.vue-flow__minimap) { width: 118px; height: 76px; overflow: hidden; border: 1px solid var(--ink); border-radius: 0; background: rgba(241,239,232,.94); box-shadow: none; }
.map-loading, .map-empty { position: absolute; inset: 0; display: grid; place-content: center; background: #f1efe8; color: var(--muted); text-align: center; }
.map-empty { z-index: 10; }
.map-empty strong { font-size: 11px; }
.map-empty span { margin-top: 4px; font-size: 8px; }
.relation-detail { width: 276px; padding: 16px; position: absolute; z-index: 8; top: 12px; right: 12px; bottom: 12px; overflow-y: auto; border: 1px solid var(--border); border-radius: 12px; background: rgba(255,255,255,.97); box-shadow: 0 16px 40px rgba(20,34,56,.16); backdrop-filter: blur(8px); }.relation-detail > header { display: flex; justify-content: space-between; }.relation-detail > header > div { display: flex; flex-direction: column; }.relation-detail > header span { font-size: 7px; font-weight: 800; letter-spacing: .5px; text-transform: uppercase; }.relation-detail > header strong { margin-top: 3px; font-size: 13px; }.relation-detail > header button { width: 27px; min-height: 27px; padding: 0; border-color: transparent; background: transparent; color: var(--muted); font-size: 17px; }.detail-process { width: 100%; min-height: 65px; margin-top: 18px; padding: 11px; align-items: flex-start; flex-direction: column; border-color: var(--border); background: #f9fbfd; color: var(--text); text-align: left; }.detail-process:hover { border-color: #afc0d8; background: #fff; color: var(--text); }.detail-process small { color: var(--accent); font-size: 6px; font-weight: 800; text-transform: uppercase; }.detail-process strong { margin-top: 4px; font-size: 9px; }.detail-arrow { height: 32px; display: flex; align-items: center; justify-content: center; flex-direction: column; font-size: 10px; }.detail-arrow i { width: 1px; height: 13px; background: currentColor; }.detail-handoff { padding: 11px; border: 1px solid #dce4ef; border-radius: 8px; background: #fff; text-align: center; }.detail-handoff small { display: block; color: var(--muted-light); font-size: 6px; font-weight: 700; text-transform: uppercase; }.detail-handoff strong { margin-top: 4px; display: block; font-size: 8px; line-height: 1.4; }.delete-relation { width: 100%; margin-top: 20px; border-color: #f0c9c9; background: var(--err-soft); color: var(--err); }.delete-relation:hover { border-color: #e8aaaa; background: #ffe8e8; color: var(--err); }.delete-relation svg { width: 13px; }
.connection-choices { margin-block: 12px; min-width: 0; }
.data-flow-detail { width: 360px; }.flow-detail-route { margin-top: 15px; display: grid; grid-template-columns: 1fr auto 1fr; align-items: stretch; gap: 5px; }.flow-detail-route > span { min-width: 0; padding: 8px; display: flex; flex-direction: column; border: 1px solid var(--border-strong); background: var(--surface); }.flow-detail-route > i { display: grid; place-items: center; color: var(--purple); font-style: normal; }.flow-detail-route small, .flow-detail-summary small { color: var(--muted); font-size: 7.5px; font-weight: 800; text-transform: uppercase; }.flow-detail-route strong { margin-top: 3px; overflow: hidden; font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }.flow-detail-summary { margin-top: 9px; display: grid; grid-template-columns: 1fr 1fr; border: 1px solid var(--border); }.flow-detail-summary > span { min-width: 0; padding: 8px; display: flex; flex-direction: column; border-top: 1px solid var(--border); border-left: 1px solid var(--border); }.flow-detail-summary > span:nth-child(-n+2) { border-top: 0; }.flow-detail-summary > span:nth-child(odd) { border-left: 0; }.flow-detail-summary strong { margin-top: 3px; overflow: hidden; font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
.flow-control-state { margin-top: 12px; padding: 9px; display: flex; flex-direction: column; border-left: 4px solid var(--ok); background: var(--ok-soft); }.flow-control-state--review_required { border-color: var(--warn); background: var(--warn-soft); }.flow-control-state--blocked { border-color: var(--err); background: var(--err-soft); }.flow-control-state strong { font-size: 10px; }.flow-control-state span { margin-top: 3px; color: var(--muted); font-size: 8.5px; line-height: 1.4; }.flow-control-state small { margin-top: 5px; font-size: 8px; font-weight: 800; }
.visual-map-card--fullscreen {
  position: fixed; z-index: 1000; inset: 0; width: 100%; height: 100dvh;
  display: grid; grid-template-rows: auto auto minmax(0, 1fr);
  border: 0; background: var(--paper);
}
.visual-map-card--fullscreen .visual-map-head { max-height: 42dvh; overflow-y: auto; }
.visual-map-card--fullscreen .map-shell { height: auto; min-height: 0; transition: none; }
@media (max-width: 760px), (max-height: 520px) {
  .visual-map-card--fullscreen .map-title :is(h2, a, span) { display: none; }
  .visual-map-card--fullscreen .map-title:not(:has(button)) { display: none; }
  .visual-map-card--fullscreen .visual-map-head { padding: 8px; gap: 6px; }
  .visual-map-card--fullscreen .relation-legend { flex-wrap: nowrap; overflow-x: auto; }
  .visual-map-card--fullscreen .map-command-tools:not(.list-commands) { display: flex; justify-content: space-between; }
  .visual-map-card--fullscreen .map-command-tools .density-switch { width: auto; }
  .visual-map-card--fullscreen .landscape-flow :deep(.vue-flow__minimap) { display: none; }
}
@media (max-width: 1180px) {
  .map-shell { height: 680px; }
}
@media (max-width: 760px) {
  .map-shell { height: 700px; }
  .map-shell--overview { height: 840px; }
  .relation-detail { width: calc(100% - 20px); height: auto; max-height: 62%; top: auto; right: 10px; bottom: 10px; left: 10px; }
  .detail-process { margin-top: 12px; }
  .detail-arrow { height: 22px; }
}

/* The portfolio summary and map tools form separate, readable planes. */
.density-switch { min-height: 40px; }
.density-switch button { min-height: 34px; font-size: 10px; }
.relation-legend { min-height: 50px; padding-inline: 16px; border-bottom-color: var(--border-strong); background: #dcd9d0; }
.relation-legend button { min-height: 34px; font-size: 10px; }.relation-legend button:not(.active) { color: #494842; }
.relation-legend > span { color: #55544e; font-size: 9px; }
.map-shell, .map-loading, .map-empty { background: var(--surface-muted); }
.map-empty strong { font-size: 14px; }
.map-empty span { font-size: 11px; }
.relation-detail > header span { font-size: 10px; }
.relation-detail > header strong { font-size: 15px; }
.detail-process small, .detail-handoff small { font-size: 9px; }
.detail-process strong { font-size: 12px; }
.detail-handoff strong { font-size: 11px; }
.broom-icon { font-size: 16px; line-height: 1; }

/* Vue Flow setzt die Sichtbarkeit und Zeigerereignisse direkt am Knoten.
   Das Ausblenden muss die Maße für die Verbindungspfeile erhalten. */
.map-shell--domains .landscape-flow :deep(.vue-flow__node-landscapeProcess),
.map-shell--domains .landscape-flow :deep(.vue-flow__node-externalSystem),
.map-shell:not(.map-shell--domains) .landscape-flow :deep(.vue-flow__node-departmentLabel) {
  opacity: 0;
  visibility: hidden !important;
  pointer-events: none !important;
}
.landscape-flow :deep(.vue-flow__node-departmentLabel) {
  pointer-events: none;
  transition: opacity 160ms;
}
.map-shell--domains .landscape-flow :deep(.vue-flow__edge-path) {
  stroke-width: 3px !important;
  opacity: .92 !important;
}
.map-shell--detail .landscape-flow :deep(.vue-flow__edge:not(.animated, :hover, :focus-visible) .vue-flow__edge-path),
.landscape-flow :deep(.vue-flow__edges:hover .vue-flow__edge:not(.animated, :hover, :focus-visible) .vue-flow__edge-path) { opacity: .18 !important; }
.landscape-flow :deep(.vue-flow__edge:is(.animated, :hover) .vue-flow__edge-path) { stroke-width: 4px !important; opacity: 1 !important; }
.map-shell--domains .landscape-flow :deep(.vue-flow__edge-textwrapper) { visibility: hidden; }
.map-shell--domains .landscape-flow :deep(.department-island) {
  border-width: 2px;
  background: color-mix(in srgb, var(--department-color) 11%, rgba(248,246,239,.97));
}
.map-shell--domains .landscape-flow :deep(.department-island header) { display: none; }
.map-shell--domains .landscape-flow :deep(.map-layer > div) {
  transform: scale(min(2.4, var(--semantic-label-scale, 1.7)));
  transform-origin: top left;
}

@container (max-width: 1280px) {
  .relation-legend > span { display: none; }
}
@container (max-width: 910px) {
  .map-actions { grid-template-columns: minmax(0, 1fr) auto; }
  .map-command-tools { grid-area: auto / 1 / auto / -1; }
  .map-filter-tools { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 700px) {
  .visual-map-head { padding: 12px; }
  .map-title .tool-link { margin-left: 0; }
  .map-search input, .map-filter-tools select { font-size: 16px; }
  .filter-toggle { padding-inline: 9px; }
  .map-command-tools.list-commands { justify-content: space-between; }
  .map-command-tools.list-commands .view-switch { width: auto; }
  .directory-row { padding-inline: 14px; }
  .directory-open { overflow-wrap: anywhere; }
}
@container (max-width: 520px) {
  .map-filter-tools { grid-template-columns: minmax(0, 1fr); }
  .density-switch button { flex: 1; }
  .map-command-tools:not(.list-commands) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .map-command-tools > button:last-child { grid-column: 1 / -1; }
}
.relation-legend { flex-wrap: wrap; gap: 5px; }
.map-empty { gap: 12px; }
.map-empty strong { font-size: 15px; }
.landscape-flow :deep(button.vue-flow__controls-button) { width: 35px; height: 35px; padding: 5px; min-height: 0; border-radius: 0; }
.landscape-flow :deep(button.vue-flow__controls-button:hover) { background: var(--acid); }
.landscape-flow :deep(button.vue-flow__controls-button svg) { width: 16px; height: 16px; }
.landscape-flow :deep(.vue-flow__node-landscapeProcess:focus-visible) { outline: 4px solid var(--blue); }
.landscape-flow :deep(.vue-flow__edge), .landscape-flow :deep(.vue-flow__node-externalSystem) { cursor: pointer; }
.landscape-flow :deep(.vue-flow__edge:focus-visible .vue-flow__edge-path) { stroke: var(--blue) !important; stroke-width: 5px !important; }
.process-directory .pager, .large-list { padding: 14px 20px; }
.directory-row { padding: 14px 20px; border-bottom: 1px solid var(--border); }
.directory-open { display: flex; width: 100%; padding: 4px 0; align-items: center; justify-content: space-between; gap: 12px; border: 0; color: var(--ink); text-align: left; text-transform: none; letter-spacing: 0; font-size: 16px; border-radius: 0; background: transparent; overflow-wrap: anywhere; }
.directory-open:hover strong { text-decoration: underline; }
.directory-open small { font-size: 13px; font-weight: 450; color: var(--ink-soft); display: block; margin-top: 5px; }
.directory-open > span:last-child { font-size: 22px; }
.directory-links { display: flex; flex-wrap: wrap; gap: 0 24px; margin-top: 6px; }
.directory-relation { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; }
.directory-relation button, .relation-detail > button { white-space: normal; max-width: 100%; overflow-wrap: anywhere; }
.relation-detail { overflow-wrap: anywhere; }
.transfer-link { display: block; margin-top: 16px; }
.edit-relation { width: 100%; margin-top: 16px; }
.edit-relation + .delete-relation { margin-top: 8px; }
.directory-relation button { font-size: 12px; min-height: 34px; }
@container (max-width: 520px) {
  .map-command-tools .density-switch { grid-column: 1 / -1; width: 100%; }
  .map-command-tools > button { padding-inline: 5px; }
  .map-icon-tools { justify-content: flex-end; }
  .relation-legend { padding: 8px; }
  .relation-legend .zoom-state { display: none; }
  .relation-legend button { font-size: 9px; padding-inline: 7px; }
}
</style>
