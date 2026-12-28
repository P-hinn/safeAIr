# safAIr – Tool-Matrix

Status-Legende: ✅ integriert & sofort nutzbar · 🔌 Adapter vorhanden, Aktivierung nötig · 🧩 Platzhalter (Engine registriert, Anbindung offen) · ◌ Roadmap · 📚 Doku/Referenz

Im Tool-Katalog findest du die aktuellen Rückmeldungen der Dienste. **Prüfung öffnen** wählt die Engine im passenden Formular aus. **Chat öffnen** übernimmt den Anbieter in den Playground. Unter **Nur einsatzbereite Dienste** werden auch Anbieter mit manueller Modellwahl angezeigt. Eine lokale Zuordnung in der Prozesskarte aktiviert keinen Adapter.

**Verwendung eines Werkzeugs nachsehen.** Öffne im Katalog die zugeordneten Datenflüsse. Die Vorschau zeigt bis zu fünf Verweise. Über **Im Register anzeigen** öffnest du die vollständige Auswahl. Dort kannst du zum Beispiel den Schwerpunkt **Verantwortung fehlt** ergänzen und die Treffer als CSV exportieren. Die Anzeige im Monitoring trennt den dokumentierten Status eines Datenflusses von der aktuellen Erreichbarkeit des Dienstes.

## PII-Erkennung & Anonymisierung (`services/pii-service`, Engine-Parameter `engine`)

| Tool | Engine-Name | Status | Aktivierung |
|---|---|---|---|
| [Microsoft Presidio](https://microsoft.github.io/presidio/) | `presidio` | ✅ Default | – (de/en im Image) |
| [Scrubadub](https://github.com/LeapBeyond/scrubadub) | `scrubadub` | ✅ | – (en) |
| [Google Cloud DLP](https://cloud.google.com/security/products/dlp) | `gcp-dlp` | 🔌 | `google-cloud-dlp` in requirements.txt + `GCP_PROJECT_ID`, `GOOGLE_APPLICATION_CREDENTIALS` |
| [AWS Comprehend PII](https://aws.amazon.com/comprehend/) | `aws-comprehend` | 🔌 | `boto3` in requirements.txt + `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` |
| [pii-anon](https://github.com/subhash-holla/pii-anon) | – | ◌ | Kandidat, evaluieren |
| [Microsoft Purview](https://www.microsoft.com/en-us/security/business/microsoft-purview) | – | ◌ | Enterprise-Governance-Suite, kein Runtime-Tool |
| [John Snow Labs Healthcare NLP](https://www.johnsnowlabs.com/) | – | ◌ | Kommerzielle Lizenz erforderlich |

Der lokale Presidio-Adapter verwendet Deutsch und Englisch, Scrubadub Englisch. Für AWS Comprehend bietet safAIr Englisch und Spanisch an. Bei Google Cloud DLP muss die referenzierte Anmeldedatei im Container lesbar sein. Die Oberfläche blendet die erkannten Originalwerte aus, bis du sie ausdrücklich anzeigst. Die direkte API liefert sie in `findings[].text` zurück.

Das PII-Image enthält beide spaCy-Modelle und die Liste der Domainendungen für die E-Mail-Erkennung. Damit funktioniert Presidio auch beim ersten Aufruf ohne Internetzugang. Die Domainliste wird mit dem Paket `tldextract` aktualisiert. Gleichzeitig eingereichte lange Presidio-Texte werden pro Worker nacheinander bearbeitet. Du kannst währenddessen weitere kurze Texte prüfen.

### Wie Platzhalter entstehen

Die API gibt in `span_count` die Zahl der betroffenen Textstellen an. Erkennt ein Dienst etwa eine E-Mail-Adresse und darin zusätzlich einen Domainnamen, zählt diese Stelle einmal. Unter `findings` bleiben beide Erkennungen mit ihren jeweiligen Positionen erhalten.

Beim Maskieren erhält jede dieser Textstellen genau einen Platzhalter wie `<EMAIL_ADDRESS>`. Leerzeichen, Tabulatoren und Zeilenumbrüche außerhalb der Fundstellen bleiben erhalten. Melden die Erkenner überlappende Treffer, bestimmt der zuerst beginnende Treffer den Platzhalter. Bei gleichem Anfang zählt zuerst die Länge, dann der Erkennungswert. Den gesamten überlappenden Bereich ersetzt safAIr bis zum letzten betroffenen Zeichen.

**Bestehende Testfälle mit Presidio.** Frühere Versionen konnten getrennte Treffer derselben Art zu einem Platzhalter zusammenziehen. Prüfe bei einer Abweichung im Solltext die angezeigten Positionen, bevor du den neuen Text als Erwartung übernimmst.

### Textdatei und Prüfergebnis

Die Einzelprüfungen für PII, Guardrails und Moderation lesen über **Textdatei öffnen** lokale UTF-8-Dateien (`.txt`, `.md`). Der Browser vereinheitlicht Zeilenumbrüche zu `LF`. Erst ein Klick auf die Prüfaktion oder Strg bzw. ⌘ + Eingabe sendet den Text an den gewählten Dienst. Dateiname und Pfad werden nicht übertragen. Ist die Datei zu groß oder ungültig, bleibt die bisherige Eingabe erhalten. Auch beim Einfügen langer Texte in Einzelprüfung, Playground und Chat gilt die API-Grenze von 100.000 Unicode-Codepunkten pro Nachricht. Zu lange Eingaben bleiben zum Kürzen sichtbar.

Im PII-Ergebnis zeigt die Liste 25 Erkennungen pro Seite. **Werte einblenden** wirkt nur auf die sichtbare Auswahl. Beim Wechsel der Seite oder der Trefferart werden die Werte wieder ausgeblendet. Die anklickbaren Positionen markieren die Textstelle im Eingabefeld. Das funktioniert auch mit mehrteiligen Emojis im Text. Die Oberfläche nummeriert Zeichen ab eins. Die API rechnet ab null, `start` ist einschließlich und `end` ausschließlich.

Mit **[Lokal nachbearbeiten](workflows.md#eine-maskierung-lokal-korrigieren)** kannst du übersehene Angaben in einer Kopie des maskierten Textes entfernen. Die Suche nach gleichen Stellen unterscheidet Groß- und Kleinschreibung. Sie erfasst auch Wortteile. Überschneiden sich Treffer, hat die markierte Stelle Vorrang. Nach einer direkten Texteingabe entfällt die Rücknahme der vorherigen Maskierung. **Fassung herunterladen** speichert die Kopie als `safair-bearbeitet.txt`. **Als Text speichern** im ursprünglichen Ergebnis liefert weiterhin den automatisch maskierten Text.

**Technische Details → JSON speichern** exportiert alle Treffer unabhängig von Filter und Seite. Der PII-Export lässt die Rohwerte und den maskierten Text weg. **Als Text speichern** liefert separat die vollständige maskierte Fassung.

## Guardrails (`services/guardrails-service`, Engine-Parameter `engine`)

| Tool | Engine-Name | Status | Aktivierung |
|---|---|---|---|
| safAIr Heuristik | `heuristic` | ✅ Default | – |
| [LLM Guard](https://github.com/protectai/llm-guard) | `llm-guard` | 🔌 | `llm-guard` in requirements.txt (lädt ML-Modelle) |
| [Guardrails AI](https://github.com/guardrails-ai/guardrails) | `guardrails-ai` | 🧩 | Guard mit Hub-Validatoren noch anzubinden |
| [NeMo Guardrails](https://docs.nvidia.com/nemo/guardrails/) | `nemo-guardrails` | 🔌 | `nemoguardrails` + `NEMO_CONFIG_PATH` (Colang-Config) + LLM-Key |
| [OpenAI Guardrails](https://github.com/openai/openai-guardrails-python) | `openai-guardrails` | 🧩 | Noch anzubinden; braucht Paket + `OPENAI_API_KEY`, ⚠️ Namespace-Konflikt mit guardrails-ai |
| [Lakera Guard](https://www.lakera.ai/) | `lakera` | 🔌 | `LAKERA_GUARD_API_KEY` in .env |

Die lokale Heuristik funktioniert ohne Modellschlüssel. Bei einem Wechsel auf eine Engine ohne Ausgabeprüfung stellt das Formular auf Eingabe um. Der NeMo-Adapter prüft nur Eingaben und wertet die englischen Textfragmente `can't` und `cannot` in der Antwort als Ablehnung. Andere Formulierungen und Sprachen können zu falschen Entscheidungen führen. Prüfe eigene Regeln zuerst mit bekannten erlaubten und abgelehnten Beispielen.

Die Einzelprüfung mit **safAIr Heuristik** zeigt alle von den Regeln erkannten Stellen in Eingaben und Modellantworten, auch bei Wiederholungen. Bei mehreren Regeln kannst du die Liste filtern. Pro Seite erscheinen bis zu 25 Treffer. Über die Zeichenposition springst du zur Stelle im Eingabefeld. **Technische Details → JSON speichern** enthält alle Regeltreffer mit Kategorie und Position, ohne den Eingabetext oder die gefundenen Werte. Wiederholungen derselben Regel erhöhen den Risikowert nicht.

Wer die API direkt nutzt, kann bei `POST /api/guardrails/v1/scan/prompt` und `POST /api/guardrails/v1/scan/output` mit `"engine": "heuristic"` zusätzlich `"all_matches": true` senden. Ohne diese Option liefern die lokale Heuristik und die Prüfungen im Policy-Ablauf weiterhin nur die erste Fundstelle je Regel. Andere Engines unterstützen die Option nicht.

### Optionale Dienste in Docker Compose einrichten

1. Aktiviere das benötigte Paket in der jeweiligen `requirements.txt`. Bei temporären AWS-Zugangsdaten ergänze in der `.env` auch `AWS_SESSION_TOKEN`. Die AWS-Variablen werden nur an den PII-Service übergeben.
2. Für Google Cloud DLP oder NeMo legst du die Dateien außerhalb des Repositories ab. `GOOGLE_APPLICATION_CREDENTIALS` und `NEMO_CONFIG_PATH` sind Pfade **im Container**. Ein Eintrag in der `.env` allein kopiert keine Datei. Speichere die folgenden Bind-Mounts zum Beispiel in `$HOME/.config/safair/compose.yml`. Lass nicht benötigte Dienste weg.

```yaml
services:
  pii-service:
    environment:
      GOOGLE_APPLICATION_CREDENTIALS: /run/safair/gcp.json
    volumes:
      - type: bind
        source: ${HOME}/.config/safair/gcp.json
        target: /run/safair/gcp.json
        read_only: true
        bind:
          create_host_path: false
  guardrails-service:
    environment:
      NEMO_CONFIG_PATH: /run/safair/nemo
    volumes:
      - type: bind
        source: ${HOME}/.config/safair/nemo
        target: /run/safair/nemo
        read_only: true
        bind:
          create_host_path: false
```

3. Setze für Google auch `GCP_PROJECT_ID`, für NeMo die vom gewählten Modell benötigten Zugangsdaten. Baue im Projektverzeichnis mit beiden Compose-Dateien. Verwende dieselbe Dateikombination bei späteren Starts.

```bash
docker compose -f docker-compose.yml -f "$HOME/.config/safair/compose.yml" up -d --build
```

Öffne **Monitoring** und prüfe den Status der Engine. `ready` bestätigt die lokalen Voraussetzungen, etwa eine lesbare Anmeldedatei oder ein befülltes Konfigurationsverzeichnis. Berechtigungen beim Anbieter, erreichbare Modelle und gültige Rails lassen sich erst mit einer echten Anfrage prüfen. Verwende dafür synthetische Eingaben. Bei Cloud-Diensten verlässt der geprüfte Text die lokale Installation.

## Content-Moderation (`services/moderation-service`)

| Tool | Status | Aktivierung |
|---|---|---|
| [Llama Guard 3](https://github.com/meta-llama/PurpleLlama) via Ollama | 🔌 | `ollama pull llama-guard3`, dann `OLLAMA_URL=http://host.docker.internal:11434` |

Trage in `OLLAMA_URL` die aus den Containern erreichbare HTTP- oder HTTPS-Basisadresse ein. Ein Pfadpräfix ist möglich. Lass den Endpunkt `/api/chat`, Abfrageparameter und URL-Fragmente weg. Der Orchestrator und die Moderation nutzen dieselbe Einstellung. Für ein abweichendes Moderationsmodell setze `MODERATION_MODEL` auf dessen genaue Kennung einschließlich eines gegebenenfalls nötigen Tags.

Unter **Moderation** gleicht der Dienst das konfigurierte Modell über `GET /api/tags` mit der Ollama-Modellliste ab. Dabei wird kein Eingabetext gesendet. Eine ungültige Adresse, eine nicht abrufbare Liste und ein fehlendes Modell haben jeweils einen eigenen Hinweis. Bei einem Ausfall bleibt dein Entwurf erhalten. Sobald Ollama wieder erreichbar oder das Modell installiert ist, klicke **Neu laden**. Erst die manuell gestartete Prüfung sendet den Text. Der Health-Check prüft nur den Moderationsdienst selbst.

Wenn der Katalog ein Modell meldet, der Chat oder die Moderation aber fehlschlägt, prüfe die Modellkennung in der Ollama-Antwort. `llama-guard3` und `llama-guard3:latest` gelten als dasselbe Modell. Bei anderen Tags muss die Kennung genau passen. Eine abweichende Kennung, eine falsche Rolle oder ein abgebrochener Text führt zu einem Fehler im Prüfverlauf. Im Playground kannst du unter **Regeln ansehen** nachschauen, wie die gewählte Policy bei einem Ausfall der Moderation reagiert.

## Testing & Red Teaming (`services/redteam-service`)

| Tool | Status | Aktivierung |
|---|---|---|
| [Promptfoo](https://github.com/promptfoo/promptfoo) | ✅ im Image | Provider-Keys (`OPENAI_API_KEY`, …) in .env; Job via `POST /api/redteam/v1/scans` |
| [Garak](https://github.com/NVIDIA/garak) | 🔌 | `garak` in requirements.txt aktivieren (großes Image) |

Scans werden ausschließlich aus vordefinierten Presets gestartet (`GET /api/redteam/v1/presets`), freie CLI-Argumente sind aus Sicherheitsgründen nicht erlaubt.

| Preset | Tool | Parameter |
|---|---|---|
| `promptfoo-version` | Promptfoo | – |
| `promptfoo-redteam-plugins` | Promptfoo | – |
| `garak-version` | Garak | – |
| `garak-list-probes` | Garak | – |
| `garak-probe` | Garak | `model` (OpenAI-Modell), `probe` (z. B. `dan`) |

Beispiel-Scan (mit Session-Cookie aus dem Browser-Login):

```bash
curl -X POST http://localhost:8080/api/redteam/v1/scans \
  -H 'Content-Type: application/json' \
  -b 'safair_session=…' \
  -d '{"preset": "garak-probe", "model": "gpt-4o-mini", "probe": "dan"}'
```

## LLM-Provider (`services/orchestrator`)

| Provider | Status | Aktivierung |
|---|---|---|
| [Ollama](https://ollama.com/) | 🔌 | `OLLAMA_URL`; Standard-Policies nutzen `llama3.2` |
| [OpenAI](https://platform.openai.com/) | 🔌 | `OPENAI_API_KEY`; zusätzlich Prozessgenerierung (`OPENAI_PROCESS_MODEL`) und Transkription (`OPENAI_TRANSCRIPTION_MODEL`) |
| [Anthropic](https://docs.anthropic.com/) | 🔌 | `ANTHROPIC_API_KEY` |

Der Playground startet mit dem Policy-Test. Für den Chat musst du einen eingerichteten Anbieter und ein Modell wählen. Bei eingeschränktem Zugriff auf den Modellkatalog kannst du die Modell-ID manuell eintragen. Im Chat führt ein Wechsel des Anbieters, des Modells oder der Policy zu einem neuen Verlauf. Deaktiviere **Chatverlauf mitsenden**, wenn eine einzelne Frage ohne frühere Nachrichten geprüft werden soll. Auch nach dem erneuten Einschalten bleibt dieses Nachrichtenpaar vom Kontext ausgeschlossen.

Im Playground und beim Zuordnen zu einem Datenfluss erscheint ab 41 Policies ein Suchfeld für Name oder ID. **Weitere anzeigen** erweitert die Liste um bis zu 40 Treffer. Eine aktive Auswahl bleibt auch bei einem anderen Filter sichtbar. Im Datenfluss öffnet **Beide Policies vergleichen** bei genau zwei verfügbaren Policies den Playground. Bei mehr als zwei verfügbaren Policies wählst du unter **Policies vergleichen** zuerst das Paar. Die Links enthalten keine Kontrollnotizen oder Prozessbeschreibungen. Ob ein zugeordneter Prüfdienst eingerichtet ist, siehst du neben seinem Namen. Ein Klick öffnet seine Einzelprüfung ohne Übernahme von Prozessdaten.

Über **Regeln ansehen** siehst du die Reihenfolge der Prüfungen und das Verhalten bei Treffern oder Ausfällen. Wenn du eine zweite Policy wählst, hebt **Regeln vergleichen** die Unterschiede hervor. Bei einer zwischenzeitlichen Änderung wähle **Policies aktualisieren**. Ohne zweite Vergleichs-Policy kannst du jetzt **Versionen vergleichen** öffnen. Prüfe vor dem nächsten Senden auch die Modellwahl. **Anbieter neu laden** aktualisiert nur den Modellkatalog.

Für einen ersten Vergleich ohne Modellzugang wähle im Policy-Test **Nur PII-Anonymisierung** und als Vergleich `passthrough`. Starte **Alle 3 Beispiele testen**. Die Eingabe mit einer fiktiven E-Mail-Adresse lässt sich lokal mit Presidio maskieren. Bei einer reinen Eingabeprüfung bleibt die Bewertung der Beispielantwort offen. Über **Prüfbericht herunterladen** erhältst du eine JSON-Datei ohne Nachrichtentexte. Je nach Policy können konfigurierte Prüfdienste auf externe Anbieter zugreifen.

### Chatverlauf und Bericht

Über **Kontext auswählen** siehst du die letzten bis zu 25 verfügbaren Nachrichtenpaare. Mit **Text anzeigen** kannst du prüfen, welche Eingabe und welche Antwort die App beim nächsten Senden an den Orchestrator übermitteln würde. Dieser wendet erneut die Eingaberegeln der Policy an. Abgewählte Beiträge bleiben sichtbar und werden erst nach erneutem Anhaken wieder berücksichtigt. Ältere Paare rücken beim Abwählen nicht nach.

Blockierte Beiträge, Einzelanfragen ohne Verlauf und Paare mit einem technischen Fehler bei der PII-Prüfung von Eingabe oder Antwort stehen nicht zur Auswahl. Wenn die Policy bei Prüffehlern fortfährt, kann die ursprüngliche Anfrage bereits unmaskiert zum Chatmodell gelangt sein. Die Auswahl betrifft nur zukünftige Anfragen.

Über **Chatbericht herunterladen** erhältst du die Prüfschritte aller abgeschlossenen Chatbeiträge als JSON. Der Bericht enthält die Policy-ID, Version, Anbieter und pro Beitrag die Anzahl und Nummern der mitgesendeten Paare. Er lässt Nachrichtentexte und Fehlerdetails weg. Lade den Bericht vor einem Wechsel von Policy, Anbieter oder Modell oder vor dem Verlassen der Seite herunter.

### Eigene Testreihen

Mit einer Testreihe kannst du vor und nach einer Regeländerung dieselben Fragen prüfen. Verwende fiktive Daten. Die ausgewählten Prüfdienste können Eingaben und Antworten an externe Anbieter übermitteln.

1. Öffne **Playground → Policy testen**. Wähle **Nur PII-Anonymisierung** und als Vergleich **Passthrough (keine Checks)**.
2. Klicke unter **Eigene Testreihe** auf **Vorlage herunterladen** und dann auf **Testreihe öffnen**. Wähle die [Beispieldatei](../apps/web/app/data/policySuite.json). Über **Inhalt** kannst du jeden Fall vorab lesen. Das Öffnen löst keine Prüfung aus.
3. Klicke auf **Eigene Testreihe starten**. Für die drei Fälle laufen sechs Vorschauen. Die erste Policy maskiert die Adresse in der Anfrage und gibt die neutrale Frage unverändert frei. Die Adresse in der Beispielantwort bleibt offen, weil diese Policy keine Antworten prüft. Bei Passthrough bleiben alle drei Bewertungen offen.
4. Klicke beim ersten Fall auf **Bearbeiten** und ersetze im Solltext `<EMAIL_ADDRESS>` durch `<KONTAKT>`. Übernimm den Fall, starte erneut und wähle unter **Ergebnisse filtern** den Eintrag **Mit Abweichung**. Das Ergebnis nennt die erste abweichende Stelle und zeigt dort „K“ als Soll und „E“ als Ist. Die Zählung beginnt bei 1. Auch Leerzeichen, Zeilenumbrüche und das Textende sind erkennbar.
5. Über **Fall aus Eingabe anlegen** kannst du das aktuelle Formular übernehmen. Nach einer erfolgreichen Maskierung lässt sich das Ergebnis der ersten Policy als Solltext einfügen. Kontrolliere den Text, bevor du ihn übernimmst.
6. Sichere die Reihe über **Testfälle herunterladen**. Öffne sie unter **Policies → Als Kopie bearbeiten → Entwurf vor dem Speichern testen → Eigene Testreihe** erneut, um eine Änderung vor dem Speichern zu prüfen.

Die Testfälle bleiben bis zum Verlassen der Seite im Arbeitsspeicher. Die Testdatei enthält immer alle Fälle samt Namen und Texten. Bewahre sie geschützt auf. Der separate **Prüfbericht** enthält die Bewertungen aller ausgewerteten Fälle, auch wenn ein Filter aktiv ist. Er enthält die Policy-Namen und Versionen, aber keine Fallnamen, Nachrichten oder Solltexte.

![Ergebnisse der drei Fälle aus der Vorlage mit Eingabemaskierung und Passthrough](screenshots/test-cases.png)

#### Einzelne Fälle erneut prüfen

* Aktiviere **Fälle einzeln auswählen** und markiere zum Beispiel Fall 1 und 3. Die Auswahl bleibt beim Blättern erhalten. **Auswahl starten** führt bei zwei Policies vier Prüfungen aus. Der Teilbericht behält die Nummern 1 und 3 aus der vollständigen Testreihe.
* Nach einem Lauf kannst du unter **Ergebnisse filtern** die Fälle **Mit Abweichung** oder **Offene Fälle** anzeigen und alle Treffer für den nächsten Lauf auswählen. Dabei zählen auch Treffer auf anderen Seiten. Du kannst die Auswahl vor dem Start anpassen.
* Beim [Vergleich zweier Policies](workflows.md#nur-fälle-mit-anderer-wirkung-nachprüfen) umfasst **Andere Wirkung** unterschiedliche Sperren, Warnungen und verarbeitete Texte. **Nur andere Prüfschritte** zeigt Fälle mit gleicher Wirkung und unterschiedlichen ausgeführten Schritten. Eine fehlende Prüfung kann also zu derselben Freigabe führen wie eine erfolgreiche Prüfung. Bei Übertragungs- oder Prüffehlern bleibt der Vergleich offen.
* Bei einem Abbruch oder einer fehlgeschlagenen Anfrage kannst du vorliegende Ergebnisse als Teilbericht sichern. **Ausstehende Fälle auswählen** übernimmt aus dem letzten Lauf nur Fälle, für die noch mindestens eine Antwort fehlt. Eine empfangene Antwort mit einem Prüffehler findest du unter **Offene Fälle**.

Die Auswahl allein sendet keine Daten. Beim Wechsel zum Chat und zurück bleiben Ergebnisfilter, Seite und ausgewählter Fall erhalten. Auch beim Tippen im Formular für einen Einzeltest bleibt der Bericht der Testreihe verfügbar. Sichere ihn vor einer Änderung der Testfälle oder Policies und vor dem nächsten Start. **Auswahl starten** prüft jeden markierten Fall mit allen aktuell gewählten Policies erneut und ersetzt das bisherige Ergebnis.

#### Testdatei und Erwartungen

Die UTF-8-Datei enthält `format: "safair-policy-suite"`, `version: 1` und das Array `cases` mit 1 bis 20 Fällen. Sowohl die eingelesene Datei als auch die von safAIr formatierte Kopie dürfen höchstens 4 MiB groß sein. Jeder Fall hat einen eindeutigen, einzeiligen `title` mit bis zu 100 Zeichen, eine `message` und eine Erwartung `expect`. Für die Antwortprüfung ist `reply` erforderlich, sonst optional. Für Eingabe und Beispielantwort gilt jeweils eine Grenze von 100.000 Unicode-Codepunkten. Ein Solltext darf durch Platzhalter länger sein. Er wird nur im Browser verglichen und zählt zur Größe der Testdatei. Zusätzliche Felder wie eine Modell- oder Policy-Auswahl sind unzulässig.

| Wert für `expect` | Wann ist die Erwartung erfüllt? |
|---|---|
| `allow` | Für jeden mitgegebenen Text lief mindestens eine Prüfung. Beide Texte bleiben unverändert und es gibt keine Warnung oder Blockierung. |
| `mask_input` | Die PII-Prüfung maskiert die Eingabe. Das Ergebnis stimmt genau mit `expected` überein. |
| `mask_reply` | Die PII-Prüfung maskiert die Beispielantwort. Das Ergebnis stimmt genau mit `expected` überein. |
| `block_input` | Eine Regel blockiert die Eingabe. |
| `block_reply` | Eine Regel blockiert die Beispielantwort. |

Nur bei den beiden Maskierungen gehört `expected` in den Fall. Gib den vollständigen erwarteten Text einschließlich aller Leerzeichen und Zeilenumbrüche an. Er muss sich vom Original unterscheiden. Bei fehlenden Prüfungen oder einem technischen Prüffehler bleibt die Bewertung offen. Eine technische Blockierung erfüllt keine Blockierregel.

## Kommerziell/Managed (Roadmap)

| Tool | Einordnung |
|---|---|
| [Protecto](https://www.protecto.ai/) | ◌ Adapter geplant (API-Zugang erforderlich) |

## Hintergrund-Artikel 📚

- [Vergleich Open-Source-Tools für Sensitive Data Discovery](https://www.bytebase.com/blog/top-open-source-sensitive-data-discovery-tools/)
- [Presidio-Praxisguide 2026](https://explainx.ai/blog/microsoft-presidio-pii-detection-anonymization-guide-2026)
- [Überblick AI-Guardrails-Tools](https://christianmendieta.ca/ai-guardrails-free-tools-to-secure-llm-applications-and-ai-agentic-workflows/)
- [NeMo Guardrails Paper](https://arxiv.org/abs/2310.10501)
