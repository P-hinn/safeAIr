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
        <di:BPMNPlane id="Plane_C" bpmnElement="Gemeinsam" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC">
          <di:BPMNShape id="s1" bpmnElement="Pool"><dc:Bounds x="0" y="0" width="600" height="200"/></di:BPMNShape>
          <di:BPMNShape id="s2" bpmnElement="Finish"><dc:Bounds x="80" y="40" width="100" height="80"/></di:BPMNShape>
        </di:BPMNPlane>
      </di:BPMNDiagram>
    </bpmn:definitions>`)
    expect(designerDiagram(pooled, 'Process_B')).toEqual({ xml: pooled, diagramId: 'ZweitesDiagramm' })
  })

  it.each(['leer', 'unvollständig'])('ergänzt eine %s gezeichnete Ansicht, ohne weitere Diagramme anzuhäufen', variant => {
    const given = variant === 'leer' ? '' : '<d:BPMNShape id="S" bpmnElement="Task"><c:Bounds x="50" y="30" width="100" height="80"/></d:BPMNShape>'
    const partial = xml.replace('</bpmn:definitions>', '<d:BPMNDiagram xmlns:d="http://www.omg.org/spec/BPMN/20100524/DI"'
      + ' xmlns:c="http://www.omg.org/spec/DD/20100524/DC" id="A"><d:BPMNPlane id="Plane" bpmnElement="Process_A">'
      + given + '</d:BPMNPlane></d:BPMNDiagram></bpmn:definitions>')
    const prepared = designerDiagram(partial, 'Process_A')
    const doc = new DOMParser().parseFromString(prepared.xml, 'application/xml')
    const active = doc.getElementById(prepared.diagramId!)
    for (const id of ['Task', 'Start', 'Flow']) expect(active?.querySelector('[bpmnElement="' + id + '"]')).toBeTruthy()
    if (given) expect(doc.getElementById('S')?.firstElementChild?.getAttribute('x')).toBe('50')
    expect(designerDiagram(prepared.xml, 'Process_A')).toEqual(prepared)
    expect(parseBpmn(prepared.xml).processes[0]!.steps).toHaveLength(2)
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

describe('BPMN-Rundreise mit fremden IDs', () => {
  const bpmn = (content: string) => '<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:safair="https://safair.local/schema/bpmn" targetNamespace="urn:test">' + content + '</definitions>'

  it('hält technische IDs auch bei gleichnamigen Aktivitäten eindeutig', () => {
    const ids = ['Task', 'Task_di', 'P_LaneSet', 'BPMNPlane_1', 'BPMNDiagram_1', 'P_Lane_Service', 'Flow_di']
    const input = bpmn('<process id="P">' + ids.map(id => '<task id="' + id + '" safair:department="Service"/>').join('')
      + '<sequenceFlow id="Flow" sourceRef="Task" targetRef="Task_di"/></process>')
    const exported = parseBpmn(createBpmn(parseBpmn(input).processes))
    expect(exported.processes[0]!.steps.map(step => step.id)).toEqual(ids)
    expect(exported.processes[0]!.connections[0]).toMatchObject({ source: 'Task', target: 'Task_di' })
  })

  it('ergänzt fehlende IDs auch im nativen Dokument, ohne vorhandene Namen zu belegen', () => {
    const input = bpmn('<process><task/><task id="imported-process-1-step-1"/><task id="B"/><sequenceFlow sourceRef="imported-process-1-step-1" targetRef="B"/></process>')
    const result = parseBpmn(input)
    const process = result.processes[0]!
    expect(new Set(process.steps.map(s => s.id)).size).toBe(3)
    const native = new DOMParser().parseFromString(result.document.xml, 'application/xml')
    expect(native.querySelector('process')?.id).toBe(process.id)
    expect(native.querySelector('task')?.id).toBe(process.steps[0]!.id)
    expect(native.querySelector('sequenceFlow')?.id).toBe(process.connections[0]!.id)
    expect(result.warnings.join(' ')).toContain('ID')
    expect(parseBpmn(result.document.xml).processes).toEqual(result.processes)
  })

  it('zeichnet Lanes aus Dateien ohne DI auch bei gleicher Bezeichnung mit der Original-ID', () => {
    const input = bpmn('<process id="P"><laneSet><lane id="L1" name="Service"><flowNodeRef>T1</flowNodeRef></lane>'
      + '<lane id="L2" name="Service"><flowNodeRef>T2</flowNodeRef></lane></laneSet>'
      + '<task id="T1"/><task id="T2"/><task id="T2_di"/></process>')
    const result = designerDiagram(input, 'P')
    const doc = new DOMParser().parseFromString(result.xml, 'application/xml')
    const shapes = Array.from(doc.getElementsByTagNameNS('*', 'BPMNShape'))
    expect(shapes.map(shape => shape.getAttribute('bpmnElement')).sort()).toEqual(['L1', 'L2', 'T1', 'T2', 'T2_di'])
    expect(shapes[0]!.firstElementChild!.getAttribute('y')).not.toBe(shapes[1]!.firstElementChild!.getAttribute('y'))
    expect(() => parseBpmn(result.xml)).not.toThrow()
  })

  it('verwechselt verschachtelte Fremderweiterungen weder mit Prozessen noch Aktivitäten', () => {
    const input = bpmn('<process id="E" xmlns:custom="urn:custom"><extensionElements><custom:process id="extra"><custom:task id="ET"/></custom:process></extensionElements><task id="T"/></process>')
    expect(parseBpmn(input).processes.map(item => item.id)).toEqual(['E'])
    expect(() => parseBpmn('<document><process id="P"><task id="T"/></process></document>')).toThrow('BPMN')
  })

  it('bewahrt mehrzeilige Kontrollmaßnahmen und Tabulatoren in XML-Attributen', () => {
    const { processes } = parseBpmn(bpmn('<process id="P"><task id="T"/></process>'))
    const step = processes[0]!.steps[0]!
    step.control = 'Stufe 1\nStufe 2\tmit Dokumentation'
    expect(parseBpmn(createBpmn(processes)).processes[0]!.steps[0]!.control).toBe(step.control)
  })

  it('lässt gleichnamige Prozessbeziehungen keine unlesbare Sicherung erzeugen', () => {
    const relations = ['eins', 'zwei'].map(label => ({ id: 'id', targetId: 'B', type: 'handoff', label }))
    const result = parseBpmn(bpmn('<process id="A" safair:relations=\'' + JSON.stringify(relations) + '\'><task id="T1"/></process><process id="B"><task id="T2"/></process>'))
    const imported = result.processes[0]!.relations
    expect(imported.map(r => r.label)).toEqual(['eins', 'zwei'])
    expect(new Set(imported.map(r => r.id)).size).toBe(2)
  })
})

describe('BPMN mit Erweiterungen anderer Werkzeuge', () => {
  const bpmn = (content: string) => '<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"'
    + ' xmlns:x="urn:vendor" xmlns:safair="urn:other" xmlns:governance="https://safair.local/schema/bpmn">'
    + content + '</definitions>'

  it('ignoriert gleichnamige fremde Elemente und Attribute und erhält sie beim Export', () => {
    const input = bpmn('<process id="P" safair:owner="fremd"><x:documentation>Extern</x:documentation>'
      + '<documentation>Eigene Beschreibung</documentation>'
      + '<laneSet><lane id="L" name="Falsche Bahn"><x:flowNodeRef>T</x:flowNodeRef></lane></laneSet>'
      + '<task id="T" governance:owner="Leitung" safair:control="fremd"><x:documentation>Notiz</x:documentation></task>'
      + '</process><x:BPMNShape bpmnElement="T"><x:Bounds x="7" y="12"/></x:BPMNShape>')
    const { processes } = parseBpmn(input)
    expect(processes[0]).toMatchObject({ description: 'Eigene Beschreibung', owner: '' })
    expect(processes[0]!.steps[0]).toMatchObject({
      description: '', owner: 'Leitung', control: '', department: 'Fachbereich', position: { x: 100, y: 120 }
    })
    processes[0]!.description = 'Aktualisiert'
    const xml = exportBpmnDocument(input, processes)
    const result = new DOMParser().parseFromString(xml, 'application/xml')
    expect(result.getElementsByTagNameNS('urn:vendor', 'documentation')[0]!.textContent).toBe('Extern')
    expect(result.querySelector('process')!.getAttributeNS('urn:other', 'owner')).toBe('fremd')
    expect(parseBpmn(xml).processes[0]!.description).toBe('Aktualisiert')
  })

  it('verwendet nur echte Prozessdiagramme für die automatische Anordnung', () => {
    const input = bpmn('<process id="P"><task id="T"/></process>'
      + '<x:BPMNDiagram id="falsch"><x:BPMNPlane bpmnElement="P"/></x:BPMNDiagram>')
    const diagram = designerDiagram(input, 'P')
    expect(diagram.diagramId).toBeTruthy()
    expect(diagram.diagramId).not.toBe('falsch')
    expect(diagram.xml).toContain('bpmnElement="T"')
  })

  it('behandelt lokale IDs fremder Erweiterungen unabhängig von den BPMN-IDs', () => {
    const input = bpmn('<process id="P"><extensionElements><x:field id="T"/><x:field id="T"/></extensionElements>'
      + '<task id="T"/></process>')
    expect(parseBpmn(input).processes[0]!.steps[0]!.id).toBe('T')
    expect(() => parseBpmn(input.replace('<task id="T"/>', '<task id="T"/><task id="T"/>'))).toThrow('IDs')
  })

  it('unterscheidet Regeln und Datenschutzwerkzeuge von tatsächlichem KI-Einsatz', () => {
    const input = bpmn('<process id="P"><serviceTask id="A"/><scriptTask id="B"/><businessRuleTask id="C"/>'
      + '<task id="D" governance:toolIds="presidio"/><serviceTask id="E" governance:toolIds="claude"/>'
      + '<task id="F" governance:executionMode="ai_autonomous"/><task id="G" governance:workflowType="approval"/></process>')
    const steps = parseBpmn(input).processes[0]!.steps
    expect(steps.map(step => step.workflowType)).toEqual(['task', 'task', 'task', 'task', 'ai', 'ai', 'approval'])
    expect(steps.map(step => step.executionMode)).toEqual([
      'rule_automated', 'rule_automated', 'rule_automated', 'manual', 'ai_assisted', 'ai_autonomous', 'manual'
    ])
  })

  it('meldet nicht abbildbare Verbindungen, statt sie unbemerkt zu überspringen', () => {
    const input = bpmn('<process id="P" name="Eingang"><task id="T"/><sequenceFlow id="S" sourceRef="T" targetRef="fehlt"/></process>')
    const { warnings, processes, document } = parseBpmn(input)
    expect(warnings.join(' ')).toContain('Eingang')
    expect(warnings.join(' ')).toContain('Verbindung')
    expect(document.xml).toBe(input)
    expect(processes[0]!.connections).toHaveLength(0)
  })
})
