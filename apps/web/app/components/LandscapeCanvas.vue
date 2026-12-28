<script setup lang="ts">
import { Background, BaseEdge, Controls, EdgeLabelRenderer, Handle, MiniMap, Position, VueFlow, type Node, type VueFlowInstance } from '@xyflow/vue'
import type { DepartmentTarget, LandscapeEdge, LandscapeNode } from '~/types/landscape'
import type { BusinessProcess } from '~/composables/useProcessMap'

const props = defineProps<{
  nodes: LandscapeNode[]
  fitOptions: { nodes?: LandscapeNode[]; padding: number; maxZoom: number }
  minZoom: number
  edges: LandscapeEdge[]
  nodesFocusable: boolean
}>()
const fitted = defineModel<boolean>('fitted', { required: true })
const emit = defineEmits<{
  init: [instance: VueFlowInstance<LandscapeNode>]
  openDepartment: [target: DepartmentTarget]
  openEdge: [id: string]
}>()
let flow: VueFlowInstance<LandscapeNode> | undefined
const nodes = shallowRef(props.nodes)

function init(instance: VueFlowInstance<LandscapeNode>) {
  flow = instance
  emit('init', instance)
}

// Maße bestehender Knoten beibehalten. Neu eingefügte Knoten direkt nach
// dem Rendern vermessen, bevor WebKit den gleichen Observer erneut auslöst.
watch(() => props.nodes, async next => {
  const added: string[] = []
  nodes.value = next.map(node => {
    const previous = flow?.getInternalNode(node.id)
    if (previous?.type === node.type && previous?.measured) return { ...node, measured: previous.measured }
    added.push(node.id)
    return node
  })
  if (!added.length) return
  await nextTick()
  if (props.nodes === next) flow?.updateNodeInternals(added)
})

const edgeHint = useTemplateRef('edgeHint')
watch(() => props.edges, () => edgeHint.value?.clear())

// Beim Tabben zu einer entfernten Karte scrollen manche Browser zuerst
// die ganze Seite. Die Karte selbst soll den Ausschnitt verschieben.
let lastScroll = 0
function leaveItem() {
  edgeHint.value?.clear()
  lastScroll = window.scrollY
}

function focusItem(event: FocusEvent) {
  edgeHint.value?.focusEdge(event)
  const target = event.target as Element
  if (!flow || !target.matches(':is(.vue-flow__node, .department-map-label):focus-visible')) return
  const pane = target.closest('.landscape-flow')
  if (!pane) return
  if (event.relatedTarget instanceof Element && pane.contains(event.relatedTarget) && lastScroll !== window.scrollY) {
    window.scrollTo({ top: lastScroll, behavior: 'instant' })
  }

  // Vue Flow selbst korrigiert nur vollständig verdeckte Knoten. Hier
  // zählen auch abgeschnittene Ränder und die Bedienfelder vor der Karte.
  const inset = pane.closest('.visual-map-card--fullscreen') ? 0
    : parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
  let rect = pane.getBoundingClientRect()
  let box = target.getBoundingClientRect()
  if (Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, inset) < box.height + 8) {
    pane.scrollIntoView({ block: 'center', behavior: 'instant' })
    rect = pane.getBoundingClientRect()
    box = target.getBoundingClientRect()
  }
  const top = Math.max(rect.top, inset)
  const bottom = Math.min(rect.bottom, window.innerHeight)
  const clear = box.left >= rect.left + 4 && box.right <= rect.right - 4 && box.top >= top + 4 && box.bottom <= bottom - 4
  if (clear && !Array.from(pane.querySelectorAll('.vue-flow__controls,.vue-flow__minimap')).some(control => {
    const b = control.getBoundingClientRect()
    return box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top
  })) return

  fitted.value = false
  const { x, y, zoom } = flow.getViewport()
  const centerY = bottom - top >= box.height ? (top + bottom) / 2 : rect.top + rect.height / 2
  void flow.setViewport({
    x: x + rect.left + rect.width / 2 - box.left - box.width / 2,
    y: y + centerY - box.top - box.height / 2,
    zoom
  })
}

// Alle Beschriftungen in einer gemeinsamen Ebene über den Pfeilen.
// Sonst kann eine kreuzende Linie den Klick auf einen fremden Text abfangen.
const labels = computed(() => props.edges.flatMap(edge => {
  const box = edge.data?.badge
  return box ? [{ edge, box }] : []
}))

function startMove({ event }: { event: MouseEvent | TouchEvent | null }) {
  edgeHint.value?.clear()
  if (event) fitted.value = false
}
const mapLabels = computed(() => ({
  'node.a11yDescription.default': 'Mit Enter oder Leertaste öffnen.',
  'edge.a11yDescription.default': 'Mit Enter oder Leertaste Details öffnen. Escape schließt die Details.',
  'controls.ariaLabel': 'Kartensteuerung',
  'controls.zoomIn.ariaLabel': 'Vergrößern',
  'controls.zoomOut.ariaLabel': 'Verkleinern',
  'controls.fitView.ariaLabel': props.fitOptions.nodes?.length ? 'Prozesse einpassen' : 'Gesamte Karte anzeigen',
  'minimap.ariaLabel': 'Kartenübersicht'
}))

function minimapColor(node: Node) {
  if (node.type === 'departmentLabel') return 'transparent'
  if (node.type === 'externalSystem') return '#c23b54'
  if (node.type === 'landscapeProcess') {
    const process = (node.data as { process: BusinessProcess }).process
    return process.landscapeLayer === 'management' ? '#7557d3' : process.landscapeLayer === 'core' ? '#246bfd' : '#168a5b'
  }
  return '#e6ebf2'
}
</script>

<template>
  <VueFlow
    :nodes="nodes"
    @init="init"
    @edge-click="emit('openEdge', $event.edge.id)"
    @edge-mouse-enter="edgeHint?.hoverEdge($event)"
    @edge-mouse-leave="edgeHint?.clear()"
    @focusin="focusItem"
    :auto-pan-on-node-focus="false"
    @focusout="leaveItem"
    @move-start="startMove"
    :edges="edges"
    :nodes-draggable="false"
    :elements-selectable="false"
    :nodes-focusable="nodesFocusable"
    :nodes-connectable="false"
    :delete-key-code="null"
    :aria-label-config="mapLabels"
    :min-zoom="minZoom"
    :max-zoom="1.6"
    :fit-view="true"
    :fit-view-options="fitOptions"
    class="landscape-flow"
  >
    <template #edge-routed="edge">
      <BaseEdge v-if="edge.data" :path="edge.data.path" :style="edge.style" :marker-end="edge.markerEnd" :interaction-width="16" />
    </template>
    <EdgeLabelRenderer v-if="labels.length" width="0" height="0">
      <div
        v-for="{ edge, box } in labels"
        :key="edge.id"
        :data-id="edge.id"
        class="map-route-label vue-flow__edge-textwrapper nodrag nopan"
        aria-hidden="true"
        :style="{
          left: box.x + 'px', top: box.y + 'px', width: box.width + 'px', height: box.height + 'px',
          borderColor: edge.style?.stroke
        }"
        @mouseenter="edgeHint?.hoverLabel($event, edge.ariaLabel)"
        @mouseleave="edgeHint?.clear()"
        @click.stop="emit('openEdge', edge.id)"
      >{{ edge.label }}</div>
    </EdgeLabelRenderer>
    <template #node-landscapeLayer="nodeProps"><LandscapeLayerNode v-bind="nodeProps" /></template>
    <template #node-department="nodeProps"><DepartmentMapNode v-bind="nodeProps" /></template>
    <template #node-departmentLabel="nodeProps">
      <DepartmentMapLabelNode
        v-bind="nodeProps"
        @open="emit('openDepartment', nodeProps.data.target)"
      />
    </template>
    <template #node-landscapeProcess="nodeProps"><LandscapeProcessNode v-bind="nodeProps" /></template>
    <template #node-externalSystem="nodeProps">
      <article class="external-system-node" :class="`external-system-node--${nodeProps.data.status}`">
        <Handle aria-hidden="true" type="target" :position="Position.Left" :is-connectable="false" />
        <Handle aria-hidden="true" type="source" :position="Position.Left" :is-connectable="false" />
        <small>{{ nodeProps.data.external ? 'Extern' : 'Intern' }} · {{ nodeProps.data.inbound ? 'Quelle' : 'Ziel' }}</small>
        <strong>{{ nodeProps.data.label || 'System offen' }}</strong>
        <span>{{ nodeProps.data.tool }}</span>
      </article>
    </template>
    <MapEdgeHint ref="edgeHint" />
    <Background color="#dfe5ed" :gap="18" :size="1" />
    <MiniMap v-if="!fitted || fitOptions.nodes?.length" :width="118" :height="76" :node-color="minimapColor" :pannable="true" :zoomable="true" position="bottom-right" />
    <Controls
      position="bottom-left" :show-interactive="false" :fit-view-options="fitOptions"
      @zoom-in="fitted = false" @zoom-out="fitted = false" @fit-view="fitted = true"
    />
  </VueFlow>
</template>

<style>
@import '@xyflow/vue/dist/style.css';
</style>

<style scoped>
.map-route-label {
  position: absolute;
  z-index: 4;
  cursor: pointer;
  padding: 0 6px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  border: 1px solid;
  background: #fffef9;
  color: var(--ink);
  text-align: center;
  font-size: 10px;
  font-weight: 750;
  line-height: 20px;
}
.map-route-label:hover { box-shadow: 0 0 0 1px var(--ink); }
.external-system-node { width: 154px; min-height: 58px; padding: 8px 10px; display: flex; justify-content: center; flex-direction: column; border: 1px dashed #c23b54; border-left: 4px solid #c23b54; background: #fff8f8; color: var(--text); box-shadow: 2px 2px 0 rgba(23,23,20,.08); }
.external-system-node small { color: #c23b54; font-size: 7px; font-weight: 800; text-transform: uppercase; }
.external-system-node strong { margin-top: 3px; overflow: hidden; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.external-system-node span { margin-top: 2px; overflow: hidden; color: var(--muted); font-size: 8px; text-overflow: ellipsis; white-space: nowrap; }
.external-system-node--review_required { border-top: 3px solid var(--warn); }
.external-system-node--blocked { border-top: 3px solid var(--err); background: var(--err-soft); }
</style>
