import { describe, expect, it } from 'vitest'
import { definitionsForExport, inFlowOrder, prioritizeSubprocessDiagrams } from '../app/utils/bpmnViews'

describe('Ablaufübersicht', () => {
  function order(ids: string, links: string[]) {
    const nodes = [...ids].map(id => ({ id }))
    const flows = links.map(link => ({ source: link.charAt(0), target: link.charAt(1) }))
    const ordered = inFlowOrder(nodes, flows)
    expect(ordered).toHaveLength(nodes.length)
    expect(new Set(ordered).size).toBe(nodes.length)
    expect(nodes.map(node => node.id).join('')).toBe(ids)
    return ordered.map(node => node.id).join('')
  }

  it('ordnet wiederhergestellte Schritte nach ihrer Position im Ablauf', () => {
    expect(order('CBDA', ['AB', 'BC', 'CD'])).toBe('ABCD')
  })

  it('wartet bei zusammenlaufenden Zweigen auf alle Vorgänger', () => {
    expect(order('FEBCAD', ['AB', 'AC', 'BE', 'CD', 'DE', 'EF'])).toBe('ABCDEF')
  })

  it('erreicht nach einem Rücksprung auch die Nachfolger und das Ende', () => {
    expect(order('EDCBA', ['AB', 'BC', 'BD', 'CB', 'DE'])).toBe('ABCDE')
  })

  it('behandelt unabhängige Kreise, einzelne Schritte und unbekannte Ziele', () => {
    expect(order('ADCB', ['AB', 'BA', 'CC', 'DX'])).toBe('DABC')
    expect(order('', [])).toBe('')
    expect(order('BA', ['AB', 'AB'])).toBe('AB')
  })
})

describe('BPMN mit Teilansichten', () => {
  it('stellt die aktive Teilprozessansicht nach Undo an die erste zugehörige Stelle', () => {
    const bpmnElement = { $type: 'bpmn:SubProcess' }
    const a = { plane: { bpmnElement } }
    const b = { plane: { bpmnElement } }
    const active = { plane: { bpmnElement } }
    const main = { plane: { bpmnElement: { $type: 'bpmn:Process' } } }
    const definitions = { diagrams: [a, main, b, active] }
    for (let i = 0; i < 2; i++) {
      prioritizeSubprocessDiagrams(definitions, [{ di: main.plane }, { di: active.plane }])
      expect(definitions.diagrams[0]).toBe(active)
      expect(definitions.diagrams[1]).toBe(main)
      expect(definitions.diagrams[2]).toBe(a)
      expect(definitions.diagrams[3]).toBe(b)
    }
  })

  it('entfernt die Ansichten gelöschter Teilprozesse samt Nachfahren und stellt sie bei Undo wieder her', () => {
    const process = { $parent: { $type: 'bpmn:Definitions', $parent: null } }
    const parent = { $parent: null as object | null }
    const child = { $parent: parent }
    const removed = { bpmnElement: child }
    const kept = { bpmnElement: process }
    const main = { plane: { bpmnElement: process, planeElement: [kept, removed] } }
    const part = { plane: { bpmnElement: parent, planeElement: [removed] } }
    const nested = { plane: { bpmnElement: child } }
    const definitions = { diagrams: [main, part, nested] }
    const copy = definitionsForExport({ definitions })
    expect(copy?.diagrams).toEqual([{ plane: { bpmnElement: process, planeElement: [kept] } }])
    expect(definitions.diagrams).toHaveLength(3)
    expect(main.plane.planeElement).toHaveLength(2)
    parent.$parent = process
    expect(definitionsForExport({ definitions })).toBeUndefined()
  })

  it('entfernt gelöschte Verweise nur aus der Serialisierung und behält Moddle-Eigenschaften', () => {
    const removed = { bpmnElement: { $parent: null as object | null } }
    const kept = { bpmnElement: { $parent: {} } }
    const extra = Object.create({ prototypeMethod: true })
    extra.planeElement = [removed, kept]
    Object.defineProperty(extra, '$attrs', { value: { author: 'Team' } })
    const definitions = { diagrams: [{ plane: extra }, { plane: { planeElement: [kept] } }] }
    const copy = definitionsForExport({ definitions })
    const plane = copy?.diagrams?.[0]?.plane
    expect(plane).toHaveProperty('prototypeMethod', true)
    expect(plane).toHaveProperty('$attrs.author', 'Team')
    expect(plane?.planeElement).toEqual([kept])
    expect(copy?.diagrams?.[1]).toBe(definitions.diagrams[1])
    expect(extra.planeElement).toEqual([removed, kept])
    removed.bpmnElement.$parent = {}
    expect(definitionsForExport({ definitions })).toBeUndefined()
    expect(definitionsForExport({ definitions: {} })).toBeUndefined()
  })
})
