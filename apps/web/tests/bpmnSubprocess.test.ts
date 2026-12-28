// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isBpmnActivity } from '../app/composables/useProcessMap'
import { analyzeDataFlowGaps } from '../app/utils/flowReview'
import { createBpmn, designerDiagram, parseBpmn, parseXml } from '../app/utils/bpmn'
import { inFlowOrder } from '../app/utils/bpmnViews'
import { parseBackup, serializeBackup, type ProcessSnapshot } from '../app/utils/processBackup'
import { expanded, withoutLayout, collapsed, separate } from './fixtures/subprocess.ts'

function snapshot(): ProcessSnapshot {
  const { processes, document } = parseBpmn(expanded)
  processes[0]!.bpmnDocumentId = document.id
  return { processes, bpmnDocuments: [document], dataFlows: [], demoPreset: 'custom' }
}

describe('Eingebettete BPMN-Teilprozesse', () => {
  it.each([
    ['subProcess', 'bpmn:SubProcess'],
    ['adHocSubProcess', 'bpmn:AdHocSubProcess'],
    ['transaction', 'bpmn:Transaction']
  ])('behält bei %s auch ohne grafische Daten die richtige Ebene und den Typ', (tag, type) => {
    const raw = withoutLayout.replaceAll('bpmn:subProcess', 'bpmn:' + tag)
    const { processes, warnings } = parseBpmn(raw)
    const process = processes[0]!
    expect(warnings).toEqual([])
    const parent = process.steps.find(step => step.id === 'Review')!
    expect(parent.bpmnElementType).toBe(type)
    expect(isBpmnActivity(parent)).toBe(true)
    const prepared = designerDiagram(raw, 'Request')
    expect(designerDiagram(prepared.xml, 'Request')).toEqual(prepared)
    const main = parseXml(createBpmn(processes))
    expect(main.getElementById('Assist')?.parentElement?.localName).toBe(tag)
    expect(main.getElementById('Internal1')?.parentElement?.id).toBe('Review')
    expect(main.querySelector('[bpmnElement="Assist"]')?.parentElement?.getAttribute('bpmnElement')).toBe('Review')
  })

  it('vergibt Kennungen vor der Zuordnung zu mehrstufigen Teilprozessen', () => {
    const xml = withoutLayout.replace('<bpmn:subProcess id="Review"', '<bpmn:subProcess id="Review"><bpmn:subProcess')
      .replace('</bpmn:subProcess>', '</bpmn:subProcess></bpmn:subProcess>')
    const result = parseBpmn(xml)
    const process = result.processes[0]!
    const inserted = process.steps.find(step => step.parentSubProcessId === 'Review')!
    expect(result.warnings).toHaveLength(1)
    expect(inserted.id).toBeTruthy()
    expect(process.steps.find(step => step.id === 'Assist')?.parentSubProcessId).toBe(inserted.id)
    const prepared = designerDiagram(result.document.xml, 'Request')
    expect(parseXml(prepared.xml).querySelectorAll('BPMNPlane, bpmndi\\:BPMNPlane')).toHaveLength(3)
    expect(designerDiagram(prepared.xml, 'Request')).toEqual(prepared)
    const exported = parseBpmn(createBpmn(result.processes)).processes[0]!
    expect(exported.steps.map(step => step.parentSubProcessId)).toEqual(process.steps.map(step => step.parentSubProcessId))
  })

  it('erfasst innere KI-Aktivitäten und behält die Reihenfolge innerhalb jedes Teilprozesses bei', () => {
    const { processes, warnings } = parseBpmn(expanded)
    const process = processes[0]!
    expect(warnings).toEqual([])
    expect(process.steps).toHaveLength(7)
    expect(process.connections).toHaveLength(5)
    expect(process.steps.find(step => step.id === 'Assist')).toMatchObject({
      parentSubProcessId: 'Review', executionMode: 'ai_assisted', risk: 'high', toolIds: ['gpt-4o']
    })
    expect(inFlowOrder(process.steps, process.connections).map(step => step.id)).toEqual([
      'Start', 'Review', 'Begin', 'Assist', 'Approve', 'End', 'Complete'
    ])
    expect(analyzeDataFlowGaps(processes, []).some(item => item.processId === 'Request' && item.type === 'ai_without_input')).toBe(true)
  })

  it('übernimmt innenliegende Schritte aus einer älteren Sicherung direkt aus dem XML', () => {
    const data = snapshot()
    const original = JSON.parse(serializeBackup(data))
    const process = data.processes[0]!
    process.steps = process.steps.filter(step => !step.parentSubProcessId)
    process.connections = process.connections.filter(edge => !edge.id.startsWith('Internal'))
    const restored = parseBackup(serializeBackup(data))
    expect(restored.processes).toEqual(original.processes)
    expect(restored.processes[0]!.steps).toHaveLength(7)
    expect(restored.bpmnDocuments[0]?.xml).toBe(expanded)
    expect(parseBackup(serializeBackup(restored))).toEqual(restored)
  })

  it('ergänzt keine selektiv entfernten Elemente und lehnt falsche Eltern oder Verbindungen zwischen Ebenen ab', () => {
    for (const change of ['missing', 'cycle', 'task', 'external', 'cross', 'other']) {
      const data = snapshot()
      const process = data.processes[0]!
      const task = process.steps.find(step => step.id === 'Assist')!
      if (change === 'missing') process.connections.pop()
      if (change === 'cycle') process.steps[1]!.parentSubProcessId = 'Review'
      if (change === 'task') task.parentSubProcessId = 'Approve'
      if (change === 'external') task.parentSubProcessId = 'Unbekannt'
      if (change === 'cross') process.connections[0]!.target = 'Assist'
      if (change === 'other') process.steps.forEach(step => { delete step.parentSubProcessId })
      expect(() => parseBackup(serializeBackup(data))).toThrow(/Teilprozess|BPMN-Dokument/)
    }
  })

  it('legt beim Gesamtexport keine inneren Aufgaben oder Sequenzflüsse auf die Hauptebene', () => {
    const original = parseBpmn(expanded).processes[0]!
    const second = { ...structuredClone(original), id: 'Kopie', bpmnProcessRef: 'Kopie' }
    const xml = createBpmn([original, second])
    const doc = parseXml(xml)
    const { processes, warnings } = parseBpmn(xml)
    expect(warnings).toEqual([])
    expect(processes).toHaveLength(2)
    for (const process of processes) {
      const inner = process.steps.find(step => step.title === 'Vorschlag erstellen')!
      const group = process.steps.find(step => step.title === 'Antwort erstellen')!
      expect(inner.parentSubProcessId).toBe(group.id)
      expect(doc.getElementById(inner.id)?.parentElement?.id).toBe(group.id)
      const internal = process.connections.find(edge => edge.source === inner.id)!
      expect(doc.getElementById(internal.id)?.parentElement?.id).toBe(group.id)
      expect(doc.getElementById(group.id)?.parentElement?.id).toBe(process.id)
      expect(designerDiagram(xml, process.id).xml).toBe(xml)
    }
  })

  it.each([
    ['aufgeklappt', expanded, false],
    ['eingeklappt', separate, false],
    ['fehlende Grafik', withoutLayout, true],
    ['fehlender Teilprozess', collapsed, true],
    ['Teilansicht', expanded.replace(/<d:BPMNShape id="AssistShape".*?<\/d:BPMNShape>/, ''), true],
    ['unvollständige zweite Ebene', separate.replace(/<d:BPMNEdge id="Join4".*?<\/d:BPMNEdge>/, ''), true]
  ] as const)('ergänzt das Arbeitsdiagramm nur bei Bedarf (%s)', (_, xml, incomplete) => {
    const selected = designerDiagram(xml, 'Request')
    expect(selected.xml === xml).toBe(!incomplete)
    const doc = parseXml(selected.xml)
    expect(doc.querySelectorAll('[bpmnElement="Assist"]').length).toBeGreaterThan(0)
    expect(doc.querySelectorAll('[bpmnElement="Internal2"]').length).toBeGreaterThan(0)
    expect(doc.getElementById('Assist')?.getAttributeNS('urn:vendor', 'assignee')).toBe('Team Ost')
    expect(designerDiagram(selected.xml, 'Request')).toEqual(selected)
    if (incomplete && xml !== withoutLayout) expect(doc.getElementById('Overview')).toBeTruthy()
  })
})
