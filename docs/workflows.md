# Arbeitsabläufe in safAIr

Die Beispiele zum Kundenservice beziehen sich auf die kompakte Demo. Sichere eine eigene Karte vor dem Wechsel der Beispieldaten als JSON. Die lokalen Prüfungen und die Prozessbearbeitung funktionieren ohne Modellzugang. Für die Sprachnotiz und den KI-Entwurf benötigst du die [optionale OpenAI-Anbindung](tools.md).

- [Prozesse und Übergaben](#prozesse-und-übergaben)
- [Offene Kontrollen](#offene-kontrollen)
- [Texte und Policies](#texte-und-policies)
- [Eigene Testreihen](#eigene-testreihen)
- [Speichern und Wiederherstellen](#speichern-und-wiederherstellen)

## Prozesse und Übergaben

### Einen Datenfluss bis zur Aktivität verfolgen

Wähle **Prozesslandkarte → Filter → Nur externe Ziele**. Suche nach „Kundenservice“ und öffne den Beispielprozess. Wähle **Antwort entwerfen** in der Ablaufübersicht. Unter **Verknüpfte Datenflüsse** führt dich **Antwortentwurf über externes LLM** zu Zielsystem, Datenkategorien und Kontrollen. Die **Prozess-Tour** und die **Designer-Tour** erklären die jeweilige Ansicht. Du kannst sie mit den Pfeiltasten durchgehen und mit Esc schließen. Deine Auswahl bleibt erhalten.

### Eine Übergabe nachvollziehen

Öffne in der kompakten Demo **Prozesslandkarte → Liste**. Klappe beim Kundenservice die **Prozessverbindungen** auf. Unter „Übergabe von Marketing Content Creation“ kannst du die Beschreibung bearbeiten oder einen Datenfluss anlegen. Quelle und Ziel sind bereits eingetragen. Prüfe Richtung, Systeme und Datenkategorien, bevor du speicherst. Bei einem vorhandenen Datenfluss öffnet sich dessen Formular. Gibt es mehrere, zeigt das Register alle Datenflüsse in dieser Richtung.

### Eine KI-Aufgabe im Teilprozess prüfen

Lade die [BPMN-Beispieldatei „Kundenanfrage“](../apps/web/tests/fixtures/subprocess.bpmn) herunter und öffne sie über **Prozesslandkarte → BPMN importieren**. Wähle **Vorschlag erstellen** in der Ablaufübersicht. Die Aufgabe gehört zum Teilprozess **Antwort erstellen**. Trage unter **Verantwortlich** das zuständige Team ein und wähle **+ Datenfluss verknüpfen**. Ergänze, welche Angaben an das Modell gehen und welche Kontrollen gelten. **Zum Teilprozess** im Schrittformular bringt dich zur übergeordneten Aufgabe.

### Eine Frist im Ablauf prüfen

Importiere die [Beispieldatei „Anfrage freigeben“](../apps/web/tests/fixtures/reminder.bpmn) und wähle **Inhalt klären → Zum Randereignis · Frist**. Hier siehst du die Dauer von 30 Minuten und dass die Aufgabe während der Erinnerung weiterläuft. Ergänze die verantwortliche Person und kehre über **Zur Aktivität** zurück. Der Designer dokumentiert den Ablauf. Er verschickt selbst keine Erinnerungen.

### Aus einer Sprachnotiz einen BPMN-Entwurf erstellen

Öffne **Prozesslandkarte → Mit KI erstellen**. Du kannst direkt schreiben oder eine Aufnahme nach dem Stoppen anhören und verwerfen. Erst **Zur Transkription senden** überträgt das Audio an OpenAI. Die Aufnahme endet nach fünf Minuten und darf höchstens 20 MiB groß sein. Der Text bleibt editierbar. **BPMN-Entwurf generieren** überträgt die Beschreibung mit 20 bis 20.000 Zeichen und optional bis zu 8.000 Zeichen Unternehmenskontext. Die Chat-Policy greift bei diesen beiden Aufrufen nicht. Prüfe Annahmen und Warnungen vor der Übernahme. Änderungen am Text verwerfen die bisherige Vorschau.

## Offene Kontrollen

### Vom Governance Score zur fehlenden Kontrolle

Unter **Governance Score** siehst du, wie viele Aktivitäten eine verantwortliche Person, eine Kontrollmaßnahme und bei hohem Risiko eine manuelle Freigabe haben. Klicke bei einer Lücke auf **Governance Score ↓**. Die Aufgabenliste zeigt dann genau die betroffenen Aktivitäten. Öffne eine davon, ergänze im Designer die fehlenden Angaben und kehre ins Dashboard zurück. Der Filter bleibt aktiv. Über **Filter zurücksetzen** siehst du wieder alle Aufgaben.

Auch bei 100 Punkten können Aufgaben offen sein. Ein KI-Werkzeug im Pilotbetrieb oder ein Datenfluss mit fehlender Policy kann eine Prüfung erfordern. Beides zählt getrennt vom Score.

### Von der Aufgabenliste zum betroffenen Eintrag

Exportiere im Dashboard die offenen Punkte als CSV. Suche später unter **Offene Punkte durchsuchen** nach der Datenfluss-ID aus der Datei. Damit findest du den Eintrag auch dann wieder, wenn inzwischen die Bezeichnung geändert wurde und die Aufgabe noch offen ist. Das Datenflussregister findet über die ID auch Einträge, bei denen alle offenen Punkte erledigt sind.

### Eine offene Kontrolle bearbeiten

Öffne in der Prozesslandkarte **Governance-Lücken**. Wähle zum Beispiel **Policy nicht verfügbar** oder **Abweichung im Monitoring**. Mit der Datenfluss-ID aus einer CSV-Datei findest du den zugehörigen Hinweis. Öffne den Treffer und springe über **Direkt zum Feld** zur Zuordnung oder zum Monitoring-Status. Pro Datenfluss können mehrere Hinweise offen sein.

### Eine gesperrte Policy wiederherstellen

Wähle im Datenflussregister den Schwerpunkt **Policy nicht verfügbar**. Bei **Policy fehlt** prüfst du die Zuordnung im Datenfluss. Bei **Policy gesperrt** führt **in Policies öffnen** zur betroffenen Regel. Für eine eigene Policy kannst du **Neu konfigurieren** wählen. Prüfe die neuen Standardwerte und teste den Entwurf. Beim Speichern ersetzt du die Regel für alle Nutzer dieser Installation. Die ID und die lokalen Zuordnungen bleiben erhalten.

## Texte und Policies

### Eine Textdatei vor der Weitergabe prüfen

Unter **Datenschutz (PII)** öffnest du eine UTF-8-Datei mit der Endung `.txt` oder `.md`. Der Text bleibt zunächst im Browser. Wähle zum Beispiel **Microsoft Presidio** für eine lokale Prüfung auf Deutsch. Klicke **Anonymisieren** und nutze die Positionsangaben, um Treffer im Original zu markieren. Bei mehreren Arten kannst du etwa nur E-Mail-Adressen anzeigen. **Als Text speichern** liefert den vollständigen maskierten Text. **Technische Details → JSON speichern** enthält alle Fundstellen ohne Originalwerte oder maskierten Text. Lies das Ergebnis vor der Weitergabe selbst durch.

Beim Wechsel der Textsprache passt sich der Beispieltext an. Eine eigene Eingabe, der Inhalt einer geladenen Datei und eine laufende Textauswahl bleiben erhalten. Mit **Beispiel** lädst du den Beispieltext der aktuell gewählten Sprache erneut.

### Eine Maskierung lokal korrigieren

Angenommen, der Text enthält zweimal das interne Projektkürzel „QX-7“. Die automatische Prüfung hat die E-Mail-Adresse maskiert und das Kürzel stehen gelassen.

1. Wähle im Ergebnis **Lokal nachbearbeiten**. Das Fenster öffnet eine Kopie des maskierten Texts.
2. Markiere „QX-7“. **Auswahl maskieren** ersetzt nur die gewählte Stelle durch `[MASKIERT]`. **Alle Vorkommen maskieren (2)** entfernt das Kürzel an beiden Stellen. Beachte, dass auch Teile längerer Wörter erfasst werden.
3. **Letzte Maskierung zurücknehmen** stellt den Text wieder her und markiert die gewählte Stelle erneut. Du kannst im Textfeld auch direkt schreiben, etwa wenn der Dienst eine Grußformel fälschlich maskiert hat. Danach lässt sich die vorherige Maskierung nicht mehr über die Schaltfläche zurücknehmen.
4. Kontrolliere die gesamte Fassung. Wähle **Fassung kopieren** oder **Fassung herunterladen**, bevor du das Fenster schließt.

Die App sendet die Korrekturen an keinen Prüfdienst. Beim Schließen verwirft sie die Kopie. Die Eingabe, der automatische Text und der technische Bericht bleiben unverändert.

### Eine Policy vor der Änderung prüfen

Suche unter **Policies** nach Name, ID, Modell oder aktivem Prüfdienst. Der Filter **Mit lokalen Datenflüssen** zeigt auch gesperrte Policies mit Verknüpfungen an. Bei gleichen Namen unterscheidest du die Policies im Playground anhand ihrer IDs. Öffne in der Policy die verknüpften Datenflüsse und wähle **Im Register anzeigen**. Die Auswahl verwendet die genaue ID. Kombiniere sie mit einem Prozess und dem Schwerpunkt **Personenbezogen**. Der CSV-Export erfasst alle Treffer über sämtliche Seiten hinweg. Kontrollnotizen werden nur auf Wunsch aufgenommen. Mit **Filter zurücksetzen** kehrst du zum gesamten Register zurück.

### Zwei Policies an einem Datenfluss vergleichen

Öffne in der kompakten Demo im **Datenflussregister** die „Kundenanfrage für Klassifizierung“. Ordne unter **Policies zuordnen** zusätzlich **Passthrough (keine Checks)** zu. Mit **Beide Policies vergleichen** öffnest du die beiden Konfigurationen im Playground. Der Link enthält nur die Policy-IDs. Ein Test startet erst nach deiner Auswahl. Über die Zurück-Taste kommst du wieder zum Datenfluss. Entferne die zusätzliche Zuordnung nach dem Ausprobieren mit dem × neben dem Namen.

### Eingabe und Antwort vergleichen

Klicke im Playground auf **Alle 3 Beispiele testen**. Die Reihe prüft eine E-Mail-Adresse in der Eingabe, eine in der Beispielantwort und einen neutralen Austausch. **Nur PII-Anonymisierung** maskiert die erste Adresse. Die zweite bleibt sichtbar, weil diese Vorlage keine Ausgabekontrolle hat. Der neutrale Fall braucht Prüfungen auf beiden Seiten. Die eigenen Texte bleiben im Formular erhalten. Ein abgebrochener Lauf kann als Teilbericht exportiert werden.

## Eigene Testreihen

### Eigene Testfälle wiederverwenden

Im Playground findest du unter **Eigene Testreihe → Vorlage herunterladen** eine [JSON-Datei mit drei Fällen](../apps/web/app/data/policySuite.json). Wähle **Testreihe öffnen**, passe die Fälle an und starte die Prüfung. Über **Mit Abweichung** findest du die betroffenen Fälle und kannst sie gezielt erneut testen. Nach einem Abbruch kannst du die ausstehenden Fälle auswählen. **Testfälle herunterladen** sichert alle Texte für einen späteren Vergleich, auch mit einem ungespeicherten Policy-Entwurf. Der separate Prüfbericht lässt die Texte und Fallnamen aus. [Anleitung und Dateiformat](tools.md#eigene-testreihen)

### Nur Fälle mit anderer Wirkung nachprüfen

1. Wähle **Nur PII-Anonymisierung** und als Vergleich **Passthrough (keine Checks)**. Öffne unter **Eigene Testreihe** die [Vorlage mit drei Fällen](../apps/web/app/data/policySuite.json) und starte die Reihe.
2. Wähle unter **Ergebnisse filtern** den Eintrag **Andere Wirkung**. Der erste Fall bleibt übrig. Eine Policy maskiert die E-Mail-Adresse, die andere gibt sie unverändert weiter. Der Hinweis unter dem Fall zeigt, ab welchem Zeichen sich die Texte unterscheiden.
3. Über **Nur andere Prüfschritte** findest du Fälle, in denen beide Policies dasselbe Ergebnis liefern und dabei unterschiedliche Schritte ausführen. Beim Beispiel mit der Adresse in der Antwort geben beide Policies die Adresse frei. Die erste Policy prüft nur die Eingabe.
4. Wechsle zurück zu **Andere Wirkung**. Über **1 Fall für nächsten Lauf auswählen** übernimmst du den Treffer. Erst **Auswahl starten** sendet die Testdaten erneut.

### Geänderte Regeln nachprüfen

Öffne im Playground **Strikt** und wähle **Standard** zum Vergleich. Unter **Regeln vergleichen** siehst du, wie sich Ausgabekontrolle und Verhalten bei Prüffehlern unterscheiden. Wenn eine Policy im anderen Tab bearbeitet wurde, wähle **Policies aktualisieren**. Der Entwurf bleibt erhalten. Bei einer neuen Version beginnt ein neuer Chatverlauf. Mit **Chatbericht herunterladen** kannst du vorher die Prüfschritte aller Beiträge ohne Nachrichtentexte sichern.

### Nach einer Sperre im Chat weiterarbeiten

Eine frühere Antwort kann beim nächsten Senden an der Eingabeprüfung scheitern. Im Prüfverlauf erkennst du das am Schritt **Verlauf**. Deine neue Frage bleibt in diesem Fall im Eingabefeld.

1. Öffne unter **Chatverlauf mitsenden** die Liste **Kontext auswählen**.
2. Prüfe mit **Text anzeigen** die bearbeitete Eingabe und Antwort eines Beitrags.
3. Entferne das Häkchen bei dem Paar, das du auslassen möchtest. Der sichtbare Chat bleibt erhalten.
4. Überprüfe die Auswahl und sende deine Frage erneut. Im [Chatbericht](tools.md#chatverlauf-und-bericht) kannst du die tatsächlich mitgesendeten Beitragsnummern nachvollziehen.

## Speichern und Wiederherstellen

### Vor dem Zusammenführen eine Kopie sichern

Bei einem Speicherkonflikt öffnest du die **Prozesslandkarte → Stände vergleichen**. Lade über **Aktuelle Karte sichern** eine Kopie deiner offenen Änderungen herunter, bevor du den anderen Stand übernimmst. Die App ersetzt die aktuelle Karte erst nach deiner Bestätigung. Sie führt die Stände nicht automatisch zusammen.

### Überlappende Änderungen auflösen

Öffne in der Prozesslandkarte **Stände vergleichen → Zusammenführen prüfen**. Änderungen an unterschiedlichen Einträgen lassen sich direkt kombinieren. Bei Überschneidungen kannst du die [Unterschiede anzeigen und pro Eintrag eine Fassung wählen](architecture.md#konflikte-und-speicherplatz). Prüfe die Vorschau, lade bei Bedarf eine Kopie herunter und wähle **Zusammengeführte Karte speichern**.

### Mit einem offenen Entwurf erneut anmelden

Wähle oben **Erneut anmelden**. Melde dich im neuen Tab an, schließe ihn nach der Bestätigung und wechsle zum ursprünglichen Tab zurück. Dort bleibt der Entwurf erhalten. Fehlende Kataloge werden wieder geladen. Falls der Hinweis noch sichtbar ist, wähle **Anmeldung prüfen**. Wiederhole eine fehlgeschlagene Prüfung oder Speicherung selbst.

### Nach einem Verbindungsabbruch weiterspeichern

Wenn die Verbindung abbricht, lass den Entwurf geöffnet und prüfe das Monitoring in einem neuen Tab. Klicke im unveränderten Entwurf erneut auf **Speichern**. Hat der Server ihn schon gespeichert, erhältst du dieselbe Policy und Version zurück. Wurde die Policy zwischenzeitlich geändert oder gelöscht, öffne **Zur aktuellen Liste** oder arbeite bewusst mit einer Kopie weiter. Nach einem Neuladen prüfst du zuerst die Liste. Die Kennung für den erneuten Versuch gilt nur für den unveränderten Entwurf im offenen Tab.

### Eine Störung eingrenzen

Klicke im **Monitoring** auf einen Dienst. Die Tabelle zeigt dessen Endpunkte. Mit **Messwerte herunterladen** sicherst du die letzten 60 Messungen je Endpunkt als JSON ohne Modellnamen, Fehlertexte und lokale Prozessdaten. Wenn die Aktualisierung fehlschlägt, bleiben die letzten gültigen Werte mit Zeitstempel sichtbar.

[Zurück zu den ersten Schritten](../README.md#erste-schritte) · [Architektur und Grenzen](architecture.md) · [Testanleitung](testing.md)
