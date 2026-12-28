import { readFileSync } from 'node:fs'

export const expanded = readFileSync('tests/fixtures/subprocess.bpmn', 'utf8')
const model = expanded.slice(0, expanded.indexOf('<d:BPMNDiagram'))
export const withoutLayout = model + '</bpmn:definitions>'
const children = expanded.slice(expanded.indexOf('<d:BPMNShape id="BeginShape"'), expanded.indexOf('</d:BPMNPlane>'))
export const collapsed = expanded.replace(children, '').replace('isExpanded="true"', 'isExpanded="false"')
const detail = '<d:BPMNDiagram id="Detail"><d:BPMNPlane id="DetailPlane" bpmnElement="Review">' + children + '</d:BPMNPlane></d:BPMNDiagram>'
export const separate = collapsed.replace('</bpmn:definitions>', detail + '</bpmn:definitions>')
