import type { AiTool, ExecutionMode } from '../composables/useProcessMap'

export const aiToolCatalog: AiTool[] = [
  { id: 'gpt-4o', name: 'GPT-4o', vendor: 'OpenAI', category: 'AI-Modell', status: 'active', risk: 'high', color: '#177b65', initials: 'OA' },
  { id: 'claude', name: 'Claude', vendor: 'Anthropic', category: 'AI-Modell', status: 'pilot', risk: 'high', color: '#c66b3d', initials: 'AN' },
  { id: 'llama', name: 'Llama 3.2', vendor: 'Ollama', category: 'AI-Modell', status: 'active', risk: 'medium', color: '#5b62c9', initials: 'LL' },
  { id: 'presidio', name: 'Presidio', vendor: 'Microsoft', category: 'Datenschutz', status: 'active', risk: 'low', color: '#2471d9', initials: 'PR' },
  { id: 'scrubadub', name: 'Scrubadub', vendor: 'Open Source', category: 'Datenschutz', status: 'active', risk: 'low', color: '#187f98', initials: 'SC' },
  { id: 'safair-guard', name: 'safAIr Guardrails', vendor: 'safAIr', category: 'Safety', status: 'active', risk: 'low', color: '#246bfd', initials: 'SG' },
  { id: 'llm-guard', name: 'LLM Guard', vendor: 'Protect AI', category: 'Safety', status: 'planned', risk: 'medium', color: '#6d55bf', initials: 'LG' },
  { id: 'llama-guard', name: 'Llama Guard 3', vendor: 'Meta', category: 'Moderation', status: 'pilot', risk: 'medium', color: '#ca4e6a', initials: 'MG' },
  { id: 'promptfoo', name: 'Promptfoo', vendor: 'Open Source', category: 'Testing', status: 'active', risk: 'low', color: '#b06c13', initials: 'PF' },
  { id: 'garak', name: 'Garak', vendor: 'NVIDIA', category: 'Testing', status: 'planned', risk: 'low', color: '#5d7d32', initials: 'GK' }
]

// Der Dienst meldet seine Heuristik unter einem anderen Namen als der
// ursprüngliche Werkzeugkatalog. Bestehende Referenzen bleiben gültig.
export function catalogToolId(id: string) {
  return id === 'heuristic' ? 'safair-guard' : id
}

export const piiTools = new Set(['presidio', 'scrubadub', 'gcp-dlp', 'aws-comprehend'])
export const modelToolIds = new Set(aiToolCatalog.filter(tool => tool.category === 'AI-Modell').map(tool => tool.id))
const automatedBpmnTypes = new Set(['bpmn:ServiceTask', 'bpmn:ScriptTask', 'bpmn:BusinessRuleTask'])

export function defaultExecutionMode(type: string, tools: string[]): ExecutionMode {
  if (tools.some(id => modelToolIds.has(id))) return 'ai_assisted'
  return automatedBpmnTypes.has(type) ? 'rule_automated' : 'manual'
}
