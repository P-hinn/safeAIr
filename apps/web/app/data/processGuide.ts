export const landscapeGuide = [
  {
    eyebrow: 'Prozess-Tour',
    title: 'Eine eigene Karte anlegen',
    description: 'Füge einen Prozess hinzu oder importiere eine BPMN-Datei. Deine Karte bleibt in diesem Browser. Eine Sicherung enthält auch Zuständigkeiten, Datenflüsse und Notizen.',
    target: '[data-process-tour="process-actions"]'
  },
  {
    eyebrow: 'Entwurf',
    title: 'Vom Text zum Ablauf',
    description: 'Beschreibe einen Ablauf oder nimm eine Sprachnotiz auf. Du kannst die Aufnahme vor dem Senden anhören oder verwerfen. Ein Entwurf kommt erst nach deiner Bestätigung in die Karte.',
    target: '[data-process-tour="ai-create"]'
  },
  {
    eyebrow: 'Beispieldaten',
    title: 'Zwei Demos ausprobieren',
    description: 'Die kompakte Karte zeigt vier Prozesse. Die komplexe Demo bietet ein größeres Beispiel. Sichere eigene Daten vor dem Wechsel, denn das Laden ersetzt die gesamte Karte.',
    target: '[data-process-tour="demo-presets"]'
  },
  {
    eyebrow: 'Offene Kontrollen',
    title: 'Lücken gezielt bearbeiten',
    description: 'Klappe die Hinweise auf. Suche nach einer Datenfluss-ID oder wähle etwa „PII-Schutz“. Öffne einen Treffer, um die betroffene Stelle zu bearbeiten.',
    target: '[data-process-tour="portfolio-kpis"]'
  },
  {
    eyebrow: 'Suche',
    title: 'Prozesse eingrenzen',
    description: 'Suche nach einer Aktivität, einer Abteilung oder der verantwortlichen Person. Über „Filter“ findest du zum Beispiel Prozesse mit externen Datenflüssen oder fehlenden Zuständigkeiten.',
    target: '[data-process-tour="landscape-map"]'
  },
  {
    eyebrow: 'Ansicht',
    title: 'Zwischen Karte und Liste wechseln',
    description: 'Wähle auf der verkleinerten Karte einen Bereich, um seine Prozesse zu sehen. Klappe in der Liste Datenflüsse oder Verbindungen auf. Über „Verbindung“ verknüpfst du zwei Prozesse.',
    target: '[data-process-tour="map-views"]'
  },
  {
    eyebrow: 'Verbindungen',
    title: 'Einem Datenfluss folgen',
    description: 'Wähle „Datenfluss“, um andere Pfeile auszublenden. Öffne einen Pfeil. Bei mehreren Einträgen kannst du unter „Verbindung wählen“ zum gesuchten Datenfluss wechseln.',
    target: '[data-process-tour="relations"]'
  },
  {
    eyebrow: 'Nächster Schritt',
    title: 'Einen Ablauf bearbeiten',
    description: 'Öffne einen Prozess oder wechsle zum Workflow-Designer. Dort zeigt dir die Designer-Tour, wie du Aktivitäten bearbeitest und mit Datenflüssen verknüpfst.',
    target: '[data-process-tour="view-modes"]'
  }
]

export const designerGuide = [
  {
    eyebrow: 'Designer-Tour',
    title: 'Welcher Prozess ist geöffnet?',
    description: 'Hier wechselst du den Prozess. Ein BPMN-Export enthält das zugehörige Dokument. Teilen sich mehrere Prozesse ein Dokument, werden sie gemeinsam exportiert.',
    target: '[data-process-tour="process-picker"]'
  },
  {
    eyebrow: 'Zuständigkeit',
    title: 'Prozessdetails bearbeiten',
    description: 'Hinter diesem Link änderst du Name, Verantwortung, Abteilung und Prozessebene. Der Status neben dem Namen zeigt, ob der Prozess geplant, im Pilotbetrieb oder produktiv ist.',
    target: '[data-process-tour="process-hero"]'
  },
  {
    eyebrow: 'Diagramm',
    title: 'BPMN bearbeiten',
    description: 'Mit den beiden Pfeilen kannst du Änderungen im Diagramm rückgängig machen und wiederholen. Die weiteren Werkzeuge ändern den Zoom, ordnen das Diagramm neu oder öffnen das Vollbild.',
    target: '[data-process-tour="designer-tools"]'
  },
  {
    eyebrow: 'Ablaufübersicht',
    title: 'Eine Aktivität auswählen',
    description: 'Klicke auf eine Aktivität in der Übersicht oder im Diagramm. In ihren Details legst du fest, wer verantwortlich ist und ob der Schritt manuell, technisch automatisiert oder mit KI ausgeführt wird.',
    target: '[data-process-tour="workflow-builder"]'
  },
  {
    eyebrow: 'Ausgewählte Aktivität',
    title: 'Daten am Schritt zuordnen',
    description: 'Öffne einen verknüpften Datenfluss oder lege einen mit dieser Aktivität als Quelle an. Hier kannst du auch interne Übergaben ohne KI dokumentieren.',
    target: '[data-process-tour="data-flow"]'
  },
  {
    eyebrow: 'Kontrollen',
    title: 'Was wird weitergegeben?',
    description: '„Daten & KI-Flüsse“ zeigt die Übergaben des Prozesses. Dort pflegst du Sensitivität, Ziele und Policies. Unter „Verantwortung“ prüfst du die Zuständigkeiten und Freigaben pro Aktivität.',
    target: '[data-process-tour="responsibility"]'
  }
]
