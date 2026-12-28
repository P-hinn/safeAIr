import type { DataFlowGapType } from '../utils/flowReview'
import type { LandscapeLayer, ProcessStatus } from './useProcessMap'
import type { ActionItem } from '../utils/actions'
import type { RegisterCriteria, RegisterFilter } from '../utils/flowRegister'

interface ProcessFilters {
  search: string
  departmentFilter: string
  statusFilter: 'all' | ProcessStatus
  layerFilter: 'all' | LandscapeLayer
  flowQuestionFilter: 'all' | 'external' | 'personal' | 'open' | 'ai' | 'owner_missing'
  gapTypeFilter: 'all' | DataFlowGapType
  gapSearch: string
  listPreference: boolean | null
  sections: Map<string, { search: string; page: number }>
  page: number
  gapPage: number
}

function tabFilters<T extends object>(key: string, defaults: () => T) {
  const filters = useState(key, defaults)
  function reset() { Object.assign(filters.value, defaults()) }
  return { ...toRefs(filters.value), reset }
}

// Kurze Wege zum Designer und zurück sollen die gewählte Seite und Suche erhalten.
export function useProcessFilters() {
  return tabFilters('process-landscape-filters', (): ProcessFilters => ({
    search: '', departmentFilter: '', statusFilter: 'all', layerFilter: 'all',
    flowQuestionFilter: 'all', gapTypeFilter: 'all', gapSearch: '',
    listPreference: null, sections: new Map(), page: 1, gapPage: 1
  }))
}

export function useDashboardFilters() {
  return tabFilters('dashboard-filters', () => ({
    search: '', processPage: 1, expanded: false, urgentOnly: false, taskSearch: '',
    taskType: 'all' as ActionItem['type'] | 'score' | 'all', taskPage: 1
  }))
}

export function useRegisterFilters() {
  const filters = tabFilters('register-filters', (): RegisterCriteria & { page: number } => ({
    search: '', processId: '', role: 'either', partnerId: '', reference: '', filter: 'all', page: 1
  }))
  async function openTransfer(sourceId: string, targetId: string) {
    filters.reset()
    filters.processId.value = sourceId
    filters.role.value = 'source'
    filters.partnerId.value = targetId
    // Der vorübergehende Übergabe-Link soll die Zurück-Taste nicht abfangen.
    await navigateTo('/data-flows', { replace: true })
  }
  async function openRegister(reference = '', filter: RegisterFilter = 'all') {
    filters.reset()
    filters.reference.value = reference
    filters.filter.value = filter
    await navigateTo('/data-flows')
  }
  return { ...filters, openRegister, openTransfer }
}

// Nach Wiederherstellung oder Demowechsel keine Einträge der neuen Karte ausblenden.
export function useWorkspaceFilterReset() {
  const dashboard = useDashboardFilters()
  const register = useRegisterFilters()
  const landscape = useProcessFilters()
  return () => {
    dashboard.reset()
    register.reset()
    landscape.reset()
  }
}
