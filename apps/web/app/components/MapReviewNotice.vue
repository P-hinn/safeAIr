<script setup lang="ts">
const { refresh } = useMapReviews()
</script>

<template>
  <div class="review-notice tool-note" role="status">
    <span>Policy-Abgleich nicht verfügbar. Hinweise zu fehlenden oder gesperrten Policies können fehlen.</span>
    <button type="button" class="button-secondary" @click="refresh()">Policy-Abgleich wiederholen</button>
  </div>
</template>

<style scoped>
.review-notice { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-block: 8px; color: var(--ink-soft); }
</style>
