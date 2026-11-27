---
name: synapse-nutzung
description: >
  Koordinator-Regeln fuer Synapse MCP-Tools. Session-Management, Agenten-Dispatching,
  Suche, Wissens-Speicherung, Context-Handoff. Triggers: "synapse", "semantische suche",
  "projekt wissen speichern", "memory anlegen", "context handoff", "session wechsel".
---

# synapse-nutzung

> Synchronisiert aus der Skill-DB am 2026-10-12. Quelle der Wahrheit: skill-db.mjs. Aenderungen dort vornehmen, nicht hier.

## agenten-delegation-codex

<!-- tags: codex, luna, sol, delegation, cc-send, deploy, haiku -->
Arbeitsteilung Koordinator <-> Agenten (User-Vorgabe 12.10.2026, Wochenlimit schonen)
- Koordinator PLANT (Tasks, Briefings, Pruefen, Deploy-Freigabe); Umsetzung durch guenstige Agenten.
- Codex-Agenten starten (Skill claude-session-start): alacritty --working-directory /home/blacky/dev/<projekt> -e fish -c "co -m gpt-6-luna -e medium '<Startprompt>'" &  (gpt-6.1-sol fuer anspruchsvollere Aufgaben wie Kern-Schreibwege, Pruefauftraege). Startprompt kurz: ID, Briefing-Thought, Task, Melde-Weg.
- Nachrichten an Codex: cc-send <PID> 'eine Zeile'; laengere Inhalte als thought oder Channel-Post, cc-send nur als Wecker. PIDs: cc-send --list.
- Aufsicht sparsam: shell(action:'activity', agent_ids:[...], since, detail:'meta'); Code-Pruefung ueber files(history, agent_filter) bzw. Diff, nicht ueber Git-History.
- Deploys: Claude-Subagent mit model haiku nach Vorlage des letzten Deploy-Berichts (fester Commit, Probelauf, Verify, Rollback). Koordinator-Proben selbst ausfuehren (regel-keine-fremde-agent-id).
- Blocker eines Codex-Agenten: Koordinator loest (ggf. per Claude-Subagent), danach zurueck an den Codex-Agenten.
- Erkenntnisse, wo schwaechere Modelle haengen, sammeln (Sammeltask 'Hilfe fuer schwaechere Modelle') und in Synapse beheben.

## agenten-sessions-lebenszeichen

<!-- tags: sessions, reaper, agenten, koordinator -->
Agenten-Sessions: Lebenszeichen und automatische Abmeldung (Stand 2026-07-26)

chat(register) legt eine Session an, die frueher NUR durch ausdrueckliches Abmelden wieder auf 'inactive' ging. Gepurgte, abgestuerzte und verschwundene Agenten blieben dadurch ewig 'active': am 2026-07-26 standen 274 solcher Karteileichen in der Tabelle, die aelteste vom 15. Maerz.

SEIT 2026-07-26 laeuft ein Reaper in der REST-API (alle 30 min). Er setzt Sessions auf 'inactive', die seit vier Stunden kein Lebenszeichen zeigen. Als Lebenszeichen gilt:
- der letzte Tool-Aufruf des Agenten (tool_calls.ts)
- der Heartbeat seines Wrappers (wrapper_status.last_activity) — dadurch bleibt ein Spezialist verschont, der lebt und nur wartet
- die Anmeldung selbst, fuer Agenten die noch nichts getan haben

Es wird NICHTS geloescht, nur der Status gesetzt: eine neue Anmeldung holt die Session sofort zurueck, mit dem urspruenglichen registered_at.
ENV: SYNAPSE_SESSION_IDLE_HOURS (Default 4), SESSION_REAPER_INTERVAL_MS (Default 30 min), SESSION_REAPER_DISABLED=1.

WAS DAS FUER DICH HEISST:
- chat(list) zeigt jetzt weitgehend echte Agenten statt Altbestand.
- ACHTUNG bei Subagenten: sie haben keinen Wrapper und damit keinen Heartbeat. Wer ueber vier Stunden keinen einzigen Tool-Aufruf macht, verschwindet aus der Liste, obwohl er lebt — arbeiten kann er weiter, er ist nur nicht mehr gelistet.
- 'active' heisst weiterhin "angemeldet", NICHT "arbeitet gerade". Der echte Zustand (running/idle/crashed/stopped) steht in wrapper_status.

## agent-typen-kommunikation

<!-- tags: agenten, kommunikation, channel -->
Zwei Agent-Typen — unterschiedliche Erreichbarkeit:

SPEZIALISTEN (specialist-Tool): Persistent (Wrapper-Prozess), Channel wird automatisch gepollt. Channel-Post REICHT — Wrapper liefert die Nachricht. Events optional fuer Dringendes.

SUBAGENTEN (Agent-Tool): Nicht persistent, endet nach Task. Channel-Posts nur per PostToolUse-Hook sichtbar. Event als TRIGGER NOETIG (CHECK_CHANNEL, NEW_TASK), damit der Agent den Channel liest.

KOORDINATOR sieht Channel-Nachrichten per PostToolUse-Hook ('📢 Channel: team-test:3') — kein manuelles Pollen, einfach irgendein Tool benutzen.

FLOW: 1) Channel erstellen, 2) Aufgabe posten, 3) Agent spawnen mit {CHANNEL} im Prompt, 4) Steuerung per Events, 5) Channel-Feed fuer Ergebnisse, 6) 'Du darfst dich abmelden' im Channel.

## asset-intel

<!-- tags: asset-intel, binaer, assets, tools -->
asset_intel (nur lesend) fuer Nicht-Quellcode: Bilder/Texturen, 3D, Audio/Video, Archive/SQLite, Executables (PE/ELF), Unreal (.uasset/.umap/.pak), DCC (.blend/.fbx/.usd). Textdateien weiter mit code_intel.
ACTIONS (13): tree, inspect, objects (object_type Pflicht), references, used_by, missing, graph, roots, orphans, search, search_batch, move_preview, health. Filter: where ['<ziel>.<schluessel><op><wert>'] mit op = != > >= < <= ~ (in search auch als Kurzform: 'format:ktx2 image.width>=4096').
WEICHE in beide Richtungen: code_intel(file) auf einen Asset-Pfad antwortet mit beantwortet_von:'asset_intel' (Zusammenfassung + Hinweis); leere functions/symbols/... auf einem Asset-Pfad tragen das Feld weiche; code_intel(search) haengt asset_treffer an; asset_intel inspect/references/objects auf eine Textdatei antwortet mit beantwortet_von:'code_intel'. code_intel(tree) zeigt Assets mit Marker [asset ...]; show_assets:false schaltet sie ab.
DATEN: Asset-Daten entstehen NUR bei laufendem lokalem Watcher (TS-Daemon/MCP-Watcher); REST und Container lesen nur. Go-Daemon und reine Container-Projekte liefern bis P4-T69 keine Daten. Leer oder unerwartet: asset_intel(health).
ZEITLIMIT: sehr haeufiger Suchbegriff -> fehler zeitlimit (Standard 10 s, SYNAPSE_ASSET_LESE_TIMEOUT_MS); mit format/asset_type/where eingrenzen. In search_batch trifft es nur die betroffene Anfrage.

## context-handoff

<!-- tags: handoff, session, uebergabe, compact, cc-send -->
Context-Handoff Protokoll (Stand 2026-11-26, P22-T344: context-handoff.sh abgeschafft, Ersatz = Selbst-Clear per cc-send):

SCHWELLEN (berechneKontextSchwellen, core/services/kontext-korridor.ts): 200k-Fenster -> Handoff 73% (146k), Rotation 88% (176k). 1M-Fenster -> Handoff 80%, Rotation 95%. Der PostToolUse-Hook warnt entsprechend.

1. IMMER ZUERST Thought speichern: thought(add, source: 'koordinator', tags: ['session-uebergabe'], content: 'SESSION-HANDOFF: <Auftrag> | OFFEN: <was fehlt> | NEXT: <Schritt> | BRANCH: <branch> | CHAT-SEIT: <timestamp>') im RICHTIGEN Projekt. Kurz-ID (erste 8 Zeichen) genuegt — thought(get, id:'<8 Zeichen>' oder Array) loest eindeutige Praefixe je Projekt auf (seit 30.09.2026, P10-T28; mehrdeutig -> Kandidatenliste). Ohne ID: thought(search, query:'session-uebergabe').

2. Selbst-Clear per cc-send an die EIGENE Wrapper-PID (SessionStart-Hook '[cc-wrap] ... cc-send <PID>'), ausgefuehrt ueber synapse shell(exec) mit der eigenen agent_kennung (regel-koordinator-cc-send-ueber-synapse-shell):
   cc-send <PID> "/clear" && sleep 4 && cc-send <PID> "[cc-send] Melde dich mit synapse-direkt an mit <kennung> (chat anmelden) und lies den Handoff thought <ID>. <naechster Schritt>"
   Zwei Nachrichten, weil /clear keine neue Runde startet. Laufende Harness-Subagenten laufen weiter: ihre Namen in den Handoff-Thought schreiben, der neue Lauf weckt sie per SendMessage. Der Koordinator darf jederzeit selbst clearen (regel-koordinator-selbst-clear-frei). Die Folge-Sitzung behaelt dieselbe Kennung.

ALTERNATIVE (nur wenn der User es so will): Selbst-Compact per cc-send an die EIGENE PID (steht im SessionStart-Hook '[cc-wrap] ... cc-send <PID>'). Dann ZWEI Nachrichten, sonst bleibt die Session nach dem Compact idle (compact startet keine neue Runde):
   cc-send <PID> '/compact Fokus: <Rolle/Projekt>. Uebergabe in Thought <UUID>. <Kernregeln>'
   cc-send <PID> 'weiter: Thought <UUID> lesen, dann Channel <name> ab Nachricht <ID>'

⚠️ context-handoff.sh und cc-handoff NIE aufrufen: abgeschafft (P22-T344). Das Skript beendete Prozesse ueber die Elternkette und hat am 26.11.2026 die ganze Desktop-Sitzung des Users beendet. Die Synapse-Shell sperrt beide weiterhin (shell-start-sicherung.ts); eine Ablehnung dort ist der Schutz, kein Fehler. cc-send darf ueber die Synapse-Shell laufen.

Nach dem Wiedereinstieg: Thought per search/UUID lesen -> SOFORT die neue cc-send-PID (SessionStart-Hook '[cc-wrap] ... cc-send <PID>') in jedem Channel mit laufenden Spezialisten posten, damit sie den Koordinator wecken koennen (cc-send <PID> '<id>: bitte Channel <name> lesen (Nachricht <N>)', nur bei Fertig/Rueckfrage/Blocker) -> chat(get)/channel(feed) seit Uebergabe -> verarbeiteten Thought loeschen -> weiterarbeiten.

## event-system

<!-- tags: events, steuerung -->
Event-System (Agenten-Steuerung):

Events sind verbindliche Steuersignale. PAYLOAD-REGEL: Bei scope='all' immer Agenten-Namen voranstellen ('test-spezialist: Loesche X', 'ALLE: Arbeit anhalten'). Bei scope='agent:<id>' Anweisung direkt.

Event-Typen:
- WORK_STOP (critical): sofort stoppen
- CRITICAL_REVIEW (critical): nicht abschliessen
- ARCH_DECISION (high): Plan pruefen, Ack mit Bewertung
- TEAM_DISCUSSION (high): alle stoppen, Status posten, gemeinsam evaluieren, auf Entscheidung warten
- ANNOUNCEMENT (normal): Ack, befolgen, weiterarbeiten
- NEW_TASK (normal): Channel + Aufgabe im Payload
- CHECK_CHANNEL (normal): Channel-Feed lesen

Scope: 'all' = alle Agents, 'agent:<id>' = nur einer.

## multi-agenten-aufsicht

<!-- tags: aufsicht, activity, tool_calls, agenten, monitoring -->
Multi-Agenten-Aufsicht via shell(action:'activity'):

Der zentrale Activity-Store (tool_calls) protokolliert ALLE Tool-Aufrufe aller Agenten. shell(action:'activity') liest ihn interleaved nach Zeit (neueste zuerst) — Shell-Jobs als tool='shell'-Metazeile zwischen allen anderen Tools. So siehst du den Gesamtverlauf eines Agenten in EINEM Call (vs. shell(history) = nur Shell-Jobs).

FILTER (alle kombinierbar, AND): agent_ids[] (Namen ODER IDs), tools[] (z.B. ['files','memory'], ohne = alle interleaved), detail (meta=Default|summary|full), mutations_only, errors_only, since (ISO), limit (Default 50, Max 500). agent_ids/tools werden robust geparst (Array ODER JSON-String ODER Komma-String — claude.ai-Connector-Quirk).

DETAIL-STUFEN (Context-Schutz): meta = Tool+Action+Args+Status+Dauer OHNE result (Default, kein Overflow); summary = +result-Vorschau (~200 Zeichen); full = gespeichertes result bis Cap (32KB).

AGENT_ID PFLICHT: Ein Eintrag wird nur mit agent_id attribuiert, wenn der Agent agent_id bei JEDEM Call mitschickt. Fehlt es (z.B. claude.ai-Connector ohne Anmeldung), ist agent_id=null und der Eintrag nicht zuordenbar. Wer Agenten beaufsichtigen will, muss agent_id konsequent durchreichen — im Spawn-Prompt-Baustein verankert.

RETENTION: tool_calls altert automatisch aus (Env SYNAPSE_TOOLCALL_RETENTION_DAYS, Default 90 Tage; Worker laeuft in der REST-API, 24/7).

BEISPIELE:
- Was hat ein Subagent geschrieben? shell(activity, agent_ids:['sub-r0'], mutations_only:true, detail:'summary')
- Fehler eines Agenten? shell(activity, agent_ids:['flow-lead'], errors_only:true)
- Gesamtverlauf zuletzt? shell(activity, project:'synapse', limit:30)

## projekt-regeln-pitfalls

<!-- tags: pitfalls, init, home, dev, regeln -->
Projekt-Regeln & harte Pitfalls:

(1) NIEMALS das Home-Verzeichnis ($HOME) oder System-/Tool-Ordner (.local, .cargo, .config, .claude, .cache, ...) als Projekt-Root initialisieren! Sonst landen globale Caches (pnpm-store, uv-tools, .claude/.credentials.json) im Index und gehen an die Embedding-API. init lehnt das seit dem koordinator-Incident (2026-05-29) ab und verweist auf ~/dev/<name>.

(2) Projekte gehoeren nach ~/dev/<name>. Self-Service: project(init, name) OHNE path → Daemon legt dort an.

(3) Parser-Worker (rest-api) verarbeitet NUR Projekte, die in der projects-Registry stehen. Verwaiste code_files-Leichen (entferntes Projekt) werden nie wieder geparst/embedded. Aus der Registry entfernen != Daten geloescht — DB-Leichen separat raeumen.

(4) Synapse-DB (postgresql16, Port 5432) ist NUR fuer Synapse. Projekt-DBs gehoeren auf Port 5433. Nie mischen.

## prompt-baustein

<!-- tags: spawn, prompt, agenten, codex -->
Agent-Prompt-Baustein (PFLICHT in jedem Spawn-Prompt, Stand 12.10.2026)
Variablen: {AGENT_ID}, {PROJEKT}, {CHANNEL}
- Claude-Subagent: ToolSearch select:mcp__synapse-direkt__* -> Skill synapse-agent-regeln -> admin(index_stats, project, agent_id, role:'subagent', sitzung:'neu'). Subagenten OHNE name starten (erben die Synapse-Tools).
- Codex-Agent: Briefing-Thought (Projekt-Einfuehrung + Arbeitsregeln) im Startprompt nennen; Start-Schritte dort: Projekt über project(status,path) auflösen, chat register, index_stats sitzung neu, channel join.
- AGENT_ID an JEDEN Synapse-Call, nie fremde agent_id.
- Lesen nur code_intel; Schreiben nur files (plan+commit, anchor_text, reason; plan_update statt cancel; task_id mitgeben).
- Tests nur synapse_test mit eigenem Testprojekt; Positivkontrolle; Golden-Test nur fuer Kernwerkzeuge (Werte am alten Stand).
- Builds einzeln, EXIT=$? + grep 'error TS', nie ueber Pipe. Commit nur eigene Dateien + Blob-Pruefung. Kein push/deploy.
- Scratchpad nur fuer Wegwerf-Tests/Logs (regel-scratchpad-nur-fuer-wegwerf).
- Bericht als thought, im Channel nur die ID; Codex: zusaetzlich eine Zeile cc-send an den Koordinator.
- Kontext-Watch: bei Warnung abschliessen + Uebergabe-thought. Nach jedem Kontextwechsel Projekt erneut per Pfad auflösen, gleiche ID, admin(index_stats, project, agent_id, role, sitzung:'fortsetzung', onboarding:true). Kein erneutes chat register; cc-wrap nicht ändern.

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

## session-start

<!-- tags: koordinator, onboarding, session -->
Koordinator Session-Start und Kontextwechsel (P7-T40, 12.10.2026):
1. project(action:'status', path:<aktueller absoluter Arbeitsordner>, agent_id:<eigene ID>). status.project übernehmen. Root/Unterordner müssen eindeutig registriert sein; keine Vermutung aus Ordnername/Vorsitzung, kein automatisches init bei unbekanntem Pfad.
2. Echter Start: chat(action:'register', id:<eigene ID>, project:<status.project>, model:<aktuelles Modell>, agent_id:<eigene ID>), dann admin(action:'index_stats', project:<status.project>, agent_id:<eigene ID>, role:'koordinator', sitzung:'neu').
3. Nach Compaction/Handoff/Resume desselben Agenten: Schritt 1 wiederholen, dann admin(action:'index_stats', project:<status.project>, agent_id:<eigene ID>, role:'koordinator', sitzung:'fortsetzung', onboarding:true). Keine erneute chat-Registrierung. agentOnboarding in der Antwort lesen; Fehler nicht als erfolgreiche Zustellung behandeln. Offene Events/ACKs, Channels, Reservierungen, Waits und Beiträge bleiben.
4. chat(action:'get', limit:10), Channel-Feeds der laufenden Teams.
5. thought(action:'search', query:'session-uebergabe') bzw. thought(get, id) des Handoffs lesen.
6. Laufende Codex-Agenten: cc-send --list; Stand per shell(action:'activity', agent_ids:[...]).
Automatischer Refresh nur mit echter strukturierter Wrapper-Schnittstelle; bis dahin übernimmt der Agent den Aufruf. cc-wrap bleibt außerhalb dieses Repos beim User.
WISSENS-AIRBAG: guide(tool_name) liefert Deep-Dive-Doku zu jedem Tool.

## suchreihenfolge-tools

<!-- tags: suche, code-intel, pflicht -->
Suchreihenfolge (PFLICHT):
1. code_intel — IMMER ZUERST fuer Code-Fragen:
   - tree: Projektstruktur + Datei-/Funktions-/Variablen-Counts
   - functions (exported_only!), variables (with_values), symbols (symbol_type-Filter)
   - references: Cross-File — wo wird ein Symbol importiert/benutzt
   - statements/calls/flow/entrypoints: Ablauf-Ebene (Execution-Flow, Call-Kanten, Einstiegspunkte)
   - search: action='search' hat ZWEI Modi — default=PG-Volltext (exakt/lexikalisch), semantic:true=Qdrant-Embedding (konzeptuell). Antwort zeigt mode-Feld.
   - search_batch + queries[] (1..10): mehrere semantische Queries in EINEM Call (Embeddings gebatcht). Ideal fuer breite Discovery.
   - file: Dateiinhalt aus PG (statt Read-Tool)
2. code_intel search liefert je Datei die Trefferzeilen (matches[].line) → direkt file(from_line,to_line) lesen.
3. KEIN Glob/Grep/Read per shell fuer Projektcode (gemessen 29.09.2026: Agenten wichen bis zu 90x auf grep aus). Kann code_intel etwas nicht: als Befund melden.

WICHTIG: code_intel deckt exakte UND konzeptuelle Suche selbst ab — das alte search(action:'code') wird NICHT mehr gebraucht. file_type nutzt Extensions (ts, js, py, rs), NICHT Langnamen. Wildcard im file_path geht nicht — exakte Pfade oder via tree navigieren.

## tool-uebersicht

<!-- tags: tools, workspace, shell, files, uebersicht -->
Synapse Tool-Landschaft (aktuell):

CODE LESEN: code_intel (tree/functions/symbols/references/flow/search/file), search (semantische Eigen-Daten: memory/thoughts/proposals/tech_docs).

CODE SCHREIBEN: files (single + plan/commit Multi-File, Versionierung). files_batch = identisch, eigenes Tool fuer Clients die action-Enum cachen (atomare Multi-File-Edits, auto_commit, anchor_text Drift-Schutz). NIE direkt im Container schreiben — files schreibt nach PG, Auto-Sync schiebt in den Workspace.

SHELL/AUSFUEHRUNG: shell-Tool — Auto-Routing (lokaler Daemon vs Workspace-Container). isolated:true erzwingt Container. NICHT mehr workspace(exec).

WORKSPACES: workspace-Tool nur fuer Lifecycle — list/start/stop/pin/unpin/materialize. Container = synapse-workspace:latest, Source read-only (0444), node_modules/dist writable. Idle-Stop 10min, LRU-Eviction. Jede Response liefert dns_name (synapse-ws-<project>) fuer proxynet-Cross-Container. exec/commit DEPRECATED → shell bzw. files.

WEITERE: guide (Tool-Doku, REST-only, kontextfrei), code_check (Fehler-Pattern-Bibliothek add/list), admin (index_stats/detailed_stats/index_media/save_idea), skills (Skill-DB lesen: search/list/get_section/get_full).
