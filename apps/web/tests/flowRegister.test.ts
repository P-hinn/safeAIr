import { describe, expect, it } from 'vitest'
import {
  createDefaultDataFlows, createDefaultProcesses,
  flowsByProcess, type DataFlow
} from '../app/composables/useProcessMap'
import { analyzeDataFlowGaps, flowReview } from '../app/utils/flowReview'
import { governanceActions } from '../app/utils/actions'
import { filterRegister, flowRegister, registerCsv, referenceIndex, referenceOptions, toolReference } from '../app/utils/flowRegister'
import { flowPolicyIndex, policyInventorySchema } from '../app/utils/policy'

const processes = createDefaultProcesses()
const flows = createDefaultDataFlows()
const records = [
  { id: 'nur-pii', name: 'Kontaktschutz', builtin: true },
  { id: 'standard', name: 'Standard', builtin: true },
  { id: 'strikt', name: 'Strikt', builtin: true }
]
const policies = flowPolicyIndex(records)

describe('Datenflussregister', () => {
  it('unterscheidet gleichnamige Prozesse und Aktivitäten auch in den Zeilen und im Export', () => {
    const process = processes[0]!
    const steps = process.steps.slice(0, 2).map(step => ({ ...step, title: 'Freigabe' }))
    const source = { ...process, name: 'Einkauf', steps }
    const target = { ...source, id: 'Filiale' }
    const flow = { ...flows[0]!, sourceProcessId: source.id, targetProcessId: target.id, sourceStepId: steps[1]!.id }
    const rows = flowRegister([source, target], [flow])
    expect(rows[0]?.source).toBe('Einkauf · ' + source.id)
    expect(rows[0]?.target).toBe('Einkauf · Filiale')
    expect(rows[0]?.step).toBe('Freigabe · ' + flow.sourceStepId)
    expect(registerCsv(rows)).toContain('Einkauf · Filiale')
  })

  it('verwendet dieselben eindeutigen Namen in Aufgaben, Register und Export', () => {
    const source = processes[0]!
    const sample = source.steps.find(step => step.bpmnElementType.includes('Task'))!
    const steps = ['A', 'B'].map(id => ({ ...sample, id, owner: '', title: 'Freigeben' }))
    const duplicates = ['P1', 'P2'].map(id => ({ ...source, id, name: 'Einkauf', steps }))
    const data = ['F1', 'F2', 'F3'].map((id, index) => ({
      ...flows[0]!, id, owner: '', label: index === 2 ? 'Kauf · F1' : 'Kauf',
      sourceStepId: 'A', sourceProcessId: 'P1', targetProcessId: 'P2'
    }))
    const rows = flowRegister(duplicates, data)
    const tasks = governanceActions(duplicates, data)
    const flowTasks = tasks.filter(task => task.type === 'Datenfluss')
    expect(rows.map(row => row.title)).toEqual(['Kauf · F1 (2)', 'Kauf · F2', 'Kauf · F1'])
    expect(flowTasks.map(task => task.title)).toEqual(rows.map(row => row.title))
    expect(flowTasks[0]?.processName).toBe(rows[0]?.source)
    expect(tasks.find(item => item.query.process === 'P2' && item.query.step === 'A')?.processName).toBe(rows[0]?.target)
    expect(tasks.find(item => item.query.step === 'B')?.title).toBe('Freigeben · B')
    expect(registerCsv(rows)).toContain('"Kauf · F1 (2)"')
    expect(filterRegister(rows, { search: 'Kauf · F1 (2)' })).toEqual([rows[0]])
    expect(data.map(flow => flow.label)).toEqual(['Kauf', 'Kauf', 'Kauf · F1'])
  })

  it('trennt genaue Verknüpfungen von gleichlautenden Namen und Teiltreffern', () => {
    const linked: DataFlow = {
      ...flows[0]!, id: 'verbunden', linkedPolicyIds: ['standard', 'standard'], aiToolId: 'presidio',
      linkedGuardrailIds: ['presidio', 'heuristic', 'safair-guard'], monitoringStatus: 'observed'
    }
    const other: DataFlow = { ...flows[1]!, id: 'anders', linkedPolicyIds: ['standard-plus'],
      aiToolId: 'standard', linkedGuardrailIds: [], monitoringStatus: 'deviation' }
    const unlinked: DataFlow = { ...other, id: 'ohne', aiToolId: '', linkedPolicyIds: [] }
    const data = [linked, other, unlinked]
    const rows = flowRegister(processes, data, policies)
    const index = referenceIndex(data)
    for (const [key, matches] of index) {
      expect(filterRegister(rows, { reference: key }).map(row => row.flow)).toEqual(matches)
    }
    expect(index.get('policy:standard')).toEqual([linked])
    expect(index.get('tool:standard')).toEqual([other])
    expect(index.get(toolReference('heuristic'))).toEqual([linked])
    expect(index.get(toolReference('presidio'))).toEqual([linked])
    expect(index.get('monitoring:deviation')).toEqual([other, unlinked])
    expect(filterRegister(rows, { filter: 'unlinked' }).map(row => row.flow)).toEqual([unlinked])
    const choices = referenceOptions(data, policies).flatMap(group => group.options)
    expect(choices).toContainEqual(['policy:standard', 'Standard'])
    expect(choices).toContainEqual(['policy:standard-plus', 'standard-plus'])
    expect(choices).toContainEqual(['tool:safair-guard', 'safAIr Guardrails'])
    expect(new Set(choices.map(([key]) => key))).toEqual(new Set(index.keys()))
  })

  it('trennt Hin- und Rückweg bei gleichen Namen, weiteren Empfängern und externen Zielen', () => {
    const source = processes[0]!.id
    const target = processes[1]!.id
    const other = processes[2]!.id
    const item = (id: string, from: string, to?: string): DataFlow => ({
      ...flows[0]!, id, sourceProcessId: from, targetProcessId: to, isExternal: !to
    })
    const rows = flowRegister(processes.map(p => ({ ...p, name: 'Freigabe' })), [
      item('hin', source, target), item('retour', target, source), item('anderer', source, other),
      item('extern', source), item('intern', other, target)
    ], policies)
    const matching = (role: 'source' | 'target' | 'either', partnerId?: string) =>
      filterRegister(rows, { processId: source, role, partnerId }).map(row => row.flow.id)
    expect(matching('source', target)).toEqual(['hin'])
    expect(matching('target', target)).toEqual(['retour'])
    expect(matching('either', target)).toEqual(['hin', 'retour'])
    expect(matching('source')).toEqual(['hin', 'anderer', 'extern'])
    expect(matching('target')).toEqual(['retour'])
    expect(matching('either')).toEqual(['hin', 'retour', 'anderer', 'extern'])
    expect(filterRegister(rows, { processId: source, partnerId: target, filter: 'external' })).toEqual([])
  })

  it('findet Begriffe über mehrere Felder und berücksichtigt beide Prozessenden', () => {
    const rows = flowRegister(processes, flows, policies)
    const result = filterRegister(rows, { search: 'kontaktschutz  CRM   POSTFACH', processId: 'customer-service', filter: 'personal' })
    expect(result.map(item => item.flow.id)).toEqual(['flow-cs-crm-input'])
    expect(filterRegister(rows, { search: 'Kontaktschutz', filter: 'external' })).toHaveLength(0)
    expect(filterRegister(rows, { processId: 'ai-governance' }).map(row => row.flow.id)).toContain('flow-cs-governance-reporting')
    expect(filterRegister(rows, { filter: 'unprotected' }).map(row => row.flow.id)).toEqual(['flow-recruiting-screening'])
    expect(filterRegister(rows)).toHaveLength(flows.length)
  })

  it('gleicht Prioritäten und offene Punkte mit dem Dashboard ab', () => {
    const sample: DataFlow[] = [...flows, { ...flows[0]!, id: 'deviation', monitoringStatus: 'deviation' },
      { ...flows[0]!, id: 'internal', controlStatus: 'review_required' },
      { ...flows[0]!, id: 'unknown', linkedPolicyIds: ['entfernt'] }]
    const rows = flowRegister(processes, sample, policies)
    const actions = governanceActions(processes, sample, policies).filter(item => item.type === 'Datenfluss')
    expect(filterRegister(rows, { filter: 'open' }).map(row => row.flow.id).sort()).toEqual(actions.map(action => action.query.flow).sort())
    expect(filterRegister(rows, { filter: 'urgent' }).map(row => row.flow.id).sort()).toEqual(
      actions.filter(action => action.level === 'high').map(action => action.query.flow).sort())
    expect(flowReview(sample.at(-3)!).reasons).toContain('Abweichung im Monitoring prüfen')
    expect(flowReview(sample.at(-2)!).reasons).toContain('Kontrolle prüfen')
    expect(filterRegister(rows, { filter: 'unavailable' }).map(row => row.flow.id)).toEqual(['unknown'])
  })

  it('zeigt offene Felder, interne Prüfungen und Abweichungen auch in den Hinweisen der Karte', () => {
    const sample: DataFlow[] = [
      { ...flows[0]!, id: 'ohne', dataCategories: [], sensitivity: 'unclassified' },
      { ...flows[0]!, id: 'blockiert', controlStatus: 'blocked', controlNote: '' },
      { ...flows[0]!, id: 'kontrolle', controlStatus: 'review_required' },
      { ...flows[0]!, id: 'status', monitoringStatus: 'deviation' }
    ]
    const gaps = analyzeDataFlowGaps([], sample)
    expect(gaps).toHaveLength(4)
    expect(gaps.map(gap => [gap.type, gap.dataFlowId])).toContainEqual(['internal_control', 'kontrolle'])
    expect(gaps[0]).toMatchObject({ type: 'monitoring_deviation', dataFlowId: 'status', priority: 'high' })
    const documentation = gaps.filter(gap => gap.type === 'documentation')
    expect(documentation).toHaveLength(2)
    expect(documentation.find(gap => gap.dataFlowId === 'ohne')?.detail)
      .toContain('Datenkategorien fehlen · Sensitivität nicht klassifiziert')
    expect(documentation.find(gap => gap.dataFlowId === 'blockiert')?.detail).toContain('Blockiergrund fehlt')
    expect(new Set(gaps.map(gap => gap.id)).size).toBe(4)
  })

  it('fasst fehlende und gesperrte Policies je Datenfluss zusammen und übernimmt die Priorität aus dem Register', () => {
    const catalog = flowPolicyIndex(records, [{ id: 'alt', name: 'Veraltet', builtin: false }])
    const flow = { ...flows[0]!, linkedPolicyIds: ['alt', 'standard', 'gelöscht'] }
    const sample: DataFlow[] = [
      { ...flow, id: 'privat', sensitivity: 'personal', linkedGuardrailIds: ['presidio'] },
      { ...flow, id: 'extern', isExternal: true, direction: 'outbound', targetProcessId: undefined },
      { ...flow, id: 'intern', sensitivity: 'internal' }
    ]
    expect(analyzeDataFlowGaps([], sample).filter(gap => gap.type === 'policy_unavailable')).toEqual([])
    const gaps = analyzeDataFlowGaps([], sample, { review: item => flowReview(item, catalog) })
      .filter(gap => gap.type === 'policy_unavailable')
    expect(gaps.map(gap => [gap.dataFlowId, gap.priority])).toEqual([
      ['privat', 'high'], ['extern', 'high'], ['intern', 'medium']
    ])
    for (const gap of gaps) {
      expect(gap.detail).toContain('Policy gesperrt · Veraltet · Policy fehlt · gelöscht')
      expect(gap.detail).toContain(gap.dataFlowId)
    }
  })

  it('ordnet jeden Prüfhinweis einem direkt erreichbaren Feld zu', () => {
    const flow: DataFlow = {
      ...flows[0]!, dataCategories: [], owner: '', linkedPolicyIds: ['gelöscht'], controlStatus: 'blocked',
      controlNote: '', linkedGuardrailIds: [], sensitivity: 'personal', monitoringStatus: 'deviation'
    }
    const review = flowReview(flow, policies)
    expect(review.issues.map(issue => issue.message)).toEqual(review.reasons)
    expect(review.issues.map(issue => issue.field)).toEqual([
      'dataCategories', 'owner', 'monitoringStatus', 'linkedGuardrailIds', 'controlNote', 'linkedPolicyIds'
    ])
    expect(review.urgent).toBe(true)
  })

  it('unterscheidet einen fehlenden Katalog von bestätigten fehlenden Verknüpfungen', () => {
    const pending = flowRegister(processes, [flows[0]!])
    expect(filterRegister(pending, { filter: 'unavailable' })).toEqual([])
    expect(registerCsv(pending)).toContain('"Nicht geprüft"')
    const known = flowRegister(processes, [flows[0]!], flowPolicyIndex([]))
    expect(known[0]!.review.missing).toEqual(['nur-pii'])
    expect(registerCsv(known)).toContain('"Unvollständig"')
  })

  it('unterscheidet gesperrte von gelöschten Policies in Liste, Suche, Aufgaben und Bericht', () => {
    const blocked = { id: 'legacy', name: 'Alte Freigabe', builtin: false }
    const index = flowPolicyIndex(records, [blocked])
    const linked = { ...flows[0]!, id: 'linked', isExternal: true, linkedPolicyIds: ['legacy'] }
    const mixed = { ...linked, id: 'mixed', linkedPolicyIds: ['nur-pii', 'legacy', 'gelöscht'] }
    const list = [linked, mixed, flows[0]!]
    const rows = flowRegister(processes, list, index)
    expect(rows[0]?.review).toMatchObject({ missing: [], invalid: ['legacy'], urgent: true })
    expect(rows[1]?.review).toMatchObject({ missing: ['gelöscht'], invalid: ['legacy'], urgent: true })
    expect(filterRegister(rows, { search: 'Alte Freigabe', filter: 'unavailable' }).map(row => row.flow.id)).toEqual(['linked', 'mixed'])
    expect(referenceOptions(list, index).flatMap(group => group.options)).toContainEqual(['policy:legacy', 'Alte Freigabe'])
    const tasks = governanceActions(processes, list, index)
    const reason = tasks.find(item => item.query.flow === 'linked')?.detail
    expect(reason).toContain('Policy gesperrt · Alte Freigabe')
    expect(reason).not.toContain('Policy fehlt')
    expect(registerCsv(rows)).toContain('Policy gesperrt · Alte Freigabe')
    expect(registerCsv(rows)).toContain('Policy fehlt · gelöscht')
    expect(registerCsv(rows.slice(0, 1))).not.toContain('Vorhanden')
  })

  it('trennt eine gesperrte von einer aktiven Policy gleichen Namens', () => {
    const index = flowPolicyIndex(records, [{ id: 'alt', name: 'Standard', builtin: false }])
    expect(index.valid.get('standard')).toBe('Standard · standard')
    expect(index.valid.has('alt')).toBe(false)
    expect(index.invalid.get('alt')).toBe('Standard · alt')
  })

  it('exportiert nur Treffer, schützt Formelfelder und übernimmt Kontrollnotizen nur nach Auswahl', () => {
    const item = { ...flows[0]!, label: '=Beispiel', owner: ' +Text', controlNote: 'Nur intern\nmit "Details"' }
    const selected = filterRegister(flowRegister(processes, [item, flows[1]!], policies)).slice(0, 1)
    const csv = registerCsv(selected)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain("'=Beispiel")
    expect(csv).toContain("' +Text")
    expect(csv).toContain('Kontaktschutz')
    expect(csv).toContain(item.id)
    expect(csv).not.toContain(flows[1]!.id)
    expect(csv).not.toMatch(/Nur intern|Kontrollnotiz/)
    expect(registerCsv(selected, true)).toContain('"Nur intern\nmit ""Details"""')
  })

  it('trennt nicht ausführbare Regeln von aktiven Policies und erkennt doppelte IDs', () => {
    const invalid = { ...records[0]!, revision: 1, config: 'keine gültige Regel' }
    const listing = policyInventorySchema.parse({ policies: [], invalid_policies: [invalid] })
    expect(listing.invalid_policies[0]).not.toHaveProperty('config')
    expect(policyInventorySchema.safeParse({ policies: [], invalid_policies: [] }).success).toBe(false)
    expect(policyInventorySchema.safeParse({
      policies: [{ ...records[0], config: { fail_closed: true } }], invalid_policies: [invalid]
    }).success).toBe(false)
  })
})

describe('Indizierte Prozessverknüpfungen', () => {
  it('zählt Selbstbezüge nur einmal und behält die Reihenfolge ein- und ausgehender Flüsse', () => {
    const shared = { ...flows[0]!, targetProcessId: 'target' }
    const reverse = { ...shared, id: 'back', sourceProcessId: 'target', targetProcessId: shared.sourceProcessId }
    const self = { ...reverse, id: 'self', sourceProcessId: shared.sourceProcessId }
    const index = flowsByProcess([shared, self, reverse])
    expect(index.get(shared.sourceProcessId)).toEqual([shared, self, reverse])
    expect(index.get('target')).toEqual([shared, reverse])
  })

  it('unterscheidet Übergaben auch bei Bindestrichen in Prozess- und Verbindungs-IDs', () => {
    const source = (id: string, relation: string) => ({
      ...processes[0]!, id,
      relations: [{ id: relation, type: 'handoff' as const, label: 'Test', targetId: 'target' }]
    })
    const gaps = analyzeDataFlowGaps([source('a-b', 'c'), source('a', 'b-c')], [])
      .filter(item => item.type === 'handoff_unclassified')
    expect(new Set(gaps.map(item => item.id)).size).toBe(2)
  })

  it('findet zuerst unklassifizierte Übergaben und beendet die Aufgabe bei vorhandener Klassifizierung', () => {
    const process = { ...processes[0]!, relations: [{ id: 'r', type: 'handoff' as const, label: 'Test', targetId: 'target' }] }
    const first = { ...flows[0]!, targetProcessId: 'target', sensitivity: 'unclassified' as const }
    const second = { ...first, id: 'second' }
    const gaps = (data: DataFlow[]) => analyzeDataFlowGaps([process], data).filter(item => item.type === 'handoff_unclassified')
    expect(gaps([first, second])[0]?.dataFlowId).toBe(first.id)
    const confirmed = { ...second, sensitivity: 'confidential' as const }
    expect(gaps([first, confirmed])).toEqual([])
    expect(gaps([confirmed, first])).toEqual([])
    expect(gaps([{ ...confirmed, targetProcessId: process.id, sourceProcessId: 'target' }])).toHaveLength(1)
  })
})
