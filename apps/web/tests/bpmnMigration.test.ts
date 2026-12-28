// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { parseBpmn, parseXml } from '../app/utils/bpmn'
import { parseStoredMap, parseBackup, serializeBackup, type BpmnCache, type ProcessSnapshot } from '../app/utils/processBackup'
import { expanded } from './fixtures/subprocess.ts'

function snapshot(xml: string): ProcessSnapshot {
  const { processes, document } = parseBpmn(xml)
  processes[0]!.bpmnDocumentId = document.id
  return { processes, bpmnDocuments: [document], dataFlows: [], demoPreset: 'custom' }
}

function simpleTask(tag: string, attributes = '') {
  return snapshot(`<b:definitions xmlns:b="http://www.omg.org/spec/BPMN/20100524/MODEL"
    xmlns:s="https://safair.local/schema/bpmn" xmlns:custom="urn:vendor" targetNamespace="urn:example">
    <b:process id="Request"><b:${tag} id="Work" name="Beispiel" custom:assignee="Team Ost" ${attributes}/></b:process>
  </b:definitions>`)
}

describe('Ältere Karten mit BPMN-Dokument', () => {
  it('überträgt beim Vergleich identischer XML-Dateien keine alte Risikostufe auf die andere Karte', () => {
    const data = simpleTask('task', 's:toolIds="presidio"')
    const raw = JSON.stringify(data)
    const bpmnCache: BpmnCache = new Map()
    Object.assign(data.processes[0]!.steps[0]!, { workflowType: 'ai', risk: 'medium' })
    const migrated = parseStoredMap(JSON.stringify(data), { bpmnCache })
    expect(migrated.bpmnDocuments[0]?.xml).not.toBe(data.bpmnDocuments[0]?.xml)
    const current = parseStoredMap(raw, { bpmnCache })
    expect(current.bpmnDocuments).toEqual(data.bpmnDocuments)
    expect(current.processes[0]?.steps[0]?.risk).toBe('low')
    expect(bpmnCache.size).toBe(1)
  })

  it.each(['transaction', 'adHocSubProcess'])('ergänzt früher ausgelassene %s und korrigiert nur automatisch nummerierte Namen', tag => {
    const data = snapshot(expanded.replaceAll('bpmn:subProcess', 'bpmn:' + tag))
    const process = data.processes[0]!
    // Der frühere Import erkannte weder den Container noch die Verbindungen mit ihm.
    process.steps = process.steps.filter(step => ['Start', 'Complete'].includes(step.id))
    process.steps[1]!.title = 'Prozessschritt 2'
    process.connections = []
    const before = JSON.stringify(data)
    for (const restored of [parseStoredMap(before), parseBackup(serializeBackup(data))]) {
      const current = restored.processes[0]!
      expect(current.steps.map(step => step.id)).toEqual(['Start', 'Review', 'Complete', 'Begin', 'Assist', 'Approve', 'End'])
      expect(current.steps[2]!.title).toBe('Prozessschritt 3')
      expect(current.connections).toHaveLength(5)
      expect(restored.bpmnDocuments).toEqual(data.bpmnDocuments)
      expect(parseBackup(serializeBackup(restored))).toEqual(restored)
    }
    expect(JSON.stringify(data)).toBe(before)
    process.steps[1]!.title = 'Eigene Bezeichnung'
    expect(() => parseStoredMap(JSON.stringify(data))).toThrow('Widersprüchliche Angaben')
    process.steps.pop()
    expect(() => parseStoredMap(JSON.stringify(data))).toThrow('BPMN-Dokument')
  })

  it.each(['serviceTask', 'scriptTask', 'businessRuleTask'])('erkennt die frühere automatische KI-Zuordnung für %s', tag => {
    const data = simpleTask(tag)
    const step = data.processes[0]!.steps[0]!
    step.workflowType = 'ai'
    const restored = parseStoredMap(JSON.stringify(data))
    expect(restored.processes[0]!.steps[0]).toMatchObject({ workflowType: 'task', executionMode: 'rule_automated', risk: 'medium' })
    expect(restored.bpmnDocuments).toEqual(data.bpmnDocuments)
    expect(parseBackup(serializeBackup(restored))).toEqual(restored)
  })

  it.each([
    ['task', 's:toolIds="presidio"', 'ai', 'medium', 'task'],
    ['task', 's:executionMode="ai_assisted"', 'task', 'low', 'ai'],
    ['serviceTask', 's:executionMode="manual"', 'ai', 'medium', 'task']
  ] as const)('erhält die bisherige Risikostufe bei geändertem Standard für %s %s', (tag, attrs, workflowType, risk, revised) => {
    const data = simpleTask(tag, attrs)
    Object.assign(data.processes[0]!.steps[0]!, { workflowType, risk })
    const restored = parseStoredMap(JSON.stringify(data))
    expect(restored.processes[0]!.steps[0]).toMatchObject({ workflowType: revised, risk })
    const xml = restored.bpmnDocuments[0]!.xml
    expect(parseBpmn(xml).processes[0]!.steps[0]!.risk).toBe(risk)
    expect(parseXml(xml).getElementById('Work')!.getAttributeNS('urn:vendor', 'assignee')).toBe('Team Ost')
    expect(parseBackup(serializeBackup(restored))).toEqual(restored)
  })

  it('bewahrt explizite XML-Angaben, manuelle Wertänderungen und abweichende Zuordnungen für den Vergleich', () => {
    for (const example of [
      simpleTask('serviceTask', 's:workflowType="task"'),
      simpleTask('serviceTask', 's:risk="high"'),
      simpleTask('task'),
      simpleTask('serviceTask', 's:department=""')
    ]) {
      const step = example.processes[0]!.steps[0]!
      if (!step.department) step.department = 'Fachbereich'
      Object.assign(step, { workflowType: 'ai', risk: 'medium' })
      expect(() => parseStoredMap(JSON.stringify(example))).toThrow('Widersprüchliche Angaben')
    }
  })
})
