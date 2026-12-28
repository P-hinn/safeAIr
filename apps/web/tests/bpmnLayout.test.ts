// @vitest-environment jsdom
import { createRequire } from 'node:module'
import { separate } from './fixtures/subprocess.ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBpmn, parseBpmn } from '../app/utils/bpmn'
import { layoutBpmnXml } from '../app/utils/bpmnLayout'

// Dieselbe ELK-Implementierung wie im Browser mit dem mitgelieferten Worker für Node.
const { Worker: ElkWorker } = createRequire(import.meta.url)('elkjs/lib/elk-worker.min.js')
const terminate = vi.fn()
beforeEach(() => {
  terminate.mockClear()
  vi.stubGlobal('Worker', class extends ElkWorker {
    addEventListener() {}
    terminate = terminate
  })
})
afterEach(() => vi.unstubAllGlobals())

const shapes = [
  ['OurPool', 40, 100, 1100, 360], ['Tasks', 70, 100, 1070, 180], ['Review', 70, 280, 1070, 180],
  ['Start', 115, 145, 36, 36], ['A', 250, 150, 100, 80], ['B', 420, 150, 100, 80], ['End', 700, 330, 36, 36],
  ['Timer', 330, 212, 36, 36], ['OtherPool', 40, 800, 900, 200], ['Other', 200, 820, 120, 80]
] as const
const flows = [['Start', 'A'], ['Start', 'B'], ['A', 'End'], ['B', 'End']]
const xml = `<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:d="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI" targetNamespace="urn:demo">
  <collaboration id="Collab">
    <participant id="OurPool" processRef="Orders"/><participant id="OtherPool" processRef="Supplier"/>
    <messageFlow id="Message" sourceRef="B" targetRef="Other"/>
  </collaboration>
  <process id="Orders">
    <laneSet>
      <lane id="Tasks" name="Aufträge"><flowNodeRef>Start</flowNodeRef><flowNodeRef>A</flowNodeRef><flowNodeRef>B</flowNodeRef></lane>
      <lane id="Review" name="Prüfung"><flowNodeRef>End</flowNodeRef></lane>
    </laneSet>
    <startEvent id="Start"/><task id="A" name="Angebot"/><task id="B" name="Prüfen"/>
    <boundaryEvent id="Timer" attachedToRef="A"/><endEvent id="End"/>
    ${flows.map(([from, to]) => `<sequenceFlow id="F_${from}_${to}" sourceRef="${from}" targetRef="${to}"/>`).join('')}
  </process>
  <process id="Supplier"><task id="Other" name="Lieferung"/></process>
  <d:BPMNDiagram id="View">
    <d:BPMNPlane id="Plane" bpmnElement="Collab">
      ${shapes.map(([id, x, y, width, height]) => `<d:BPMNShape id="${id}_di" bpmnElement="${id}">
        <dc:Bounds x="${x}" y="${y}" width="${width}" height="${height}"/></d:BPMNShape>`).join('')}
      ${flows.map(([from, to]) => `<d:BPMNEdge bpmnElement="F_${from}_${to}"><di:waypoint x="0" y="0"/><di:waypoint x="10" y="10"/></d:BPMNEdge>`).join('')}
      <d:BPMNEdge bpmnElement="Message"><di:waypoint x="470" y="230"/><di:waypoint x="260" y="820"/></d:BPMNEdge>
    </d:BPMNPlane>
  </d:BPMNDiagram>
</definitions>`

function read(xml: string) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  function bounds(id: string) {
    const box = doc.querySelector(`[bpmnElement="${id}"]`)!.firstElementChild!
    const get = (name: string) => Number(box.getAttribute(name))
    return { x: get('x'), y: get('y'), width: get('width'), height: get('height') }
  }
  return { doc, bounds }
}

describe('Automatisches BPMN-Layout', () => {
  it('ordnet bei einem geöffneten Teilprozess nur die innere Zeichenfläche neu an', async () => {
    const original = read(separate)
    const arranged = read(await layoutBpmnXml(separate, 'Review'))
    expect(arranged.bounds('Review')).toEqual(original.bounds('Review'))
    expect(arranged.bounds('Connect1')).toEqual(original.bounds('Connect1'))
    expect(arranged.bounds('Assist').x).not.toBe(original.bounds('Assist').x)
    expect(arranged.bounds('Assist').x).toBeLessThan(arranged.bounds('Approve').x)
    expect(arranged.bounds('Internal2').x).toBe(arranged.bounds('Assist').x + arranged.bounds('Assist').width)
    expect(terminate).toHaveBeenCalledOnce()
  })

  it('verschiebt Nachrichten an Aufgaben in aufgeklappten Teilprozessen mit dem Absender', async () => {
    const expanded = xml.replace('<task id="B" name="Prüfen"/>',
      '<subProcess id="B" name="Prüfen"><sendTask id="Embedded"/></subProcess>')
      .replace('sourceRef="B" targetRef="Other"', 'sourceRef="Embedded" targetRef="Other"')
      .replace('</d:BPMNPlane>', '<d:BPMNShape id="Embedded_di" bpmnElement="Embedded">' +
        '<dc:Bounds x="440" y="175" width="60" height="55"/></d:BPMNShape></d:BPMNPlane>')
    const { bounds } = read(await layoutBpmnXml(expanded, 'Orders'))
    expect(bounds('Embedded').x).toBe(bounds('B').x + 20)
    expect(bounds('Message').x).toBe(bounds('Embedded').x + 30)
    expect(bounds('Message').y).toBe(bounds('Embedded').y + 55)
  })

  it('hält parallele Schritte auseinander, vergrößert Bahn und Pool und erhält Randereignisse', async () => {
    const arranged = await layoutBpmnXml(xml, 'Orders')
    const { bounds, doc } = read(arranged)
    const a = bounds('A')
    const b = bounds('B')
    expect(a.x).toBe(b.x)
    expect(Math.abs(a.y - b.y)).toBeGreaterThan(a.height)
    expect(bounds('Review').y).toBe(bounds('Tasks').y + bounds('Tasks').height)
    expect(bounds('OurPool').height).toBe(bounds('Tasks').height + bounds('Review').height)
    expect(bounds('End').y).toBeGreaterThan(bounds('Review').y)
    expect(bounds('Timer')).toMatchObject({ x: a.x + 80, y: a.y + 62 })
    const last = doc.querySelector('[bpmnElement="F_Start_B"]')!.lastElementChild!
    expect(Number(last.getAttribute('x'))).toBe(b.x)
    expect(Number(last.getAttribute('y'))).toBe(b.y + b.height / 2)
    expect(parseBpmn(arranged).processes[0]!.connections).toHaveLength(4)
    expect(terminate).toHaveBeenCalledOnce()
  })

  it('behält fremde Pools und den Empfänger der Nachricht an ihrer ursprünglichen Stelle', async () => {
    const { doc, bounds } = read(await layoutBpmnXml(xml, 'Orders'))
    for (const id of ['OtherPool', 'Other']) expect(bounds(id)).toEqual(read(xml).bounds(id))
    const [first, last] = doc.querySelector('[bpmnElement="Message"]')!.children
    expect(first!.getAttribute('x')).toBe(String(bounds('B').x + 50))
    expect(last!.getAttribute('y')).toBe('820')
  })

  it('schützt benachbarte Pools vor Überlagerung', async () => {
    const tight = xml.replace('y="800"', 'y="465"')
    await expect(layoutBpmnXml(tight, 'Orders')).rejects.toThrow('anderen Pool')
    expect(terminate).toHaveBeenCalledOnce()
  })

  it('stoppt bei Prozesswechsel und meldet Worker-Fehler, ohne zu hängen', async () => {
    const controller = new AbortController()
    const task = layoutBpmnXml(xml, 'Orders', controller.signal)
    controller.abort()
    await expect(task).rejects.toMatchObject({ name: 'AbortError' })
    vi.stubGlobal('Worker', class extends EventTarget {
      postMessage() { queueMicrotask(() => this.dispatchEvent(new Event('error'))) }
      terminate = terminate
    })
    await expect(layoutBpmnXml(xml, 'Orders')).rejects.toThrow('geladen')
    expect(terminate).toHaveBeenCalledTimes(2)
  })

  it('ordnet auch im neu erzeugten Diagramm parallele Schritte einer Abteilung getrennt an', () => {
    const orders = parseBpmn(xml).processes[0]!
    orders.steps = orders.steps.filter(step => step.id !== 'Timer')
    orders.steps.find(step => step.id === 'B')!.position.x = 250
    const { bounds } = read(createBpmn([orders]))
    expect(Math.abs(bounds('B').y - bounds('A').y)).toBeGreaterThan(bounds('A').height)
    expect(bounds('End').y).toBeGreaterThan(Math.max(bounds('B').y, bounds('A').y) + bounds('A').height)
  })
})
