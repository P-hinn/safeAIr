// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { designerDiagram, directChildren, parseBpmn, parseXml, processPlanes } from '../app/utils/bpmn'
import { separate, withoutLayout } from './fixtures/subprocess.ts'

function inspect(source: string) {
  const view = designerDiagram(source, 'Request')
  const document = parseXml(view.xml)
  const planes = processPlanes(document)
  const plane = (id: string) => planes.get(id)!
  const element = (scope: string, id: string) => plane(scope).querySelector('[bpmnElement="' + id + '"]')!
  const bounds = (id: string, scope = 'Request') => {
    const box = directChildren(element(scope, id), 'Bounds')[0]!
    const x = Number(box.getAttribute('x'))
    const y = Number(box.getAttribute('y'))
    const width = Number(box.getAttribute('width'))
    const height = Number(box.getAttribute('height'))
    return { x, y, width, height, bottom: y + height, right: x + width, center: y + height / 2 }
  }
  expect(designerDiagram(view.xml, 'Request')).toEqual(view)
  return { document, plane, element, bounds }
}

describe('Ergänzte BPMN-Ansicht', () => {
  it.each(['subProcess', 'transaction', 'adHocSubProcess'])('lässt vor und nach %s Platz für gerade Pfeile', tag => {
    const source = withoutLayout.replaceAll('bpmn:subProcess', 'bpmn:' + tag)
    const { bounds, element } = inspect(source)
    const box = bounds('Review')
    expect(box.x - bounds('Start').right).toBeGreaterThanOrEqual(50)
    expect(bounds('Complete').x - box.right).toBeGreaterThanOrEqual(50)
    expect(bounds('Start').center).toBe(box.center)
    expect(bounds('Complete').center).toBe(box.center)
    expect(bounds('Begin', 'Review').x).toBe(bounds('Start').x)
    expect(directChildren(element('Request', 'Connect2'), 'waypoint')).toHaveLength(2)
    const steps = parseBpmn(source).processes[0]!.steps
    expect(steps.find(step => step.id === 'Complete')!.position.x).toBe(bounds('Complete').x)
  })

  it('zeichnet eine unvollständige innere Ebene ohne Kollisionen und belässt die Originalansicht', () => {
    const source = separate.replace(/<d:BPMNShape id="ApproveShape"[^]*?<\/d:BPMNShape>/, '')
    const { document, bounds, plane } = inspect(source)
    expect(plane('Review').id).not.toBe('DetailPlane')
    expect(document.getElementById('AssistShape')!.firstElementChild!.getAttribute('x')).toBe('335')
    expect(bounds('Review').x).toBe(225)
    const order = ['Begin', 'Assist', 'Approve', 'End'].map(id => bounds(id, 'Review'))
    for (let i = 1; i < order.length; i++) expect(order[i]!.x - order[i - 1]!.right).toBeGreaterThanOrEqual(50)
  })

  it('ordnet Aufgaben nach Sequenzflüssen, lässt parallele Zweige nebeneinander und erkennt Ereignisse', () => {
    const source = withoutLayout.slice(0, withoutLayout.indexOf('<bpmn:process')) + `
      <bpmn:process id="Request">
        <bpmn:endEvent id="End"/>
        <bpmn:task id="West"/>
        <bpmn:intermediateCatchEvent id="Wait"/>
        <bpmn:task id="East"/>
        <bpmn:parallelGateway id="Fork"/>
        <bpmn:sequenceFlow id="One" sourceRef="Fork" targetRef="West"/>
        <bpmn:sequenceFlow id="Two" sourceRef="Fork" targetRef="East"/>
        <bpmn:sequenceFlow id="Three" sourceRef="West" targetRef="Wait"/>
        <bpmn:sequenceFlow id="Four" sourceRef="East" targetRef="Wait"/>
        <bpmn:sequenceFlow id="Five" sourceRef="Wait" targetRef="End"/>
      </bpmn:process></bpmn:definitions>`
    const { bounds } = inspect(source)
    expect(bounds('Wait').width).toBe(bounds('Wait').height)
    expect(bounds('East').x).toBe(bounds('West').x)
    expect(Math.abs(bounds('East').y - bounds('West').y)).toBeGreaterThan(bounds('East').height)
    expect(bounds('Fork').right).toBeLessThan(bounds('East').x)
    expect(bounds('West').right).toBeLessThan(bounds('Wait').x)
    expect(bounds('Wait').right).toBeLessThan(bounds('End').x)
  })

  it.each([
    ['width="530"', 'width="0"'], ['height="220"', 'height="-1"'],
    ['width="530"', 'width="unbekannt"'], ['x="225"', 'x="NaN"'],
    ['<di:waypoint x="186" y="233"/>', '<di:waypoint y="233"/>']
  ])('erkennt ungültige Diagrammwerte %s → %s', (before, after) => {
    const data = separate.replace(before, after)
    const { bounds, plane, document } = inspect(data)
    expect(plane('Request').id).not.toBe('Plane')
    expect(document.getElementById('Plane')).toBeTruthy()
    expect(bounds('Review').width).toBeGreaterThan(0)
    expect(bounds('Review').height).toBeGreaterThan(0)
    expect(Number.isFinite(bounds('Review').x)).toBe(true)
  })
})
