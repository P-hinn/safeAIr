/** Begrenze die Darstellung auf eine Seite. Für Zähler und Exporte bleibt die gesamte Auswahl erhalten. */
export function useListPage<T>(
  items: ComputedRef<T[] | undefined>, page: Ref<number>, headingKey: string,
  pageSize = 25, complete?: Readonly<Ref<boolean>>
) {
  const pages = computed(() => Math.max(1, Math.ceil((items.value?.length ?? 0) / pageSize)))
  const currentPage = computed(() => Math.max(1, Math.min(page.value, pages.value)))
  const visible = computed(() => items.value?.slice((currentPage.value - 1) * pageSize, currentPage.value * pageSize) ?? [])
  const heading = useTemplateRef<HTMLElement>(headingKey)
  watchEffect(() => {
    // Lokale Treffer bleiben beim Ausfall eines Katalogs bedienbar. Erst
    // die vollständige Liste darf die gemerkte Seite dauerhaft begrenzen.
    if (items.value && complete?.value !== false) page.value = currentPage.value
  })
  async function goTo(next: number, focus = true) {
    page.value = next
    await nextTick()
    if (heading.value) heading.value.scrollTop = 0
    if (!focus) return
    heading.value?.focus({ preventScroll: true })
    heading.value?.scrollIntoView({ block: 'start' })
  }
  // Bei Texteingaben nur die Trefferliste nach oben setzen. Die Seite
  // bleibt am Suchfeld, damit die nächste Eingabe dort ankommt.
  const resetPage = () => goTo(1, false)
  return { pages, currentPage, visible, goTo, resetPage }
}
