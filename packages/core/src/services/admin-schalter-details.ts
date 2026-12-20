/**
 * P22-T345 Punkt 4/5 (User 26.11.2026 "Details fuer Schalter semantisch durchsuchbar"): Detailbeschreibung je Produkt-Schalter
 * und je Einstellwert. Teil des eingebetteten Texts der Katalogsuche (admin-katalog-suche.ts dokText -> Qdrant admin_katalog).
 *
 * Aufbau je Schalter (automatisch, Wahrheit bleibt der Code-Katalog):
 *   - Ebenen: projekt/global; identitaet/agent/typ nur bei ziel-faehigen Schaltern (P22-T287, istZielFaehig).
 *   - Freigabe/Standard: schalterKatalogEintrag.
 *   - Wirkung: SCHALTER_WIRKUNG. BELEG: Ausblende-/Kontext-Schalter an der Lesestelle mit code_intel geprueft (Modul in Klammern);
 *     uebrige aus dem Katalogkommentar in agent-profil-schalter.ts (nennt Modul/Lesestelle). Grundsatz 07e01c38: Ausblende-Schalter
 *     wirken je Kennung einzeln und vollstaendig (linde 38335 und Folge); Pflichtrueckmeldungen und Steuersignale bleiben sichtbar (58cc83fc).
 * Neue Schalter tragen ihren Wirkungstext hier nach (sonst "Wirkung: nicht beschrieben").
 */
import { schalterKatalogEintrag } from './agent-profil-schalter.js';
import { istZielFaehig } from './agent-profil-schalter-ziel.js';

const JE_KENNUNG = 'Ausblende-Schalter: wirkt je Kennung einzeln und vollstaendig (ziel_ebene identitaet/agent/typ), ohne eingebaute Ausnahme. Immer sichtbar bleiben nach User-Entscheidung 58cc83fc nur Rueckmeldungen auf die eigene Handlung (Pflicht-Fehlermuster, werkzeug_regeln klasse pflicht, Syntax-/Erklaerungsfaelle) und Steuersignale (WORK_STOP, CRITICAL_REVIEW, TEAM_DISCUSSION, event_warning, env_hinweise).';

/** Wirkung je Schalter: betroffenes Tool, Antwortfeld, was der Agent danach (nicht) sieht. */
export const SCHALTER_WIRKUNG: Readonly<Record<string, string>> = {
  // --- Ausblende-/Kontext-Schalter (an der Lesestelle belegt) ---
  fs_hashes_ausblenden: `${JE_KENNUNG} files plan/plan_update/coedit_add/commit und fs_drift-Fehler: fs_pruefung ohne PG/FS-Hashes, auch bei Drift; bei gleich nur Kurzform (alle_gleich, Anzahl), sonst je Datei file_path/status/grund/was_tun; Feld hashes_ausgeblendet. Der Agent sieht keine Hashes mehr (file-fs-drift.ts fsPruefungFuerAntwort).`,
  tool_antworten_schlank: `${JE_KENNUNG}  shell exec stufe rueckfrage ohne Lage-Baum (lage, sicher, danach, trotzdem, bestaetigungsdaten; nachlesbar per shell get detail full) und werkzeug_regeln nur einmal je Sitzung (klasse pflicht immer). shell_activity (fremde Shell-Jobs) je Kennung ausblendbar, samt Zeitfenster. Nach User-Entscheidung fa8bacae bleiben open_plans immer sichtbar und code_intel-Antworten werden nie verschlankt (tool-antworten-schlank.ts).`,
  fall_skill_hinweis: `${JE_KENNUNG} Fehlerantworten aller Tools tragen beim ersten Auftreten je Sitzung und Skill das Feld fall_skill {name, abruf, ausloeser}; AUS = kein Fall-Skill-Hinweis, der Fehler selbst bleibt sichtbar (fall-skills.ts).`,
  shell_fremde_ergebnisse: `${JE_KENNUNG} shell exec bietet Ergebnisse fremder gleicher Jobs an statt neu zu laufen; AUS = keine fremden Ergebnisse im Hinweis (shell-hints.ts).`,
  task_pins: `${JE_KENNUNG} plan get (task_id) und gebundene Tasks in chat anmelden tragen pins {thoughts, dateiversionen, thought_ids, dateiversion_ids} und pins_debug; AUS = keine Pins (task-pins.ts).`,
  speicher_aehnlichkeit: `${JE_KENNUNG} thought/memory add prueft vor dem Speichern auf Aehnliches; Antwortfelder aehnlich[], aehnlich_debug, aehnlich_hinweis; AUS = keine Liste (speicher-aehnlichkeit.ts).`,
  speicher_aehnlichkeit_pruefen: `${JE_KENNUNG} Modus pruefen_vor_anlegen: bei aehnlichen Eintraegen wird erst nach bestaetigt:true angelegt (speicher-aehnlichkeit.ts).`,
  profil_antwortanpassung: `${JE_KENNUNG} Antworten nach Agentenprofil anpassen: Hinweise und Kontextstufe aus dem Profil (agent-token-tools.ts leseAntwortanpassungSchalter).`,
  tool_ausgabe_seiten: `${JE_KENNUNG} Seitengroesse aller MCP-Antworten aus dem Modellfenster der aufrufenden Kennung; groessere Antworten werden geteilt (mcp.ts fuehreToolsCallAus -> begrenzeAntwortFuerAgent).`,
  api_tool_ausgabe: `${JE_KENNUNG} API-Lauf: Werkzeugergebnisse je Aufruf auf einen Anteil des Modellfensters gekuerzt (api-tool-ausgabe.ts, Ziel = laufende API-Identitaet).`,
  runtime_tool_ausgabe: `${JE_KENNUNG} CLI-Tool-Ausgabelimits und enger Read-Guard der gestarteten Kennung (Daemon-Start daemon-jobs.ts).`,
  startkontext: `${JE_KENNUNG} Startkontext aus dem eigenen Verlauf wird bei jedem neuen Lauf eingespielt; AUS = Lauf ohne Verlaufs-Startkontext (agent-verlauf.ts baueStartkontext). Standard EIN.`,
  verlauf_uebergabe: `${JE_KENNUNG} Uebergabe aus dem Verlauf beim Wechsel der Runtime (hauptagent-verlauf.ts erzeugeVerlaufUebergabe).`,
  zwangs_pin: `${JE_KENNUNG} Pflicht-Memory an einem Pfadstamm: schreibende files-Ops darunter gesperrt bis memory read im Lauf (zwangs-pin.ts).`,
  tool_beschreibungen_kurz: `${JE_KENNUNG} tools/list mit kurzen Tool-/Parameterbeschreibungen statt Langtexten; Wissen steht in Fall-Skills (tool-beschreibungen-kurz.ts).`,
  tool_liste_je_verbindung: `${JE_KENNUNG} tools/list je Verbindung zugeschnitten (tool-liste-verbindung.ts).`,
  tool_antwort_ueberlauf: `${JE_KENNUNG} Antworten ueber antwort_max_bytes werden als Artefakt-Fortsetzung ausgelagert; Felder ueberlauf, artefakt_id, naechster_aufruf (artefakt tool_antwort_weiterlesen).`,
  // Die folgenden Schalter macht claude-linde je Kennung ziel-faehig (Koordinator 26.11.2026); die Texte beschreiben den Stand danach.
  warteschlangen_stau: `${JE_KENNUNG} Hinweisfeld warteschlangen_stau (gestaute Warteschlangen mit Grund und Diagnose) in Tool-Antworten; AUS = der Agent sieht keine Stau-Hinweise. Erhebung durch den Stau-Waechter (warteschlangen-waechter.ts).`,
  chat_get_eigene: `${JE_KENNUNG} chat get mit Ausweis liefert nur Nachrichten AN die eigene Identitaet bzw. den eigenen Namen; AUS = auch Broadcasts und fremde Nachrichten (chat-ausweis-lesen.ts). Standard EIN.`,
  agenten_entfernung: `${JE_KENNUNG} Als entfernt markierte alte Agenten (Schwelle agenten_entfernung_schwelle_tage, archiv-<datum>-<name>) verschwinden aus den Agentenlisten des Lesers; nichts geloescht; admin agenten_aufraeumen (agent-entfernung.ts).`,
  warteschlangen_altbestand: 'Altbestand in Warteschlangen ausblenden statt loeschen (admin warteschlangen_aufraeumen; warteschlangen-altbestand.ts).',
  agentenverwaltung_stand: `${JE_KENNUNG} Fehlantworten von specialist spawn/spawn_batch und admin agent_vorbereiten tragen den Stand aller Schalter der Agentenverwaltung; AUS = ohne diese Liste (agenten-anlage-hilfen.ts).`,
  aufruf_hilfen: `${JE_KENNUNG} Projektname ohne Gross-/Kleinschreibung aufloesen mit Hinweis und Beispielaufruf (Feld beispiel) in Fehlantworten von spawn/agent_vorbereiten; AUS = ohne beides (agenten-anlage-hilfen.ts).`,
  agent_kennung_werbung: `${JE_KENNUNG} tools/list bewirbt den Ausweis-Parameter als agent_kennung (token bleibt Alias); AUS = Parameterbeschreibung wie bisher (agent-token-tools.ts).`,
  reverse_leser_hinweise: `${JE_KENNUNG} Hinweise der externen Reverse-Leser in Tool-Antworten; AUS = der Agent sieht diese Hinweise nicht.`,
  fall_skill_faelle: 'Reicht ein Fall-Skill-Hinweis nicht, entsteht ein offener Tool-Fall im Erklaerungs-Topf (code_check offene_faelle; fall-skills.ts).',
  // --- Agenten, Ausweis, Profile ---
  agenten_ausweis: 'chat anmelden mit agent_kennung (sai_...), Identitaet/Projekt/Rolle aus der Kennung, Schattenprofile, Kennungsabruf (agent-profil-schalter.ts).',
  mehrprojekt: 'Kennung für mehrere Projekte: Visum und Arbeitsfreigabe (agent-ausweis-projekte.ts).',
  visum_nachrichten: 'Mit Visum Direktnachrichten (chat send/inbox_send) an jeden Agenten des Zielprojekts (agent-ausweis-projekte.ts visumNachrichtErlaubt).',
  profilverwaltung: 'admin profil_*: Agentenprofile aendern, Historie, Rollback, lesen (agent-profil-admin.ts).',
  typkatalog: 'admin Typkatalog der Agentenprofile (agent-profil-admin.ts).',
  persona: 'Persona-Bibliothek fuer Agenten, nur auf User-Wunsch (agent-profil-admin.ts).',
  task_bindung: 'Tasks an Identitaeten oder Teams binden; gebundene Tasks erscheinen bei chat anmelden.',
  task_bindung_loesen_bei_done: 'Task-Bindung beim Setzen auf done automatisch loesen, Audit Task erledigt (agent-profil-vertrag.ts).',
  schalter_identitaet: 'admin profil_schalter_setzen/status mit ziel_ebene identitaet|agent|typ: Schalter je Agent; AUS = Zielregeln ignoriert, Setzen antwortet funktion_aus (agent-profil-schalter-ziel.ts).',
  schalter_setzen_ohne_ausweis: 'Agenten ohne Kennung setzen Regeln der Ebene agent (Name/Muster, eigenes Projekt, Grund Pflicht, Audit ohne_ausweis).',
  schalter_standard_aktive_projekte: 'Mechanik Standard EIN in aktiven Projekten fuer freigegebene Schalter und Notfall-Recht ohne Kennung (leseProfilProduktSchalter).',
  kontextprofil_bruecke: 'kontextprofil_* mit ziel identity:<id> schreibt ins Agentenprofil statt coming_soon (kontextprofil-bruecke.ts).',
  ausweis_channels: 'Channels der Kennung still beitreten (auch im laufenden Lauf), nicht verlassbar (ausweis-channels.ts).',
  ausweis_zielmodell: 'Angefordertes Zielmodell (spawn, runtime_modellwechsel) gewinnt gegen das Aufrufer-Modell (agent-token-tools.ts).',
  anmelde_modell: 'chat anmelden uebernimmt das tatsaechlich laufende Modell in modell_bestaetigt (anmelde-modell.ts).',
  agent_umbenennung: 'admin identitaet_umbenennen; alter Name wird Alias (agent-umbenennung.ts).',
  agent_anmeldungen: 'admin anmeldungen: Anmelde-Uebersicht je Agent (agent-anmeldungen.ts).',
  agent_start_ort: 'Startort jedes Agenten in PG festhalten (agent-start-ort.ts).',
  spawn_ort_ableiten: 'specialist spawn ohne ort leitet den Ort aus Startort von Ziel/Aufrufer ab; pc ohne verbundenen Daemon sofort abgewiesen (agenten-anlage-hilfen.ts).',
  team_ausweis_zeigen: 'Web-UI: Ausweis-Kennung im Agententeam fuer den User sichtbar.',
  // --- Main/Hauptagent, Verlauf ---
  hauptagent_verlauf: 'Gespraechsverlauf des Main-Chats serverseitig speichern (hauptagent-verlauf.ts). Standard EIN.',
  agent_verlauf_alle: 'Verlauf jeder aktiven Identitaet in hauptagent_verlauf speichern. Standard EIN.',
  verlauf_token_zaehlung: 'Eigene Token-Zaehlung aus dem Verlauf (verlauf-tokens.ts).',
  verlauf_alle_richtungen: 'Alle Richtungen des Main im Verlauf (Zustellungen, eigene Ausgaben).',
  verlauf_tool_karten: 'Tool-Karten im Chat aus tool_calls je Identitaet (verlauf-tool-karten.ts).',
  verlauf_einbetten: 'Sitzungsverläufe je Kennung zerlegen und einbetten, niedrigste Prioritaet (verlauf-einbetten.ts).',
  verlauf_suche: 'search action verlauf: Suche in eingebetteten Sitzungsverlaeufen der eigenen Identitaet (verlauf-einbetten.ts).',
  main_korridor: 'Korridor des Main ueber die API.',
  main_warteschlange: 'Warteschlange des Main-Chats, wirkt nur mit hauptagent_verlauf (hauptagent-warteschlange.ts).',
  main_lesezugriff: 'Main liest alle User-Projekte (nur lesen; hauptagent-sonderstellung.ts). Standard EIN.',
  main_agentenverwaltung: 'Main verwaltet Agenten/Koordinatoren in allen User-Projekten (Positivliste hauptagent-sonderstellung.ts).',
  main_turn_wake_frist: 'Wake-Frist des Main-Turns an die Turn-Frist koppeln statt fester 30 s (hauptagent-lauf.ts).',
  hauptagent_cli_modelle: 'Modellwahl des Hauptagenten aus den CLI-Listen (hauptagent-modelle.ts).',
  zustellung_verlauf_beleg: 'Keine zweite Zustellung, wenn die Nachricht schon im Verlauf der Identitaet steht (hauptagent-zustellung.ts).',
  // --- Nachrichten, Wake, Inbox ---
  user_inbox: 'User-Inbox fuer Nachrichten an den User.',
  inbox_quittung: 'Quittung zugestellter Nachrichten (Quittungs-ID, chat quittieren, Erinnerung nach Neuanmeldung; inbox-quittung.ts).',
  inbox_empfaenger_pruefen: 'chat inbox_send prueft den Empfaenger im Zielprojekt; unbekannt -> empfaenger_unbekannt mit Kandidaten (inbox.ts).',
  mod_inbox: 'Interaktive Claude-Code-Sitzungen ohne Wrapper ueber eine Mod am lokalen Daemon wecken (mod-inbox.ts).',
  mod_inbox_vorpruefung: 'Mod-Inbox reicht erst bei freier Sitzung ein und verwirft vorher quittierte Nachrichten; wirkt mit mod_inbox (mod-inbox.ts).',
  wake_echter_absender: 'Echter Absender statt rest-api im REST-MCP-wake-Altweg (routes/mcp.ts, specialists.ts).',
  wake_antwort_identitaet: 'Antwort geweckter Agenten identitaetsadressiert an den Wecker, projektuebergreifend lesbar (wake-rueckadresse.ts).',
  plattform_agent_chat: 'Chat mit Plattform-Agenten im Zielprojekt.',
  chat_zitate: 'Zitat-Anhaenge im Web-UI-Chat nur an den Empfaenger (chat-zitate.ts).',
  koordinator_heartbeat: 'Heartbeat der Koordinatoren ueber die API, je Kennung setzbar (koordinator-heartbeat.ts).',
  // --- Runtime, Container, Modelle, API ---
  runtime_ueberwachung: 'Ueberwachung und Neustart der Runtime-Container durch die API (runtime-ueberwachung.ts).',
  runtime_status_stabil: 'Stabile Bewertung des Runtime-Status: haengender Probe-Lauf wirft guten Stand nicht um.',
  runtime_synapse_mods: 'Telemetrie der Synapse-Mods im Runtime-Container.',
  cache_waechter: 'Telemetrie des Cache-Waechters, kein automatischer Neustart.',
  spezialisten_container: 'specialist spawn ort container: Spezialisten im Runtime-Container.',
  kontingent_delegiert: 'Container-Kontingent duerfen Koordinator/Main mit user_auftrag setzen (agent-container.ts).',
  kontingent_unbegrenzt: 'Aktive Projekte ohne Kontingentzeile haben unbegrenztes Container-Kontingent (agent-container.ts).',
  runtime_agenten_uebersicht: 'Uebersicht aller Runtime-Agenten mit Namenssuche und Wrapper-Status (runtime-agenten-uebersicht.ts).',
  runtime_agenten_steuerung: 'Runtime-Agenten stoppen/starten/neu starten/wecken, Prozesse signalisieren (runtime-agenten-steuerung.ts).',
  wrapper_status_ursache: 'Wrapper-Anzeigestatus aus belegter Ende-Ursache, "du selbst" in der Runtime-Uebersicht.',
  lauf_ende_bei_wrapper_ende: 'Lauf eines beendeten Identitaets-Wrappers abschliessen (lauf-ende.ts).',
  plattform_agent_modellwechsel: 'Modell-/CLI-Wechsel fuer Plattform-Agenten, Modell der Kennung (plattform-agent-modellwechsel.ts).',
  modell_lauf_bindung: 'modell_bestaetigt nach bestaetigtem Container-Start an den Lauf binden.',
  modellwechsel_rezept_erzeugen: 'Modellwechsel ohne Startrezept (Rezept aus der Identitaet), externen Lauf nur mit Bestaetigung abloesen.',
  modellwechsel_ablehnung_audit: 'Debug: abgewiesene Plattform-Modellwechsel als Audit plattform_modellwechsel_abgelehnt.',
  api_agenten: 'Kostenpflichtige API-Agenten ausser dem Main mit Freigabe je Identitaet (api-agent-freigabe.ts).',
  api_agenten_lauf_intern: 'API-Agenten laufen direkt im synapse-api-Prozess (api-agent-lauf-dienst.ts).',
  api_agenten_auswahl: 'Web-UI: ausdrueckliche Laufwahl CLI/API.',
  api_deepseek_direkt: 'DeepSeek-API als eigener Anbieter (api-deepseek.ts).',
  api_verlauf_hauptverlauf: 'API-Laufzeiten schreiben ihren Turn zusaetzlich in hauptagent_verlauf.',
  anbindungen_freigaben: 'Account-weite Freigaben je Anbieter/Modell (anbindung-freigaben.ts); Einzelfreigabe je Agent nur noch Limit/Verbot.',
  anbindungen_budget: 'Zusaetzliches Budget je API-Anbieter in der Reservierung; Warnungen und Preishinweise an die User-Inbox (anbindung-budget.ts).',
  blender_bruecke: 'Blender-Bruecke Stufe 0 (blender-bruecke.ts): info/vorschau/export auf .blend/.fbx/.glb u. a. im Container synapse-blender, ohne Netz, mit Zeit- und Groessenlimit; Ausgaben als Asset unter _blender/. AUS = keine Ausfuehrung.',
  anbindungen_container_ansicht: 'Web-UI: neuer Dialog Container hinzufuegen (ein gemeinsamer Container mit mehreren CLIs, Aktionsleiste je Zustand); AUS = bisherige Ansicht (CodexRuntimeControl je CLI).',

  anbindungen_abgleich: 'Takt (hoechstens alle 24 h) und Knopf: Modelle/Preise/Guthaben je Anbieter abfragen und mit Verlauf speichern (anbindung-abgleich.ts).',
  anbindungen_seite: 'Web-UI: Seite Anbindungen (Container, APIs, Modelle) und Routen fuer Container-Neustart/-Logs.',
  api_google_direkt: 'Gemini Developer API. Google-Schlüssel und geprüfte Preise unter Anbindungen hinterlegen. Standard AUS.',
  api_venice_direkt: 'Venice.ai als API-Anbieter (venice-api, OpenAI-Format, Preise aus GET /models; api-venice.ts). AUS = Modelle sichtbar, aber nicht startbar.',
  anbindungen_waechter: 'Ablehnungen und Stillstand: Meldung an Koordinator, Channel und User, Aufgabe blockieren (agent-meldungen.ts).',
  anbindungen_router: 'Auto-Router je Agent: Takt und Tab im Agentenfenster; wechselt Modelle nach Kontingent, Preis, Budget (anbindung-router.ts).',
  cli_katalog: 'CLI-Katalog: Auswahl und Installation weiterer Coding-Agent-CLIs je Runtime-Container zur Laufzeit (nur Allow-List-Installer, cli-katalog-dienst.ts, Web-UI Anbindungen; Notbremse Env SYNAPSE_CLI_KATALOG=0). Standard AUS.',
  cli_kontingent_anzeige: 'Kontingent je CLI in der Container-Zeile (Anbindungen): Codex aus der juengsten Sitzungsdatei im Container (fester node-Auszug, nur Zahlen, nur lesend, Stand des letzten Laufs mit Messzeit), Claude per "claude -p /usage" im Container, agy per "agy usage"; dazu die Modellliste von Antigravity per "agy models" (nur lesend, nur Anzeige als Chips ohne Freigabe/Preis/Router, nur bei leerem Cache oder ab 24 h, immer im Hintergrund, cli-agy-modelle.ts); AUS = keine Probe (cli-kontingent.ts). Standard AUS.',
  cli_container_gemeinsam: 'Claude und Codex in EINEM gemeinsamen Runtime-Container synapse-runtime-cli mit einstellbarem Speicherlimit (container_memory_mb_cli); AUS = je Runtime ein Container (cli-container-schalter.ts, Notbremse Env SYNAPSE_CLI_CONTAINER_GEMEINSAM=0). Standard AUS.',
  wechsel_uebergabe_agent: 'Modellwechsel: der laufende Agent schreibt zuerst seine Uebergabe (thought, Tag uebergabe), Frist 120 s; der neue Lauf bekommt nur Uebergabe + Anmeldung (agent-uebergabe-anforderung.ts).',
  api_laufwahl_robust: 'API-Laufwahl robust: Stopp-Wartezeit, Fehlerphase sperrt keine CLI-Starts (api-wahl-sperre.ts).',
  api_runtime_koordinatoren: 'Koordinatoren duerfen API-Modelle nutzen; runtime_modellwechsel verweist auf die API-Laufwahl.',
  verbrauch: 'Token-/Kostenverbrauch der Abo-CLIs je Agent buchen und zeigen (agent-verbrauch.ts).',
  embedding_knoten_auftrag: 'P22-T341: Wissens-, Verlaufs- und Such-Embeddings der API als work_jobs-Auftrag (kind embedding) an GPU-Knoten mit Faehigkeit embedding (rest-api embedding-vermittler.ts); Suche mit kurzer Claim-Frist, sonst Server-Rueckfall. Vorrang vor embedding_knoten_direkt.',
  embedding_knoten_direkt: 'Wissens-, Verlaufs- und Such-Embeddings der API laufen zuerst direkt auf einem gesunden GPU-Knoten (embedding_knoten, gleicher Digest, nicht gesperrt), Suche mit kurzer Frist ohne Queue; Ausfall -> CPU der API (embeddings/knoten-direkt.ts).',
  antwort_zusatz_frist: 'memory/thought/plan-Antworten warten hoechstens SYNAPSE_ANTWORT_ZUSATZ_FRIST_MS (Standard 3000) auf die Vorbereitung der Skill-Vorschlaege (Such-Embedding, Jev-Sinnpruefung); laenger -> skipped_due_to_load:true, Vorschlaege folgen mit dem naechsten Aufruf (skill-hook.ts). Pflicht-Rueckmeldungen und werkzeug_regeln sind nicht betroffen.',
  pruefknoten: 'Build-Pruefung (code_check build_pruefen, Nachlauf) laeuft zuerst auf einem Pruefknoten: work_job pruefjob per Claim an einen Tray-Rechner mit Haken Pruefknoten, Ergebnis per API zurueck, hinweis nennt den Ort. Gate der work_jobs-Routen auch ohne Env. Rueckfall Server-Pruefcontainer (pruefknoten-vermittler.ts).',
  pruefcontainer_server_aus: 'Server-Pruefcontainer nicht als Rueckfall der Build-Pruefung nutzen (z. B. Mini-PC entlasten); ohne freien Pruefknoten dann nicht_verfuegbar (sperrt nie).',
  workspace_server_aus: 'Workspace-Container (Shell target workspace) auf dem Synapse-Server nicht anlegen/starten. GLOBAL = radikal fuer alle Projekte (ein Projekt-Eintrag hebt das nicht auf), PROJEKT = nur dieses Projekt. Laufende Container bleiben; Env WORKSPACE_DISABLED=1 gilt zusaetzlich (server-aus-schalter.ts).',
  reverse_server_aus: 'Reverse-Container (reverse-E/Leser) auf dem Synapse-Server nicht starten; nur global. Aufträge bleiben offen bzw. scheitern mit reverse_server_aus. Env SYNAPSE_REVERSE_ENABLED gilt weiter (server-aus-schalter.ts).',
  anmeldung_regeln_kompakt: 'Kürzt bei Anmeldung nur die Volltexte, die für diesen Container-Lauf im Startpaket nachgewiesen sind.',
  context7_manifest_sync: 'Startet Context7 nach dem Synchronisieren geänderter Projektmanifeste. Status in admin profil_schalter_status für context7_manifest_sync.',
  rust_abhaengigkeitscache: 'Rust-Prüfungen teilen einen persistenten Cargo-Cache. Fehlende crates.io-Archive vor dem netzlosen cargo check laden.',
  rust_buildcode_ohne_landlock: 'Erlaubt Rust-Buildcode ohne Landlock nur im abgeschotteten Prüfcontainer mit nachgewiesenen Sperren und lesbarem Cache.',
  rust_pruefung_buildcode: 'Erlaubt Build-Skripte und Proc-Makros nur im kurzlebigen Rust-Prüfcontainer mit privatem Ziel, Netz- und Dateisperre.',
  pruefknoten_bevorzugt: 'Bevorzugt einen freigegebenen PC-Prüfknoten. Ohne verfügbaren Knoten prüft der vorhandene Unraid-Prüfcontainer.',
  pruefknoten_quellen_cache: 'Plan-Typpruefung ueber den Pruefknoten: Quellen nur als sha256 schicken, Inhalte nur, wenn der Knoten sie noch nicht hat (Cache am Knoten, PRUEFKNOTEN_QUELLEN_CACHE_MB 512); fehlt etwas, reicht die API im Restbudget alles nach. Schluessel aus Datei-Hashes statt Hash ueber die ganze Nachricht. AUS = Bestand (pruefknoten-vermittler.ts, pruefknoten.ts).',
  work_jobs_beenden: 'Freigabe je Kennung (nur ziel_ebene identitaet): diese Kennung darf intern work_jobs_beenden ausfuehren (haengende Auftraege -> expired, nie loeschen, Audit). Befristet ab gesetzt_am auf SYNAPSE_WORK_JOBS_FREIGABE_STUNDEN (24 h). User und Koordinator duerfen immer (intern-work-jobs.ts).',
  runtime_server_aus: 'Agenten-Runtimes (claude/codex) auf dem Synapse-Server nicht anlegen und nicht starten (setup/start/Ueberwachungs-Neustart enden mit klarer Meldung runtime_server_aus). Laufende Container werden NICHT gestoppt; Helfer auf anderen Systemen (Pruefknoten, ausgelagerte Runtimes) bleiben unberuehrt (runtime-container-spez.ts).',
  runtime_knoten: 'P24-T23: Agenten-Runtimes (claude/codex) auf einem Tray-Knoten mit Haken Agenten-Runtime betreiben, gesteuert ueber die bestehende Knoten-API-Verbindung (work_jobs, kein Docker-Socket uebers Netz). Start nur auf ausdruecklichen Auftrag, nie automatisch. AUS = Runtimes nur auf dem lokalen Docker der API (container-zugriff.ts, Debug intern status Quelle runtime_knoten).',
  tray_endpunkt_auftrag: 'Bestehende Embedding-Endpunkte ueber den gebundenen Tray-Knoten verwenden (P33-T8). Standard AUS. Kein Ausweichen auf andere Rechner.',
  // --- Dateien, Plaene, Code ---
  coedit_ohne_gate: 'Co-Edit ohne Ready-Gate (coedit-methode.ts); AUS = Ready-Gate.',
  anker_umrechnung: 'Veraltete replace_lines/delete_lines im Plan per Anker umrechnen (anker-umrechnung.ts).',
  wiederkehr_plaene: 'Wiederkehrende Plaene: Rueckstellung nach Durchlauf, plan durchlauf_abschliessen, standard_plaene.',
  zeilen_anmerkungen: 'Zeilen-Anmerkungen (Tool anmerkungen).',
  index_live_vorrang: 'Live-Dateiereignisse vor dem Erstscan indexieren. Standard EIN.',
  db_lesen: 'intern db_lesen/db_schema: Produktionsdaten nur lesend (intern-db-lesen.ts).',
  teilprojekt_auszug: 'P22-T357: Auswahl aus der Code-Datenbank für isolierte Tests auf dem Zielgerät. Im Ausführungsprojekt einschalten.',
  ignore_nachlesen: 'P22-T368: Der Daemon liest nach einer Regeländerung (.gitignore, .synapseignore, Datenbankregeln) neu freigegebene Ordner nach und meldet neu ausgeblendete ab. AUS = bisheriges Verhalten (Debug: IGNORE_REGELWIRKUNG_AUS). Erst nach dem Gerätetest einschalten.',
  shell_ausgabe_voll: 'Volle Shell-Ausgabe in Teilen (auch ueber 1 MB, auch laufend) und gedeckelte Abrufe (shell-ausgabe.ts).',
  log_strom: 'shell exec log_strom: benannte Shell-Log-Stroeme je Projekt.',
  koordinator_projektverwaltung: 'Koordinatoren verwalten jedes Projekt ausser synapse (koordinator-projektverwaltung.ts).',
  sse_gemeinsamer_listen: 'SSE /events ueber einen gemeinsamen LISTEN-Client (sse-listen-verteiler.ts).',
  // --- Artefakte ---
  artefakt_dateien: `${JE_KENNUNG} Tool artefakt (Artefakt-Dateien lesen/schreiben/suchen) und Ueberlauf-Artefakte grosser Antworten; AUS = Tool artefakt nicht verfuegbar.`,
  artefakt_bewertung: 'Artefakt-Bewertung (Design-Gedaechtnis, artefakt-bewertung.ts).',
  artefakt_bewertung_melden: 'Jede Artefakt-Bewertung an den Urheber per Inbox melden.',
  artefakt_vorlagen: 'Artefakte als Datenvorlagen mit Quellen (artefakt-vorlagen.ts).',
  artefakt_vorlagen_live: 'Live-Neuzeichnen von Datenvorlagen.',
  artefakt_ausweis_zeigen: 'artefakt zeigen per Ausweis ohne Hauptagenten-Session.',
  artefakt_verweise: 'Verweise im Artefakt anklickbar, Radio-/details-Zustand ueber Live-Updates.',
  artefakt_skripte: 'Artefakte mit Skript nur in Top-Artefakten (iframe sandbox, artefakt-skript-bruecke.ts).',
  datei_vertrag: 'Projektdateien als Artefaktquelle.',
  // --- Assets ---
  asset_tombstone_zustellung: 'PG-Tombstones geloeschter Assets an PCs zustellen.',
  asset_transfer_generisch: 'Projekt-Assets ohne Inspector generisch auf den Share uebertragen (asset-transfer-generisch.ts).',
  asset_pc_zustellung: 'Zustellung Share -> Projektordner sichtbar (asset-pc-zustellung.ts).',
  asset_publish_recovery: 'Verwaiste staged-Publikationssperre mit Besitzernachweis loesen (asset-sperren-recovery.ts).',
  asset_intern_aufraeumen: 'Reverse-Altbestand im Projekt-.intern aufraeumen (asset-intern-inventar.ts).',
  // --- Hex ---
  hex_lesen: 'Tool hex: Dateien als Bytes lesen.',
  hex_adressen: 'Tool hex: Adressen/Offsets.',
  hex_formate: 'Tool hex: Formaterkennung.',
  hex_entschluesseln: 'Tool hex: Entschluesseln.',
  // --- Reverse ---
  reverse_s3: 'Reverse S2/S3 per Ghidra nur auf Anforderung (reverse-pipeline.ts).',
  reverse_pe_ressourcen: 'Reverse: PE-Ressourcen.',
  reverse_verknuepfungen: 'Reverse: Verknuepfungen.',
  reverse_erkenntnisse: 'Reverse: Erkenntnisse.',
  reverse_siedler3: 'Reverse: Siedler-3-Formate.',
  reverse_pipeline_halt: 'Reverse: globaler Zulassungsstopp, Altauftraege laufen aus.',
  reverse_fortschritt_live: 'Reverse: Live-Fortschritt laufender Container-Auftraege (reverse-fortschritt.ts).',
  reverse_blockuebernahme: 'Reverse: fortsetzbare Blockuebernahme.',
  reverse_asset_registrierung: 'Reverse: globale Asset-Registrierung.',
  reverse_parser_adapter: 'Reverse: eigener Parser-Adapter.',
  reverse_leser: 'Reverse: externe Leser.',
  reverse_leser_nachzug: 'Reverse: Leser-Nachzug.',
  reverse_leser_runtime_verwaltung: 'Reverse: Runtime-Verwaltung der Leser.',
  reverse_entstoerer_auto: 'Reverse: automatischer Entstoerer. Standard EIN.',
  reverse_wav_pregap: 'Reverse: WAV-Pregap beim Audio-CD-Entpacken.',
  reverse_global_sichtbar: 'Reverse global ohne Bindung sichtbar.',
  reverse_intel_abruf: 'code_intel/asset_intel mit project=rev-...',
  reverse_fehlerlog: 'Zentrales Reverse-Fehlerlog.',
  // --- Web-UI ---
  agentennetzwerk: 'Web-UI Agentennetzwerk (Live-Ansicht der Agenten und Aufrufe); admin agentennetzwerk.',
  netzwerk_datengrundlage: 'Datengrundlage des Agentennetzwerks.',
  netzwerk_visum_sonnen: 'Agentennetzwerk: Visum-Agenten bringen ihre Heimat-Projektsonne mit.',
  uebersicht_netzwerk: 'Web-UI-Uebersicht als globales Agentennetzwerk.',
  koordinator_mehrfenster: 'Web-UI: unabhaengige Koordinator-Dockfenster.',
  runtime_agenten_panel_neu: 'Web-UI: neue Darstellung des Runtime-Agenten-Panels.',
  agent_chat_einheitlich: 'Web-UI: einheitliches Chatfenster fuer Plattform-Agenten.',
  agent_aktuelle_task: 'Web-UI: aktuelle Task je Agent neben dem Namen (agent-aktuelle-task.ts).',
  agent_lauf_herkunft: 'Web-UI: Lauf-Herkunft (api/cli/codex + Modell) neben dem Namen.',
  web_ui_neue_oberflaeche: 'Web-UI: neue Huelle SynapseWorkspace.',
  seitenleiste_projekt_tasks: 'Web-UI: Seitenleiste Aktives Projekt mit letzten 3 Tasks.',
  web_ui_arbeitsbereich: 'Web-UI: neu geordneter Arbeitsbereich.',
  web_ui_channel_suche: 'Web-UI: Channel-Suche und gemeinsames Channel-Fenster.',
  web_ui_agententeam_suche: 'Web-UI: Agententeam als Suche mit Ausweis-Fenster.',
  web_ui_agentfenster: 'Web-UI: Hauptagent-/Koordinatorfenster ueber dem HUD.',
  web_ui_agentfenster_alle: 'Web-UI: Klick auf Agent oeffnet das gemeinsame Agentenfenster.',
  web_ui_netzwerk_details: 'Web-UI: Channel-Knoten und Ergebnisdetails im Agentennetzwerk.',
  web_ui_live_artefakte: 'Web-UI: projektuebergreifende Live-Artefaktuebersicht.',
  editor_modul: 'Web-UI: Editor mit Freeze und geprueftem User-Plan.',
  editor_plan_strom: 'Editor-Live-Plan als Strom aus PG, wirkt mit editor_modul.',
  editor_syntax: 'Editor: Syntax-Hervorhebung.',
  editor_plan_leinwand: 'Editor: Plan-Leinwand, wirkt mit editor_modul und editor_plan_strom.',
};

const PUFFER = new Map<string, string>();

/** Detailtext eines Produkt-Schalters (gepuffert je Prozess; wirft nie). */
export function schalterDetails(funktion: string): string {
  const alt = PUFFER.get(funktion);
  if (alt !== undefined) return alt;
  const teile: string[] = [];
  try {
    teile.push(istZielFaehig(funktion)
      ? 'Ebenen: global, projekt, identitaet, agent, typ (je Kennung setzbar, P22-T287)'
      : 'Ebenen: global, projekt');
  } catch { teile.push('Ebenen: global, projekt'); }
  try {
    const k = schalterKatalogEintrag(funktion);
    teile.push(k.freigegeben ? 'freigegeben' : 'nicht freigegeben (Standard AUS bis Abnahme)');
    if (k.standard_aktive_projekte) teile.push('Standard EIN in aktiven Projekten');
    if (k.ausnahme_grund) teile.push(`Ausnahme: ${k.ausnahme_grund}`);
  } catch { /* Altschalter ohne Katalogeintrag */ }
  teile.push(`Wirkung: ${SCHALTER_WIRKUNG[funktion] ?? 'nicht beschrieben'}`);
  const text = teile.join('. ');
  PUFFER.set(funktion, text);
  return text;
}

/** P22-T345 Punkt 5: Wirkung der Einstellwerte nach Namenspraefix (Beleg: Lese-/Schreibstellen der jeweiligen Kataloge). */
const EINSTELL_WIRKUNG: ReadonlyArray<[RegExp, string]> = [
  [/^admin_suche_/, 'admin-Katalogsuche (admin-katalog-suche.ts): Schwelle, Abstand, Trefferzahl und Seitengroesse der Schalter-/Einstellwertsuche'],
  [/^code_intel_/, 'Zeit-/Sperrgrenzen der code_intel-Abfragen in PG (P22-T314)'],
  [/^stau_/, 'Stau-Waechter der Warteschlangen (warteschlangen-waechter.ts): Takt, Budget, Schwellen'],
  [/^agenten_entfernung_/, 'Agenten-Aufraeumen (agent-entfernung.ts): Inaktivitaetsschwelle'],
  [/^shell_hinweis_/, 'shell-Hinweise in Tool-Antworten (shell-hints.ts): Zeitfenster fremder Jobs'],
  [/^modellwechsel_/, 'Modellwechsel und Spawn der Plattform-Agenten: Wartezeiten'],
  [/^(heartbeat|wake)_/, 'Heartbeat/Wecken der Agenten: Fristen'],
];
const KATALOG_WIRKUNG: Readonly<Record<string, string>> = {
  runtime_ueberwachung: 'globaler Einstellwert (admin runtime_ueberwachung setzen/entfernen; runtime-ueberwachung.ts)',
  reverse_einstellungen: 'Reverse-Einstellwert je Projekt bzw. Reverse-Eintrag (admin reverse_einstellungen; reverse-einstellwerte.ts)',
  hex_einstellungen: 'Einstellwert des Tools hex je Projekt/global (admin hex_einstellungen; hex-einstellungen.ts)',
  shell_ausgabe_einstellungen: 'Einstellwert der Shell-Ausgabe je Projekt/global, ziel-faehig je Kennung (admin shell_ausgabe_einstellungen; shell-ausgabe.ts)',
  agentennetzwerk: 'Darstellungswert des Agentennetzwerks (admin agentennetzwerk einstellen; agentennetzwerk.ts)',
};

/** Detailtext eines Einstellwerts: Katalog, Ebenen/Weg, Wirkung nach Praefix. */
export function einstellDetails(katalog: string, name: string): string {
  const teile = [`Katalog ${katalog}: ${KATALOG_WIRKUNG[katalog] ?? 'Einstellwert'}`];
  for (const [re, t] of EINSTELL_WIRKUNG) if (re.test(name)) { teile.push(`Wirkung: ${t}`); break; }
  return teile.join('. ');
}
