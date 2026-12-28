import type { ProcessStep, WorkflowConnection } from '../composables/useProcessMap'

export const processFieldOptions = {
  risk: { low: 'Niedrig', medium: 'Mittel', high: 'Hoch' },
  executionMode: { manual: 'Manuell', rule_automated: 'Regelbasiert automatisiert', ai_assisted: 'KI-assistiert', ai_autonomous: 'KI-autonom' },
  automationPotential: { none: 'Kein Potenzial', partial: 'Teilweise automatisierbar', full: 'Voll automatisierbar' },
  workflowType: { trigger: 'Auslöser', task: 'Aufgabe', ai: 'KI', decision: 'Entscheidung', approval: 'Freigabe', end: 'Ende' },
  condition: { always: 'Immer ausführen', yes: 'Wenn Ja / erfüllt', no: 'Wenn Nein / nicht erfüllt', fallback: 'Fallback / bei Fehler' }
} satisfies { [K in 'risk' | 'executionMode' | 'automationPotential' | 'workflowType' | 'condition']:
  Record<(ProcessStep & WorkflowConnection)[K], string> }
