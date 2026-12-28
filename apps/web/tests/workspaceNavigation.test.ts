import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref, toRefs, watchEffect } from 'vue'
import { choiceLabels, departmentInitials, labelPrefix } from '../app/utils/choiceLabels'
import {
  useDashboardFilters, useProcessFilters, useRegisterFilters, useWorkspaceFilterReset
} from '../app/composables/useWorkspaceFilters'
import { useListPage } from '../app/composables/useListPage'

beforeEach(() => {
  const states = new Map<string, unknown>()
  vi.stubGlobal('useState', (key: string, initial: () => unknown) => {
    if (!states.has(key)) states.set(key, ref(initial()))
    return states.get(key)
  })
  for (const [name, fn] of Object.entries({ computed, nextTick, toRefs, watchEffect })) vi.stubGlobal(name, fn)
})

afterEach(() => vi.unstubAllGlobals())

describe('Auswahl und Seitennavigation', () => {
  it('lässt zusammengehörige Zeichen in den Kürzeln von Prozessen und Bereichen intakt', () => {
    expect(labelPrefix('Projekt')).toBe('PR')
    expect(labelPrefix('👨‍👨‍👧‍👦🇦🇹 Team')).toBe('👨‍👨‍👧‍👦🇦🇹')
    expect(labelPrefix('a\u0308nderung')).toBe('A\u0308N')
    expect(departmentInitials('  Service / Einkauf & Vertrieb')).toBe('SE')
    expect(departmentInitials('👩🏽‍💻 Team')).toBe('👩🏽‍💻T')
    expect(departmentInitials('A\u0308nderungen & 🇨🇭')).toBe('A\u0308🇨🇭')
    expect(departmentInitials(' / ')).toBe('')
  })

  it('unterscheidet auch Dubletten, leere Bezeichnungen und vorhandene Namenszusätze', () => {
    const choices = [
      { id: 'a', name: ' Prüfen ' }, { id: 'b', name: 'Prüfen' },
      { id: 'c', name: 'Prüfen · a' }, { id: 'd', name: 'Prüfen · a (2)' },
      { id: 'e', name: '   ' }, { id: 'f', name: 'e' }, { id: 'g', name: 'Abschließen' }
    ]
    const labels = choiceLabels(choices, item => item.name)
    expect(new Set(labels.values()).size).toBe(choices.length)
    expect(labels.get('a')).toBe('Prüfen · a (3)')
    expect(labels.get('c')).toBe('Prüfen · a')
    expect(labels.get('g')).toBe('Abschließen')
    expect(choices[0]!.name).toBe(' Prüfen ')
  })

  it('hält die Suche im Tab und setzt sie beim Kartenwechsel in allen Ansichten zurück', () => {
    const home = useDashboardFilters()
    const landscape = useProcessFilters()
    const register = useRegisterFilters()
    home.urgentOnly.value = true
    home.taskPage.value = 3
    landscape.gapPage.value = 2
    landscape.gapSearch.value = 'Beleg 42'
    landscape.listPreference.value = true
    landscape.sections.value.set('p1', { search: 'Übergabe', page: 5 })
    register.search.value = 'Beispiel'
    register.processId.value = 'p1'
    register.page.value = 4
    expect(useRegisterFilters().search.value).toBe('Beispiel')
    expect(useDashboardFilters().taskPage.value).toBe(3)
    expect(useProcessFilters().gapPage.value).toBe(2)
    expect(useProcessFilters().gapSearch.value).toBe('Beleg 42')
    expect(useProcessFilters().sections.value.get('p1')).toEqual({ search: 'Übergabe', page: 5 })
    useWorkspaceFilterReset()()
    expect(home.urgentOnly.value).toBe(false)
    expect(home.taskPage.value).toBe(1)
    expect(landscape.gapPage.value).toBe(1)
    expect(landscape.gapSearch.value).toBe('')
    expect(landscape.listPreference.value).toBeNull()
    expect(landscape.sections.value.size).toBe(0)
    expect(register.search.value).toBe('')
    expect(register.processId.value).toBe('')
    expect(register.page.value).toBe(1)
  })

  it('öffnet mehrere passende Datenflüsse in Übergaberichtung und verlässt den Filter beim nächsten Einstieg', async () => {
    const navigateTo = vi.fn()
    vi.stubGlobal('navigateTo', navigateTo)
    const register = useRegisterFilters()
    register.page.value = 6
    register.search.value = 'Entwurf'
    register.reference.value = 'policy:standard'
    await register.openTransfer('Quelle', 'Ziel')
    expect(navigateTo).toHaveBeenCalledWith('/data-flows', { replace: true })
    expect(register.search.value).toBe('')
    expect(register.reference.value).toBe('')
    expect(register.processId.value).toBe('Quelle')
    expect(register.role.value).toBe('source')
    expect(register.partnerId.value).toBe('Ziel')
    expect(register.page.value).toBe(1)
    await register.openRegister('tool:presidio')
    expect(register.role.value).toBe('either')
    expect(register.partnerId.value).toBe('')
    expect(register.processId.value).toBe('')
  })

  it('öffnet eine konkrete Kontrolle ohne alte Suchbegriffe oder Metadaten in der URL', async () => {
    const navigateTo = vi.fn()
    vi.stubGlobal('navigateTo', navigateTo)
    const register = useRegisterFilters()
    register.page.value = 12
    register.search.value = 'Intern'
    register.processId.value = 'p42'
    await useRegisterFilters().openRegister('tool:presidio', 'personal')
    expect(navigateTo).toHaveBeenCalledWith('/data-flows')
    expect(register.search.value).toBe('')
    expect(register.processId.value).toBe('')
    expect(register.page.value).toBe(1)
    expect(register.reference.value).toBe('tool:presidio')
    expect(register.filter.value).toBe('personal')
  })

  it('behält beim erneuten Laden des Katalogs die Seite bis zur Antwort bei', async () => {
    const scope = effectScope()
    vi.stubGlobal('useTemplateRef', () => ref(null))
    const entries = ref<number[]>()
    const page = ref(2)
    const pager = scope.run(() => useListPage(computed(() => entries.value), page, 'liste', 2))!
    try {
      expect(pager.visible.value).toEqual([])
      expect(page.value).toBe(2)
      entries.value = [1, 2, 3]
      await nextTick()
      expect(pager.visible.value).toEqual([3])
      entries.value = undefined
      await nextTick()
      expect(page.value).toBe(2)
      entries.value = []
      await nextTick()
      expect(page.value).toBe(1)
    } finally {
      scope.stop()
    }
  })

  it('zeigt die verfügbaren Treffer, ohne die Seite einer noch unvollständigen Liste zu vergessen', async () => {
    const scope = effectScope()
    vi.stubGlobal('useTemplateRef', () => ref(null))
    const entries = ref([1, 2, 3])
    const complete = ref(false)
    const page = ref(3)
    const pager = scope.run(() => useListPage(computed(() => entries.value), page, 'liste', 2, complete))!
    try {
      expect(page.value).toBe(3)
      expect(pager.currentPage.value).toBe(2)
      expect(pager.visible.value).toEqual([3])
      entries.value = []
      await nextTick()
      expect(page.value).toBe(3)
      expect(pager.visible.value).toEqual([])
      entries.value = [1, 2, 3, 4, 5]
      complete.value = true
      await nextTick()
      expect(pager.currentPage.value).toBe(3)
      expect(pager.visible.value).toEqual([5])
      entries.value = [1]
      await nextTick()
      expect(page.value).toBe(1)
    } finally {
      scope.stop()
    }
  })

  it('respektiert einen ausdrücklichen Seitenwechsel während eines Ausfalls', async () => {
    const scope = effectScope()
    vi.stubGlobal('useTemplateRef', () => ref(null))
    const entries = ref([1, 2, 3])
    const complete = ref(false)
    const page = ref(3)
    const pager = scope.run(() => useListPage(computed(() => entries.value), page, 'liste', 2, complete))!
    try {
      expect(pager.currentPage.value).toBe(2)
      await pager.goTo(1)
      entries.value = [1, 2, 3, 4, 5]
      complete.value = true
      await nextTick()
      expect(page.value).toBe(1)
      expect(pager.visible.value).toEqual([1, 2])
    } finally {
      scope.stop()
    }
  })

  it('beginnt nach dem Filtern oben und lässt den Fokus im Suchfeld', async () => {
    const scope = effectScope()
    const heading = { focus: vi.fn(), scrollTop: 300, scrollIntoView: vi.fn() }
    vi.stubGlobal('useTemplateRef', () => ({ value: heading }))
    const page = ref(3)
    const pager = scope.run(() => useListPage(computed(() => [1, 2, 3, 4, 5]), page, 'liste', 2))!
    try {
      await pager.resetPage()
      expect(pager.visible.value).toEqual([1, 2])
      expect(heading.scrollTop).toBe(0)
      expect(heading.focus).not.toHaveBeenCalled()
      expect(heading.scrollIntoView).not.toHaveBeenCalled()
    } finally {
      scope.stop()
    }
  })

  it('begrenzt die Seite bei kleinen Ergebnismengen und setzt Fokus und Scrollposition', async () => {
    const scope = effectScope()
    const heading = { focus: vi.fn(), scrollTop: 400, scrollIntoView: vi.fn() }
    const useTemplateRef = vi.fn(() => ({ value: heading }))
    vi.stubGlobal('useTemplateRef', useTemplateRef)
    const entries = ref([1, 2, 3, 4, 5])
    const page = ref(3)
    const pager = scope.run(() => useListPage(computed(() => entries.value), page, 'liste', 2))!
    try {
      expect(useTemplateRef).toHaveBeenCalledWith('liste')
      expect(pager.visible.value).toEqual([5])
      await pager.goTo(2)
      expect(pager.visible.value).toEqual([3, 4])
      expect(heading.scrollTop).toBe(0)
      expect(heading.focus).toHaveBeenCalledWith({ preventScroll: true })
      expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
      entries.value.splice(2)
      await nextTick()
      expect(page.value).toBe(1)
      expect(pager.visible.value).toEqual([1, 2])
      entries.value = []
      await pager.goTo(-1)
      expect(page.value).toBe(1)
      expect(pager.pages.value).toBe(1)
      expect(pager.visible.value).toEqual([])
    } finally {
      scope.stop()
    }
  })
})
