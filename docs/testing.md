# safAIr lokal prüfen

Für die Desktop-App gibt es [eigene Installations- und Offline-Tests](../apps/desktop/README.md#installierte-version-testen). Die folgenden Befehle prüfen die Webversion.

Die Tests verwenden Beispieldaten. Empfohlen ist Node.js 26 mit npm wie in der CI. Auch Node.js 22 ab 22.22.3 und 24 ab 24.15.0 werden unterstützt. Für die isolierte Testinstallation brauchst du außerdem Docker Compose und OpenSSL. Starte im Projektverzeichnis.

## Einmaliger Test mit eigener Datenbank

```bash
cd apps/web
npm ci
npx playwright install chromium
npm run test:stack
```

Schon `npm test` prüft über den [Dokumentationstest](../apps/web/tests/documentation.ts) lokale Dateiverweise, verlinkte Überschriften in der README und den Anleitungen sowie die Liste der Testbefehle. Er gleicht auch ab, ob der Sammelbefehl `npm run test:browser` jedes einzelne Browserskript einmal startet. Der [Abgleich mit dem laufenden Gateway](../apps/web/tests/stackDocs.ts) vergleicht zusätzlich die API-Tabelle der README mit der OpenAPI-Antwort und prüft, ob `/ready` ohne Anmeldung antwortet und `/health` eine Sitzung verlangt.

Der [Starthelfer](../apps/web/tests/stack.sh) erzeugt einen eigenen Compose-Projektnamen, temporäre Anmeldedaten und ein eigenes SQLite-Volume. Er verwendet die Konfiguration aus dem Repository mit einer leeren Umgebungsdatei. Externe Modellzugänge, Cloud-Schlüssel und Verbindungen zu einer vorhandenen Ollama-Installation sind deaktiviert. Alle sieben Ports binden an `127.0.0.1`. Standardmäßig sind das 43100 bis 43106. Mit `TEST_PORT_BASE=45100 npm run test:stack` verschiebst du den gesamten Bereich.

Der [PII-Lasttest](../apps/web/tests/stack_pii.py) läuft gegen einen Container mit einer CPU und 1 GiB Speicher. Zuerst prüft er Listen mit je 2.500 Namen und E-Mail-Adressen auf Positionen, Anzahl der betroffenen Stellen und vollständige Maskierung einschließlich der Trennzeichen. Anschließend startet er 42 Anfragen parallel. Dazu gehören ein Text mit 100.000 Zeichen, 40 kürzere Listen und ein Scrubadub-Auftrag mit 12.500 Adressen. Währenddessen prüft er wiederholt, ob der Dienst erreichbar ist.

Für den [Chat-Test](../apps/web/tests/stack_chat.py) laufen Orchestrator, PII, Guardrails und Moderation in der Testinstallation. Nur die Ollama-Schnittstelle antwortet über einen [lokalen Testdienst](../apps/web/tests/fixtures/model.py) ohne eigenen Host-Port. Der Test überprüft die Maskierung in Eingabe, Antwort und Verlauf sowie Sperren auf beiden Seiten. Er simuliert eine unlesbare Moderationsentscheidung, leere oder abgebrochene Modellantworten sowie Antworten mit abweichender Rolle oder Modellkennung. Dabei unterscheidet der Test einen Ausfall der Moderation von einer fehlerhaften Chatantwort und prüft das Verhalten bei beiden Einstellungen von `fail_closed`. Ein tatsächliches Chatmodell wird dabei weder geladen noch bewertet.

Nach dem Lauf entfernt der Helfer die Testcontainer, ihre lokalen Image-Tags und das Testvolume. Auch ein fehlgeschlagener Test löst die Bereinigung aus. Bei einem harten Abbruch identifizierst du die Installation über den zu Beginn ausgegebenen Namen `safair-test-…` und `docker compose ls -a`. Die reguläre Installation und ihre Prozesskarten bleiben erhalten.

Für alle drei Browser-Engines im Verzeichnis `apps/web` ausführen.

```bash
npx playwright install chromium firefox webkit
SMOKE_BROWSERS=chromium,firefox,webkit npm run test:stack
```

Unter Linux kannst du mit `npx playwright install --with-deps chromium firefox webkit` auch die benötigten Systembibliotheken installieren. Der erste Docker-Build benötigt Netzwerkzugriff für Pakete, Images und Sprachmodelle.

## Einzelne Prüfungen gegen eine laufende Installation

Verwende für Web-App und Gateway denselben lokalen Hostnamen. Das Skript übernimmt die Anmeldung in jedem neuen Browserkontext. Die eingebaute Policy-Liste, Presidio für Deutsch und Englisch und die lokale Guardrail-Heuristik müssen verfügbar sein. Als Kennwort dienen `SITE_PASSWORD` aus der Umgebung oder der lokalen `.env`. Mit `SMOKE_URL` legst du bei Bedarf die Basisadresse der Web-App fest.

| Befehl in `apps/web` | Prüfumfang |
|---|---|
| `npm run test:browser` | Alle nachfolgenden Browserprüfungen nacheinander |
| `npm run test:smoke` | Anmeldung, Policy-Vergleich mit Ergebnisfiltern, Vorlagenimport, PII, Register, Tastaturbedienung, BPMN-Layout, Speichern beim Ansichtswechsel und Zurücknavigieren nach der Abmeldung |
| `npm run test:session` | Text bei verzögertem Sprachwechsel markieren und ersetzen, Sitzung im isolierten Browserkontext löschen, genau eine abgelehnte Prüfung, Anmeldung in einem zweiten Tab, simulierter Dienstausfall mit HTTP 503, Monitoring öffnen, Entwurf erhalten und manuell erneut prüfen, nach erneuter Anmeldung fünf fehlende Kataloge einschließlich einer verspäteten Antwort genau einmal nachladen und den Policy-Entwurf behalten |
| `npm run test:reports` | Dashboard und Dateinamen von Aufgaben, Register und Prozesssicherung über zwei Tageswechsel inklusive Zeitumstellung |
| `npm run test:dashboard` | Einführung, Rundungsgrenzen und Sprung vom Governance Score zur fehlenden Kontrolle bei 201 Aktivitäten, 31 Prozesse und 61 Datenflüsse, Priorität, Seitenwechsel, Rückkehr aus dem Editor, gefilterte Exporte, Verweise ins Register und Seitenstand bei verzögertem oder ausgefallenem Policy-Abruf, Suche nach IDs sowie gleichnamige Einträge |
| `npm run test:guide` | Prozess- und Designer-Tour mit der Tastatur, sichtbare Ziele, Filter und Bearbeitungsverlauf nach Abschluss oder Abbruch |
| `npm run test:selection` | Datenfluss aus der Anleitung bis zum Neuladen verfolgen, Schritte und Verbindungen per Link öffnen, Auswahl schließen, Mehrfachauswahl, neu angefügte Aufgabe bearbeiten, Doppelklick, mehrzeilige Beschriftung, Abbruch und Sicherung bei offener Eingabe |
| `npm run test:fullscreen` | Karte und Designer im Vollbild, kleine Bildschirme, Dialoge, Tastaturfokus, verspätete Freigabe und browserinterne Ansicht bei fehlender Vollbild-API |
| `npm run test:designer` | [BPMN mit Teilansicht](../apps/web/tests/fixtures/approval.bpmn) über den Dateidialog importieren, Speicherfehler und erneuter Abgleich, XML-Zeichen, Datenflüsse, Rückgängig und Wiederholen, widersprüchliche Sicherungen mit beiden Quellen, Suche und Einzelauswahl, geprüfte Kopie und Erhalt fremder Metadaten |
| `npm run test:subprocess` | [Eingebetteter Teilprozess](../apps/web/tests/fixtures/subprocess.bpmn), Ebenenwechsel mit Pfeil und Tastatur, Layout der aktiven Ebene, Zuständigkeit, Datenfluss, Löschen, Rückgängig und Wiederherstellung älterer Sicherungen |
| `npm run test:boundary` | [Anfrage mit Erinnerung](../apps/web/tests/fixtures/reminder.bpmn) ohne Zeichnung, Frist und Zuständigkeit, Randereignis vor und nach dem Aufräumen, Löschen, Rückgängig und Gesamtexport |
| `npm run test:pools` | [Zwei verknüpfte Pools](../apps/web/tests/fixtures/collaboration.bpmn), Schutz vor versehentlicher Löschung, Freigabe, Rückgängig, Aufnahme in die Karte und Wiederherstellung |
| `npm run test:relations` | Ein- und ausgehende Verbindungen in Karte und Liste, Schutz vor Überschreiben, Umbenennen und Abbrechen, Übergaben ohne Datenfluss und mit einem oder mehreren Flüssen, Gegenrichtung und CSV |
| `npm run test:flows` | Zielprozess wechseln, externe Ziele anlegen und bestätigen, offene Punkte direkt bearbeiten und einen gleichnamigen Datensatz aus einer Sicherung übernehmen |
| `npm run test:flow-policies` | Zuordnung und Vergleich im Datenfluss, Ausfall und Nachladen der Kataloge, 1.200 zusätzliche Policies, Reihenfolge beim Aktualisieren, Sperre einer gewählten Policy, Wechsel ohne weitere Abrufe oder Übernahme fremder Eingaben |
| `npm run test:reviews` | Gleiche offene Datenflüsse in Register, Designer und Karte, Position der Bedienelemente bei verzögertem Policy-Abgleich, Ausfall, Feldsprünge, Filter, Tastaturfokus und Lesbarkeit der Hinweise |
| `npm run test:storage` | Sicherung, Wiederherstellung, aktuelle und ältere Originaldaten prüfen, korrigierte Kopie herunterladen, volle Speicherquote und erneutes Speichern |
| `npm run test:tabs` | Lesetab mit aktiver Suche und CSV aktualisieren, veraltete Vergleiche erkennen, getrennte Änderungen zusammenführen, bei Konflikten Fassungen auswählen, Vergleich rasch wieder öffnen, abgewählte BPMN-Entwürfe aus Sicherungen fernhalten |
| `npm run test:monitoring` | Fehlende und widersprüchliche Messungen, Wiederverbindung, Dienstwechsel, gefilterter JSON-Export und 1.509 Modell-IDs mit Suche, Seitenwechsel, Kopieren und fehlerhafter Anbieterzuordnung |
| `npm run test:policies` | Abweisung mehrzeiliger Modell-IDs beim Import, Seitenwechsel und Suche im Policy-Katalog, gleiche Namen, Direktlink aus dem Register mit Rückkehr zur vorherigen Liste, simulierte Neukonfiguration gesperrter Regeln und verlorene Bestätigungen beim Anlegen und Löschen |
| `npm run test:playground` | Simulierte Modellanbieter, Sperre und Modellfehler, unvollständige Maskierung vom Kontext ausschließen, bei einer Sperre frühere Beiträge abwählen und den Entwurf erneut senden, Regelvergleich, Versionskonflikt, Aktualisierungsausfall, 52 Chatbeiträge, Abbruch, Berichte und Modellwahl |
| `npm run test:cases` | Eigene Testfälle anlegen, [Vorlage](../apps/web/app/data/policySuite.json) einlesen, ungültige Dateien abweisen, ungesicherte Änderungen schützen, mit zwei Policies und einem Entwurf prüfen, unterschiedliche Wirkung und unterschiedliche Prüfschritte gezielt auswählen, seitenübergreifend auswählen, nach HTTP 503 fehlende Fälle erneut starten, Berichte auf Fallnummern und ausgelassene Inhalte prüfen |
| `npm run test:assistant` | Simuliertes Mikrofon, lokales Dekodieren der Audiovorschau, verspätete Ereignisse, explizite Übertragung, Eingabegrenzen und Übernahme eines geprüften Entwurfs |
| `npm run test:accessibility` | Anmeldung, Einführung und Anwendungsseiten mit axe, zusätzlich schmale Ansichten und Übergänge zwischen Layouts |
| `npm run test:text` | Lokaler Textimport, eigene Eingaben mit gleichem Inhalt wie das Beispiel, zu lange Eingaben, Unicode-Markierungen, Seitenwechsel, PII-Filter, sichtbare Textstelle beim Ersetzen und Zurücknehmen, Schutz vor versehentlichem Schließen, getrennte Textdatei, Zeilenumbrüche zwischen maskierten Adressen und Export wiederholter Regeltreffer ohne Originalwerte |
| `npm run test:touch` | Menünavigation durch Antippen, erneute Wahl der aktiven Seite, Eingabe im Designer, Drehung ins Querformat und Vollbild |
| `npm run test:navigation` | 56 schnelle Seitenwechsel, Vor und Zurück im Browser, Erhalt der Filter ohne ungewolltes Neuladen |
| `npm run test:performance` | 2.100 Flüsse verteilt auf 420 Prozesse und gebündelt an einem Prozess, Seitenwechsel und Suche bis zum letzten Eintrag, Sprungziele und Bereichswechsel per Tastatur, Pfeilhinweise, Mausklicks auf alle zehn Pfeile und ihre Beschriftungen in der kompakten Demo ab 1.280 Pixeln, Tastaturfokus und manueller Zoom beim Wechsel auf Tablet und Mobilformat, Auswahl und Bearbeitung einzelner Datenflüsse am gemeinsamen Pfeil, ausgeblendete Knoten beim Zoomen, Einpassen eines Prozesses mit 100 Systemkarten, lange Bereichsnamen und zusammengesetzte Emoji, Auswahl bei 420 möglichen Quellen, Aktivitätsfilter, Designer mit bis zu 90 Schritten, Eingabezeiten, XML-Lesevorgänge und Schreibzugriffe |

Die [Browser-Hilfsfunktionen](../apps/web/tests/browser.ts) begrenzen direkte Requests auf lokale Hosts. Die Testskripte ändern die Prozesskarte nur in frischen Browserkontexten und speichern keine serverseitigen Policies. Modell- und Sprachantworten werden simuliert. Ein bereits eingerichtetes Gateway kann unabhängig vom Test für sein Monitoring externe Modellkataloge abfragen. Verwende für einen Durchlauf ohne diese Zugriffe `test:stack`.

Für die Audiovorschau nutzt der Test [300 Millisekunden Stille](../apps/web/tests/fixtures/silence.webm) und dekodiert sie im Browser per `OfflineAudioContext`. Ein Mikrofon und ein Audioausgabegerät sind dafür nicht erforderlich. Mit FFmpeg lässt sich die Testdatei bei Bedarf im Verzeichnis `apps/web` neu erzeugen.

```bash
ffmpeg -f lavfi -i anullsrc=r=48000:cl=mono -t 0.3 -c:a libopus -b:a 16k -map_metadata -1 tests/fixtures/silence.webm
```

Standardmäßig laufen die Prüfungen in Chromium bei 1440 und 375 Pixeln, der Navigationstest bei 1440 Pixeln und die Touch- und Leistungstests bei 390 Pixeln. Der Touch-Test aktiviert die Berührungseingabe in allen drei Browsern. Chromium und WebKit simulieren zusätzlich das mobile Seitenlayout. Die Simulation deckt keine Bildschirmtastatur oder echte Gerätehardware ab. `SMOKE_WIDTHS` überschreibt die Breiten. Beispiele für einen laufenden Stack folgen.

```bash
SMOKE_WIDTHS=1440,375,320 npm run test:smoke
SMOKE_BROWSERS=firefox,webkit SMOKE_WIDTHS=390 npm run test:performance
```

Die Zeitmessungen umfassen das Auslösen des Eingabeereignisses und die anschließende Aktualisierung durch Vue bis zur nächsten JavaScript-Aufgabe. Vergleiche Mediane auf derselben Maschine bei ähnlicher Last. Die automatischen Prüfungen kontrollieren vor allem, dass das Tippen die XML-Datei nicht wiederholt einliest, die Schreibvorgänge gebündelt werden und die letzte Eingabe in beiden Darstellungen erhalten bleibt.

### Sitzungsablauf mit mehreren Tabs prüfen

`npm run test:session` entfernt das Sitzungscookie im Testbrowser gezielt. Um auch die tatsächliche Laufzeit zu prüfen, melde dich in einem frischen Browserprofil an. Verwende nur Beispieldaten.

1. Öffne das Dashboard, die PII-Anonymisierung und das Monitoring in drei Tabs desselben Profils. Gib im PII-Tab einen Text ein und markiere ein Wort. Wähle im Monitoring einen Dienst aus.
2. Lass die Sitzung zwölf Stunden ablaufen. Prüfe danach in jedem Tab die Meldung **Sitzung abgelaufen**. Ein ausgeblendeter Tab kann die Meldung erst beim Wechsel in den Vordergrund anzeigen.
3. Wähle **Erneut anmelden**. Kehre nach der Anmeldung in die bisherigen Tabs zurück. Die Markierung und der Filter müssen erhalten bleiben. Das Monitoring muss wieder aktuelle Werte zeigen. Eine Textprüfung darf erst starten, wenn du sie selbst auslöst.

Die Schaltfläche **Abmelden** beendet die Sitzung für alle Tabs desselben Browserprofils sofort. Im auslösenden Tab erscheint direkt die Anmeldeseite. Dieser Ablauf eignet sich daher nicht zum Messen der Sitzungsdauer.

## Tests ohne laufenden Stack

Die [CI-Befehle](../README.md#tests) prüfen Typen, Produktionsbuilds und die Tests von Web-App, Gateway und Python-Diensten. In `apps/web` erfasst `npm run typecheck` die Anwendung, die Vitest-Tests und die Playwright-Skripte. Node.js führt die Browserprüfungen direkt als TypeScript aus. Verwende dafür Syntax, die sich ohne Codegenerierung entfernen lässt, sowie explizite `.ts`-Endungen bei lokalen Laufzeitimporten.

Die Gateway-Tests gleichen die JSON-Beispiele und Monitoring-Antworten mit den veröffentlichten OpenAPI-Schemata ab. Sie prüfen für die Statusanzeige und das Monitoring auch ungültiges JSON, HTTP 503 sowie Verbindungsabbrüche und Zeitüberschreitungen nach Empfang der HTTP-Header. Die Python-Tests verwenden getrennte virtuelle Umgebungen. Optionale Anbieter werden mit festgelegten Antworten simuliert. Ein installierter Adapter oder ein erfolgreicher Test mit simulierten Antworten belegt noch keine Verbindung zu einem echten Anbieter.

Die [Tests zum Speichern von Policies](../services/orchestrator/tests/test_policy_writes.py) prüfen mit einer temporären SQLite-Datenbank die Wiederholung nach einem Neustart, konkurrierende Anfragen, abweichende Entwürfe und die Bereinigung alter Kennungen. Der [Gateway-Test](../services/gateway/tests/gateway.test.ts) startet einen lokalen HTTP-Dienst auf einem freien Port, prüft den Verbindungsfehler nach dem Herunterfahren und anschließend eine fachliche Antwort auf demselben Port.

Die [Tests für die lokale Textanalyse](../services/pii-service/tests/test_local_nlp.py) vergleichen die Tokenvektoren an den Fenstergrenzen und die Wortpositionen bei langen Symbolblöcken direkt neben Adressen. Die [Speichertests](../services/pii-service/tests/test_analysis_memory.py) prüfen das Vokabular nach erfolgreichen, abgebrochenen und parallelen Anfragen. Die [Tests für Erkennungsmuster](../services/pii-service/tests/test_local_patterns.py) vergleichen die Domainendungen mit dem installierten Presidio und simulieren einen Abbruch nach dem ersten Treffer. Die [Policy-Vorschau](../services/orchestrator/tests/test_preview.py) prüft mit unvollständigen Antworten bei HTTP 200 beide Einstellungen von `fail_closed`.

Die [Tests der Ergebnisprüfung im Browser](../apps/web/tests/pipeline.test.ts) vergleichen das Protokoll mit den aktivierten Regeln, den versendeten Texten und den erwarteten Platzhaltern. Sie decken unter anderem fehlende Schritte, abweichende Sperrgründe, überlappende Fundstellen und Nachrichten mit Emojis ab.

Der [BPMN-Test](../apps/web/tests/bpmnRoundtrip.test.ts) erzeugt standardmäßig zwölf Karten. Er prüft Fachtexte, Sonderzeichen, gleichnamige IDs in mehreren Pools, Bahnen, bis zu drei verschachtelte Teilprozesse, Randereignisse mit Timern, Kanten und Rücksprünge nach Export, erneutem Import und Wiederherstellung. Eine größere Reihe oder eine einzelne auffällige Karte lässt sich in `apps/web` reproduzieren.

```bash
BPMN_ROUNDS=500 BPMN_SEED=1 npm test -- bpmnRoundtrip
BPMN_ROUNDS=1 BPMN_SEED=42 npm test -- bpmnRoundtrip
```

Die zusätzlichen Camunda-Prüfungen in [bpmnImport.test.ts](../apps/web/tests/bpmnImport.test.ts) laufen nur mit der dafür vorgesehenen Referenzdatei über `BPMN_FIXTURE`. Alle generierten Testfälle funktionieren ohne externe Datei.

## Wenn etwas fehlschlägt

- **Anmeldung schlägt fehl.** Prüfe, ob `SITE_PASSWORD` zum laufenden Stack gehört. Verwende für Web-App und Gateway einheitlich `localhost` oder `127.0.0.1`.
- **Port belegt.** Wähle einen freien Bereich über `TEST_PORT_BASE`. Andere Container können weiterlaufen.
- **Direkter externer Aufruf gemeldet.** Prüfe die lokal konfigurierte API-Basis und den betroffenen Test. Deaktiviere die Netzwerksperre nicht für echte Anbieter.
- **Browser fehlt.** Installiere nach einem Playwright-Update die ausgewählten Browser erneut im Verzeichnis `apps/web`.
- **Darstellungsfehler.** Wiederhole die betroffene Prüfung mit der gemeldeten Breite. Ergänze die automatischen Prüfungen bei Bedarf durch Tastatur-, Zoom- und Screenreader-Tests. Der axe-Lauf deckt einen Teil der Barrierefreiheit ab.
