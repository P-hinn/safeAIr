# Desktop-Pakete bauen und prüfen

Für die Installation genügt ein [fertiger Download](../../docs/desktop.md). Diese Anleitung beschreibt den Paketbau aus dem Repository.

## Aufbau

- Electron lädt die statische Nuxt-Oberfläche über `safair://local`. Die normale Webversion behält SSR, Login und Serverrouten. Das Desktop-Fenster läuft mit Sandbox und Kontextisolation ohne Node-Zugriff. Die App akzeptiert nur eigene Inhalte und öffnet externe HTTPS-Links im Standardbrowser.
- Das Fastify-Gateway verarbeitet Anfragen intern mit `inject`. Für die bestehende Sitzungsprüfung werden beim Start zufällige Schlüssel erzeugt. Das Fenster erhält weder diese Schlüssel noch die interne Adresse des Python-Prozesses.
- Das mitgelieferte CPython startet mit isoliertem Suchpfad. Seine Dienste teilen sich einen zufällig belegten Loopback-Port mit einem zufälligen Pfad pro Start. Anfragen mit Browser-Origin werden dort abgewiesen. Bei einem unerwarteten Ende der App beendet sich der Dienst ebenfalls. Dazu überwacht er unter macOS die Verbindung über eine Pipe und unter Windows den übergeordneten Prozess direkt.
- Prozesskarte und Einstellungen bleiben im App-Profil, die Policies in dessen `policies/safair.db`. Die stabilen Werte für Produktname, App-ID und Ursprung sind für spätere Updates wichtig. Optionale Schlüssel schützt Electron mit `safeStorage`. Ohne konfigurierte Cloud-Zugänge blockiert der Python-Prozess ausgehende Netzwerkverbindungen außerhalb von Loopback.
- Qwen3 wird für den ersten Chat oder Fließtextentwurf geladen. Ein Lock serialisiert den Modellzugriff, ein zweiter gleichzeitiger Aufruf erhält einen Hinweis. Die Prozessstruktur wird im Code erzeugt und server- sowie clientseitig geprüft. Sprachnotizen werden im Renderer zu einkanaligen 16-kHz-Samples dekodiert. Whisper erhält die Aufnahme über Standardeingabe.
- Das Paket enthält die lokalen Prüfdienste. Servererweiterungen und externe Scan-Runner werden nicht installiert. Im Webbetrieb ist der lokale Modelladapter deaktiviert. Eine importierte Desktop-Policy wechselt nicht automatisch zu einem anderen Anbieter.

## Native Builds

Erstelle die Pakete auf dem jeweiligen Zielsystem mit der passenden Architektur. Verwende Node.js 26 mit npm, Python 3.12 als Bauwerkzeug, Git und tar. Die CI nutzt auf macOS Xcode Command Line Tools und auf Windows die x64-Entwicklerkonsole der Visual Studio Build Tools mit dem C++-Workload. Die benötigten Bibliotheken kommen aus `VCToolsRedistDir`. Verwende für die folgenden Befehle eine lokale Entwicklungsumgebung oder einen frischen CI-Runner.

```sh
cd apps/desktop
python -m pip install uv==0.10.9 cmake==4.5.2 ninja==1.13.2
npm ci
npm test
npm run prepare:app
npm run test:runtime
npm run package
```

Der Paketbau lädt Abhängigkeiten und Modelle. Der erste Start der fertigen App braucht keinen Netzwerkzugang. Die Dateien landen in `release/`. `.cache/`, `.stage/` und `release/` sind von Git ausgeschlossen. Für eine schnelle Prüfung nach Änderungen an der Oberfläche kannst du die vorhandene Python-Laufzeit mit `npm run prepare:app -- --skip-python` wiederverwenden. Bei Änderungen an Python, Laufzeit, Modellen oder Lizenzen ist ein vollständiger Paketbau nötig. `npm run pack` erstellt nur das App-Verzeichnis. Für den Entwicklungsstart mit `npm start` muss auch die Electron-Entwicklungsbinärdatei installiert sein.

Die Versionen von Electron und den JavaScript-Abhängigkeiten stehen in den jeweiligen Lockdateien. `build/python.mjs` verifiziert CPython, die beiden spaCy-Modelle, Qwen3, Whisper und den Quellcode von whisper.cpp per SHA-256. `build/inference.lock` enthält den Hash der llama-cpp-python-Quellen. Erzeuge nach Änderungen an den Service-Abhängigkeiten aus dem Ordner `apps/desktop` die plattformübergreifende Python-Liste neu.

```sh
uv pip compile --no-header --python-version 3.12 --universal --generate-hashes -o build/runtime.lock build/runtime.in
```

## Installierte Version testen

Unter macOS mountet `npm run test:installer` die DMG schreibgeschützt, kopiert die App in ein temporäres Verzeichnis, wirft das Image aus, prüft die Codesignatur und startet die Kopie zweimal. Unter Windows führt die CI das echte Setup auf einem kurzlebigen GitHub-Runner aus. Auf einer eigenen Windows-Maschine kannst du die installierte EXE direkt prüfen.

```powershell
npm run test:app -- "$env:LOCALAPPDATA\Programs\safair-desktop\safAIr.exe"
```

Falls der Installationspfad abweicht, verwende den Zielpfad der Startmenü-Verknüpfung. Die Tests verwenden eigene temporäre Profile mit Leerzeichen und Umlauten. Das Fenster ist offline, der Suchpfad enthält keine externen Entwicklungswerkzeuge. Geprüft werden Start, Monitoring, lokale Modellwahl, Policy-Speicherung, PII in zwei Sprachen, Guardrails, Chat, API-Dokumentation, BPMN-Entwurf, Export und der nächste Start. Beim Paketbau wird eine Referenzaufnahme für die Prüfung der Spracherkennung außerhalb des Installers abgelegt. Ohne diese Datei entfällt der Sprachtest beim isolierten Aufruf von `test:app`.

## Release auf GitHub

Der [Workflow Desktop installers](../../.github/workflows/desktop.yml) baut auf macOS für Apple Silicon und Intel sowie auf Windows für x64. Er startet manuell oder bei relevanten Änderungen auf `main` und Branches mit dem Präfix `desktop-`. Die Builds haben lesenden Repository-Zugriff. Nur erfolgreich installierte und geprüfte Dateien werden für zwei Tage als Artefakte bereitgestellt.

1. Version in `package.json` und `package-lock.json` aktualisieren und den vollständigen Build für den Release-Commit abwarten. Die reguläre CI prüft die Webversion und die Dienste separat.
2. Die drei Artefakte desselben geprüften Commits aus dem Workflow herunterladen und entpacken. Die Installer direkt unter ihren unveränderten Namen veröffentlichen. Die Links in der README verwenden diese Dateinamen.
3. Im gemeinsamen Ausgabeordner mit `shasum -a 256 safAIr-*.dmg safAIr-*.exe > SHA256SUMS.txt` eine Liste erzeugen. Einen Release-Entwurf mit Tag `desktop-v<VERSION>` am geprüften Commit anlegen. Nur die beiden DMGs, die EXE und `SHA256SUMS.txt` anhängen.
4. Dateinamen, Plattformen, Größe, Prüfsummen und Signaturstatus prüfen. Den Entwurf als aktuelles Release veröffentlichen und die drei öffentlichen Direktdownloads mit der Prüfsummenliste vergleichen.

Die derzeitigen Builds verwenden lokale Ad-hoc-Signaturen auf macOS und keine Herausgebersignatur auf Windows. Eine verifizierte Distribution erfordert eigene Signieridentitäten, für macOS zusätzlich die Apple-Notarisierung. Zertifikate und Schlüssel gehören nicht ins Repository.
