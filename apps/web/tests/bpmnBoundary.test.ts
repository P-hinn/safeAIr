// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createBpmn, designerDiagram, parseBpmn, parseXml } from '../app/utils/bpmn'
import { formatBpmnTimer } from '../app/utils/bpmnTimer'
import { parseBackup, serializeBackup, type ProcessSnapshot } from '../app/utils/processBackup'

const input = readFileSync('tests/fixtures/reminder.bpmn', 'utf8')
function snapshot(): ProcessSnapshot {
  const { processes, document } = parseBpmn(input)
  processes[0]!.bpmnDocumentId = document.id
  return { processes, bpmnDocuments: [document], dataFlows: [], demoPreset: 'custom' }
}

describe('Randereignisse', () => {
  it.each([
    ['timeDuration', 'PT30M', 'Dauer · 30 Minuten (PT30M)'],
    ['timeDuration', 'P1DT2H30M', 'Dauer · 1 Tag, 2 Stunden und 30 Minuten (P1DT2H30M)'],
    ['timeDuration', 'PT0S', 'Dauer · 0 Sekunden (PT0S)'],
    ['timeCycle', 'R3/PT2H', 'Wiederholung · 3-mal alle 2 Stunden (R3/PT2H)'],
    ['timeCycle', 'R/P2D', 'Wiederholung · alle 2 Tage (R/P2D)'],
    ['timeDate', '2027-01-01', 'Zeitpunkt · 2027-01-01'],
    ['timeCycle', 'R2/2027-01-01/P1D', 'Wiederholung · R2/2027-01-01/P1D'],
    ['timeDuration', 'P1DT', 'Dauer · P1DT'],
    ['timeDuration', 'P2M', 'Dauer · P2M'],
    ['timeDuration', '${dauer}', 'Dauer · ${dauer}']
  ] as const)('erläutert %s %s ohne den Originalwert zu verlieren', (kind, value, expected) => {
    expect(formatBpmnTimer({ kind, value })).toBe(expected)
  })

  it('bewahrt Zuordnung, Unterbrechungsverhalten und Timer beim gemeinsamen Export mehrerer Importe', () => {
    const { processes } = parseBpmn(input)
    const process = processes[0]!
    const second = { ...process, id: 'Wiederholung' }
    const xml = createBpmn([process, second])
    const parsed = parseBpmn(xml)
    expect(parsed.processes).toHaveLength(2)
    for (const restored of parsed.processes) {
      const host = restored.steps.find(s => s.title === 'Inhalt klären')!
      const event = restored.steps.find(s => s.title === 'Frist')!
      expect(event.boundary).toEqual({ attachedToRef: host.id, cancelActivity: false, timer: { kind: 'timeDuration', value: 'PT30M' } })
    }
    expect(xml).toContain('cancelActivity="false"')
    expect(xml).toContain('<bpmn:timeDuration')
  })

  it('ergänzt frühere Karten über das Originaldokument und weist abweichende Zuordnungen zurück', () => {
    const original = snapshot()
    const event = original.processes[0]!.steps.find(step => step.id === 'Reminder')!
    delete event.boundary
    const copy = parseBackup(serializeBackup(original))
    const restored = copy.processes[0]!.steps.find(step => step.id === 'Reminder')!
    expect(restored.boundary?.attachedToRef).toBe('Work')
    expect(copy.bpmnDocuments).toEqual(original.bpmnDocuments)
    expect(event.boundary).toBeUndefined()
    restored.boundary!.attachedToRef = 'Follow'
    expect(() => parseBackup(serializeBackup(copy))).toThrow(/BPMN-Dokument/)
    restored.boundary!.attachedToRef = 'Work'
    restored.boundary!.cancelActivity = true
    expect(() => parseBackup(serializeBackup(copy))).toThrow(/BPMN-Dokument/)
  })

  it('führt bei einer Karte ohne Originaldatei die kanonische Kennung der Aktivität nach', () => {
    const map = snapshot()
    map.bpmnDocuments = []
    const process = map.processes[0]!
    delete process.bpmnDocumentId
    const event = process.steps.find(step => step.id === 'Reminder')!
    const activity = process.steps.find(step => step.id === 'Work')!
    activity.id = 'Eingang Ost'
    event.boundary!.attachedToRef = activity.id
    for (const edge of process.connections) {
      if (edge.source === 'Work') edge.source = activity.id
      if (edge.target === 'Work') edge.target = activity.id
    }
    const copy = parseBackup(serializeBackup(map)).processes[0]!
    expect(copy.steps.find(s => s.id === 'Reminder')!.boundary!.attachedToRef).toBe('Eingang_Ost')
    expect(() => parseBpmn(createBpmn([copy]))).not.toThrow()
    delete event.boundary
    expect(() => parseBackup(serializeBackup(map))).toThrow(/Randereignis/)
  })

  it.each(['', 'attachedToRef="Fehlt"', 'attachedToRef="Start"', 'attachedToRef="Reminder"'])(
    'weist eine fehlende oder ungültige Zuordnung zurück %s', ref => {
      expect(() => parseBpmn(input.replace('attachedToRef="Work"', ref))).toThrow(/Randereignis/)
    })

  it('verhindert Zuordnungen über die Grenze eines Teilprozesses hinweg', () => {
    const invalid = input.replace('<b:boundaryEvent', '<b:subProcess id="Inner"><b:boundaryEvent')
      .replace('</b:boundaryEvent>', '</b:boundaryEvent></b:subProcess>')
    expect(() => parseBpmn(invalid)).toThrow(/Randereignis/)
  })

  it.each([1, 2, 7])('platziert %i Randereignisse am unteren Rand der Aktivität ohne Überlappungen', count => {
    const more = Array.from({ length: count - 1 }, (_, idx) => '<b:boundaryEvent id="Extra' + idx + '" attachedToRef="Work"/>')
    const source = input.replace('</b:boundaryEvent>', '</b:boundaryEvent>' + more.join(''))
    for (const xml of [designerDiagram(source, 'Request').xml, createBpmn(parseBpmn(source).processes)]) {
      const doc = parseXml(xml)
      const bounds = (id: string) => {
        const node = doc.querySelector('[bpmnElement="' + id + '"]')!.firstElementChild!
        return { x: Number(node.getAttribute('x')), y: Number(node.getAttribute('y')), width: Number(node.getAttribute('width')), height: Number(node.getAttribute('height')) }
      }
      const host = bounds('Work')
      let previous = host.x
      for (let i = 0; i < count; i++) {
        const event = bounds(i ? 'Extra' + (i - 1) : 'Reminder')
        expect(event.y + event.height / 2).toBe(host.y + host.height)
        expect(event.x).toBeGreaterThan(previous)
        previous = event.x + event.width
        expect(previous).toBeLessThan(host.x + host.width)
      }
      expect(bounds('Follow').x).toBeGreaterThan(host.x + host.width)
      const points = Array.from(doc.querySelector('[bpmnElement="Escalate"]')!.children)
      expect(Number(points[0]!.getAttribute('y'))).toBeGreaterThan(host.y + host.height)
      const underneath = points.find(point => Number(point.getAttribute('y')) > host.y + host.height + 18)!
      expect(Number(underneath.getAttribute('x'))).toBeLessThan(bounds('Reminder').x + 50)
    }
  })
})
