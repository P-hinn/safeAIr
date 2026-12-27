# safAIr – Architektur

## Anfrageweg

```text
Browser ──► Web-App (Nuxt, Login, Session-Cookie)
   │
   └──────► Gateway (Fastify)
              ├─ Session prüfen
              ├─ /api/<service>/*  ──► jeweiliger Fachdienst
              ├─ /health           ──► aggregierter Status der Dienste
              ├─ /api/monitoring   ──► Messwerte und Konfiguration
              └─ /docs/, /openapi.json
```

Die Web-App und das Gateway verwenden dieselben Variablen `SITE_PASSWORD` und `SESSION_SECRET`. Die Web-App sendet ohne gültige Sitzung bei HTML-Anfragen eine Weiterleitung zur Anmeldung und erhält dabei lokale Zielpfade inklusive Query-Parametern. Das Gateway meldet `401` bei fehlender oder abgelaufener Sitzung und `503` bei unvollständiger Konfiguration. Die Container prüfen ihre Startbereitschaft über `/__health` und `/ready`.

Der Browser verwendet `NUXT_PUBLIC_API_BASE` für Gateway-Anfragen. Bei getrennten Ports muss die Web-Origin in `CORS_ORIGINS` stehen. Der Hostname muss zum Cookie passen. Der Proxy entfernt Cookie und Authorization-Header vor der Weiterleitung. Die fünf Python-Dienste haben keine eigene Anmeldung. In Compose sind ihre Debug-Ports an `127.0.0.1` gebunden.

## Web-App und Prozessdaten

Nuxt 4 und Vue 3 stellen die Arbeitsoberfläche bereit. Die Schriften werden mit der App ausgeliefert. Die grafische Prozesslandschaft verwendet `@xyflow/vue`. Der Workflow-Designer bearbeitet BPMN 2.0 mit `bpmn-js`, ergänzt Governance-Attribute über das eigene Moddle-Schema und lädt ELK beim Aufräumen eines Diagramms. Ein lokaler Web Worker berechnet das Layout des ausgewählten Prozesses aus IDs, Maßen und Verbindungen. Parallele Schritte erhalten Platz in ihrer Bahn. Bei einem Konflikt mit einem anderen Pool bleibt das Diagramm unverändert. Senkrechte und verschachtelte Bahnen ordnest du direkt im Designer an. Das automatische Layout lässt sich bis zur nächsten Änderung rückgängig machen.

| Daten | Ablage und Lebensdauer |
|---|---|
| Prozesse, Schritte, Verbindungen, Datenflüsse, BPMN-XML | Browserprofil und Origin in `safair-process-map-v5`. Die Abmeldung löscht diese Daten nicht. |
| Policy-Definitionen | SQLite in `DATA_DIR/safair.db`. In Compose liegt die Datei im Volume `safair-data`. |
| Testeingaben und Chat | Arbeitsspeicher der Seite. Das Absenden übermittelt Inhalte an die gewählten Dienste. |
| Monitoring-Messwerte | Laufzeit des Gateway-Prozesses, maximal 60 Messungen je Endpunkt |
| Prüfläufe | Jobliste im Speicher des Red-Teaming-Dienstes, begrenzte Logauszüge |

Ein zentraler Watcher lädt die Karte vor dem ersten Speichern. Bei fehlerhaften Daten bleiben die Originaldaten erhalten und können zur Reparatur heruntergeladen werden. Wenn ein anderer Tab die Karte ändert, pausiert die automatische Speicherung. Dann die Arbeit im aktuellen Tab sichern, die Seite neu laden und die Stände prüfen. Es gibt keine automatische Zusammenführung. Bei erschöpftem Speicher bleiben Änderungen bis zum Verlassen der Seite im Arbeitsspeicher.

### Import und Export

- **JSON-Sicherung** enthält alle lokalen Prozesse, Referenzen, Datenflüsse und BPMN-Dokumente. Vor dem Ersetzen prüft die Web-App Formatversion, Pflichtfelder, eindeutige IDs, Verweise und die enthaltenen XML-Dokumente. Die Wiederherstellung ersetzt nach Bestätigung die gesamte aktuelle Karte.
- **BPMN-Export** dient dem Modellaustausch. In der Prozesslandschaft erzeugt safAIr ein Gesamtdiagramm aus den erfassten Prozessen. Im Designer exportiert es das zugehörige Dokument einschließlich weiterer Pools im selben Dokument. Die JSON-Sicherung erhält zusätzlich das vollständige Datenflussregister.
- **Zuordnungen** verweisen per ID auf Policies und Prüfdienste. Sie dokumentieren geplante Kontrollen. Ob die Dienste tatsächlich aktiv sind, zeigt der Katalog. Beim Umzug in eine andere Installation müssen die Policy-IDs dort verfügbar sein.
- **Policy-Vorlagen** enthalten Name und Konfiguration einschließlich Anbieter und Modell. Die Oberfläche akzeptiert Dateien im Format `safair-policy`, Version 1, bis 64 KB. Dateien enthalten keine serverseitige Policy-ID oder Versionsnummer. Ein Import legt erst beim Speichern eine neue Policy an.

### Kennzahlen und Aufgaben

Die Berechnung verwendet BPMN-Aktivitäten. Start- und Endereignisse und Gateways zählen nicht als Aktivitäten. Der Automatisierungsgrad umfasst regelbasierte und KI-gestützte Aktivitäten. Der KI-Anteil zählt assistierte und autonome KI. Beide beziehen sich auf alle Aktivitäten. Das Automatisierungspotenzial bezieht sich auf manuelle Aktivitäten.

Der Governance Score misst den Anteil der Aktivitäten mit Verantwortung und Kontrollmaßnahme. Bei hohem Risiko ist zusätzlich eine manuelle Freigabe erforderlich. Offene Punkte berücksichtigen darüber hinaus Datenflüsse, unklassifizierte Übergaben und Pilotwerkzeuge in risikoreichen Schritten. Mehrere Gründe für einen Datenfluss erscheinen in einem Eintrag. Der CSV-Export enthält alle aktuell gefilterten Aufgaben mit den zugehörigen IDs, auch bei eingeklappter Liste.

## Gateway und Monitoring

Die [Dienstkonfiguration](../services/gateway/src/config.ts) ordnet die API-Präfixe den internen Diensten zu. Die [OpenAPI-Spezifikation](../services/gateway/src/openapi.ts) beschreibt die öffentlichen Routen. Neue Dienste benötigen außerdem Einträge in Compose, dem Deployment und den Monitoring-Prüfungen.

- `GET /health` fragt die Health-Endpunkte parallel ab und prüft das Statusfeld.
- `GET /api/monitoring` liefert Messwerte, Antwortzeiten und den Status von Prüfdiensten, Tools und Modellen. `POST /api/monitoring/refresh` fordert eine neue Messung an. Gleichzeitige Aufrufe teilen sich die laufende Messung.
- Das Gateway misst alle 30 Sekunden. Während der Browser-Tab sichtbar ist, aktualisiert sich die Ansicht ebenfalls alle 30 Sekunden. Bei Fehlern bleibt der letzte erfolgreiche Stand mit Warnung sichtbar.
- Die Zeitleiste fasst die letzten 30 Health-Messungen zusammen. Optionale, nicht installierte oder nicht konfigurierte Komponenten werden separat ausgewiesen. Die manuell gepflegten Datenflüsse stammen aus der lokalen Prozesskarte und gehen nicht in die gemessene Verfügbarkeit ein.
- Unter `/monitoring` liegt die Nuxt-Seite. Wenn das Gateway direkt aufgerufen wird, bleiben seine älteren Pfade `/monitoring` und `/monitoring/refresh` als Aliase verfügbar.

## Orchestrator und Policies

Die eingebauten Policies sind schreibgeschützt. Benutzer können sie kopieren oder eigene Policies anlegen. Der Orchestrator validiert die Konfiguration beim Speichern und vor der Ausführung. Änderungen und Löschungen betreffen alle Benutzer derselben Installation.

Beim Start ergänzt der Orchestrator in bestehenden SQLite-Datenbanken einmalig die Spalte `revision`. Bestehende Einträge beginnen bei Version 1. Die Web-App sendet die gelesene Version beim Ändern und Löschen mit. SQLite prüft sie als Teil des Schreibvorgangs. Die Versionsprüfung ist für bestehende API-Clients optional. Bei abweichenden Versionen antwortet die API mit HTTP 409 und `policy_conflict`. Bei Chat und Vorschau prüft der Orchestrator die Version vor dem ersten Prüfdienstaufruf.

```text
Verlauf prüfen → PII → Guardrails → Moderation
               → Chatmodell oder Beispielantwort
               → Guardrails → Moderation → PII
```

`POST /v1/policies/preview` nutzt dieselben Prüfschritte wie `POST /v1/chat`. Die Vorschau überspringt das Chatmodell. Sie übernimmt entweder eine gespeicherte Policy oder einen validierten Entwurf in `config`. Der Entwurf wird nicht in die gemeinsame Datenbank geschrieben. Ohne `sample_reply` entfallen die Ausgabeprüfungen. Auch bei einer Vorschau können konfigurierte Prüfdienste Netzwerkanfragen auslösen.

| Eingebaute Policy | Eingabe | Antwort | Ausfall eines Prüfdienstes |
|---|---|---|---|
| `standard` | PII maskieren, bei Guardrail- oder Moderationsverstoß blockieren | Bei Guardrail-Verstoß warnen | Fortsetzen mit Fehlerhinweis |
| `strikt` | Wie Standard | Guardrails und Moderation blockieren, PII maskieren | Blockieren |
| `nur-pii` | PII maskieren | Keine Prüfung | Fortsetzen mit Fehlerhinweis |
| `passthrough` | Keine Prüfung | Keine Prüfung | Keine Prüfdienste aktiv |

Bei `fail_closed=false` kann eine Nachricht nach einem Prüffehler unverändert weitergegeben werden. Nur ein erfolgreicher Prüfschritt zählt als bestanden. Die Oberfläche unterscheidet Fehler, Warnungen, übersprungene Schritte und Blockierungen. Der Prüfverlauf enthält ausgewählte Metadaten. Die API-Ergebnisfelder `processed_prompt` und `reply` können weiterhin Nutzinhalte enthalten.

Der Chat übernimmt die letzten vollständigen, freigegebenen Paare aus bearbeiteter Eingabe und Antwort, höchstens 50 Nachrichten mit zusammen 100.000 Zeichen einschließlich Trennzeichen. Der Orchestrator prüft die übermittelten Nachrichten beider Rollen gemäß den Eingaberegeln. Bei einem Wechsel von Policy, Anbieter oder Modell beginnt ein neuer Verlauf.

Für OpenAI-Chat und Prozessentwürfe setzt der Adapter `store: false`. Die [Aufbewahrungsregeln des Anbieters](https://developers.openai.com/api/docs/guides/your-data/) sind zusätzlich zu beachten. Der Prozessentwurf nutzt das konfigurierbare `OPENAI_PROCESS_MODEL` mit [strukturierter Ausgabe](https://developers.openai.com/api/docs/guides/structured-outputs). Der Orchestrator prüft Referenzen, Eindeutigkeit und Erreichbarkeit des Prozessgraphen. Bei einem ungültigen Graphen gibt es einen Korrekturversuch. Sprachnotizen werden separat über `POST /v1/audio/transcriptions` verarbeitet. Beide Funktionen übertragen Inhalte direkt an den Anbieter und laufen außerhalb der Chat-Policy.

## Fachdienste

| Dienst | Aufgabe |
|---|---|
| `pii-service` | Erkennt und maskiert personenbezogene Daten mit Presidio, Scrubadub oder einem aktivierten Cloud-Adapter. Beide direkten PII-Endpunkte liefern auch die Originalfundstellen. |
| `guardrails-service` | Prüft Eingaben und Modellantworten. Die lokale Heuristik gibt Regeln und Positionen erkannter Geheimnisse aus. |
| `moderation-service` | Klassifiziert Inhalte über Llama Guard in Ollama. Ohne `OLLAMA_URL` meldet der Dienst die fehlende Konfiguration. |
| `redteam-service` | Verwaltet Prüfläufe aus festen Vorlagen mit höchstens zwei gleichzeitigen Jobs und begrenztem Logauszug. |

Die [Tool-Matrix](tools.md) beschreibt verfügbare und optionale Adapter. Die Fachdienste melden ihre Erreichbarkeit über `GET /health`. Der jeweilige Katalog liefert den Konfigurationsstatus der einzelnen Engines.

## Bekannte Grenzen

- Das Passwort ist für alle Nutzer gleich. Es gibt keine getrennten Rollen. Sitzungen laufen nach zwölf Stunden ab. Die Abmeldung löscht das lokale Cookie.
- Der lokale Kartenspeicher ermöglicht keine gleichzeitige Bearbeitung durch ein Team. Vor einem Browserwechsel oder dem Löschen von Website-Daten eine JSON-Sicherung anlegen.
- Bei einem Neustart gehen die Jobliste und der Monitoring-Verlauf verloren. Für dauerhafte Policies benötigt SQLite ein persistentes Dateisystem. Auf flüchtigen Deployment-Dateisystemen muss die Datenhaltung separat gelöst werden.
- Ein erreichbarer Dienst oder ein konfigurierter Schlüssel garantiert keine erfolgreiche Modellantwort. Bei externen Engines gelten zusätzlich deren Eingabegrenzen und Datenschutzbedingungen.
