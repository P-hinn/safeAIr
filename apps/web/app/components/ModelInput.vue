<script setup lang="ts">
import { modelNameSchema } from '~/utils/policy'

const props = defineProps<{ list: string; models?: string[]; disabled?: boolean; required?: boolean }>()
const model = defineModel<string>({ required: true })
const limit = 30
const suggestions = computed(() => {
  const names = props.models ?? []
  if (names.length <= limit) return names
  const filter = model.value.trim().toLowerCase()
  const matching: string[] = []
  for (const name of names) {
    if (name.toLowerCase().includes(filter)) matching.push(name)
    if (matching.length === limit) break
  }
  return matching
})
</script>

<template>
  <label class="tool-field">
    <span>Modell</span>
    <input v-model="model" :list="list" :aria-invalid="!!model && !modelNameSchema.safeParse(model).success"
      :disabled="disabled" :required="required" placeholder="Modell-ID" />
    <datalist :id="list"><option v-for="name in suggestions" :key="name" :value="name" /></datalist>
  </label>
</template>
