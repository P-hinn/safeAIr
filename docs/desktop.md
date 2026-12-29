# safAIr Desktop

Lade eine Datei herunter, installiere sie und öffne safAIr. Die App startet ohne Anmeldung. Alle Laufzeiten, die deutsche und englische Texterkennung, das Chatmodell und die Spracherkennung sind enthalten. Auch der erste Start funktioniert ohne Internet. Du brauchst weder Docker Desktop noch Python, Node.js, Ollama oder einen API-Schlüssel.

## Welcher Download passt?

| Dein Rechner | Direktdownload von GitHub |
|---|---|
| Mac mit Apple-Chip, beispielsweise M1 bis M5 | [safAIr für Apple Silicon](https://github.com/P-hinn/safeAIr/releases/latest/download/safAIr-macOS-arm64.dmg) |
| Mac mit Intel-Prozessor | [safAIr für Intel](https://github.com/P-hinn/safeAIr/releases/latest/download/safAIr-macOS-x64.dmg) |
| Windows-PC mit x64-Prozessor von Intel oder AMD | [safAIr für Windows x64](https://github.com/P-hinn/safeAIr/releases/latest/download/safAIr-Windows-x64.exe) |

Auf dem Mac zeigt ** → Über diesen Mac** den Chip oder Prozessor an. Die App setzt macOS 14 oder neuer voraus. Unter Windows findest du den **Systemtyp** unter **Einstellungen → System → Info**. Für Windows ARM und 32-Bit gibt es kein eigenes Paket.

Die Modelle machen den Download größer. Plane für Download, Installation und vorübergehende Dateien zusammen etwa 5 GB freien Speicher ein. Die App rechnet auf der CPU. Für kurze Fragen reicht das kleine Modell, bei längeren Eingaben kann die Antwort auf älteren Geräten etwas dauern.

## Installieren

**macOS**

1. Öffne die heruntergeladene DMG und ziehe **safAIr** auf den Ordner **Programme**.
2. Wirf das Laufwerk **safAIr** im Finder aus. Starte die App aus **Programme**.
3. Warte, bis das Dashboard erscheint. Die mitgelieferten Prüfdienste starten automatisch.

**Windows**

1. Öffne die heruntergeladene Datei `safAIr-Windows-x64.exe`.
2. Das Setup installiert safAIr im aktuellen Benutzerkonto und startet die App. Später öffnest du sie über das Startmenü oder die Desktop-Verknüpfung.
3. Drücke bei Bedarf **Alt**, um die Menüleiste einzublenden.

### Systemwarnungen und Prüfsummen

Die erste Version hat kein verifiziertes Herausgeberzertifikat. Die Mac-App ist lokal signiert und nicht von Apple notarisiert. Das Windows-Setup hat keine Authenticode-Signatur. macOS oder Windows können die Ausführung daher blockieren. Eine Installation ohne Systemrückfrage lässt sich nicht garantieren.

Verwende nur die Dateien aus dem [offiziellen GitHub-Release](https://github.com/P-hinn/safeAIr/releases/latest). Dort findest du auch die Datei [SHA256SUMS.txt](https://github.com/P-hinn/safeAIr/releases/latest/download/SHA256SUMS.txt). Die Prüfsumme hilft, unvollständige oder abweichende Downloads zu erkennen. Weicht sie ab, öffne die Datei nicht.

Optional kannst du den Hash im Download-Ordner prüfen. Auf dem Mac geht das im Terminal mit `shasum -a 256 safAIr-macOS-*.dmg`, in Windows PowerShell mit `Get-FileHash .\safAIr-Windows-x64.exe -Algorithm SHA256`.

Wenn du der Quelle vertraust, beachte auf dem Mac [Apples Hinweise zum Öffnen einer App eines unbekannten Entwicklungsteams](https://support.apple.com/de-de/guide/mac-help/mh40616/mac). Unter Windows hängt die Freigabe von der Sicherheitsrichtlinie ab. [Microsoft beschreibt die möglichen Sperren durch Smart App Control](https://support.microsoft.com/de-de/windows/smart-app-control-h%C3%A4ufig-gestellte-fragen-285ea03d-fa88-4d56-882e-6698afdb7003). Lass die Schutzfunktionen eingeschaltet. Auf verwalteten Geräten kann eine Freigabe durch die IT erforderlich sein.

## In wenigen Minuten ausprobieren

- **Chat** – Öffne **Playground → Chat**. Mit der Policy **Lokal** arbeitet das eingebaute Modell auf diesem Gerät. Die Policy maskiert erkannte personenbezogene Daten in der Eingabe, prüft Ein- und Ausgabe mit der Heuristik und blockiert bei Prüffehlern. Prüfe Modellantworten und Maskierungen vor der Weitergabe.
- **Datenschutz** – Gib unter **Datenschutz (PII)** mit **Microsoft Presidio** den Text „Bitte an anna@example.org senden“ ein und wähle **Anonymisieren**. Die Adresse sollte durch einen Platzhalter ersetzt werden.
- **Prozessassistent** – Öffne **Prozesslandkarte → Mit KI erstellen**. Bei **Auf diesem Gerät · offline** schlägt die KI aus Fließtext einen linearen Ablauf vor. Für eine vorgegebene Reihenfolge schreibst du je eine Tätigkeit pro Zeile und lässt den Kontext leer. Probiere diese drei Zeilen aus.

```text
Rechnung erfassen
Rechnungsdaten prüfen
Zahlung freigeben
```

Prüfe den Vorschlag und klicke **Entwurf übernehmen**. Im Designer ergänzt du Verzweigungen, Rollen, Kontrollpunkte und Risiken. Jede neue Beschreibung unterstützt lokal bis zu 3.000 Zeichen plus 1.000 Zeichen Kontext. Für die zeilenweise Übernahme gelten maximal 78 Schritte mit je 180 Zeichen.

Über **Sprachnotiz aufnehmen** kannst du stattdessen bis zu fünf Minuten aufnehmen. Dafür benötigt die App Zugriff auf das Mikrofon. Wähle **Aufnahme stoppen** und **Lokal transkribieren**. Kontrolliere den erkannten Text, bevor du den Entwurf erstellst.

## Was lokal bleibt

Die App startet ein eigenes Fenster. Das Gateway läuft im App-Prozess. Die Prüfdienste verwenden intern einen zufällig ausgewählten Port auf `127.0.0.1`. Du musst keinen Server einrichten, keine festen Ports freigeben und keine Firewall-Regel für eingehende Verbindungen anlegen. Beim Beenden des letzten Fensters werden die lokalen Dienste gestoppt.

Die integrierten Modelle sind [Qwen3 0.6B](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF) für kurze Chats und Entwürfe sowie [Whisper base](https://huggingface.co/ggerganov/whisper.cpp) für Sprachnotizen. Beim ersten Chat wird das Modell aus der Installation in den Arbeitsspeicher geladen. Das Kontextfenster umfasst 4.096 Tokens inklusive Verlauf und Antwort. Ist der Verlauf zu lang, sende ohne Verlauf oder kürze die Eingabe. Das kleine Modell kann Inhalte erfinden oder Details weglassen. Der Prüfverlauf bewertet die eingestellten Regeln und prüft keine Fakten.

**Optionale Dienste** aktivierst du über das Symbol **Lokale Einstellungen** oben rechts. Speichere deine Änderung, beende alle safAIr-Fenster und starte die App neu.

- **Ollama** bietet weitere lokale Modelle über Port 11434. Für die gesonderte Moderation brauchst du dort zusätzlich `llama-guard3`. Die Vorlagen **Standard** und **Strikt** enthalten Moderationsprüfungen. Für den Einstieg ohne Zusatzdienste verwende **Lokal**.
- **OpenAI und Anthropic** können mit eigenen Schlüsseln verwendet werden. Bereits der Abruf der Modellliste nimmt Kontakt zum jeweiligen Anbieter auf. Bei einer Cloud-Anfrage werden die dafür ausgewählten Daten übertragen. Kosten beim Anbieter sind möglich. Der Prozessassistent beginnt bei jedem Öffnen lokal. Wechsle dort nur dann zu OpenAI, wenn du Beschreibung, Kontext oder Aufnahme übertragen möchtest.
- **Externe Prüfläufe und zusätzliche Servererweiterungen** sind im Desktop-Paket nicht enthalten. Das Monitoring zeigt deren Verfügbarkeit an. Für Integrationen über einen öffentlich erreichbaren HTTP-Endpunkt verwende die [Webversion](../README.md#lokal-starten).

## Sichern, umziehen und aktualisieren

Die App nutzt ein eigenes Profil im aktuellen Betriebssystemkonto. Browserdaten und andere Geräte werden nicht automatisch synchronisiert. Über **Hilfe → Datenordner öffnen** findest du das tatsächlich verwendete Profil. Standardmäßig liegt es unter `~/Library/Application Support/safAIr` auf dem Mac und `%APPDATA%\safAIr` unter Windows.

1. Sichere in der **Prozesslandkarte** mit **Sicherung herunterladen** die Karte einschließlich Datenflüssen, Verknüpfungen und BPMN. Bewahre die JSON-Datei geschützt auf.
2. Exportiere eigene Policies zusätzlich über **Policies → JSON exportieren**. Die Karte enthält nur deren IDs. Die App speichert die Definitionen separat in `policies/safair.db`.
3. Importiere auf einem neuen Gerät oder beim Wechsel aus der Webversion die Karte und die einzelnen Policies. Importierte Policies erhalten neue IDs. Ordne sie den betroffenen Datenflüssen neu zu und überprüfe die Modellwahl.
4. Für eine vollständige lokale Sicherung kopiere bei geschlossener App den gesamten Datenordner. Die App verschlüsselt optionale Anbieter-Schlüssel mit dem Betriebssystem. Richte sie bei einem Gerätewechsel neu ein. Karte, Policy-Datenbank und Exporte enthalten lesbare Fachdaten. Schütze das Benutzerkonto und die Sicherungen entsprechend.

**Update** – Sichere deine Daten und beende die App vollständig. Lade die neue Version über **Hilfe → Downloads auf GitHub** herunter. Ersetze die Mac-App im Ordner Programme oder starte das neue Windows-Setup. Das Profil bleibt separat erhalten. Die App sucht nicht automatisch nach Updates.

**Deinstallation** – Lösche auf dem Mac die App aus Programme oder verwende unter Windows **Einstellungen → Apps → Installierte Apps**. Der Datenordner bleibt erhalten. Entferne ihn nur, wenn du nach einer Sicherung auch deine lokalen Daten löschen möchtest.

## Wenn etwas nicht funktioniert

- **Start dauert lange** – Beim ersten Start prüft das System viele Dateien. Warte auf das Dashboard. Prüfe bei einem Abbruch freien Speicher, Schreibzugriff auf den Datenordner, passenden Prozessor und die Prüfsumme. Öffne auf dem Mac die Kopie in Programme.
- **Chat meldet einen Fehler** – Wähle **Lokal** und als Anbieter **Auf diesem Gerät**. Kürze lange Verläufe. Ein zweites Fenster kann erst nach Abschluss der laufenden Anfrage das gleiche Modell benutzen.
- **Moderation fehlt** – Die lokalen PII-Prüfungen, die Heuristik und der Offline-Chat sind unabhängig von Llama Guard. Aktiviere Ollama nur, wenn du diese zusätzliche Moderation verwenden möchtest.
- **Daten aus dem Browser fehlen** – Öffne die bisherige Webversion im bisherigen Browserprofil und exportiere die Karte und die Policies wie oben beschrieben.

Die [Anleitung für Paketbau und Tests](../apps/desktop/README.md) richtet sich an Entwicklerinnen und Entwickler.
