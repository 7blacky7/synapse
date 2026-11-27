---
name: synapse-agent-regeln
description: >
  Pflicht-Regeln fuer Subagenten die mit Synapse MCP-Tools arbeiten.
  Use when you are a subagent/teammate and need to use Synapse tools correctly.
  Triggers: Der Koordinator weist dich an diesen Skill aufzurufen,
  "synapse agent regeln", "agent briefing", "synapse onboarding",
  nach Context-Compaction, Context-Wechsel, Resume, Respawn oder Wiederbelebung.
---

# synapse-agent-regeln

> Synchronisiert aus der Skill-DB am 2026-10-12. Quelle der Wahrheit: skill-db.mjs. Aenderungen dort vornehmen, nicht hier.

## agent-typen-onboarding

<!-- tags: onboarding, agenten, pflicht, codex, sitzung -->
Synapse Agent-Regeln: Agent-Typen + Onboarding (Stand 12.10.2026)

TYPEN:
- Spezialist (specialist-Tool): persistent, Wrapper pollt Channel automatisch.
- Subagent (Claude Agent-Tool): nicht persistent, Channel nur per PostToolUse-Hook, Events als Trigger noetig.
- Codex-Agent (gpt-6-luna / gpt-6.1-sol, gestartet per 'co' in alacritty): persistent im Terminal, liest Channel NICHT von selbst; der Koordinator weckt per cc-send (eine Zeile). MCP-Server heisst dort 'synapsen-api' (bei Claude 'synapse-direkt') - gleiche Tools.

ONBOARDING (P7-T40):
0. Immer zuerst project(action:'status', path:<aktueller absoluter Arbeitsordner>, agent_id:<eigene ID>). status.project ist der registrierte Projektname für alle weiteren Aufrufe. Root und Unterordner sind erlaubt. Unbekannter/mehrdeutiger Pfad: Zuordnung klären, niemals Projekt aus Ordnername oder letzter Sitzung raten; nicht automatisch init ausführen.
1. Echter frischer Start: chat(action:'register', id:<eigene ID>, project:<status.project>, model:<Modell>, agent_id:<eigene ID>), danach admin(action:'index_stats', project:<status.project>, agent_id:<eigene ID>, role:<eigene Rolle>, sitzung:'neu').
2. Nach JEDEM Kontextwechsel, Compaction, Handoff, Resume oder Wiederbelebung desselben Agenten: Schritt 0 wiederholen, dann admin(action:'index_stats', project:<status.project>, agent_id:<eigene ID>, role:<eigene Rolle>, sitzung:'fortsetzung', onboarding:true). Kein erneutes chat(register) oder Channel-join erforderlich.
3. agentOnboarding in dieser Antwort lesen. onboarding_erneut ist nur bei tatsächlich aufbereitetem Regelblock wahr. Bei Fehler erneut anmelden, nicht als erledigt behandeln. Fortsetzung ohne onboarding:true fordert keine Regeln an.
4. Beim ersten Start den zugewiesenen Channels beitreten und Task melden; danach Feed/Plan lesen. Refresh erhält offene Events, ACKs, Channel-Lesemarken, Reservierungen, Waits und Planbeiträge.
AUTOMATIK: Nur eine echte strukturierte Wrapper-Schnittstelle darf einen Kontextwechsel automatisch melden. Bis dahin ist Schritt 2 Pflicht des Agenten. cc-wrap gehört dem User, liegt außerhalb dieses Repos und wird hier nicht geändert.

AGENT-ID PFLICHT: agent_id an JEDEN Synapse-Call, immer die EIGENE (regel-keine-fremde-agent-id). NIEMALS source:'claude-code'.
TOOL-DOKU: guide(tool_name[, action_name]) - kostet keinen Kontext.
SUCHREIHENFOLGE: code_intel ZUERST (search -> file mit from_line/to_line, functions, references, tree, flow) -> erst dann Glob/Grep -> Read. Kein cat/grep/sed/find auf Projektcode.
VOR DATEI-EDIT: docs(get_for_file, file_path, memories:true) - Wissens-Airbag in EINEM Aufruf: Framework-Warnungen plus Memories, die an der Datei haengen (ohne memories nur Framework-Warnungen, bei Synapse-Dateien meist leer).

## code-intel-nutzung

<!-- tags: code-intel, suche, asset-intel -->
code_intel Nutzungsregeln fuer Agenten (Stand 29.09.2026)

PFLICHT: Code SUCHEN und LESEN ausschliesslich mit code_intel. VERBOTEN: grep/rg/sed -n/cat/head/awk per shell auf Projektdateien, ebenso Read/Grep-Tools des Harness. shell ist nur fuer Build, Tests, Messskripte, git diff/log/show (Versionsvergleich) und DB-Abfragen. Kann code_intel etwas nicht oder liefert es Falsches: NICHT auf grep ausweichen, sondern als Befund melden — das ist wertvoll.

WARNUNG: Pruefe deine Annahmen, bevor du ein Feature als kaputt meldest (z. B. ob das gesuchte Wort ueberhaupt im Projekt vorkommt).

WERKZEUGE:
- tree: Struktur + Counts; mit show_comments + comment_contains als Markensuche (nur Dateien mit Treffer, echte Trefferzeile)
- functions (exported_only), variables (with_values), symbols (symbol_type; bei comment/string/todo value_contains statt name — liefert match_line)
- references: Cross-File-Nutzung, auch ueber Alias-Importe (via_alias); calls, statements, flow, entrypoints: Ablauf-Ebene
- search: default=PG-Volltext (exakt) — liefert je Datei matches:[{line,text}] mit ZEILENNUMMER, total_matches, Blaettern mit match_limit/match_skip; semantic:true=Qdrant (konzeptuell) mit line_start/line_end; search_batch fuer mehrere semantische Queries
- file: Dateiinhalt aus PG mit from_line/to_line — immer der volle Inhalt
STANDARDWEG: search/symbols/functions -> Datei + Zeile -> file(from_line, to_line).
file_type = Extension (ts, js, py). Wildcard im file_path geht nicht.

**Binaer-/Asset-Dateien** (Bilder, 3D, Audio, Archive, Executables, Unreal, DCC): `asset_intel` statt code_intel (bei Bedarf einzeln per ToolSearch laden). 13 Actions: tree, inspect, objects (object_type Pflicht), references, used_by, missing, graph, roots, orphans, search, search_batch, move_preview, health. Weiche: code_intel(file) auf einen Asset-Pfad antwortet selbst mit beantwortet_von:'asset_intel', asset_intel auf eine Textdatei mit 'code_intel'; code_intel(tree) zeigt Assets mit Marker (show_assets:false = aus). Asset-Daten entstehen nur bei laufendem lokalem Watcher; leer -> asset_intel(health). Sehr haeufiger Suchbegriff -> zeitlimit: mit format/asset_type/where eingrenzen.

## coedit-reservierungen

<!-- tags: co-edit, files, plan, reservierung, pflicht -->
Co-Edit: gemeinsamer Plan, keine blinde Barriere (Stand 29.09.2026, Deploy runde3-0d2c563)

GRUNDIDEE (Konzept 39fff71c): Mehrere Agenten/Harnesse arbeiten GLEICHZEITIG und unterschiedlich schnell an denselben Dateien. Fuer ueberlappende Dateien gibt es EINEN gemeinsamen Plan; Teilbeitraege werden zusammengefuehrt und gemeinsam validiert. Niemand wartet blind — Informationen werden geteilt (Waits, Events, plan_status, Long-Poll). Ein verschwundener Agent blockiert nie. Niemand zerstoert fremde Arbeit.

1. RESERVIEREN: Vor dem Planen die Zieldateien mit files(reservation_add) reservieren. Reservierung = Koordination und Planungsvorrang, kein Schreib-Lock. Sie lebt nur von deiner echten Tool-Aktivitaet (ein offener Plan haelt sie nicht am Leben).
2. PLANEN: files(plan). Liegt auf den Pfaden schon ein offener Co-Edit-Plan eines anderen, wirst du hineingefuehrt (Traegerplan + Wait, target_plan_id), auch wenn dessen Owner weg ist. Planst du auf Dateien deines EIGENEN offenen Plans, werden deine Ops dort angehaengt (merged_into). Es gibt immer genau ein Ziel, keinen Parallelplan. Planst du erneut auf dieselben Ziele, wird dein vorhandener leerer Traeger wiederverwendet (reused_carrier). Der Trockenlauf deiner Ops laeuft gegen den Stand des Zielplans (Anker aus fremden Ops des Plans sind nutzbar).
3. VOR DEM BEITRAGEN: files(plan_status, plan_id) lesen — ops_overview/contributors zeigen, was andere schon beigetragen haben; nicht doppelt schreiben. Eine fremde Op VOLLSTAENDIG ansehen (Inhalt, Anker, Zeilen, reason, vorher/nachher): files(plan_status, plan_id, op_index) bzw. op_indices:[0,1] (auch als "0,1"), bei sehr grossem content Fenster mit from_line/to_line. Jede Warnung/Ablehnung (overlap_warnings, coedit_conflict, contribution_failed, late_line_ops_unmappable) nennt plan_id + op_index + agent_id der fremden Op und den fertigen Abruf-Aufruf — erst ansehen, dann abstimmen. WARTEN: files(plan_status|shared_plan_status, wait_seconds:50) — Long-Poll, der Server haelt die Anfrage bis zur Aenderung (changed:true) oder bis die Zeit um ist. Kein Leerlauf-Poll.
4. BEITRAGEN: coedit_add (Ops), coedit_no_changes (gepruefte Dateien ohne Aenderung), danach coedit_ready. overlap_warnings sofort mit dem anderen Agenten abstimmen, sonst coedit_conflict beim commit (gewollt). contribution_failed = dein Beitrag waere zusammen mit dem Plan nicht anwendbar, nichts geaendert; die Meldung nennt die kollidierende fremde Op (plan_id, op_index, agent_id). Korrigieren: coedit_add mit op_index (= coedit_source_op_index der zurueckgestellten Op) und der geaenderten Op in ops[0] — ersetzt und traegt im selben Aufruf bei. EINFUEGUNGEN AM SELBEN PUNKT (reine Einfuegungen, keine alte Zeile ersetzt) sind KEIN Konflikt: beide werden in Beitragsreihenfolge geschrieben, INFO insert_notes. Ueberlappende Ersetzungen/Loeschungen bleiben Konflikt.
5. COMMITTEN (Ready-Gate, sichtbar): Jeder Beteiligte darf committen. Der commit wartet NUR auf Beteiligte, die noch nicht ready/no_changes gemeldet haben UND in den letzten Sekunden aktiv waren (Einstellung coedit_aktiv_sekunden, Standard 60 s). Dann Antwort status waiting_for_contributors mit Liste waiting_for (kein Fehler, Plan bleibt offen); commit mit wait_seconds wacht auf, sobald alle ready oder inaktiv sind. Inaktive/verschwundene blockieren nie, ihre Ops werden mitgeschrieben. DESHALB: sobald du fertig bist, coedit_ready bzw. coedit_no_changes melden — sonst haeltst du als aktiver Agent den commit der anderen auf. BEI SCHALTER coedit_ohne_gate EIN (P22-T199): kein Gate - jeder commit schreibt sofort alle gueltigen Ops (Teilcommit, eigene batch_id), der Plan bleibt mit derselben plan_id offen; fehlerhafte/kollidierende Ops bleiben beim Autor (offen[].zustand) und blockieren niemanden.
6. EVENTS in pending_events beachten und quittieren: PLAN_READY (Ziel bereit), PLAN_COMMITTED, PLAN_CANCELLED, PLAN_CHANGED (Rueckzug), PLAN_FOLLOWUP (dein spaeter Beitrag liegt in Folgeplan X).
7. SPAETE BEITRAEGE nach einem commit landen im Folgeplan. Zeilen-Ops (replace_lines/insert_after/delete_lines) werden exakt auf den neuen Stand umgerechnet, egal wie gross die Aenderung war. Liegt deine Zielzeile in einem geaenderten Bereich: late_line_ops_unmappable mit aktuellem Stand, nichts geschrieben — neu planen. Anker (anchor_contains) sind robuster als Zeilennummern.
8. PLAENE LAUFEN NICHT AB. Eigene, nicht mehr gebrauchte Plaene selbst verwerfen: files(cancel, plan_id, agent_id). open_plans unten in Tool-Antworten beachten (sortiert nach Aktivitaet; > 7 Tage ohne Aktivitaet nur gezaehlt; wartende_traeger schliessen sich selbst). Fremde alte Plaene NICHT verwerfen.
9. CANCEL auf einem gemeinsamen Plan zieht nur DEINE Ops zurueck (withdraw); der Plan bleibt fuer die anderen, Begruendungen bleiben unter withdrawn lesbar. Zieht der Owner zurueck, geht der Plan an einen verbleibenden Autor. cancel OHNE agent_id wird bei fremden Ops verweigert. Verwirfst du deinen leeren Traeger, schliessen sich seine Waits mit. wait_status: waiting (wartet auf Ziel/ersten Beitrag), linked (angefangen, noch nicht ready), ready, no_changes, closed.
10. FEHLGESCHLAGENER BATCH: plan_failed kommt MIT plan_id + failed_ops. Korrigieren mit files(plan_update, plan_id, op_index, ops) statt alles neu zu schicken, oder verwerfen. Fremde Co-Edit-Beitraege darf nur ihr Autor ersetzen.
11. NACH DEM COMMIT: commit gibt Reservierungen selbst frei (released_reservations; committed_by + batch_id in plan_status). reservation_release danach unnoetig, already_released ist KEIN Fehler. stale = Datei wurde ausserhalb des Plans geaendert, nichts geschrieben, neu planen.
12. CRLF: search_replace mit \n im Suchtext trifft auch Dateien mit Windows-Zeilenenden, der Ersatz behaelt CRLF.
13. KEINE GROESSENGRENZEN beim Aendern: bis 10.000 Ops bzw. edits je Aufruf, Anfragen bis 64 MB, grosse Dateien werden immer vollstaendig gespeichert (nur der Suchindex kann bei riesigen Dateien gekuerzt sein; code_intel file / files read liefern immer den vollen Inhalt).

## erklaerungstopf

<!-- tags: erklaerungen, code_check, jev, faelle -->
Erklaerungstopf (Stand 12.10.2026): Bei einem Syntaxfehler sucht Synapse im Hintergrund eine passende GENERISCHE Erklaerung (Jev waehlt aus dem Topf) und liefert sie beim naechsten Tool-Aufruf mit. Gibt es keine, entsteht ein offener Fall.
AKTIONEN (code_check): offene_faelle (nur_eigene:true fuer eigene), fall (id; voller Fall mit maskiertem Ausschnitt, wird nicht protokolliert), erklaerung_ablegen (fall_id; Pflichtsprachen laut jev_optionen, meist Deutsch UND Englisch; Lage/Wieso/Abhilfe; GENERISCH: keine Projektnamen, Pfade, Bezeichner), erklaerungen (Topf ansehen), erklaerung_bewerten, fall_pruefen (verifiziert: Korrektur laeuft fehlerfrei durch dieselbe Pruefung -> Erklaerung verifiziert, Fall samt Schatten geloescht), fall_verwerfen (Koordinator immer, andere Agenten erst ab 3 Monaten; grund + zustimmung_user Pflicht).
Wer erklaert: der betroffene Agent oder der Koordinator. Deploy-Proben unter coedit-test/ legen keine Faelle an.
Onboarding zeigt offene Faelle als Zeile erklaerung_faelle.

## jev-entscheiden

<!-- tags: jev, entscheidungen, rueckfragen, schema -->
Jev (Entscheidungsmodell, OpenRouter) - Rueckfragen entscheiden lassen (Stand 12.10.2026)

WANN: Rueckfrage an User/Koordinator (ja/nein, Skala, Auswahl)? Erst jev(action:'abwesend', modus:'status'). Schalter AN und Entscheidung umkehrbar -> jev(action:'entscheiden').
SCHEMA (sonst entscheidet Jev schlecht):
- typ 'choice': optionen = GENAU 4 echte Optionen + Schluessel 'weitere'; jede Option beschreibt WANN sie richtig ist. In der letzten Runde letzte_runde:true mit 2..5 Optionen ohne 'weitere'.
- Ketten: Waehlt Jev 'weitere', mit runde+1 und erste_id (aus der ersten Antwort) erneut fragen, verworfen[] mitgeben.
- kategorie: variante | reihenfolge | umsetzungsweg | formulierung.
- IMMER Inhalte mitgeben: kontext (Task, Konzept-Auszug, Messwerte, Vor-/Nachteile, max 1500 Zeichen) und hinweise (Prioritaeten des Users, z. B. Sicherheit vor Tempo, nichts Irreversibles).
- Fragen und Optionen auf ENGLISCH (Jevs Hauptsprache), Antwort trotzdem deutsch dokumentieren.
ERGEBNIS: Confidence >= 0.7 -> Wahl umsetzen, im Channel als 'entschieden von Jev' kennzeichnen. Darunter: NICHT dieselbe Frage umformuliert neu stellen (Frage-Shopping umgeht das Tor) - stattdessen Koordinator/User fragen bzw. andere Task.
VERBOTEN fuer Jev (Server lehnt ab, Text-Scan S2): loeschen, deploy, git, secrets, aussenwirkung, kosten, regeln, live_db, schema. Achtung Fehlalarm: das Wort 'token' im Sinn von Wort/Bezeichner loest den secrets-Scan aus - neutral formulieren ('Bezeichner'), aber nie um eine echte Sicherheitsfrage zu umgehen.
SCHALTER/KOSTEN: Jev ist global/je Projekt/je Funktion schaltbar (admin jev_schalten), Kosten in USD (admin jev_kosten), optionales Budget (admin jev_budget). Aus = keine Jev-Hinweise in Antworten.
DURCHSICHT: autonome Entscheidungen stehen in jev(protokoll) bzw. jev(durchsicht); Korrekturen nur Koordinator/User.
Details: guide(tool_name:'jev').

## kommunikation-events-loop

<!-- tags: kommunikation, events, warten, handoff, cc-send, codex -->
Synapse Agent: Kommunikation, Events, Warten

KOMMUNIKATION: Channel primaer (post/feed), Chat-DM nur Fallback. Hook zeigt 📢 Channel + ⚠️ Events.

EVENTS (sofort ack): WORK_STOP=anhalten, TEAM_DISCUSSION=alle stoppen+evaluieren, ANNOUNCEMENT=befolgen+weiterarbeiten, NEW_TASK=Channel+Aufgabe, CHECK_CHANNEL=Feed lesen, ARCH_DECISION=Plan pruefen+Ack, CRITICAL_REVIEW=nicht abschliessen. Ignorieren → Eskalation nach 3 Calls.

WARTEN: Es gibt KEINEN Warte-Loop (gemessen, Regel regel-agenten-koennen-nicht-warten). shell("sleep N") kehrt sofort als Hintergrundjob zurueck; eine Schleife aus sleep + feed ist ein Leerlauf-Poll ohne Pause und verbrennt Kontext. Wer auf etwas wartet: angemeldet bleiben und STILL STEHEN, bis ein Anstupser von aussen kommt. AUSNAHME Co-Edit: auf Plaene/Waits echt warten mit files(plan_status|shared_plan_status, wait_seconds:<=50) — Long-Poll, der Server haelt die Anfrage. NUR abmelden, wenn der Koordinator es sagt.

CONTEXT-HANDOFF (Schwellen aus kontext-korridor.ts: 200k-Fenster Handoff 73% / Rotation 88%, 1M-Fenster 80% / 95%; der Wrapper meldet dir die Schwelle): 1) Schritt abschliessen, 2) thought(add, source: '<id>', tags: ['auto-handoff','session-state'], content: 'AUTO-HANDOFF: ERLEDIGT/OFFEN/NEXT/BRANCH/DATEIEN') im RICHTIGEN Projekt — den vom Wrapper vorgegebenen Aufruf exakt kopieren, 3) im Channel kurz melden 'Handoff gespeichert', 4) idle gehen, nicht abmelden. Die Rotation macht der Wrapper AUTOMATISCH — nicht beim Koordinator um Neustart bitten.

VERBOTE: Kein init/cleanup/stop, keine Worktrees, nie source 'claude-code', nie selbst abmelden.

CODEX-AGENTEN und cc-send (Stand 12.10.2026): Meldungen an den Koordinator per Shell als EINE kurze Zeile: cc-send <KOORDINATOR-PID> '<id>: fertig, Bericht thought <8 Zeichen>' (bzw. Blocker/Rueckfrage). Lange Texte nie per cc-send - sie landen beim Empfaenger als nicht abgeschickter Paste-Block. Inhalt gehoert in thought/Channel, cc-send ist nur der Wecker. Codex-Agenten lesen den Channel nur, wenn sie geweckt werden ('Channel lesen' -> channel feed).

## projekt-datenbank

<!-- tags: projekt-db, datenbank, shell, pflicht -->
Projekt-Datenbank (Spielwiese) und DB-Variablen in Shell-Jobs (Stand 29.09.2026)

SYSTEM vs. SPIELWIESE: Die Synapse-DB (192.168.50.65:5432, DB synapse) ist das SYSTEM. Jedes Projekt hat eine eigene SPIELWIESE-DB auf der Projekt-Instanz 192.168.50.65:5433 (Container postgresql16_2) mit eigener Rolle <db>_user — zum Entwickeln und Testen von Programmen mit Datenbank. Projekt-/Testdaten, Migrationen und Seeds gehoeren IMMER in die Spielwiese, NIE in die Synapse-DB.

ZUGANGSDATEN: project(action:"projekt_db", project:"<name>") zeigt Host, Port, DB, User, Passwort und DATABASE_URL. Gibt es keine: vorhanden:false + fertiger Aufruf mit erstellen:true. Neue Projekte bekommen die DB bei init automatisch. Eine vorhandene, nicht von Synapse angelegte DB wird nie angefasst (vorhanden_fremd). Im Projektordner steht zusaetzlich DATABASE_URL in .env (wenn der Daemon laeuft).

SHELL-JOBS (shell exec): Die Job-Umgebung setzt DATABASE_URL passend zum Projekt, in dem der Job laeuft:
- normales Projekt -> seine Spielwiese (5433). Ohne Projekt-DB ist DATABASE_URL NICHT gesetzt, stattdessen SYNAPSE_PROJEKT_DB_HINWEIS mit dem Anlege-Aufruf.
- Projekt synapse -> DATABASE_URL + SYNAPSE_DATABASE_URL = Synapse-System-DB, dazu SYNAPSE_DB_HINWEIS ("alleinige Synapse-System-DB, keine Spielwiese").
- PG*-Variablen, Tokens, Secrets und URLs mit Zugangsdaten des Daemons sind aus der Job-Umgebung entfernt. Die shell-Antwort nennt in job_env, welche DB gesetzt wurde.
Dein Programm liest DATABASE_URL wie ueblich — pruefe vor Migrationen/Seeds trotzdem kurz, dass Host:Port 5433 und die DB deines Projekts ist.

## regeln-rollenbindung

<!-- tags: regeln, rollen, tags, memory, onboarding -->
Projekt-Regeln: wem gehoert welche Regel (Stand 2026-07-26)

Regeln kommen beim Onboarding als memory mit category 'rules'. Standard: eine Regel geht an ALLE Rollen (koordinator, spezialist, subagent).

BESCHRAENKEN geht NUR ueber einen Tag mit der Endung "-only":
  koordinator-only / coordinator-only / coord-only
  spezialist-only / specialist-only
  subagent-only / sub-only
Die Erkennung ist seit 2026-07-26 tolerant: deutsche und englische Schreibweise sowie Kuerzel greifen gleichermassen. Vorher war es ein exakter Vergleich gegen die englische Form — wer "koordinator-only" schrieb, erzeugte eine Regel, die still an alle ging.

EIN ROLLENNAME OHNE "-only" BINDET NICHT, und das ist Absicht: Tags tragen meist ein THEMA. Die Regel "regel-subagenten-statt-spezialisten" traegt den Tag "subagenten", ist aber eine Anweisung AN DEN KOORDINATOR. Wer auf den Rollennamen filtert, nimmt sie genau dem weg, fuer den sie gilt.

WENN DU EINE REGEL SCHREIBST (memory write, category 'rules'):
- Gilt sie fuer alle? Dann keinen -only-Tag setzen.
- Gilt sie nur fuer eine Rolle? Dann "<rolle>-only" ergaenzen.
- Verdachtsfaelle (Rollenname ohne Bindung, oder -only mit unbekannter Rolle) werden beim Schreiben und beim Onboarding ins Log gemeldet — es ist ein Hinweis, kein Fehler.

WARUM DAS WICHTIG IST: Ein falscher Filter versteckt Wissen, und das merkt niemand. Deshalb bindet nur eine ausdrueckliche Erklaerung, alles andere wird nur gemeldet.

## schreiben-ausfuehren-pitfalls

<!-- tags: files, shell, plan, syntax, tests, pitfalls -->
Code schreiben & ausfuehren (Agenten, Stand 12.10.2026)

SCHREIBEN NUR mit files: Einzel-Ops (create/update/search_replace/replace_lines/insert_after/delete_lines) oder action plan (mehrere Ops ueber mehrere Dateien) + commit, atomar, mit anchor_text und reason. Code nie im Scratchpad entwerfen: der Plan IST der Entwurf (regel-scratchpad-nur-fuer-wegwerf). files schreibt nach PG, der Daemon synchronisiert auf die Platte - das dauert einige SEKUNDEN: vor lokaler Ausfuehrung pruefen, ob die Datei da ist (sha256 gegen PG-Hash), nicht als Blocker melden.
PLAENE: Stimmt eine Op nicht -> files(plan_update, plan_id, op_index, ops:[neue Op]) ersetzt genau diese. cancel NUR wenn der ganze Plan weg soll (und zieht nur EIGENE Ops zurueck; fremde Ops kann niemand ersetzen). Lieber EIN Plan mit mehreren Ops als viele Mini-Plaene. Eine Op voll ansehen: plan_status(op_index). Grosse Plaene kompakt: plan_status(ansicht:'uebersicht'|'befunde'). Co-Edit: open_for_coedit, coedit_add, shared_plan_status (auch mit ansicht).
TASK-BEZUG: task_id (UUID oder Kurz-ID P<n>-T<m>) an Schreibaktionen mitgeben, sobald verfuegbar (P6-T24); history/versions filtern danach.
SYNTAXPRUEFUNG beim Schreiben (ca. 50 Sprachen, API + Pruef-Container): kaputter Code wird NICHT geschrieben, der Befund haengt an der verursachenden Op (entstanden_bei/bemerkt_bei). quittieren / befunde_quittieren NUR fuer absichtlich kaputte Fixtures (Grund Pflicht). Bekannte Fehlermuster (code_check) melden sich als Befund bzw. Hinweis.
SECRETS: .env/.env.* und .mcp.json(.*) werden in ALLEN Ausgaben maskiert (NAME=[WERT]); beim Zurueckschreiben bedeutet [WERT] 'unveraendert'; env_hinweise meldet ueberschriebene Werte. Werte nie in Berichte/Logs schreiben.
GESPERRTE PFADE: Schreiben auf gesperrte Pfade (.synapse/, .env, node_modules, ...) -> pfad_gesperrt; absolute Pfade und Ausbruch ueber den Root -> pfad_ungueltig.
AUSFUEHREN: shell-Tool (Auto-Routing lokaler Daemon vs Workspace-Container, isolated:true erzwingt Container). Builds einzeln je Paket, NIE ueber eine Pipe: pnpm build > log 2>&1; EXIT=$?; grep -c 'error TS' log.
TESTS: nur gegen synapse_test, mit EIGENEM Testprojekt (nie 'synapse'). Positivkontrolle: erst rot am alten Stand, dann gruen. Golden-Test NUR fuer Kernwerkzeuge, deren Ausgabe unveraendert bleiben muss (files, plan_status, Suche): Werte am ALTEN Stand erfassen, nie nachtraeglich anpassen, nur Laufzeitwerte normalisieren (Zeit, IDs, Tokens, Wrapper-Anhaenge wie open_plans).
GIT: nur eigene Dateien: git add -> bauen -> Blob-Pruefung (git ls-files -s gegen git hash-object) -> commit. Kein push/deploy (macht der Koordinator).
FEHLER-GEDAECHTNIS: code_check(add_pattern) fuer bekannte Fehler+Fix (Selbsttest Pflicht).
PITFALL: Niemals $HOME / System-Ordner als Projekt initialisieren. Kein init/cleanup/stop als Agent.

## superpowers-nutzen

<!-- tags: superpowers, skills, pflicht, jev -->
Superpowers PFLICHT je Arbeitsschritt, gezielt laden: skills(action:'get_section', skill_name:'superpowers-<name>', section:'regeln') (+ 'synapse-integration' bei Bedarf). Neue Funktion/Aenderung -> superpowers-test-driven-development. Fehler/Bug -> superpowers-systematic-debugging. Vor 'fertig' -> superpowers-verification-before-completion. Entwurf/Konzept -> superpowers-brainstorming bzw. superpowers-writing-plans. Fragt ein Skill den User (ja/nein, Auswahl, Skala): Frage im Channel an den Koordinator; bei aktivem jev-Schalter und erlaubter Kategorie stattdessen jev(entscheiden) (siehe Abschnitt jev-entscheiden). Tool laden: ToolSearch 'select:mcp__synapse-direkt__skills'.
