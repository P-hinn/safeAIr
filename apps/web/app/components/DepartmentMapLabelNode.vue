<script setup lang="ts">
import type { NodeProps } from '@xyflow/vue'
import type { LandscapeNodeOf } from '~/types/landscape'

const props = defineProps<NodeProps<LandscapeNodeOf<'departmentLabel'>>>()
defineEmits<{ open: [] }>()

const count = computed(() => props.data.count + (props.data.count === 1 ? ' Prozess' : ' Prozesse'))
const title = computed(() => `${props.data.name} · ${count.value} · ${props.data.layer} · Bereich vergrößern`)
</script>

<template>
  <button
    type="button"
    class="department-map-label nodrag nopan"
    :class="{ 'single-row': data.target.height < 210 }"
    :style="{ '--department-color': data.color, '--label-room': (data.target.width - 6) + 'px' }"
    :title="title"
    @click.stop="$emit('open')"
  >
    <span v-if="data.target.height >= 210" class="initials" aria-hidden="true">{{ data.initials }}</span>
    <span class="caption">
      <strong>{{ data.name }}</strong>
      <small>{{ count }}</small>
      <span class="action">{{ data.layer }} · Bereich vergrößern</span>
    </span>
    <svg v-if="data.count > 1" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6M10 6v8M6 10h8" />
    </svg>
  </button>
</template>

<style scoped>
.department-map-label {
  width: max-content;
  /* Selbst bei der kleinsten Zoomstufe innerhalb des Bereichs bleiben. */
  max-width: min(190px, calc(var(--label-room) / var(--semantic-label-scale, 1)));
  min-height: 0;
  border-radius: 2px;
  text-transform: none;
  letter-spacing: normal;
  line-height: 1.15;
  padding: 9px 12px;
  display: flex;
  align-items: center;
  gap: 9px;
  border: 1px solid var(--department-color);
  background: color-mix(in srgb, var(--department-color) 8%, #fffef9);
  box-shadow: 3px 3px 0 rgba(23,23,20,.1);
  color: #171714;
  text-align: left;
  cursor: zoom-in;
  pointer-events: auto;
  transform: translate(-50%, -50%) scale(var(--semantic-label-scale, 1));
}
.department-map-label:hover { background: white; }
.department-map-label:focus-visible { outline: 3px solid #171714; outline-offset: 2px; }
.initials { width: 29px; height: 29px; flex: 0 0 auto; display: grid; place-items: center; border: 1px solid var(--department-color); background: rgba(255,255,255,.66); color: color-mix(in srgb, var(--department-color) 66%, #171714); font-size: 9px; font-weight: 900; }
.caption { min-width: 0; display: flex; flex-direction: column; }
.department-map-label strong { overflow: hidden; font-size: 12px; line-height: 1.2; text-overflow: ellipsis; white-space: nowrap; }
.department-map-label small { margin-top: 2px; color: #5f5e57; font-size: 10px; }
.department-map-label svg { width: 16px; height: 16px; flex: 0 0 auto; }
.department-map-label.single-row { padding: 3px 5px; gap: 4px; }
.single-row strong { font-size: 11px; }
.single-row small { font-size: 9px; }
.action { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
