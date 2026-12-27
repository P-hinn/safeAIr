<div align="center">

# safAIr

**Plattform für sichere, nachvollziehbare und datenschutzfreundliche AI-Workflows in Unternehmen.**

[![CI](https://github.com/P-hinn/safeAIr/actions/workflows/ci.yml/badge.svg)](https://github.com/P-hinn/safeAIr/actions/workflows/ci.yml)
![Nuxt 4](https://img.shields.io/badge/Nuxt-4-00DC82?style=flat-square&logo=nuxt&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?style=flat-square&logo=fastify&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Python%203.12-009688?style=flat-square&logo=fastapi&logoColor=white)
[![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)](#lokal-starten)

[Architektur](docs/architecture.md) · [Tool-Matrix](docs/tools.md) · [Lokal starten](#lokal-starten) · [API](#api)

</div>

Mit safAIr dokumentierst du, in welchen Geschäftsprozessen KI zum Einsatz kommt, welche Daten weitergegeben werden und wer die Kontrollen verantwortet. Im Playground kannst du dieselbe Nachricht mit zwei Policies prüfen, bevor du ein Chatmodell verwendest.

![Management-Dashboard](docs/screenshots/dashboard.png)

## Funktionsumfang

| Bereich | Was du tun kannst |
|---|---|
| **Dashboard** | KI-Anteil und Automatisierung getrennt auswerten, offene Punkte nach Priorität und Zuständigkeit filtern, direkt bearbeiten und als CSV exportieren |
| **Prozesslandkarte** | Prozesse auf der Karte oder in der Liste finden, BPMN bearbeiten, Verantwortungen und Datenflüsse pflegen und die gesamte Karte sichern |
| **KI-Entwürfe** | Eine Beschreibung oder Sprachnotiz in einen prüfbaren Prozessentwurf überführen und bei Bedarf übernehmen |
| **PII & Datenschutz** | Fundstellen prüfen, Originalwerte gezielt einblenden und maskierten Text kopieren oder speichern |
| **Guardrails und Moderation** | Eingaben und Antworten auf Regelverstöße prüfen, bei eingerichtetem Ollama zusätzlich mit Llama Guard klassifizieren |
| **Policies und Playground** | Regeln vor dem Speichern testen, mit einer anderen Policy vergleichen, Vorlagen und Prüfberichte herunterladen oder mit Ollama, OpenAI und Anthropic chatten |
| **Monitoring und Katalog** | Erreichbarkeit, Antwortzeiten und eingerichtete Prüfdienste einsehen, manuell erfasste Abweichungen bis zum Datenfluss verfolgen |
| **Red Teaming** | Status und Protokollauszüge bestehender Prüfläufe ansehen |

## Erste Schritte

1. [Starte die Plattform lokal](#lokal-starten) und öffne den **Playground**. Wähle **Nur PII-Anonymisierung** und als Vergleich **Passthrough**. Das Beispiel mit der fiktiven E-Mail-Adresse funktioniert ohne Modellschlüssel.
2. Klicke **Policies vergleichen**. Der Prüfverlauf zeigt, welche Schritte liefen und wo die Nachricht maskiert wurde. Für Ausgaberegeln kannst du eine Beispielantwort ergänzen. Der JSON-Bericht enthält Zeitpunkt, Policy-Namen, IDs, Versionen, Ergebnisse, Prüfschritte und Laufzeiten. Eingaben, Antworten und Fehlertexte lässt er aus.
3. Öffne **Policies → Nur PII-Anonymisierung → Als Kopie bearbeiten** und stelle **Bei Treffer** auf **Blockieren**. Wähle **Entwurf vor dem Speichern testen** und aktiviere den Vergleich mit der Vorlage. Die Testadresse wird beim Entwurf blockiert und bei der Vorlage maskiert. Erst **Speichern** oder **Speichern und testen** ändert die gemeinsame Policy-Liste.
4. Öffne im **Dashboard** einen offenen Punkt. Bei einer Übergabe ohne Datenfluss sind Quelle und Ziel bereits ausgewählt. Fehlende Policy-Verknüpfungen führen direkt zum betroffenen Datenfluss. Über **CSV** kannst du die gefilterte Aufgabenliste weitergeben. Die Datei enthält auch Angaben zu Verantwortlichen und Prozessen.
5. Ergänze im **Workflow-Designer** die Zuständigkeit einer Aktivität und ordne einem Datenfluss eine Policy zu. Die Zuordnung dokumentiert die vorgesehene Kontrolle. Sie startet keine automatische Prüfung des Geschäftsprozesses. **Testen** öffnet die Policy im Playground.
6. Über **Prozesslandkarte → Sicherung herunterladen** exportierst du Prozesse, Datenflüsse, Verknüpfungen und BPMN-Dokumente als JSON. **Leere Karte** legt nach Bestätigung einen eigenen Arbeitsbereich an. Auf kleinen Bildschirmen öffnet sich die Liste. Über **Karte** gelangst du zur grafischen Ansicht.

> [!IMPORTANT]
> Die Prozesskarte liegt im lokalen Speicher des aktuellen Browsers. Eine JSON-Sicherung enthält auch vertrauliche Beschreibungen und Notizen. Bewahre sie geschützt auf. Der BPMN-Export dient dem Austausch mit Modellierungswerkzeugen. Für eine vollständige Wiederherstellung verwende die JSON-Sicherung. Die serverseitigen Policy-Definitionen sind separat in SQLite gespeichert. Eine Sicherung der Karte enthält nur ihre IDs.

Über **Policies → JSON exportieren** kannst du einzelne Regeln als Vorlage mitnehmen. **JSON importieren** öffnet die Datei als neuen Entwurf. Sie enthält Name, Regeln, Modell und Anbieter. Beim Speichern entsteht eine neue ID. Ordne die neue Policy den gewünschten Datenflüssen zu. Falls jemand die Original-Policy zwischenzeitlich geändert hat, kannst du deinen Stand als Kopie weiterbearbeiten.

### Screenshots

| Prozesslandkarte – AI Data Flow Map | Workflow-Designer (BPMN) |
|---|---|
| ![Prozesslandkarte mit Datenflüssen zu externen LLM-Anbietern](docs/screenshots/process-map.png) | ![BPMN-Workflow-Designer mit KI-Kennzeichnung pro Aktivität](docs/screenshots/designer.png) |

| Policy-Vergleich | Plattform-Monitoring |
|---|---|
| ![Dieselbe Eingabe mit und ohne E-Mail-Maskierung](docs/screenshots/playground.png) | ![Monitoring aller Dienste, Endpunkte und KI-Komponenten](docs/screenshots/monitoring.png) |

## Architektur

```text
                ┌──────────────────────────────┐
                │ Web-App                      │
                │ Nuxt 4 · Vue 3 · TypeScript  │
                └──────────────┬───────────────┘
                               ▼
                ┌──────────────────────────────┐
                │ API-Gateway                  │
                │ Fastify · Auth · OpenAPI     │
                └──────────────┬───────────────┘
      ┌──────────────┬─────────┼──────────┬──────────────┐
      ▼              ▼         ▼          ▼              ▼
┌───────────┐ ┌───────────┐ ┌──────────┐ ┌──────────┐ ┌──────────────┐
│ PII       │ │ Guardrails│ │Moderation│ │ Red Team │ │ Orchestrator │
│ Presidio  │ │ Heuristik │ │Llama     │ │ Promptfoo│ │ Policies ·   │
│ Scrubadub │ │ + Adapter │ │Guard     │ │ Garak    │ │ LLM-Pipeline │
└───────────┘ └───────────┘ └──────────┘ └──────────┘ └──────────────┘
```

| Komponente | Stack | Port | Aufgabe |
|---|---|---:|---|
| [`apps/web`](apps/web) | Nuxt 4, Vue 3, TypeScript, @xyflow/vue, bpmn-js | 3000 | Weboberfläche, Login, Prozesslandkarte |
| [`services/gateway`](services/gateway) | Node.js 26, Fastify 5 | 8080 | Einziger Einstiegspunkt: Auth, Routing, OpenAPI/Swagger, Monitoring |
| [`services/pii-service`](services/pii-service) | Python, FastAPI, Presidio, spaCy | 8001 | PII-Erkennung und Anonymisierung |
| [`services/guardrails-service`](services/guardrails-service) | Python, FastAPI | 8002 | Prüfung von Prompts und Modellantworten |
| [`services/moderation-service`](services/moderation-service) | Python, FastAPI | 8003 | Content-Moderation über Llama Guard |
| [`services/redteam-service`](services/redteam-service) | Python, FastAPI, Node.js | 8004 | Red-Teaming-Jobs mit Promptfoo oder Garak |
| [`services/orchestrator`](services/orchestrator) | Python, FastAPI, SQLite | 8005 | Provider, Policies, sichere LLM-Pipeline, Prozessgenerierung |

Web-App und Gateway teilen sich das Anmelde-Cookie. Das Gateway leitet API-Anfragen an die fünf Fachdienste weiter. Die [Architektur](docs/architecture.md) beschreibt die Prüfungen und die Grenzen der Speicherung. Die [Tool-Matrix](docs/tools.md) erklärt, wie optionale Dienste eingerichtet werden.

## Lokal starten

Docker mit Compose genügt. Erstelle beim ersten Start im Projektverzeichnis eine lokale Konfiguration.

```bash
cp -n .env.example .env
openssl rand -base64 48
```

Trage ein eigenes `SITE_PASSWORD` mit mindestens 12 Zeichen und den erzeugten unabhängigen Schlüssel als `SESSION_SECRET` mit mindestens 32 Zeichen in `.env` ein. Verwende für Web-App und Gateway dieselben Werte. Beide Variablen sind für die Container erforderlich.

```bash
docker compose up --build -d --wait
docker compose ps
```

| Dienst | URL |
|---|---|
| Weboberfläche und Anmeldung | <http://localhost:3000> |
| Monitoring | <http://localhost:3000/monitoring> |
| Swagger UI | <http://localhost:8080/docs/> |
| OpenAPI JSON | <http://localhost:8080/openapi.json> |
| Gateway Health | <http://localhost:8080/health> |

Verwende für Web-App und Gateway denselben Hostnamen. Melde dich zuerst in der Web-App an. Beim Zugriff über andere URLs müssen `NUXT_PUBLIC_API_BASE` und `CORS_ORIGINS` zum tatsächlichen Browserzugriff passen. `docker compose down` stoppt die Container. Das benannte Volume `safair-data` bleibt dabei erhalten.

**Ohne externe Modellzugänge** funktionieren unter anderem die Prozesskarte, lokale PII-Erkennung, Heuristik und der Policy-Vergleich. Die Policy **Standard** setzt bei einem ausgefallenen Prüfschritt mit Fehlerhinweis fort. **Strikt** blockiert in diesem Fall. Beide aktivieren die Eingabemoderation, die `OLLAMA_URL` und das konfigurierte Moderationsmodell benötigt.

### Entwicklung ohne Docker

Nutze Node.js 26 mit npm und Python 3.12. Exportiere die Variablen aus deiner lokalen `.env` in den jeweiligen Terminals und ersetze die Compose-Hostnamen der Fachdienste durch `localhost`. Setze `DATA_DIR` auf ein beschreibbares lokales Verzeichnis außerhalb des Repositories. Starte die Komponenten in getrennten Terminals vom Projektverzeichnis aus.

Das Gateway verwendet TypeScript 7. Die Web-App bleibt auf TypeScript 6, bis der Versionswechsel mit `vue-tsc` und `nuxt typecheck` funktioniert. Prüfe bei einem Update die Typen und den Produktionsbuild in beiden Projekten.

```bash
(cd apps/web && npm ci && npm run dev)
(cd services/gateway && npm ci && npm run dev)
```

Für jeden Python-Dienst legst du eine eigene virtuelle Umgebung an. Der PII-Dienst benötigt zusätzlich die spaCy-Modelle. Die konkreten Modellversionen stehen im [Dockerfile](services/pii-service/Dockerfile).

```bash
cd services/pii-service
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m spacy download en_core_web_sm
python -m spacy download de_core_news_sm
python -m uvicorn app.main:app --reload --port 8001
```

### Tests

Die [CI](.github/workflows/ci.yml) prüft Frontend, Gateway und alle fünf Python-Dienste. Die Befehle beginnen im Projektverzeichnis.

```bash
(cd apps/web && npm ci && npm run typecheck && npm test && npm run build)
(cd services/gateway && npm ci && npm run build && npm test)

for service in orchestrator pii-service guardrails-service moderation-service redteam-service
do
  (
    cd "services/$service" &&
    python3.12 -m venv .venv &&
    .venv/bin/python -m pip install -r requirements.txt -r ../requirements-test.txt &&
    .venv/bin/python -m pip check &&
    .venv/bin/python -m pytest -q
  ) || break
done
```

Der zusätzliche Browsertest setzt einen laufenden lokalen Stack mit den eingebauten Policies und Presidio voraus. Er nutzt `SITE_PASSWORD` aus der Umgebung oder der lokalen `.env`. Bei einem abweichenden lokalen Web-Port setze `SMOKE_URL`. Der Test prüft Anmeldung, Policy-Vergleich, Vorlagenimport, Entwurfsvorschau, PII-Ergebnis, Tastaturnavigation, BPMN-Zoom, Layout mit Rückgängig-Funktion, Bearbeitung, Sicherung und Abmeldung bei 1440 und 375 Pixeln. Er verändert keine serverseitigen Policies.

```bash
cd apps/web
npx playwright install chromium
npm run test:smoke
```

## API

Alle Endpunkte laufen über das Gateway. Die vollständige OpenAPI-3-Spezifikation mit Schemas, Beispielen und Fehlercodes liefert die Swagger UI unter `/docs`. Web-App und API teilen sich dieselbe signierte Session.

| Methode | Pfad | Beschreibung |
|---|---|---|
| `GET` | `/health` | Aggregierter Status aller Services |
| `GET` | `/api/monitoring` | Verfügbarkeit, Latenzen und KI-Inventar |
| `POST` | `/api/monitoring/refresh` | Aktuelle Messung anfordern |
| `GET` | `/api/pii/v1/engines` | Verfügbare PII-Engines und Status |
| `POST` | `/api/pii/v1/analyze` | Personenbezogene Daten erkennen |
| `POST` | `/api/pii/v1/anonymize` | Personenbezogene Daten anonymisieren |
| `GET` | `/api/guardrails/v1/engines` | Verfügbare Guardrail-Engines und Status |
| `POST` | `/api/guardrails/v1/scan/prompt` | Eingabe-Prompt prüfen |
| `POST` | `/api/guardrails/v1/scan/output` | Modellantwort prüfen |
| `POST` | `/api/moderation/v1/moderate` | Inhalt moderieren |
| `GET` | `/api/redteam/v1/tools` | Red-Teaming-Tools und Status |
| `GET` | `/api/redteam/v1/presets` | Erlaubte Scan-Presets |
| `POST` | `/api/redteam/v1/scans` | Prüflauf aus einer vorhandenen Vorlage |
| `GET` | `/api/redteam/v1/scans` | Bestehende Prüfläufe auflisten |
| `GET` | `/api/redteam/v1/scans/{id}` | Status und Ergebnis eines Scans |
| `GET` | `/api/orchestrator/v1/providers` | Provider und Modelle auflisten |
| `GET` · `POST` | `/api/orchestrator/v1/policies` | Policies auflisten oder anlegen |
| `PUT` · `DELETE` | `/api/orchestrator/v1/policies/{id}` | Eigene Policy ändern oder löschen |
| `POST` | `/api/orchestrator/v1/policies/preview` | Eingabe und optionale Beispielantwort ohne Chatmodell prüfen |
| `POST` | `/api/orchestrator/v1/chat` | Anfrage durch die Safety-Pipeline schicken |
| `POST` | `/api/orchestrator/v1/processes/generate` | BPMN-Prozessentwurf per LLM erzeugen |
| `POST` | `/api/orchestrator/v1/audio/transcriptions` | Spracheingabe transkribieren |

### Policy-Vorschau

Mit einer bestehenden, vertraulich behandelten Sitzung in `SAFAIR_SESSION` kannst du das Beispiel lokal aufrufen. Für den direkten Test im Browser steht nach der Anmeldung auch die Swagger UI bereit.

```bash
curl --fail-with-body http://localhost:8080/api/orchestrator/v1/policies/preview \
  -H 'Content-Type: application/json' \
  --cookie "safair_session=$SAFAIR_SESSION" \
  -d '{"message":"Bitte an lena@example.org senden.","policy_id":"nur-pii"}'
```

`processed_prompt` enthält die bearbeitete Eingabe. `trace` dokumentiert das Ergebnis pro Schritt. `blocked` und `blocked_step` zeigen an, ob und wo die Policy blockiert hat. Ohne `sample_reply` werden die Ausgaberegeln übersprungen.

Für eine Vorschau ohne Speicherung kannst du `config` anstelle von `policy_id` senden. Zum Beispiel blockiert diese Regel Eingaben mit erkannten personenbezogenen Daten.

```json
{
  "message": "Bitte an lena@example.org senden.",
  "config": {
    "fail_closed": true,
    "pii_prompt": { "enabled": true, "engine": "presidio", "mode": "block" }
  }
}
```

`GET /api/orchestrator/v1/policies` liefert pro Policy eine `revision`. Für Änderungen und Löschungen kannst du diese als Query-Parameter `?revision=1` mitschicken. Bei Chat und Vorschau einer gespeicherten Policy heißt das optionale JSON-Feld `policy_revision`. Stimmt die Version nicht mehr, stoppt der Orchestrator mit HTTP 409. Lade die aktuelle Liste und prüfe die Änderungen vor einem erneuten Versuch.

## Sicherheit

- Melde dich mit dem gemeinsamen Passwort nur auf vertrauenswürdigen Geräten an. Die Sitzung läuft nach zwölf Stunden ab. Die Abmeldung löscht das Cookie, die lokale Prozesskarte bleibt im Browser.
- Die Dienste hinter dem Gateway haben keine eigene Anmeldung. Compose bindet ihre Debug-Ports an `127.0.0.1`. Schütze Web-App und Gateway bei externem Zugriff mit HTTPS.
- Verwende für Testläufe fiktive Daten. Die Vorschau ruft kein Chatmodell auf. Aktivierte Prüfdienste können Eingaben dennoch an externe Anbieter übermitteln. Die direkte PII-API gibt Originalfundstellen zurück.
- Der Chat sendet bis zu 25 freigegebene Nachrichtenpaare aus dem Verlauf. Die aktivierten Eingaberegeln prüfen auch die Nachrichten beider Rollen im Verlauf. `fail_closed` steuert das Verhalten bei Prüffehlern.
- Bewahre Zugangsdaten außerhalb des Repositories auf. `TRUST_PROXY=true` setzt einen vertrauenswürdigen vorgeschalteten Proxy voraus. `COOKIE_SECURE=true` erzwingt sichere Cookies.

Bekannte Grenzen (gemeinsames Passwort statt Benutzerverwaltung, In-Memory-Jobs, SQLite) sind in der [Architekturdokumentation](docs/architecture.md#bekannte-grenzen) beschrieben.

## Deployment

[`.do/app.yaml`](.do/app.yaml) enthält eine vollständige Spezifikation für die DigitalOcean App Platform: alle sieben Komponenten, pfadbasiertes Ingress auf einer Origin, Health Checks pro Service und Secrets ausschließlich als verschlüsselte Runtime-Variablen.

```bash
doctl apps create --spec .do/app.yaml --upsert
```
