<script setup lang="ts">
import type { EdgeMouseEvent } from '@xyflow/vue'

// Ein einziger Hinweis in Bildschirmgröße statt aller Pfeile im Graphen
// bei jedem Mauswechsel neu zu berechnen.
const hint = shallowRef<{ label: string; x: number; y: number }>()
function showHint(element: Element, event?: MouseEvent, label = element.getAttribute('aria-label')) {
  const pane = element.closest('.landscape-flow')?.getBoundingClientRect()
  if (!label || !pane) return
  const x = event ? event.clientX - pane.left : pane.width / 2
  const y = event ? event.clientY - pane.top : Math.max(0, 68 - pane.top)
  hint.value = { label, x, y }
}

function hoverLabel(event: MouseEvent, label?: string) {
  if (event.currentTarget instanceof Element) showHint(event.currentTarget, event, label)
}

function hoverEdge({ event }: EdgeMouseEvent) {
  if (event instanceof MouseEvent) hoverLabel(event)
}

function focusEdge(event: FocusEvent) {
  const element = event.target as Element
  if (element.classList.contains('vue-flow__edge')) showHint(element)
}

function clear() {
  hint.value = undefined
}

defineExpose({ hoverEdge, hoverLabel, focusEdge, clear })
</script>

<template>
  <div
    v-if="hint"
    aria-hidden="true"
    class="map-edge-hint"
    :style="{ '--hint-x': hint.x + 'px', '--hint-y': hint.y + 'px' }"
  >{{ hint.label }}</div>
</template>

<style scoped>
.map-edge-hint {
  position: absolute;
  z-index: 6;
  pointer-events: none;
  width: min(230px, calc(100% - 20px));
  top: clamp(8px, calc(var(--hint-y) + 12px), 100% - 76px);
  left: clamp(10px, calc(var(--hint-x) - 115px), 100% - 240px);
  padding: 8px 10px;
  background: var(--ink);
  color: var(--paper);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.35;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
