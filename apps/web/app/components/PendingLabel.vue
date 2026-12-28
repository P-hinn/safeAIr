<script setup lang="ts">
defineProps<{ pending: boolean; message: string }>()
</script>

<template>
  <!-- Der Status belegt beim Laden schon den Platz der späteren Beschriftung. -->
  <span class="pending-label">
    <span :class="{ concealed: pending }"><slot /></span>
    <span v-if="pending">{{ message }}</span>
  </span>
</template>

<style scoped>
.pending-label { display: grid; min-width: 0; }
.pending-label > span { grid-area: 1 / 1; min-width: 0; }
.concealed { visibility: hidden; }
</style>
