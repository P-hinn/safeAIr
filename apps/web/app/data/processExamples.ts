import type { DataFlow, ExecutionMode, LandscapeLayer } from '../composables/useProcessMap'
import type { RawBusinessProcess } from '../utils/processMigration'

export const defaultProcesses: RawBusinessProcess[] = [
  {
    id: 'customer-service',
    name: 'KI-gestützter Kundenservice',
    description: 'Vom Eingang einer Kundenanfrage bis zur qualitätsgesicherten Antwort.',
    owner: 'Leitung Customer Operations',
    status: 'active',
    maturity: 82,
    volume: '12.400 Vorgänge / Monat',
    landscapeLayer: 'core',
    domain: 'Customer Operations',
    relations: [],
    steps: [
      {
        id: 'cs-intake',
        title: 'Anfrage erfassen',
        description: 'Eingehende Anfragen aus E-Mail, Chat und Portal werden zentral aufgenommen.',
        owner: 'Service Desk',
        department: 'Customer Service',
        risk: 'low',
        toolIds: ['presidio'],
        humanApproval: false,
        control: 'PII wird vor der Weiterverarbeitung automatisch maskiert.'
      },
      {
        id: 'cs-classify',
        title: 'Anliegen klassifizieren',
        description: 'Thema, Dringlichkeit und zuständige Facheinheit werden automatisch erkannt.',
        owner: 'Service Automation',
        department: 'Operations',
        risk: 'medium',
        toolIds: ['llama', 'safair-guard'],
        humanApproval: false,
        control: 'Guardrails blockieren Prompt Injection und unerlaubte Inhalte.'
      },
      {
        id: 'cs-draft',
        title: 'Antwort entwerfen',
        description: 'Ein Sprachmodell erstellt auf Basis freigegebener Wissensquellen einen Antwortvorschlag.',
        owner: 'Customer Operations',
        department: 'Customer Service',
        risk: 'high',
        toolIds: ['gpt-4o', 'safair-guard'],
        humanApproval: true,
        control: 'Antworten werden auf Richtlinienverstöße und Halluzinationsrisiken geprüft.'
      },
      {
        id: 'cs-approve',
        title: 'Freigabe & Versand',
        description: 'Kritische Antworten werden fachlich geprüft, freigegeben und revisionssicher versendet.',
        owner: 'Teamleitung Service',
        department: 'Customer Service',
        risk: 'high',
        toolIds: ['llama-guard'],
        humanApproval: true,
        control: 'Vier-Augen-Freigabe bei Beschwerden und regulatorisch relevanten Aussagen.'
      },
      {
        id: 'cs-monitor',
        title: 'Qualität überwachen',
        description: 'Qualität, Sicherheitsvorfälle und Kundenzufriedenheit werden laufend ausgewertet.',
        owner: 'AI Governance',
        department: 'Risk & Compliance',
        risk: 'medium',
        toolIds: ['promptfoo'],
        humanApproval: false,
        control: 'Monatliche Stichproben und automatisierte Regressionstests.'
      }
    ]
  },
  {
    id: 'recruiting',
    name: 'Bewerbermanagement',
    description: 'Unterstützte Sichtung und Kommunikation im Recruiting – mit Human-in-the-Loop.',
    owner: 'Head of People & Culture',
    status: 'pilot',
    maturity: 61,
    volume: '850 Bewerbungen / Quartal',
    landscapeLayer: 'support',
    domain: 'People & Culture',
    relations: [
      { id: 'hr-to-cs-capacity', targetId: 'customer-service', type: 'support', label: 'Rollen, Skills und Kapazitäten' }
    ],
    steps: [
      {
        id: 'hr-receive',
        title: 'Bewerbung empfangen',
        description: 'Unterlagen werden erfasst und personenbezogene Daten klassifiziert.',
        owner: 'Talent Acquisition',
        department: 'People & Culture',
        risk: 'medium',
        toolIds: ['presidio'],
        humanApproval: false,
        control: 'Zugriff nur für berechtigte Recruiting-Rollen.'
      },
      {
        id: 'hr-screen',
        title: 'Unterlagen strukturieren',
        description: 'Qualifikationen werden extrahiert und für Recruiter strukturiert dargestellt.',
        owner: 'Talent Acquisition',
        department: 'People & Culture',
        risk: 'high',
        toolIds: ['claude', 'safair-guard'],
        humanApproval: true,
        control: 'Keine automatisierte Auswahlentscheidung; Bias-Prüfung im Pilotbetrieb.'
      },
      {
        id: 'hr-review',
        title: 'Fachliche Bewertung',
        description: 'Recruiting und Fachbereich bewerten die Unterlagen eigenständig.',
        owner: 'Hiring Manager',
        department: 'Fachbereich',
        risk: 'high',
        toolIds: [],
        humanApproval: true,
        control: 'Entscheidung und Begründung verbleiben vollständig beim Menschen.'
      },
      {
        id: 'hr-comms',
        title: 'Kommunikation',
        description: 'Individuelle Einladungen und Status-Updates werden vorbereitet.',
        owner: 'Recruiting Operations',
        department: 'People & Culture',
        risk: 'medium',
        toolIds: ['gpt-4o', 'safair-guard'],
        humanApproval: true,
        control: 'Versand ausschließlich nach manueller Prüfung.'
      }
    ]
  },
  {
    id: 'marketing-content',
    name: 'Marketing Content Creation',
    description: 'Ideation, Erstellung und Freigabe von markenkonformen Marketing-Inhalten.',
    owner: 'CMO / Brand Management',
    status: 'active',
    maturity: 74,
    volume: '320 Assets / Monat',
    landscapeLayer: 'core',
    domain: 'Marketing & Vertrieb',
    relations: [
      { id: 'marketing-to-cs-handoff', targetId: 'customer-service', type: 'handoff', label: 'Kampagnen erzeugen Kundenkontakte' }
    ],
    steps: [
      {
        id: 'mk-brief',
        title: 'Briefing erstellen',
        description: 'Ziele, Zielgruppe, Kanäle und rechtliche Rahmenbedingungen werden definiert.',
        owner: 'Campaign Lead',
        department: 'Marketing',
        risk: 'low',
        toolIds: [],
        humanApproval: true,
        control: 'Verbindliche Briefing-Vorlage mit Pflichtfeldern.'
      },
      {
        id: 'mk-create',
        title: 'Content generieren',
        description: 'Textvarianten werden auf Basis des freigegebenen Briefings erzeugt.',
        owner: 'Content Studio',
        department: 'Marketing',
        risk: 'medium',
        toolIds: ['gpt-4o', 'safair-guard'],
        humanApproval: false,
        control: 'Marken- und Inhaltsrichtlinien werden als Guardrails angewendet.'
      },
      {
        id: 'mk-review',
        title: 'Brand & Legal Review',
        description: 'Inhalte werden auf Markenfit, Claims, Urheberrecht und Compliance geprüft.',
        owner: 'Brand & Legal',
        department: 'Marketing / Legal',
        risk: 'high',
        toolIds: ['llama-guard'],
        humanApproval: true,
        control: 'Verbindliche Freigabe durch Brand oder Legal je nach Kampagnentyp.'
      },
      {
        id: 'mk-test',
        title: 'Qualität testen',
        description: 'Prompts und Outputs werden vor Rollout gegen bekannte Risiken getestet.',
        owner: 'AI Governance',
        department: 'Risk & Compliance',
        risk: 'medium',
        toolIds: ['promptfoo'],
        humanApproval: false,
        control: 'Regressionstest vor Änderungen an Modellen oder System-Prompts.'
      },
      {
        id: 'mk-publish',
        title: 'Veröffentlichen',
        description: 'Freigegebene Assets werden ausgespielt und ihre Performance überwacht.',
        owner: 'Channel Manager',
        department: 'Marketing',
        risk: 'medium',
        toolIds: [],
        humanApproval: true,
        control: 'Freigabeprotokoll und versionierte Ablage der finalen Assets.'
      }
    ]
  },
  {
    id: 'ai-governance',
    name: 'AI Governance & Risikosteuerung',
    description: 'Unternehmensweite Steuerung von KI-Risiken, Freigaben, Kontrollen und Wirksamkeitsnachweisen.',
    owner: 'Chief Risk & AI Governance Officer',
    status: 'active',
    maturity: 69,
    volume: 'Unternehmensweiter Steuerungsprozess',
    landscapeLayer: 'management',
    domain: 'Governance, Risk & Compliance',
    relations: [
      { id: 'gov-to-cs-controls', targetId: 'customer-service', type: 'governance', label: 'Risikokontrollen und Freigaberahmen' },
      { id: 'gov-to-marketing-controls', targetId: 'marketing-content', type: 'governance', label: 'Policy- und Kontrollvorgaben' },
      { id: 'gov-to-recruiting-controls', targetId: 'recruiting', type: 'governance', label: 'Bias-, Datenschutz- und Freigabekontrollen' }
    ],
    steps: [
      {
        id: 'gov-intake',
        title: 'AI Use Case registrieren',
        description: 'Neue KI-Anwendungen werden mit Zweck, Owner, Daten und betroffenen Prozessen erfasst.',
        owner: 'AI Governance Office',
        department: 'Risk & Compliance',
        risk: 'medium',
        toolIds: [],
        humanApproval: true,
        control: 'Verbindlicher Intake vor Pilot- oder Produktivbetrieb.'
      },
      {
        id: 'gov-assess',
        title: 'Risiko klassifizieren',
        description: 'Auswirkungen, Datenrisiken, Modellrisiken und regulatorische Anforderungen werden bewertet.',
        owner: 'AI Risk Management',
        department: 'Risk & Compliance',
        risk: 'high',
        toolIds: ['safair-guard'],
        humanApproval: true,
        control: 'Dokumentierte Risikoklasse und verbindlicher Kontrollkatalog.'
      },
      {
        id: 'gov-approve',
        title: 'Go-Live freigeben',
        description: 'Kontrollnachweise werden geprüft und der Einsatz freigegeben oder zurückgewiesen.',
        owner: 'AI Governance Board',
        department: 'Management',
        risk: 'high',
        toolIds: [],
        humanApproval: true,
        control: 'Formelle Freigabe mit dokumentierten Auflagen.'
      },
      {
        id: 'gov-monitor',
        title: 'Portfolio überwachen',
        description: 'Risiken, Vorfälle, Kontrollen und Modelländerungen werden über alle Prozesse verfolgt.',
        owner: 'AI Governance Office',
        department: 'Risk & Compliance',
        risk: 'medium',
        toolIds: ['promptfoo', 'garak'],
        humanApproval: false,
        control: 'Quartalsweises Management-Reporting und anlassbezogene Neubewertung.'
      }
    ]
  }
]

export const defaultDataFlows: DataFlow[] = [
  {
    id: 'flow-cs-crm-input',
    label: 'Kundenanfrage für Klassifizierung',
    sourceProcessId: 'customer-service',
    sourceStepId: 'cs-classify',
    sourceSystem: 'CRM / Service-Postfach',
    targetSystem: 'Interner Llama-Service',
    aiToolId: 'llama',
    dataCategories: ['Kundennachricht', 'Kontaktinformationen'],
    sensitivity: 'personal',
    direction: 'inbound',
    aiRole: 'ai_input',
    isExternal: false,
    owner: 'Customer Operations',
    controlStatus: 'covered',
    controlNote: 'PII-Redaktion vor der Klassifizierung aktiv.',
    linkedPolicyIds: ['nur-pii'],
    linkedGuardrailIds: ['presidio', 'safair-guard'],
    monitoringStatus: 'expected'
  },
  {
    id: 'flow-cs-llm-draft',
    label: 'Antwortentwurf über externes LLM',
    sourceProcessId: 'customer-service',
    sourceStepId: 'cs-draft',
    sourceSystem: 'Service Console',
    targetSystem: 'OpenAI API',
    aiToolId: 'gpt-4o',
    dataCategories: ['Maskierte Kundennachricht', 'Freigegebene Wissensartikel'],
    sensitivity: 'personal',
    direction: 'outbound',
    aiRole: 'ai_input',
    isExternal: true,
    owner: 'Customer Operations',
    controlStatus: 'review_required',
    controlNote: 'PII-Redaktion aktiv; Wirksamkeit des Human Reviews noch bestätigen.',
    linkedPolicyIds: ['strikt'],
    linkedGuardrailIds: ['presidio', 'safair-guard'],
    monitoringStatus: 'expected'
  },
  {
    id: 'flow-marketing-generation',
    label: 'Kampagnenbriefing an freigegebenes AI-Tool',
    sourceProcessId: 'marketing-content',
    sourceStepId: 'mk-create',
    sourceSystem: 'Campaign Workspace',
    targetSystem: 'OpenAI API',
    aiToolId: 'gpt-4o',
    dataCategories: ['Kampagnenbriefing', 'Markenrichtlinien'],
    sensitivity: 'internal',
    direction: 'outbound',
    aiRole: 'ai_input',
    isExternal: true,
    owner: 'Content Studio',
    controlStatus: 'covered',
    controlNote: 'Tool-Allowlist und verpflichtende Output-Freigabe aktiv.',
    linkedPolicyIds: ['standard'],
    linkedGuardrailIds: ['safair-guard', 'llama-guard'],
    monitoringStatus: 'expected'
  },
  {
    id: 'flow-recruiting-screening',
    label: 'Bewerberprofil für AI-Screening',
    sourceProcessId: 'recruiting',
    sourceStepId: 'hr-screen',
    sourceSystem: 'Applicant Tracking System',
    targetSystem: 'Anthropic API',
    aiToolId: 'claude',
    dataCategories: ['Bewerberprofil', 'Lebenslauf'],
    sensitivity: 'personal',
    direction: 'outbound',
    aiRole: 'ai_input',
    isExternal: true,
    owner: 'Talent Acquisition',
    controlStatus: 'review_required',
    controlNote: 'Keine automatische Auswahlentscheidung; PII-Schutz muss noch verknüpft werden.',
    linkedPolicyIds: ['strikt'],
    linkedGuardrailIds: ['safair-guard'],
    monitoringStatus: 'not_connected'
  },
  {
    id: 'flow-cs-governance-reporting',
    label: 'Qualitäts- und Vorfalldaten',
    sourceProcessId: 'customer-service',
    targetProcessId: 'ai-governance',
    sourceStepId: 'cs-monitor',
    sourceSystem: 'Service Monitoring',
    targetSystem: 'Governance Workspace',
    dataCategories: ['Qualitätsmetriken', 'Sicherheitsvorfälle'],
    sensitivity: 'internal',
    direction: 'internal',
    aiRole: 'training_or_evaluation',
    isExternal: false,
    owner: 'AI Governance',
    controlStatus: 'covered',
    controlNote: 'Nur aggregierte Qualitäts- und Vorfalldaten werden übertragen.',
    linkedPolicyIds: ['standard'],
    linkedGuardrailIds: ['promptfoo'],
    monitoringStatus: 'expected'
  }
]

const complexCatalog: Array<{ layer: LandscapeLayer; names: string[]; domains: string[] }> = [
  {
    layer: 'management',
    names: ['Strategie & Zielsystem', 'Unternehmenssteuerung', 'Governance & Risikomanagement'],
    domains: ['Strategie', 'Finanzen', 'Governance']
  },
  {
    layer: 'core',
    names: ['Markt verstehen', 'Produkte entwickeln', 'Angebote erstellen', 'Vertrieb steuern', 'Aufträge abwickeln', 'Leistung erbringen', 'Kunden betreuen', 'Qualität sichern', 'Service liefern', 'Kunden binden'],
    domains: ['Markt & Portfolio', 'Produkt', 'Vertrieb', 'Vertrieb', 'Operations', 'Operations', 'Customer Experience', 'Qualität', 'Service', 'Customer Experience']
  },
  {
    layer: 'support',
    names: ['Personal planen', 'Talente gewinnen', 'Mitarbeitende entwickeln', 'Finanzen planen', 'Abschlüsse erstellen', 'Einkauf steuern', 'Lieferanten managen', 'IT-Services betreiben', 'Informationssicherheit', 'Datenplattform betreiben', 'Recht beraten', 'Compliance überwachen', 'Gebäude betreiben', 'Kommunikation steuern', 'Wissen managen', 'Innovation fördern', 'Projektportfolio steuern', 'Nachhaltigkeit berichten', 'Datenschutz sicherstellen', 'Business Continuity'],
    domains: ['People', 'People', 'People', 'Finance', 'Finance', 'Procurement', 'Procurement', 'IT', 'IT', 'Data', 'Legal', 'Compliance', 'Facilities', 'Communications', 'Knowledge', 'Innovation', 'PMO', 'ESG', 'Privacy', 'Resilience']
  }
]

export function complexDemoProcesses(): RawBusinessProcess[] {
  const flat = complexCatalog.flatMap((group) => group.names.map((name, index) => ({
    name,
    domain: group.domains[index] ?? group.domains[0] ?? 'Unternehmen',
    layer: group.layer
  })))
  return flat.map((entry, processIndex) => {
    const id = `demo-${entry.layer}-${processIndex + 1}`
    const executionModes: ExecutionMode[] = ['manual', 'rule_automated', 'ai_assisted', 'ai_autonomous']
    const mode = executionModes[processIndex % executionModes.length] ?? 'manual'
    const target = flat[(processIndex + 1) % flat.length]
    const targetId = `demo-${target?.layer ?? 'core'}-${((processIndex + 1) % flat.length) + 1}`
    return {
      id,
      name: entry.name,
      description: `Realistischer Demo-Prozess für ${entry.domain} mit getrennten Automatisierungs- und KI-Kennzahlen.`,
      owner: `Leitung ${entry.domain}`,
      status: processIndex % 7 === 0 ? 'pilot' : processIndex % 11 === 0 ? 'planned' : 'active',
      maturity: 45 + ((processIndex * 7) % 51),
      volume: `${350 + processIndex * 125} Vorgänge / Monat`,
      landscapeLayer: entry.layer,
      domain: entry.domain,
      relations: target ? [{
        id: `${id}-relation`,
        targetId,
        type: entry.layer === 'management' ? 'governance' : entry.layer === 'support' ? 'support' : 'handoff',
        label: entry.layer === 'management' ? 'Steuerungsvorgabe' : 'Definierte Übergabe'
      }] : [],
      steps: [
        {
          id: `${id}-start`, title: 'Bedarf eingegangen', description: 'Der Prozess wird durch einen dokumentierten Bedarf ausgelöst.', owner: `Team ${entry.domain}`, department: entry.domain,
          risk: 'low', toolIds: [], humanApproval: false, control: 'Vollständigkeit beim Eingang prüfen.', workflowType: 'trigger', bpmnElementType: 'bpmn:StartEvent', executionMode: 'manual', automationPotential: 'none'
        },
        {
          id: `${id}-prepare`, title: 'Vorgang vorbereiten', description: 'Daten und fachliche Voraussetzungen werden geprüft und aufbereitet.', owner: `Team ${entry.domain}`, department: entry.domain,
          risk: processIndex % 3 === 0 ? 'high' : 'medium', toolIds: mode.startsWith('ai_') ? ['safair-guard'] : [], humanApproval: mode === 'ai_autonomous', control: 'Plausibilitäts- und Berechtigungsprüfung.', workflowType: mode.startsWith('ai_') ? 'ai' : 'task', bpmnElementType: mode === 'rule_automated' ? 'bpmn:BusinessRuleTask' : mode.startsWith('ai_') ? 'bpmn:ServiceTask' : 'bpmn:Task', executionMode: mode, automationPotential: mode === 'manual' ? (processIndex % 2 ? 'partial' : 'full') : 'full'
        },
        {
          id: `${id}-decide`, title: 'Ergebnis prüfen', description: 'Ergebnis, Risiken und erforderliche Freigaben werden bewertet.', owner: `Process Owner ${entry.domain}`, department: entry.domain,
          risk: 'high', toolIds: mode.startsWith('ai_') ? ['gpt-4o'] : [], humanApproval: true, control: 'Vier-Augen-Prüfung bei wesentlichen Entscheidungen.', workflowType: 'approval', bpmnElementType: 'bpmn:UserTask', executionMode: mode === 'ai_autonomous' ? 'ai_assisted' : 'manual', automationPotential: 'partial'
        },
        {
          id: `${id}-end`, title: 'Ergebnis übergeben', description: 'Das freigegebene Ergebnis wird nachvollziehbar übergeben.', owner: `Team ${entry.domain}`, department: entry.domain,
          risk: 'low', toolIds: [], humanApproval: false, control: 'Übergabe und Abschluss protokollieren.', workflowType: 'end', bpmnElementType: 'bpmn:EndEvent', executionMode: 'manual', automationPotential: 'none'
        }
      ]
    }
  })
}
