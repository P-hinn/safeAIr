<script setup lang="ts">
const props = defineProps<{ page: number; pages: number; label: string }>()
const emit = defineEmits<{ go: [page: number] }>()
const target = ref('')
const errorId = useId()
const valid = computed(() => /^\d+$/.test(target.value) && Number(target.value) >= 1 && Number(target.value) <= props.pages)
const invalid = computed(() => !!target.value && !valid.value)

watch(() => [props.page, props.pages], () => { target.value = '' })

function jump() {
  if (!valid.value) return
  emit('go', Number(target.value))
  target.value = ''
}
</script>

<template>
  <nav v-if="pages > 1" class="tool-head pager" :aria-label="label">
    <div class="page-actions">
      <button type="button" class="button-secondary" :disabled="page === 1" @click="emit('go', page - 1)">Zurück</button>
      <span class="tool-note" role="status">Seite {{ page }} von {{ pages }}</span>
      <button type="button" class="button-secondary" :disabled="page === pages" @click="emit('go', page + 1)">Weiter</button>
    </div>
    <div v-if="pages > 5" class="jump">
      <label class="tool-note">Zu Seite
        <input v-model.trim="target" type="text" inputmode="numeric" enterkeyhint="go" autocomplete="off"
          :aria-invalid="invalid" :aria-describedby="invalid ? errorId : undefined" @keydown.enter.stop.prevent="jump" />
      </label>
      <button type="button" class="button-secondary" :disabled="!valid" @click="jump">Los</button>
    </div>
    <span v-if="invalid" :id="errorId" class="jump-error" role="status">Gib eine ganze Zahl von 1 bis {{ pages }} ein.</span>
  </nav>
</template>

<style scoped>
.pager { container-type: inline-size; gap: 8px 18px; }
.page-actions, .jump, .jump label { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.page-actions { flex: 1 1 270px; justify-content: space-between; }
.jump { justify-content: center; margin-inline: auto; }
.jump input { width: 68px; min-height: 40px; padding: 6px; font-size: 15px; text-align: center; }
.jump-error { width: 100%; color: var(--err); font-size: 13px; text-align: center; }
@container (min-width: 490px) {
  .jump-error { text-align: right; }
}
@container (max-width: 300px) {
  .page-actions span { order: -1; width: 100%; text-align: center; }
}
</style>
