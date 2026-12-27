// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { BusinessProcess } from '../app/composables/useProcessMap'
import { createDefaultProcesses } from '../app/composables/useProcessMap'
import { createBpmn, parseBpmn, designerDiagram, exportBpmnDocument } from '../app/utils/bpmn'

const fixturePath = process.env.BPMN_FIXTURE

if (fixturePath) describe('Camunda BPMN import', () => {
  it('behält das Originaldokument und projiziert Lanes, Nodes, Flows und Positionen', () => {
    const xml = readFileSync(fixturePath!, 'utf8')
    const result = parseBpmn(xml)
    const process = result.processes[0]!

    expect(result.document.xml).toBe(xml)
    expect(result.document.processRefs).toEqual(['Process_1'])
    expect(process.steps).toHaveLength(15)
    expect(process.connections).toHaveLength(15)
    expect(new Set(process.steps.map((step) => step.department))).toEqual(new Set([
      'Kanzlerin', 'Hochschuldigitalisierung', 'Prozess-verantwortlicher', 'Organisations-entwicklung'
    ]))
    expect(process.steps.find((step) => step.id === 'Task_BPMN')?.position).toEqual({ x: 836, y: 330 })
  })
})

describe('safeAIr BPMN governance metadata', () => {
  it('behält die schrittbezogene Ausführungs-Governance beim Export und Re-Import', () => {
    const process: BusinessProcess = {
      id: 'data-flow-process',
      name: 'Datenfluss-Test',
      description: 'Testprozess',
      owner: 'AI Governance',
      status: 'pilot',
      maturity: 50,
      volume: '10 / Monat',
      landscapeLayer: 'core',
      domain: 'Operations',
      relations: [],
      connections: [],
      steps: [{
        id: 'ai-step',
        title: 'Antwort erzeugen',
        description: 'Erzeugt einen Entwurf.',
        owner: 'Service Team',
        department: 'Operations',
        risk: 'high',
        toolIds: ['gpt-4o'],
        humanApproval: true,
        control: 'PII wird maskiert.',
        workflowType: 'ai',
        bpmnElementType: 'bpmn:ServiceTask',
        executionMode: 'ai_assisted',
        automationPotential: 'full',
        position: { x: 100, y: 120 }
      }]
    }

    const imported = parseBpmn(createBpmn([process])).processes[0]?.steps[0]
    expect(imported).toMatchObject({
      owner: 'Service Team',
      executionMode: 'ai_assisted',
      toolIds: ['gpt-4o'],
      humanApproval: true,
      control: 'PII wird maskiert.'
    })
  })
})

describe('BPMN mit externen Erweiterungen', () => {
  const xml = `<?xml version="1.0"?>
    <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" targetNamespace="urn:test">
      <bpmn:process id="Process_A" name="Freigabe">
        <bpmn:laneSet id="Lanes"><bpmn:lane id="Lane" name="Service"><bpmn:flowNodeRef>Task</bpmn:flowNodeRef></bpmn:lane></bpmn:laneSet>
        <bpmn:startEvent id="Start" />
        <bpmn:userTask id="Task" name="Dokument prüfen" camunda:assignee="team" />
        <bpmn:sequenceFlow id="Flow" sourceRef="Start" targetRef="Task" />
      </bpmn:process>
      <bpmn:process id="Process_B"><bpmn:task id="Finish" /></bpmn:process>
    </bpmn:definitions>`

  it('bewahrt Lanes, Fremdattribute und mehrere Prozesse auch ohne ursprüngliche Diagrammdaten', () => {
    const { processes, document } = parseBpmn(xml)
    expect(document.xml).toEqual(xml)
    const process = processes[0]!
    expect(process.maturity).toEqual(30)
    expect(process.steps[1]).toMatchObject({ department: 'Service', owner: '', control: '', humanApproval: false })
    expect(process.connections[0]).toMatchObject({ id: 'Flow', target: 'Task' })
    const prepared = designerDiagram(xml, 'Process_B')
    expect(prepared.diagramId).toBe('BPMNDiagram_2')
    expect(designerDiagram(prepared.xml, 'Process_A').diagramId).toBe('BPMNDiagram_1')
    process.owner = 'Vertrieb & Service'
    process.description = 'Handbuch <intern>'
    const exported = exportBpmnDocument(prepared.xml, processes)
    expect(exported).toContain('camunda:assignee="team"')
    expect(parseBpmn(exported).processes[0]).toMatchObject({ description: process.description, owner: process.owner })
  })

  it('ordnet Beziehungen auch nach doppeltem Import und Umbenennung dem richtigen Ziel zu', () => {
    const { processes } = parseBpmn(xml)
    processes[1]!.id = 'Process_B-2'
    processes[0]!.relations = [{ id: 'a', type: 'handoff', targetId: 'Process_B-2', label: 'Freigabe' }]
    processes[0]!.connections[0]!.label = 'Ja'
    const result = parseBpmn(createBpmn(processes)).processes[0]!
    expect(result.relations[0]?.targetId).toBe('Process_B')
    expect(result.connections[0]?.condition).toBe('always')
    expect(result.steps[1]?.humanApproval).toBe(false)
  })

  it('ergänzt nur das fehlende Diagramm und bevorzugt den richtigen Pool in einer Collaboration', () => {
    const partial = xml.replace('</bpmn:definitions>', `
      <di:BPMNDiagram xmlns:di="http://www.omg.org/spec/BPMN/20100524/DI" id="Vorhanden">
        <di:BPMNPlane id="Plane_A" bpmnElement="Process_A" />
      </di:BPMNDiagram>
    </bpmn:definitions>`)
    const prepared = designerDiagram(partial, 'Process_B')
    expect(prepared.diagramId).toBeTruthy()
    expect(prepared.diagramId).not.toBe('Vorhanden')
    expect(designerDiagram(prepared.xml, 'Process_A').diagramId).toBe('Vorhanden')
    const pooled = partial.replace('</bpmn:definitions>', `
      <bpmn:collaboration id="Gemeinsam"><bpmn:participant id="Pool" processRef="Process_B"/></bpmn:collaboration>
      <di:BPMNDiagram xmlns:di="http://www.omg.org/spec/BPMN/20100524/DI" id="ZweitesDiagramm">
        <di:BPMNPlane id="Plane_C" bpmnElement="Gemeinsam"/>
      </di:BPMNDiagram>
    </bpmn:definitions>`)
    expect(designerDiagram(pooled, 'Process_B')).toEqual({ xml: pooled, diagramId: 'ZweitesDiagramm' })
  })

  it('weist ungültige und mehrdeutige XML-Dateien zurück', () => {
    expect(() => parseBpmn(xml.replace('id="Finish"', 'id="Start"'))).toThrow('eindeutige IDs')
    expect(() => parseBpmn('<!DOCTYPE definitions>' + xml)).toThrow('DOCTYPE')
    expect(() => parseBpmn('kaputt')).toThrow('XML')
    expect(() => parseBpmn('<root />')).toThrow('Keine importierbaren')
  })
})

it('führt Rücksprünge unter den Aktivitäten und verbindet Lanes rechtwinklig', () => {
  const process = createDefaultProcesses().find(item => item.id === 'customer-service')!
  const doc = new DOMParser().parseFromString(createBpmn([process]), 'application/xml')
  const edges = Array.from(doc.getElementsByTagNameNS('*', 'BPMNEdge'))
  expect(edges).toHaveLength(process.connections.length)
  for (const edge of edges) {
    const points = Array.from(edge.children).map(el => ({ x: Number(el.getAttribute('x')), y: Number(el.getAttribute('y')) }))
    for (let i = 1; i < points.length; i++) {
      expect(points[i]!.x === points[i - 1]!.x || points[i]!.y === points[i - 1]!.y).toBe(true)
    }
  }
  const loop = edges.find(el => el.getAttribute('bpmnElement')?.endsWith('-no'))!
  const ys = Array.from(loop.children).map(point => Number(point.getAttribute('y')))
  expect(ys).toHaveLength(4)
  expect(ys[1]).toBeGreaterThan(Math.max(ys[0]!, ys[3]!))
})

it('behält Leerzeichen bei jeder Synchronisierung einer begonnenen Beschreibung', () => {
  const bpmn = '<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"><process id="P"><task id="T"><documentation>Meine Aufgabe </documentation></task></process></definitions>'
  const result = parseBpmn(bpmn)
  expect(result.processes[0]!.steps[0]!.description).toBe('Meine Aufgabe ')
  expect(parseBpmn(createBpmn(result.processes)).processes[0]!.steps[0]!.description).toBe('Meine Aufgabe ')
})
