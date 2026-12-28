// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { bpmnElements, parseBpmn, parseXml, SAFAIR_NS } from '../app/utils/bpmn'
import { describeField, type BpmnConflict } from '../app/utils/bpmnDifferences'
import { parseBackup, reconcileBackup, serializeBackup, type ProcessSnapshot } from '../app/utils/processBackup'

function source(extension = ''): ProcessSnapshot {
  const { processes, document } = parseBpmn(`<b:definitions xmlns:b="http://www.omg.org/spec/BPMN/20100524/MODEL"
    xmlns:s="https://safair.local/schema/bpmn" xmlns:x="urn:vendor" targetNamespace="urn:example">
    <b:process id="Request">${extension}
      <b:task id="Start" x:owner="Team Ost"/>
      <b:userTask id="End"/>
      <b:sequenceFlow id="Transfer" sourceRef="Start" targetRef="End"/>
    </b:process>
  </b:definitions>`)
  processes[0]!.bpmnDocumentId = document.id
  return { processes, bpmnDocuments: [document], dataFlows: [], demoPreset: 'custom' }
}

function review(data: ProcessSnapshot) {
  const changes: BpmnConflict[] = []
  const current = parseBackup(serializeBackup(data), change => changes.push(change))
  return { changes, current }
}

describe('Feldvergleich zwischen Karte und BPMN', () => {
  it.each(['', '<b:extensionElements><x:field id="Start"/><x:field id="Transfer"/></b:extensionElements>'])(
    'korrigiert ausschließlich die gewählten BPMN-Felder auch bei identischen fremden IDs %s', extension => {
      const data = source(extension)
      data.processes[0]!.steps[0]!.owner = 'Team West'
      data.processes[0]!.connections[0]!.label = 'Normal'
      const { changes, current } = review(data)
      const merged = reconcileBackup(current, changes, 'map')
      const doc = parseXml(merged.bpmnDocuments[0]!.xml)
      const task = bpmnElements(doc, 'task')[0]!
      expect(task.getAttributeNS('urn:vendor', 'owner')).toBe('Team Ost')
      expect(task.getAttributeNS(SAFAIR_NS, 'owner')).toBe('Team West')
      expect(task.getAttributeNames()).toHaveLength(3)
      expect(task.hasAttribute('name')).toBe(false)
      expect(bpmnElements(doc, 'sequenceFlow')[0]!.hasAttributeNS(SAFAIR_NS, 'condition')).toBe(false)
      for (const element of doc.getElementsByTagNameNS('urn:vendor', 'field')) expect(element.getAttributeNames()).toEqual(['id'])
      expect(parseBackup(serializeBackup(merged))).toEqual(merged)
    })

  it('erhält implizite Werte, wenn sich die üblichen Vorgaben durch die Einzelauswahl ändern', () => {
    const data = source()
    const step = data.processes[0]!.steps[0]!
    Object.assign(step, { workflowType: 'ai', executionMode: 'ai_assisted', risk: 'medium', toolIds: ['claude'] })
    const edge = data.processes[0]!.connections[0]!
    Object.assign(edge, { label: 'Nein', condition: 'no' })
    const { changes, current } = review(data)
    const fields = [...changes[0]!.steps[0]!.fields, ...changes[0]!.connections[0]!.fields]
    const keep = new Map(fields.filter(f => ['executionMode', 'risk', 'condition'].includes(f.key)).map(f => [f, 'bpmn' as const]))
    const combined = reconcileBackup(current, changes, 'map', keep)
    const restored = parseBpmn(combined.bpmnDocuments[0]!.xml).processes[0]!
    expect(restored.steps[0]).toMatchObject({ workflowType: 'ai', executionMode: 'manual', risk: 'low', toolIds: ['claude'] })
    expect(restored.connections[0]).toMatchObject({ label: 'Nein', condition: 'always' })
    expect(parseBackup(serializeBackup(combined))).toEqual(combined)
  })

  it('trennt leere Texte, boolesche Werte und Werkzeugnamen mit Komma in der Anzeige', () => {
    const data = source()
    Object.assign(data.processes[0]!.steps[0]!, { control: 'false', humanApproval: true, risk: 'high', toolIds: ['A,B', 'C'] })
    const { changes } = review(data)
    const fields = changes[0]!.steps[0]!.fields
    expect(fields.map(f => [f.key, describeField(f, 'map'), describeField(f, 'bpmn')])).toEqual([
      ['risk', 'Hoch', 'Niedrig'], ['humanApproval', 'Ja', 'Nein'], ['control', 'false', ''], ['toolIds', '"A,B"\n"C"', '']
    ])
  })
})
