// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { BusinessProcess, ProcessStep, WorkflowConnection } from '../app/composables/useProcessMap'
import { createBpmn, exportBpmnDocument, parseBpmn } from '../app/utils/bpmn'
import { parseBackup, serializeBackup } from '../app/utils/processBackup'

// Feste Startwerte machen auch lange Testläufe bis auf die einzelne Karte reproduzierbar.
function generate(seed: number) {
  let state = seed
  const next = (size: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return (state >>> 8) % size
  }
  const pick = <T>(items: readonly T[]): T => items[next(items.length)]!
  const text = () => pick(['Grüße\r\nTeam', 'A & B', '🚲 → München', '𐐷', '漢字', 'x < 7 > 2', 'e\u0301', '„Zitat“', 'Termin\t1', ' ]]>', ' "A" ', "O'Brian"])
  const count = 1 + next(4)
  return Array.from({ length: count }, (_, p): BusinessProcess => {
    const length = 3 + next(14)
    const steps = Array.from({ length }, (_, i): ProcessStep => {
      const first = i === 0
      const end = i === length - 1
      const type = first ? 'StartEvent' : end ? 'EndEvent' : pick(['UserTask', 'ServiceTask', 'ScriptTask', 'ExclusiveGateway', 'ManualTask', 'Task'])
      return {
        id: ['Definitions_1', 'BPMNPlane_1', 'bpmnShape_1'][i] ?? 'Step_' + i,
        title: text(), owner: text(), department: pick(['R&D', 'R D', 'R_D', 'Technik', 'Größe', '']),
        description: text() + '\n' + text(), toolIds: next(2) ? ['presidio', 'llama'] : [], control: text() + ' ',
        workflowType: first ? 'trigger' : end ? 'end' : type === 'ExclusiveGateway' ? 'decision' : 'task',
        bpmnElementType: 'bpmn:' + type, risk: pick(['low', 'medium', 'high'] as const), humanApproval: !!next(2),
        executionMode: pick(['manual', 'ai_assisted', 'rule_automated', 'ai_autonomous'] as const),
        automationPotential: pick(['none', 'partial', 'full'] as const),
        position: { x: next(6) * 120, y: next(4) * 90 }
      }
    })
    const edge = (i: number, j: number, id: number): WorkflowConnection => ({
      id: 'Flow_' + id, source: steps[i]!.id, target: steps[j]!.id,
      condition: pick(['always', 'fallback', 'yes', 'no'] as const), label: text()
    })
    const connections = steps.slice(1).map((_, i) => edge(i, i + 1, i))
    if (length > 3) connections.push(edge(length - 2, 1, length))
    // Ein Teil der Karten enthält bis zu drei verschachtelte Ebenen. Wie
    // bei den äußeren Schritten kommen die gleichen IDs in mehreren Pools vor.
    const depth = (seed + p) % 4
    let parent = steps[1]!
    for (let level = 0; level < depth; level++) {
      parent.bpmnElementType = pick(['bpmn:SubProcess', 'bpmn:Transaction', 'bpmn:AdHocSubProcess'])
      parent.workflowType = 'task'
      const start = steps.length
      for (const step of [steps[0]!, parent, steps[length - 1]!]) {
        steps.push({ ...step, id: 'Step_' + steps.length, parentSubProcessId: parent.id, title: text() })
      }
      connections.push(edge(start, start + 1, start + 1), edge(start + 1, start + 2, start + 2))
      parent = steps[start + 1]!
      parent.bpmnElementType = 'bpmn:ServiceTask'
    }
    if (depth && next(2)) {
      const index = steps.length
      const timer = pick([
        { kind: 'timeDate', value: '2030-01-02T03:04:05Z' },
        { kind: 'timeDuration', value: 'PT30M' },
        { kind: 'timeCycle', value: 'R3/PT2H' }
      ] as const)
      steps.push({
        ...parent, id: 'Step_' + index, title: text(), bpmnElementType: 'bpmn:BoundaryEvent',
        boundary: { attachedToRef: parent.id, cancelActivity: !!next(2), timer }
      })
      connections.push(edge(index, index - 1, index))
    }
    return {
      id: 'Process_' + p, name: text(), description: text(), owner: text(), domain: next(3) ? text() : '',
      landscapeLayer: pick(['support', 'management', 'core'] as const), maturity: next(101), volume: text(), status: 'planned',
      relations: count > 1 ? [{ id: 'Relation', type: 'handoff', targetId: 'Process_' + ((p + 1) % count), label: text() }] : [],
      steps, connections
    }
  })
}

function semanticData(processes: BusinessProcess[]) {
  // IDs aus unterschiedlichen Pools können kollidieren und werden beim Export
  // eindeutig gemacht. Die Verbindungen müssen auf dieselben Schritte zeigen.
  return processes.map(({ id, name, description, owner, domain, landscapeLayer, maturity, volume, status, relations, steps, connections }) => {
    const index = new Map(steps.map((step, i) => [step.id, i]))
    return {
      id, name, description, owner, domain, landscapeLayer, maturity, volume, status, relations,
      steps: steps.map(({ id: _id, parentSubProcessId, boundary, position: _position, ...step }) => ({
        ...step, parent: parentSubProcessId ? index.get(parentSubProcessId) : undefined,
        boundary: boundary && { ...boundary, attachedToRef: index.get(boundary.attachedToRef) }
      })),
      connections: connections.map(({ source, target, condition, label }) => ({ source: index.get(source), target: index.get(target), condition, label }))
    }
  })
}

describe('BPMN und lokale Sicherung', () => {
  const count = Number(process.env.BPMN_ROUNDS ?? 12)
  const start = Number(process.env.BPMN_SEED ?? 1)
  it('bewahrt Fachinhalte, Zuordnungen und Rücksprünge in erzeugten Karten', async () => {
    expect(Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(start) && Number.isSafeInteger(start + count)).toBe(true)
    for (let seed = start; seed < start + count; seed++) {
      // jsdom schließt den Lebenszyklus eingelesener Dokumente asynchron ab.
      // Bei längeren Läufen regelmäßig auch die ausstehenden DOM-Events abarbeiten.
      if ((seed - start) % 10 === 9) await new Promise<void>(resolve => setTimeout(resolve, 0))
      const input = generate(seed)
      const xml = createBpmn(input)
      const { processes, document, warnings } = parseBpmn(xml)
      expect(warnings, 'Seed ' + seed).toEqual([])
      expect(semanticData(processes), 'Seed ' + seed).toEqual(semanticData(input))
      document.xml = exportBpmnDocument(xml, processes)
      const restored = parseBackup(serializeBackup({
        processes: processes.map(p => ({ ...p, bpmnDocumentId: document.id })), dataFlows: [], bpmnDocuments: [document], demoPreset: 'custom'
      }))
      expect(semanticData(parseBpmn(restored.bpmnDocuments[0]!.xml).processes), 'Seed ' + seed).toEqual(semanticData(input))
    }
  }, Math.max(10_000, count * 500))
})
