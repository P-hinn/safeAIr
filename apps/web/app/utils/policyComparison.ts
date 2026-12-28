import type { PipelineResult } from './pipeline'
import type { PreviewRun } from './policy'

export type PolicyDifference = 'decision' | 'block_step' | 'input' | 'reply' | 'warnings'
export type PreviewComparison =
  | { outcome: 'unavailable'; differences?: never; checksDiffer?: never }
  | { outcome: 'same' | 'different'; differences: PolicyDifference[]; checksDiffer: boolean }

function comparable(result?: PipelineResult): result is PipelineResult {
  return !!result && (!result.blocked || result.blocked_reason === 'rule')
    && !result.trace.some(entry => entry.status === 'error')
}

function steps(result: PipelineResult, warningsOnly = false) {
  return result.trace.filter(entry => warningsOnly
    ? entry.status === 'warned'
    : entry.step !== 'llm' && entry.status !== 'skipped'
  ).map(entry => entry.step).join(',')
}

// Für die Wirkung zählen die tatsächlich freigegebenen Texte, Warnungen und
// Sperren. Prüfumfang und fachliche Erwartungen werden getrennt ausgewertet.
export function comparePreviews(runs: readonly PreviewRun[]): PreviewComparison | undefined {
  if (runs.length !== 2) return
  const left = runs[0]!.result
  const right = runs[1]!.result
  if (!comparable(left) || !comparable(right)) return { outcome: 'unavailable' }

  const differences: PolicyDifference[] = []
  if (left.blocked !== right.blocked) differences.push('decision')
  else if (left.blocked_step !== right.blocked_step) differences.push('block_step')
  // Bei einer Eingabesperre ist processed_prompt leer. Bei jeder Sperre
  // enthält reply einen Hinweis des Dienstes statt einer Beispielantwort.
  if (left.processed_prompt && right.processed_prompt && left.processed_prompt !== right.processed_prompt) {
    differences.push('input')
  }
  if (!left.blocked && !right.blocked && left.reply !== right.reply) differences.push('reply')
  if (steps(left, true) !== steps(right, true)) differences.push('warnings')
  return {
    outcome: differences.length ? 'different' : 'same',
    differences, checksDiffer: steps(left) !== steps(right)
  }
}
