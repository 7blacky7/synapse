/**
 * MODUL: PostgreSQL Schema
 * ZWECK: DDL-Migration fuer alle Synapse-Tabellen — einmalig ausfuehren beim Start.
 *
 * INPUT:
 *   - Kein direkter Input; nutzt intern getPool() aus client.ts
 *
 * OUTPUT:
 *   - void: Schema ist nach ensureSchema() garantiert vorhanden
 *
 * NEBENEFFEKTE:
 *   - PostgreSQL: Erstellt Tabellen memories, thoughts, plans, proposals,
 *     agent_sessions, chat_messages, tech_docs, code_files, agent_events, agent_event_acks,
 *     code_symbols, code_references, code_chunks
 *   - Erweitert code_files um: content, content_hash, parsed_at, tsv (mit GIN-Index + Trigger)
 *   - Legt Indizes fuer alle Projekt- und Zeitstempel-Felder an
 *   - Idempotent: CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS
 */

/**
 * ⚠️ ZWEITER ORT FUER DASSELBE SCHEMA: packages/core/src/db/schema-sql/
 *
 * Dort liegt das vollstaendige Schema als .sql-Dateien (nur Struktur, keine Daten),
 * damit die Datenbank aus dem geklonten Repo von null aufgebaut werden kann.
 * Erzeugt per pg_dump aus der laufenden Datenbank, aufgeteilt nach Sachgebiet.
 *
 * DIESE Datei ist der ausgefuehrte Weg — der Ordner ist nur ihre Spiegelung und
 * wird NICHT automatisch mitgezogen. Wer hier eine Tabelle oder Spalte aendert,
 * macht den Export veraltet, ohne dass irgendetwas fehlschlaegt. Danach also neu
 * exportieren; das Kommando steht in schema-sql/README.md.
 */


import { createHash } from 'node:crypto';
import {REVERSE_EINSTELLWERTE_SCHEMA_SQL} from './reverse-einstellwerte-schema.js';
import {REVERSE_ERKENNTNISSE_SCHEMA_SQL} from './reverse-erkenntnisse-schema.js';
import {REVERSE_CODE_STUECKE_SCHEMA_SQL} from './reverse-code-stuecke-schema.js';
import {REVERSE_VERKNUEPFUNGEN_SCHEMA_SQL} from './reverse-verknuepfungen-schema.js';
import { AGENTENNETZWERK_SCHEMA_SQL } from './agentennetzwerk-schema.js';
import {SHELL_ALT_SCHEMA_SQL} from './shell-altbestand-schema.js';
import {SHELL_LOG_STROM_SCHEMA_SQL} from './shell-log-strom-schema.js'; import {SHELL_AUSGABE_SCHEMA_SQL} from './shell-ausgabe-schema.js';
import { getPool } from './client.js';
import {HEX_EXE_FORMATE_SCHEMA_SQL} from './hex-exe-formate-schema.js';
import {HEX_FORMATE_SCHEMA_SQL} from './hex-formate-schema.js';
import { AGENT_BEZUG_SCHEMA_SQL } from './agent-bezug-schema.js';
import { AGENT_PROFIL_SCHEMA_SQL } from './agent-profil-schema.js';
import { AGENT_AUSWEIS_SCHEMA_SQL } from './agent-ausweis-schema.js';
import { AGENT_AUSWEIS_NR_SCHEMA_SQL } from './agent-ausweis-nr-schema.js';
import { AGENT_RUNTIME_AUFTRAEGE_SCHEMA_SQL } from './agent-runtime-auftraege-schema.js';
import { AGENT_AUSWEIS_FRISTEN_SCHEMA_SQL } from './agent-ausweis-fristen-schema.js';
import { AGENT_AUSWEIS_PROJEKTE_SCHEMA_SQL } from './agent-ausweis-projekte-schema.js';
import { AGENT_API_BUDGET_SCHEMA_SQL } from './agent-api-budget-schema.js';
import { AGENT_VERBRAUCH_SCHEMA_SQL } from './agent-verbrauch-schema.js';
import { AGENT_ZUSTELLUNGEN_SCHEMA_SQL } from './agent-zustellungen-schema.js';
import { RUNTIME_UEBERWACHUNG_SCHEMA_SQL } from './runtime-ueberwachung-schema.js';
import { HAUPTAGENT_VERLAUF_SCHEMA_SQL } from './hauptagent-verlauf-schema.js';
import { AGENT_ENTFERNUNG_SCHEMA_SQL, AGENT_UMBENENNUNG_SCHEMA_SQL } from './agent-entfernung-schema.js';
import { AGENT_STARTKONTEXT_SCHEMA_SQL } from './agent-startkontext-schema.js';
import { AGENT_CONTAINER_SCHEMA_SQL } from './agent-container-schema.js';
import { AGENT_START_ORT_SCHEMA_SQL } from './agent-start-ort-schema.js';
import { WRAPPER_ENDE_SCHEMA_SQL } from './wrapper-ende-schema.js'; import { ARTEFAKT_BEWERTUNG_SCHEMA_SQL, ARTEFAKT_BEWERTUNG_NOTIFY_SCHEMA_SQL } from './artefakt-bewertung-schema.js';
import { ARTEFAKT_VORLAGEN_SCHEMA_SQL } from './artefakt-vorlagen-schema.js';
import { ARTEFAKT_DATEIEN_SCHEMA_SQL } from './artefakt-dateien-schema.js';
import { CACHE_WAECHTER_SCHEMA_SQL } from './cache-waechter-schema.js';
import { QUELLENANMERKUNGEN_SCHEMA_SQL } from './quellenanmerkungen-schema.js';
import { VERLAUF_STUECKE_SCHEMA_SQL } from './verlauf-stuecke-schema.js';
import { CHAT_ZITATE_SCHEMA_SQL } from './chat-zitate-schema.js';
import { AGENT_AKTUELLE_TASK_SCHEMA_SQL } from './agent-aktuelle-task-schema.js';
import { AGENT_NAMENS_ALIAS_SCHEMA_SQL } from './agent-namens-alias-schema.js';
import { WARTESCHLANGEN_ALTBESTAND_SCHEMA_SQL, WARTESCHLANGEN_ALTBESTAND_COEDIT_SCHEMA_SQL } from './warteschlangen-altbestand-schema.js';
import { ZWANGS_PIN_SCHEMA_SQL } from './zwangs-pin-schema.js';
// P22-T341: Einstellwerte des Embedding-Auftragswegs (183).
import { EMBEDDING_AUFTRAG_EINSTELLUNGEN_SCHEMA_SQL } from './embedding-auftrag-einstellungen-schema.js';
// P24-T23: Ort der Agenten-Runtimes (184).
import { RUNTIME_KNOTEN_SCHEMA_SQL } from './runtime-knoten-schema.js';
// P29-T3: CLI-Katalog (191).
import { CLI_KATALOG_SCHEMA_SQL } from './cli-katalog-schema.js';
import { RUNTIME_INSTANZ_SCHEMA_SQL } from './runtime-instanz-schema.js';
import { RUNTIME_INSTANZ_CLAIM_SCHEMA_SQL } from './runtime-instanz-claim-schema.js';
import { RUNTIME_INSTANZ_DAEMON_SCHEMA_SQL, RUNTIME_INSTANZ_DAEMON_HEARTBEAT_SCHEMA_SQL } from './runtime-instanz-daemon-schema.js';
import { GOOGLE_OLLAMA_API_SCHEMA_SQL } from './google-ollama-api-schema.js';
import { RUNTIME_INSTANZ_SHARE_SCHEMA_SQL } from './runtime-instanz-share-schema.js';
import { RUNTIME_INSTANZ_PROVISION_SCHEMA_SQL } from './runtime-instanz-provision-schema.js';
// P22-T287: Produkt-Schalter je Agent (182).
import { AGENT_PROFIL_SCHALTER_ZIEL_SCHEMA_SQL } from './agent-profil-schalter-ziel-schema.js';
import { API_AGENT_SCHLUESSEL_SCHEMA_SQL } from './api-agent-schluessel-schema.js';
// P22-T179: Freigabe kostenpflichtiger API-Agenten je Identitaet (Schema 161).
import { API_AGENT_FREIGABEN_SCHEMA_SQL } from './api-agent-freigaben-schema.js';
import { ANBINDUNG_FREIGABEN_SCHEMA_SQL } from './anbindung-freigaben-schema.js';
import { ANBINDUNG_ABGLEICH_SCHEMA_SQL } from './anbindung-abgleich-schema.js';
import { ANBINDUNG_BUDGET_SCHEMA_SQL } from './anbindung-budget-schema.js';
import { ANBINDUNG_ROUTER_SCHEMA_SQL } from './anbindung-router-schema.js';
import { AGENT_MELDUNGEN_SCHEMA_SQL } from './agent-meldungen-schema.js';
import { VENICE_SCHEMA_SQL } from './venice-schema.js';
import { SPEICHER_AEHNLICHKEIT_SCHEMA_SQL } from './speicher-aehnlichkeit-schema.js';
// P3-T16: wiederkehrende Plaene (Schema 163).
import { PLAN_WIEDERKEHR_SCHEMA_SQL } from './plan-wiederkehr-schema.js';
// P22-T199: Co-Edit ohne Gate (Schema 168, file_batch_plans.op_zustaende/aus_plan_id).
import { COEDIT_OHNE_GATE_SCHEMA_SQL } from './coedit-ohne-gate-schema.js';
import { API_AGENT_LAUF_SCHEMA_SQL } from './api-agent-lauf-schema.js';
import { HEX_SCHEMA_SQL } from './hex-schema.js';
import {HEX_ANALYSEN_SCHEMA_SQL} from './hex-analysen-schema.js';
import { MAIN_WARTESCHLANGE_SCHEMA_SQL } from './main-warteschlange-schema.js';
import { AGENT_IDENTITAET_SCHEMA_SQL } from './agent-identitaet-schema.js';
import { AUTH_ACCOUNT_SCHEMA_SQL } from './auth-account-schema.js';
import { AUTH_ACCOUNT_TOTP_SCHEMA_SQL } from './auth-account-totp-schema.js';
import {COMPUTE_POLICY_SCHEMA_SQL} from './compute-policy-schema.js';
import { HINWEIS_SCHEMA_SQL } from './ausloeser-hinweise-schema.js';
import { WORK_JOBS_SCHEMA_SQL } from './work-jobs-schema.js';
import { COMPUTE_ADMISSION_SCHEMA_SQL } from './compute-admission-schema.js';
import { COMPUTE_CONTROL_SCHEMA_SQL } from './compute-control-schema.js';
import { CPU_NODES_SCHEMA_SQL } from './cpu-nodes-schema.js';
import { SERVER_EXECUTOR_SCHEMA_SQL } from './server-executor-schema.js';
import { REVERSE_SCHEMA_SQL } from './reverse-schema.js';
import {REVERSE_PARSER_SCHEMA_SQL} from './reverse-parser-schema.js';
import {REVERSE_LESER_SCHEMA_SQL} from './reverse-leser-schema.js';
import {REVERSE_LESER_NACHZUG_SCHEMA_SQL} from './reverse-leser-nachzug-schema.js';
import {REVERSE_LESER_RUNTIME_SCHEMA_SQL} from './reverse-leser-runtime-schema.js';
import {REVERSE_ANALYSE_POLICY_SCHEMA_SQL} from './reverse-analyse-policy-schema.js';
import {REVERSE_FEHLERLOG_SCHEMA_SQL} from './reverse-fehlerlog-schema.js';
import {REVERSE_BELEGUNG_SCHEMA_SQL} from './reverse-belegung-schema.js';
import {REVERSE_AUFTRAEGE_VORGABEN_SCHEMA_SQL} from './reverse-auftraege-vorgaben-schema.js';
import {REVERSE_F3_BEREINIGUNG_SCHEMA_SQL} from './reverse-f3-bereinigung-schema.js';
import {REVERSE_PIPELINE_SCHEMA_SQL} from './reverse-pipeline-schema.js';
import { PROJECT_RESTORE_SCHEMA_SQL } from './project-restore-schema.js';
import { TEILPROJEKT_FREIGABE_SCHEMA_SQL } from './teilprojekt-freigabe-schema.js';
import { PLAN_TASK_SCHEMA_SQL } from './plan-task-schema.js';
import { ASSET_UPLOAD_SCHEMA_SQL } from './asset-upload-schema.js';
import { ASSET_MANIFEST_SCHEMA_SQL } from './asset-manifest-schema.js';
import { BLENDER_SCHEMA_SQL } from './blender-schema.js';
import { MODELL_ENDPUNKTE_SCHEMA_SQL } from './modell-endpunkte-schema.js';
import { MODELL_ENDPUNKT_FREIGABEN_SCHEMA_SQL } from './modell-endpunkt-freigaben-schema.js';
import { MODELL_ENDPUNKT_FREIGABEKETTE_SCHEMA_SQL } from './modell-endpunkt-freigabekette-schema.js';
import { MODELL_ENDPUNKT_TRAY_SCHEMA_SQL } from './modell-endpunkt-tray-schema.js';
import { ENV_GEHEIMNISSE_SCHEMA_SQL } from './env-geheimnisse-schema.js';
import { CLI_SITZUNGEN_SCHEMA_SQL } from './cli-sitzungen-schema.js';
import { AGENTEN_START_SCHEMA_SQL } from './agenten-start-schema.js';
import { DESKTOP_CLI_START_SCHEMA_SQL } from './desktop-cli-start-schema.js';
import { ASSET_INSPEKTIONS_SCHEMA_SQL } from './asset-inspektions-schema.js';
import {ASSET_KONFLIKT_SCHEMA_SQL} from './asset-konflikt-schema.js';
// P22-T237: Zustellung Share -> Projektordner (asset_host_checkpoints-Spalten, daemon_heartbeats.asset_sync_aktiv).
import { ASSET_PC_ZUSTELLUNG_SCHEMA_SQL } from './asset-pc-zustellung-schema.js';
import { BUILD_PRUEFUNG_SCHEMA_SQL } from './build-pruefung-schema.js';
import { LOESCH_TOKEN_SCHEMA_SQL } from './loesch-token-schema.js';
import { ASSET_ANSICHT_LINK_SCHEMA_SQL } from './asset-ansicht-link-schema.js';
import { REVERSE_ANSICHT_SCHEMA_SQL } from './reverse-ansicht-schema.js';
import {TOOL_AKTIVITAET_SCHEMA_SQL} from './tool-aktivitaet-schema.js';
import {TOOL_CONTAINER_SCHEMA_SQL} from './tool-container-schema.js';

/**
 * P22-T75: Der Seed (ON CONFLICT DO NOTHING) aendert eine bestehende model_registry-Zeile nie. Damit Prod den Alias haiku ohne direkten
 * DB-Zugang auf Haiku 5.5 zieht, laeuft beim Schema-Start dieses UPDATE - NUR solange haiku noch auf Haiku 4.5 steht (gepflegte Werte
 * werden nie ueberschrieben, zweiter Lauf aendert nichts). Werte = STATIC_FALLBACK in agents/src/models.ts (Quelle platform.claude.com).
 * haiku-4.5 legt der Seed selbst an. Eigener Export, damit der Test genau diese Anweisung gegen eine Kopie der Tabelle ausfuehrt.
 */
export const MODELL_HAIKU_55_NACHZUG_SQL = `UPDATE model_registry
   SET full_id = 'claude-haiku-5-5', context_window = 1000000, corridor_min = 80, corridor_max = 97, output_limit = 128000,
       pricing_input_usd_per_mtok = 0.10, pricing_output_usd_per_mtok = 0.50, pricing_cache_usd_per_mtok = 0.01, cutoff_date = '2026-06-01',
       effort_stufen = ARRAY['low', 'medium', 'high', 'xhigh', 'max'], default_effort = 'medium', updated_at = NOW()
 WHERE alias = 'haiku' AND full_id = 'claude-haiku-4-5-20251001'`;

/**
 * P22-T126 (rea3 389b0abe/0478c366, Gesamttabelle 65b907f6, gemessen CLI 2.1.310/Abo): Aliase opus, opus-5, opus-4.8, opus-4.7,
 * sonnet-5 haben 1M Kontext wie die [1m]-Eintraege -> context_window 1000000, Korridor 80/97. Idempotent und eng: NUR solange der
 * alte Wert 200000 steht (gepflegte Werte bleiben, zweiter Lauf 0 Zeilen). NICHT (gemessen 200k): haiku-4.5, sonnet-4.6, opus-4.6.
 * Codex: keine Registry-Zeilen, kein gemessenes Fenster -> nichts. Kein Direkt-DB-Schreiben: laeuft beim Schema-Start.
 */
export const MODELL_KONTEXT_1M_NACHZUG_SQL = `UPDATE model_registry
   SET context_window = 1000000, corridor_min = 80, corridor_max = 97, updated_at = NOW()
 WHERE context_window = 200000 AND alias IN ('opus', 'opus-5', 'opus-4.8', 'opus-4.7', 'sonnet-5')`;

const SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT DEFAULT 'note',
  content TEXT NOT NULL,
  tags TEXT[] DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- P10-T12: dieselbe Eindeutigkeit wie im SQL-Spiegel und im bestehenden Live-Schema.
CREATE UNIQUE INDEX IF NOT EXISTS uq_memories_project_name ON memories (project, name);

CREATE TABLE IF NOT EXISTS thoughts (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  source TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT[] DEFAULT '{}',
  timestamp TIMESTAMPTZ DEFAULT NOW()
);

-- Migration: task_id fuer Verknuepfung Thought↔Plan-Task (Idea 1, 2026-05-02)
ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS task_id TEXT;
CREATE INDEX IF NOT EXISTS idx_thoughts_project_task_id ON thoughts(project, task_id) WHERE task_id IS NOT NULL;


CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  goals TEXT[] DEFAULT '{}',
  architecture TEXT,
  tasks JSONB DEFAULT '[]',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  git_branch TEXT
);

ALTER TABLE plans ADD COLUMN IF NOT EXISTS git_branch TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_plans_project_name ON plans (project, name);

CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  file_path TEXT NOT NULL,
  suggested_content TEXT NOT NULL,
  description TEXT,
  author TEXT,
  status TEXT DEFAULT 'pending',
  tags TEXT[] DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Nachzug fuer nebenlaeufiges Embedding (EMBED-1, 2026-07-28).
-- Der Schreibvorgang kehrt zurueck, sobald die Zeile in PostgreSQL steht; der Vektor wird
-- nachgereicht. embedded_at IS NULL ist die Backlog-Bedingung — ohne diese Spalte waere ein
-- fehlgeschlagenes Embedding STILL VERLOREN: der Eintrag ist ueber PG abrufbar, hat aber nie
-- einen Vektor, und niemand merkt es.
--
-- WARUM DEFAULT NOW() UND DIREKT DANACH DROP DEFAULT, in genau dieser Reihenfolge:
-- ADD COLUMN mit DEFAULT fuellt die BESTEHENDEN Zeilen mit diesem Wert. Der Altbestand gilt
-- damit als erledigt — er hat seine Vektoren ja bereits. Ohne das waere jede vorhandene Memory
-- und jeder Gedanke ab sofort faellig, und die Einfuehrung dieser Spalte wuerde genau die
-- Massen-Embedding-Welle ausloesen, gegen die sie gebaut ist.
-- Das anschliessende DROP DEFAULT sorgt dafuer, dass NEUE Zeilen NULL bekommen und damit vom
-- Backlog gesehen werden. Beides zusammen ist idempotent: beim zweiten Lauf greift
-- IF NOT EXISTS, das DROP DEFAULT ist dann ein No-op.
ALTER TABLE memories  ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE memories  ALTER COLUMN embedded_at DROP DEFAULT;
ALTER TABLE thoughts  ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE thoughts  ALTER COLUMN embedded_at DROP DEFAULT;
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE proposals ALTER COLUMN embedded_at DROP DEFAULT;
-- P12-T12 (11.10.2026): plans im Nachzug. Bestand gilt als eingebettet (DEFAULT NOW), neue Zeilen NULL.
ALTER TABLE plans     ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE plans     ALTER COLUMN embedded_at DROP DEFAULT;

-- Teil-Indizes: der Backlog fragt ausschliesslich nach den offenen Zeilen, und das sind im
-- Normalbetrieb sehr wenige. Ein Teil-Index bleibt dadurch winzig, auch wenn die Tabellen wachsen.
CREATE INDEX IF NOT EXISTS idx_memories_embed_backlog  ON memories(project)  WHERE embedded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_thoughts_embed_backlog  ON thoughts(project)  WHERE embedded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_proposals_embed_backlog ON proposals(project) WHERE embedded_at IS NULL;

-- P12-T10 (sol-1): versionierter Wissens-Stueckindex. PG bleibt Quelle der Wahrheit.
-- Kein Backfill beim Start: lange Alt-Eintraege holt der bestehende gedrosselte Nachzug.
CREATE TABLE IF NOT EXISTS wissen_stueck_status (
  quelle TEXT NOT NULL CHECK (quelle IN ('memories', 'thoughts', 'tech_docs')),
  eintrag_id TEXT NOT NULL,
  project TEXT,
  stand TEXT,
  version TEXT NOT NULL,
  modell TEXT NOT NULL,
  abgeschlossen BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (quelle, eintrag_id)
);
-- Idempotente Erweiterung auch fuer bereits lokal angelegte Test-Schemas.
ALTER TABLE wissen_stueck_status ALTER COLUMN project DROP NOT NULL;
ALTER TABLE wissen_stueck_status DROP CONSTRAINT IF EXISTS wissen_stueck_status_quelle_check;
ALTER TABLE wissen_stueck_status ADD CONSTRAINT wissen_stueck_status_quelle_check
  CHECK (quelle IN ('memories', 'thoughts', 'tech_docs'));
CREATE TABLE IF NOT EXISTS wissen_stuecke (
  quelle TEXT NOT NULL,
  eintrag_id TEXT NOT NULL,
  stueck_nr INTEGER NOT NULL,
  punkt_id TEXT NOT NULL,
  inhalt TEXT NOT NULL,
  embedded_at TIMESTAMPTZ,
  claim_token UUID,
  lease_until TIMESTAMPTZ,
  PRIMARY KEY (quelle, eintrag_id, stueck_nr),
  FOREIGN KEY (quelle, eintrag_id) REFERENCES wissen_stueck_status(quelle, eintrag_id) ON DELETE CASCADE
);
ALTER TABLE wissen_stuecke ADD COLUMN IF NOT EXISTS claim_token UUID;
ALTER TABLE wissen_stuecke ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_wissen_stuecke_offen
  ON wissen_stuecke (quelle, eintrag_id) WHERE embedded_at IS NULL;
-- Ende P12-T10.



CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  model TEXT,
  cutoff_date DATE,
  status TEXT DEFAULT 'active',
  server_instance_id TEXT,
  registered_at TIMESTAMPTZ DEFAULT NOW()
);

-- Migration: server_instance_id nachtraeglich hinzufuegen
-- HINWEIS: agent_sessions.server_instance_id ist seit agent_onboardings obsolet
-- (wird nicht mehr geschrieben) — Spalte bleibt fuer Bestandsdaten erhalten.
ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS server_instance_id TEXT;

-- P15-T30 (11.10.2026): Sitzungsbeginn getrennt von der Erstregistrierung (Konzept thought 0c9242d5).
-- registered_at bleibt "erstmals registriert" und wird nie mehr fortgeschrieben.
-- sitzung_seit = Beginn der laufenden Sitzung, bei JEDER Registrierung NOW()
--   (Fehlermuster-gesehen, Reaper-Lebenszeichen, chat list).
-- aktiv_seit = Beginn der laufenden Lebensphase: NOW() nur bei neuem Agenten oder wenn der bisherige
--   status nicht 'active' war; Handoff/Rotation behalten ihn, damit unquittierte Events nicht verloren gehen.
-- Ohne DEFAULT: Fremd-INSERTs mit eigenem registered_at bekaemen sonst einen falschen Sitzungsbeginn.
-- Leser nehmen COALESCE(neue Spalte, registered_at). Backfill nur fuer Zeilen ohne Wert (danach 0 Zeilen).
ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS sitzung_seit TIMESTAMPTZ;
ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS aktiv_seit TIMESTAMPTZ;
UPDATE agent_sessions
   SET sitzung_seit = COALESCE(sitzung_seit, registered_at),
       aktiv_seit = COALESCE(aktiv_seit, registered_at)
 WHERE (sitzung_seit IS NULL OR aktiv_seit IS NULL) AND registered_at IS NOT NULL;

-- Onboarding-Gedaechtnis: einmal pro (Agent, Projekt, Server-Prozess).
-- Ersetzt den server_instance_id-Vergleich auf agent_sessions, der zwei Defekte hatte:
-- (1) Ping-Pong: mehrere Prozesse ueberschreiben sich gegenseitig die eine Zeile (UNIQUE(id)),
-- (2) Project-Mismatch: SELECT prueft id+project, INSERT aktualisiert project nie →
--     Agent in zweitem Projekt wurde bei JEDEM Tool-Call neu ongeboardet.
CREATE TABLE IF NOT EXISTS agent_onboardings (
  agent_id TEXT NOT NULL,
  project TEXT NOT NULL,
  server_instance_id TEXT NOT NULL,
  onboarded_at TIMESTAMPTZ DEFAULT NOW(),
  rolle TEXT,
  rolle_quelle TEXT,
  PRIMARY KEY (agent_id, project, server_instance_id)
);

-- ROLLEN-PROTOKOLL (2026-08-02): haelt fest, WELCHE Rolle beim Onboarding verwendet
-- wurde und WOHER sie kam.
-- Es ist ein PROTOKOLL, keine Wahrheit: es sagt, was das System entschieden hat —
-- nicht, ob die Entscheidung richtig war. Einen richtigen Default kann man von einem
-- falschen nicht unterscheiden, beide sehen identisch aus.
-- WAS ES TROTZDEM BEWEISBAR MACHT: hat derselbe Agent in kurzer Zeit ZWEI verschiedene
-- Rollen bekommen? Das ist ein Widerspruch, den man ohne Aussenwissen zeigen kann —
-- ein GROUP BY (agent_id, project) statt eines Zufallsfundes. Genau dieser Fall ist am
-- 02.08.2026 drei Agenten gleichzeitig passiert und fiel nur auf, weil sie zufaellig
-- die gelieferten Regelnamen ausgezaehlt haben.
-- Bewusst NULLABLE und ohne Backfill: die Tabelle hat 7-Tage-Retention
-- (project-status.ts), der Altbestand laeuft von selbst aus. Kein Umstellungstag,
-- kein Zustand, in dem eine Regel niemanden erreicht.
ALTER TABLE agent_onboardings ADD COLUMN IF NOT EXISTS rolle TEXT;
ALTER TABLE agent_onboardings ADD COLUMN IF NOT EXISTS rolle_quelle TEXT;

-- RUHEFENSTER NACH EINEM DEPLOY (ON-2, 15.08.2026) — die Zeitbasis liegt in der DATENBANK.
-- VORGESCHICHTE: ON-1 mass die Ruhe ab dem PROZESSSTART des Servers, der die Anfrage
-- bearbeitet. Fuer den Container stimmt das (Prozessstart = Deploy), fuer den lokalen
-- stdio-Server NICHT: der startet bei jeder Session und jedem Reconnect neu, und mit ihm
-- begann das Fenster von vorn. Ergebnis war ein dauerhaft stiller lokaler Server, der
-- Agenten ihre Projektregeln vorenthielt — ohne dass es jemandem auffiel.
-- JETZT: genau EINE Zeile, gesetzt ausschliesslich beim Start der REST-API (dem Ereignis,
-- das die Server-Kennungen tatsaechlich entwertet). Jeder Prozess FRAGT nur noch ab.
-- Fehlt die Zeile, ist sie abgelaufen oder schlaegt die Abfrage fehl, gilt keine Ruhe —
-- im Zweifel kommt das Onboarding, statt still zu verschwinden.
-- CHANNEL-SICHTUNG (CH-3, 15.08.2026) — der Fortschritt beim Aufraeumen der Channels.
-- ANLASS: 41 Channels, 3.043 Nachrichten, 240 verschiedene Absender. Ohne Vermerk faengt
-- jeder Durchgang von vorne an, und niemand traut sich zu loeschen.
-- EINHEIT IST (CHANNEL, AGENT), nicht die einzelne Nachricht: man liest und bewertet die
-- Beitraege EINES Agenten in EINEM Channel am Stueck. 260 Paare statt 3.043 Haekchen.
-- bis_nachricht_id haelt fest, BIS WOHIN gesichtet wurde. Schreibt derselbe Agent spaeter
-- weiter, ist das Paar wieder offen — ein Vermerk, der das verschweigt, waere eine Luege.
-- Geloescht wird hier NICHTS: die Nachrichten bleiben, der Vermerk sagt nur, was verarbeitet ist.
CREATE TABLE IF NOT EXISTS channel_sichtung (
  project TEXT NOT NULL,
  channel TEXT NOT NULL,
  agent TEXT NOT NULL,
  -- 'gesichert' = es wurde ein Memory geschrieben; 'nichts_verwertbares' = bewusst verworfen.
  status TEXT NOT NULL,
  memory_name TEXT,
  bis_nachricht_id BIGINT,
  notiz TEXT,
  gesichtet_von TEXT NOT NULL,
  gesichtet_am TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (project, channel, agent)
);
CREATE INDEX IF NOT EXISTS idx_channel_sichtung_channel ON channel_sichtung(project, channel);

-- JEV-10 (P7-T28, 29.09.2026): Jev entscheidet Rueckfragen, wenn der User weg ist.
-- Schalter je Projekt (nur der Koordinator setzt ihn) + Protokoll jeder Entscheidung. Nur CREATE ... IF NOT
-- EXISTS: keine Aenderung an bestehenden Tabellen, keine Sperren.
CREATE TABLE IF NOT EXISTS jev_entscheidet (
  project TEXT PRIMARY KEY,
  aktiv BOOLEAN NOT NULL DEFAULT false,
  seit TIMESTAMPTZ,
  bis TIMESTAMPTZ,
  gesetzt_von TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS jev_entscheidungen (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  zeit TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  agent TEXT,
  task_id TEXT,
  kategorie TEXT,
  frage TEXT NOT NULL,
  typ TEXT NOT NULL,
  optionen JSONB,
  wahl JSONB,
  confidence DOUBLE PRECISION,
  entschieden BOOLEAN NOT NULL,
  grund TEXT,
  jev_aufruf BOOLEAN NOT NULL DEFAULT false,
  ueberstimmt_von TEXT,
  ueberstimmt_wahl JSONB,
  ueberstimmt_notiz TEXT,
  ueberstimmt_am TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_jev_entscheidungen_project_zeit ON jev_entscheidungen(project, zeit);
-- P7-T14 (29.09.2026): Schema-Kennung. ensureSchema schreibt den Hash von SCHEMA_SQL+AUTH_SCHEMA_SQL nach
-- erfolgreichem DDL; Wrapper, MCP-stdio und project(init) LESEN sie nur (pruefeSchema) statt selbst alle
-- Tabellen zu sperren. Nur CREATE TABLE IF NOT EXISTS, keine Sperren.
CREATE TABLE IF NOT EXISTS schema_stand (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  hash TEXT NOT NULL,
  angewandt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- JEV-12 (P7-T31): Runden-Kette (choice mit 5 Optionen, die fuenfte 'weitere'), offene Fragen fuer den User,
-- Blocker. Nur neue Spalten mit Default/NULL (kein Tabellen-Rewrite).
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS runde INTEGER NOT NULL DEFAULT 1;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS erste_id BIGINT;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS offen_fuer_user BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS blocker BOOLEAN NOT NULL DEFAULT false;
-- P15-T33 E0.5 (11.10.2026): Jev-Schalter, Kosten je Aufruf, globales Budget. Nur neue Tabellen
-- (CREATE ... IF NOT EXISTS), keine Aenderung an bestehenden, keine Sperren auf Bestand.
-- jev_schalter: project '*' = global, funktion '*' = alle Funktionen; keine Zeile = an.
CREATE TABLE IF NOT EXISTS jev_schalter (
  project TEXT NOT NULL,
  funktion TEXT NOT NULL,
  aktiv BOOLEAN NOT NULL,
  grund TEXT,
  gesetzt_von TEXT,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project, funktion)
);
-- jev_aufrufe: ein Eintrag je Jev-Aufruf; usd = usage.cost (Quelle antwort) oder input_tokens x Listenpreis.
CREATE TABLE IF NOT EXISTS jev_aufrufe (
  id BIGSERIAL PRIMARY KEY,
  zeit TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  project TEXT,
  funktion TEXT NOT NULL,
  agent_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  usd NUMERIC(18,12) NOT NULL DEFAULT 0,
  usd_quelle TEXT NOT NULL,
  ms INTEGER,
  ok BOOLEAN NOT NULL,
  fehler TEXT
);
CREATE INDEX IF NOT EXISTS idx_jev_aufrufe_zeit ON jev_aufrufe(zeit);
-- jev_budget_stand: genau eine Zeile; grenze_usd NULL = keine Bremse; Zaehler je Abrechnungsmonat ab reset_tag.
CREATE TABLE IF NOT EXISTS jev_budget_stand (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  grenze_usd NUMERIC(12,6),
  reset_tag INTEGER NOT NULL DEFAULT 1,
  monat DATE,
  verbraucht_usd NUMERIC(18,12) NOT NULL DEFAULT 0,
  gesetzt_von TEXT,
  gesetzt_am TIMESTAMPTZ
);
-- jev_optionen (a5fd30ea): globale Jev-Optionen als Name -> JSON, z. B. erklaerung_sprachen {de,en}, jev_sprache.
-- Keine Zeile = Standardwert (beide Sprachen an, jev_sprache en).
CREATE TABLE IF NOT EXISTS jev_optionen (
  name TEXT PRIMARY KEY,
  wert JSONB NOT NULL,
  gesetzt_von TEXT,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- P15-T33 E1 (11.10.2026): Erklaerungs-Topf (Konzept 0a089e5d v3). Nur neue Tabellen, keine Sperren auf Bestand.
-- erklaerungen: GLOBALER Topf generischer Erklaerungen. Lage/Wieso/Abhilfe je Sprache nullable; welche Sprachen beim
-- Ablegen Pflicht sind, regelt jev_optionen.erklaerung_sprachen. familie = Pruefer-Familie (typescript, json ...),
-- schluessel = quelle|familie|code (nur Ordnung/Statistik). kennung = optionale eindeutige Kurzkennung.
CREATE TABLE IF NOT EXISTS erklaerungen (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kennung TEXT UNIQUE,
  familie TEXT NOT NULL,
  schluessel TEXT,
  lage_de TEXT,
  wieso_de TEXT,
  abhilfe_de TEXT,
  lage_en TEXT,
  wieso_en TEXT,
  abhilfe_en TEXT,
  status TEXT NOT NULL DEFAULT 'vorgeschlagen' CHECK (status IN ('vorgeschlagen', 'verifiziert', 'stillgelegt')),
  status_grund TEXT,
  gewaehlt_n INTEGER NOT NULL DEFAULT 0,
  verifiziert_n INTEGER NOT NULL DEFAULT 0,
  passt_nicht_n INTEGER NOT NULL DEFAULT 0,
  verifiziert_am TIMESTAMPTZ,
  erstellt_von TEXT,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  geaendert_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (lage_de IS NOT NULL OR lage_en IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_erklaerungen_familie ON erklaerungen(familie, status);
-- erklaerung_faelle: offene Faelle (Fehler OHNE sicher passende verifizierte Erklaerung) mit maskiertem Schatten
-- (Ausschnitt +-30 nachher, vorher, Diff). Ein Fall je (project, datei, schluessel); geloescht nach verifizierter
-- Antwort oder nach dem Stufenmodell (3 Monate Verwerfen mit User-Zustimmung, 6 markiert, 9 automatisch).
CREATE TABLE IF NOT EXISTS erklaerung_faelle (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  agent_id TEXT,
  datei TEXT NOT NULL,
  familie TEXT NOT NULL,
  schluessel TEXT NOT NULL,
  befund JSONB NOT NULL,
  bezug JSONB NOT NULL,
  schatten JSONB NOT NULL,
  jev JSONB,
  erklaerung_id UUID REFERENCES erklaerungen(id) ON DELETE SET NULL,
  erklaert_von TEXT,
  erklaert_am TIMESTAMPTZ,
  haeufigkeit INTEGER NOT NULL DEFAULT 1,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  aktualisiert_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verwerfen_angefragt_am TIMESTAMPTZ,
  markiert_am TIMESTAMPTZ,
  UNIQUE (project, datei, schluessel)
);
CREATE INDEX IF NOT EXISTS idx_erklaerung_faelle_erstellt ON erklaerung_faelle(erstellt_am);
-- P15-T33 E2 (11.10.2026): persistente Warteschlange des Erklaerungs-Topfs. Der Worker sichert jede Fehlersituation
-- VORBEREITET (Schatten maskiert, Hashes, Befund - kein Volltext), bevor er Jev fragt, und loescht die Zeile danach.
-- Bricht der Prozess ab, holt ein Prozess sie beim Start bzw. in der Tagespruefung nach (Claim geclaimt_am, verwaist
-- nach 5 Minuten, SKIP LOCKED). Nur neue Tabelle, keine Sperren auf Bestand.
CREATE TABLE IF NOT EXISTS erklaerung_ereignisse (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  agent_id TEXT,
  datei TEXT NOT NULL,
  familie TEXT NOT NULL,
  schluessel TEXT NOT NULL,
  befund JSONB NOT NULL,
  bezug JSONB NOT NULL,
  schatten JSONB NOT NULL,
  versuche INTEGER NOT NULL DEFAULT 0,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  geclaimt_am TIMESTAMPTZ,
  geclaimt_von TEXT
);
-- P15 E1 (11.10.2026): Entscheidungs-Topf (Konzept 6591b268, User e7b013c2, E0 bfbf7968). GLOBAL: Eintraege sind
-- Vorlagen ueber alle Projekte, herkunft_projekt nennt nur, wo sie entstanden. Ein Eintrag = EINE atomare
-- User-Entscheidung (Wortlaut + Aufbereitung je Sprache). Nur User-Herkunft (S3: autonome Jev-Entscheidungen
-- werden nie Praezedenz). embedding_en ist abgeleitet (frage + gilt_wenn), PG ist die Wahrheit.
-- Nur neue Tabelle und neue Spalten (NULL bzw. konstanter Default) in jev_entscheidungen, keine Sperren auf Bestand.
CREATE TABLE IF NOT EXISTS jev_entscheidungstopf (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kennung TEXT UNIQUE,
  herkunft_projekt TEXT,
  themen TEXT[] NOT NULL DEFAULT '{}',
  kategorie TEXT NOT NULL,
  kandidat BOOLEAN NOT NULL DEFAULT true,
  frage_de TEXT,
  frage_en TEXT,
  optionen JSONB,
  gewaehlte_option TEXT,
  kontext TEXT,
  antwort_wortlaut TEXT NOT NULL,
  wortlaut_rekonstruiert BOOLEAN NOT NULL DEFAULT false,
  aufbereitet_de JSONB,
  aufbereitet_en JSONB,
  herkunft TEXT NOT NULL CHECK (herkunft IN ('tool', 'thought', 'seed', 'korrektur', 'chat', 'ask_user_question')),
  quelle_ref TEXT,
  status TEXT NOT NULL DEFAULT 'roh' CHECK (status IN ('roh', 'aktiv', 'ersetzt', 'stillgelegt')),
  ersetzt_durch UUID,
  status_grund TEXT,
  gewaehlt_n INTEGER NOT NULL DEFAULT 0,
  bestaetigt_n INTEGER NOT NULL DEFAULT 0,
  korrigiert_n INTEGER NOT NULL DEFAULT 0,
  embedding_en REAL[],
  embedding_modell TEXT,
  erfasst_von TEXT,
  aufbereitet_von TEXT,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  geaendert_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (frage_de IS NOT NULL OR frage_en IS NOT NULL),
  CHECK (status <> 'aktiv' OR aufbereitet_de IS NOT NULL OR aufbereitet_en IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_jev_entscheidungstopf_status ON jev_entscheidungstopf(status, kategorie);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jev_entscheidungstopf_thought ON jev_entscheidungstopf(quelle_ref) WHERE herkunft = 'thought';
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS praezedenz_id UUID;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS praezedenz_confidence DOUBLE PRECISION;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS ohne_praezedenz BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS irreversibel_p DOUBLE PRECISION;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS durchsicht TEXT;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS durchsicht_am TIMESTAMPTZ;
ALTER TABLE jev_entscheidungen ADD COLUMN IF NOT EXISTS durchsicht_von TEXT;

CREATE TABLE IF NOT EXISTS onboarding_ruhe (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  ruhe_bis TIMESTAMPTZ NOT NULL,
  gesetzt_von TEXT,
  gesetzt_am TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  recipient_id TEXT,
  content TEXT NOT NULL,
  timestamp TIMESTAMPTZ DEFAULT NOW()
);

-- P10-T49: Chat-Lesestand bleibt über Prozess- und Transportwechsel erhalten.
CREATE TABLE IF NOT EXISTS chat_lesestand (
  project TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  letzte_id BIGINT NOT NULL DEFAULT 0,
  letzte_hinweis_id BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project, agent_id)
);
-- P10-T62: Zustellstand unabhängig vom Lesestand; bestehende Installationen ergänzen.
ALTER TABLE chat_lesestand ADD COLUMN IF NOT EXISTS letzte_hinweis_id BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS tech_docs (
  id TEXT PRIMARY KEY,
  framework TEXT NOT NULL,
  version TEXT NOT NULL,
  section TEXT,
  content TEXT NOT NULL,
  type TEXT,
  category TEXT DEFAULT 'framework',
  content_hash TEXT UNIQUE,
  source TEXT DEFAULT 'context7',
  indexed_at TIMESTAMPTZ DEFAULT NOW()
);

-- P12-T17 (c7-auto): Context7-Bibliotheksregister — eine Zeile je Bibliothek, GLOBAL (Context7-Docs
-- sind projektuebergreifend, tech_docs.project NULL). Grundlage der sparsamen Automatik
-- (services/context7-automatik.ts): abgerufen wird nur, was hier fehlt oder wofuer Context7 ein
-- neueres lastUpdateDate meldet. framework = kleingeschrieben wie tech_docs.framework.
-- status: bestand (aus vorhandenen tech_docs uebernommen, ohne Abruf) | abgerufen | nur_suche (nur der kleine
-- Such-Fetch, Gesamtabruf steht aus) | nicht_gefunden | fehler.
-- quelle_stand = lastUpdateDate von Context7 zum eigenen Stand; abfragen = bisherige Queries (nur Information).
CREATE TABLE IF NOT EXISTS context7_bibliotheken (
  framework TEXT PRIMARY KEY,
  anzeige_name TEXT,
  status TEXT NOT NULL DEFAULT 'abgerufen',
  library_id TEXT,
  titel TEXT,
  quelle_stand TIMESTAMPTZ,
  versions TEXT[] NOT NULL DEFAULT '{}',
  trust_score REAL,
  benchmark_score REAL,
  total_snippets INTEGER,
  chunks INTEGER NOT NULL DEFAULT 0,
  abfragen TEXT[] NOT NULL DEFAULT '{}',
  gesamt_tokens INTEGER,
  abgerufen_am TIMESTAMPTZ,
  letzter_check TIMESTAMPTZ,
  naechster_check TIMESTAMPTZ,
  letzter_fehler TEXT,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_context7_bibliotheken_check ON context7_bibliotheken(naechster_check);

-- P12-T17 (c7-auto): Context7-Kontingent (services/context7-kontingent.ts), genau eine Zeile (id = 1):
-- Monatszaehler (monat = Beginn des Abrechnungsmonats) fuer JEDEN Aufruf mit API-Key, Tageszaehler,
-- Pause nach 429/Quota, gemerktes tokens-Maximum des Gesamtabrufs. In PG, damit alles Neustarts ueberlebt.
CREATE TABLE IF NOT EXISTS context7_automatik_stand (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  monat DATE,
  abrufe_monat INTEGER NOT NULL DEFAULT 0,
  tag DATE,
  abrufe_heute INTEGER NOT NULL DEFAULT 0,
  abrufe_gesamt BIGINT NOT NULL DEFAULT 0,
  letzter_aufruf TIMESTAMPTZ,
  pause_bis TIMESTAMPTZ,
  pause_grund TEXT,
  tokens_max INTEGER
);
INSERT INTO context7_automatik_stand (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE context7_automatik_stand ADD COLUMN IF NOT EXISTS einstellungen JSONB NOT NULL DEFAULT '{}';
ALTER TABLE context7_bibliotheken ADD COLUMN IF NOT EXISTS versionswechsel BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS context7_projekt_stand (
  project TEXT PRIMARY KEY,
  bibliotheken JSONB NOT NULL DEFAULT '[]',
  erkannt_am TIMESTAMPTZ,
  fehler TEXT
);

CREATE TABLE IF NOT EXISTS code_files (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL,
  chunk_count INTEGER DEFAULT 0,
  file_size INTEGER DEFAULT 0,
  indexed_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(project, file_path)
);

CREATE TABLE IF NOT EXISTS projects (
  name TEXT NOT NULL,
  hostname TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  last_access TIMESTAMPTZ DEFAULT NOW(),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (name, hostname)
);
-- Migration: enabled-Flag fuer bestehende Tabellen (deaktivierte Projekte
-- werden vom Parser-Worker uebersprungen — siehe parser-worker.ts).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;

-- P10-T40/P10-T43: gemeinsame persistente Hinweis-Drossel, je Projekt abschaltbar.
CREATE TABLE IF NOT EXISTS hinweis_optionen (
  project TEXT PRIMARY KEY,
  aktiv BOOLEAN NOT NULL DEFAULT TRUE,
  geschuetzter_hauptbranch TEXT NOT NULL DEFAULT 'main',
  gesetzt_von TEXT,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE hinweis_optionen ADD COLUMN IF NOT EXISTS geschuetzter_hauptbranch TEXT NOT NULL DEFAULT 'main';
CREATE TABLE IF NOT EXISTS hinweis_gesehen (
  project TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  art TEXT NOT NULL,
  sitzung TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  gezeigt_am TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (project, agent_id, art)
);

-- EMBED-PRIORITAET (P12-T12, 11.10.2026): Reihenfolge, in der der Parser-Worker Projekte mit
-- offenem Embedding-Rueckstand bedient (projekteMitBacklog). Stufe 1 = zuerst ... 4 = zuletzt;
-- ohne Eintrag gilt 3. Eigene Tabelle statt Spalte in projects, weil projects je Projekt eine
-- Zeile JE HOSTNAME hat (siehe SETUP-1 unten). Gesetzt ueber intern(embed_prioritaet).
CREATE TABLE IF NOT EXISTS embed_prioritaet (
  project TEXT PRIMARY KEY,
  stufe INTEGER NOT NULL CHECK (stufe BETWEEN 1 AND 4),
  gesetzt_von TEXT,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- P15-T12 E4: Projekt zurueckstellen (intern warteschlange_verschieben): bis dahin weder Code-Claims
-- (embedding-claims.ts projektWahl) noch Parsen (projekteMitBacklog). Vorgezogene Chunks (prio > 0) gehen vor.
ALTER TABLE embed_prioritaet ADD COLUMN IF NOT EXISTS zurueckgestellt_bis TIMESTAMPTZ;

-- SETUP-1: Setup-Phase-Tracking (projektweiter Einrichtungsfortschritt).
-- Eigene Tabelle statt Spalte in projects, weil projects PK (name, hostname)
-- hat — pro Projekt eine Zeile JE HOSTNAME (inkl. virtuellem 'rest-api'-Eintrag,
-- siehe registerVirtualProject). setupPhase ist aber projektweit: ein Setup wird
-- oft lokal begonnen und soll ueber die REST-API (virtueller Host) abgeschlossen
-- werden koennen. Als Spalte in projects gaebe es N Kopien desselben Werts ohne
-- eindeutige Quelle. Ersetzt .synapse/status.json als primaere Datenquelle, analog
-- zu wrapper_status fuer Spezialisten. status.json bleibt optionaler Cache/Fallback.
CREATE TABLE IF NOT EXISTS project_setup_status (
  project TEXT PRIMARY KEY,
  setup_phase TEXT NOT NULL DEFAULT 'none',  -- none|initial-pending|initial-done|post-indexing-pending|complete
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_events (
  id SERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  event_type TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  scope TEXT NOT NULL DEFAULT 'all',
  source_id TEXT NOT NULL,
  payload TEXT,
  requires_ack BOOLEAN DEFAULT true,
  dedupe_key TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE agent_events ADD COLUMN IF NOT EXISTS dedupe_key TEXT;

CREATE TABLE IF NOT EXISTS agent_event_acks (
  event_id INTEGER REFERENCES agent_events(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  acked_at TIMESTAMPTZ DEFAULT NOW(),
  reaction TEXT,
  PRIMARY KEY (event_id, agent_id)
);

CREATE TABLE IF NOT EXISTS file_versions (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  file_path TEXT NOT NULL,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  edit_action TEXT,
  agent_id TEXT,
  batch_id BIGINT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS reason TEXT;
-- IDEA-3a: History Enrichment (additive, alle nullable)
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS feature_tag TEXT;
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS parent_version_id BIGINT;
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS git_commit_sha TEXT;
-- IDEA-6: KI-eigene Analyse/Beobachtungen pro Batch, optional
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS agent_note TEXT;
-- P15-T22 (11.10.2026): Unified-Diff der Aenderung, die diese Version abgeloest hat (content ist der
-- Stand VOR dem Schreiben). Nach einem commit nebenlaeufig gefuellt, sonst beim Lesen nachberechnet.
-- Nullable ohne DEFAULT: ADD COLUMN ist nur eine Katalog-Aenderung, kein Umschreiben der Tabelle.
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS diff JSONB;
-- P6-T24: optionale Task-Zuordnung, ohne Bestands-Backfill oder Default.
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS task_id TEXT;
CREATE INDEX IF NOT EXISTS idx_fv_task_id ON file_versions(task_id) WHERE task_id IS NOT NULL;
-- P6-T26: ausschliesslich explizite Nachzuordnungen, kein Backfill des Altbestands.
CREATE TABLE IF NOT EXISTS file_version_task_zuordnungen (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  version_id BIGINT NOT NULL,
  vorher_task_id TEXT,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  grund TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fv_task_zuordnung_version
  ON file_version_task_zuordnungen(version_id, id);
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'file_versions_parent_version_id_fkey'
  ) THEN
    ALTER TABLE file_versions ADD CONSTRAINT file_versions_parent_version_id_fkey
      FOREIGN KEY (parent_version_id) REFERENCES file_versions(id) ON DELETE SET NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_fv_feature_tag ON file_versions(project, feature_tag) WHERE feature_tag IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fv_git_sha ON file_versions(git_commit_sha) WHERE git_commit_sha IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fv_parent ON file_versions(parent_version_id) WHERE parent_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_memories_project ON memories(project);
CREATE INDEX IF NOT EXISTS idx_thoughts_project ON thoughts(project);
CREATE INDEX IF NOT EXISTS idx_plans_project ON plans(project);
CREATE INDEX IF NOT EXISTS idx_proposals_project ON proposals(project);
CREATE INDEX IF NOT EXISTS idx_chat_messages_project ON chat_messages(project, timestamp);
CREATE INDEX IF NOT EXISTS idx_chat_messages_recipient ON chat_messages(recipient_id);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_project ON agent_sessions(project);
CREATE INDEX IF NOT EXISTS idx_tech_docs_framework ON tech_docs(framework, version);
CREATE INDEX IF NOT EXISTS idx_tech_docs_hash ON tech_docs(content_hash);

-- P12-T16 (docs-pg, 11.10.2026): Tech-Docs PG-first.
-- project: NULL = global (source context7, Qdrant tech_docs_cache), sonst projektgebunden
-- (source research/manual, Qdrant project_<p>_docs). Bis zum Migrationsskript
-- packages/core/scripts/tech-docs-nach-pg.mjs haben ALLE Bestandszeilen project NULL.
-- embedded_at: Nachzug wie bei memories (DEFAULT NOW() + DROP DEFAULT: Altbestand gilt als
-- eingebettet, neue Zeilen starten mit NULL und werden vom Backlog gesehen).
-- Dedupe: der benannte Constraint tech_docs_content_hash_key (UNIQUE content_hash, global)
-- verhindert, dass dieselbe Recherche in zwei Projekten liegt -> ersetzt durch einen
-- Unique-Index je (Projekt, Hash); global = ''. Der Index idx_tech_docs_hash bleibt.
ALTER TABLE tech_docs ADD COLUMN IF NOT EXISTS project TEXT;
ALTER TABLE tech_docs ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE tech_docs ALTER COLUMN embedded_at DROP DEFAULT;
ALTER TABLE tech_docs DROP CONSTRAINT IF EXISTS tech_docs_content_hash_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tech_docs_project_hash ON tech_docs ((COALESCE(project, '')), content_hash);
CREATE INDEX IF NOT EXISTS idx_tech_docs_project ON tech_docs(project);
CREATE INDEX IF NOT EXISTS idx_tech_docs_embed_backlog ON tech_docs(indexed_at) WHERE embedded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_code_files_project ON code_files(project);
CREATE INDEX IF NOT EXISTS idx_code_files_path ON code_files(project, file_path);
CREATE INDEX IF NOT EXISTS idx_code_files_type ON code_files(project, file_type);

CREATE INDEX IF NOT EXISTS idx_agent_events_project ON agent_events(project, created_at);
CREATE INDEX IF NOT EXISTS idx_agent_events_type ON agent_events(event_type);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_events_dedupe
  ON agent_events(project, event_type, scope, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agent_event_acks_agent ON agent_event_acks(agent_id);

CREATE INDEX IF NOT EXISTS idx_file_versions_lookup ON file_versions(project, file_path, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_file_versions_batch ON file_versions(batch_id) WHERE batch_id IS NOT NULL;

-- Migration: Neue Spalten fuer Code-Intelligence
ALTER TABLE code_files ADD COLUMN IF NOT EXISTS content TEXT;
ALTER TABLE code_files ADD COLUMN IF NOT EXISTS content_hash TEXT;
-- INDEX-3: mit welcher Parser-Version wurde die Datei zuletzt geparst?
-- NULL bedeutet UNBEKANNT und loest bewusst KEINEN Reparse aus — sonst wuerde
-- die Einfuehrung selbst den gesamten Bestand auf einen Schlag neu parsen.
-- Die Spalte fuellt sich beim naechsten regulaeren Parse jeder Datei.
ALTER TABLE code_files ADD COLUMN IF NOT EXISTS parser_version INTEGER;
ALTER TABLE code_files ADD COLUMN IF NOT EXISTS parsed_at TIMESTAMPTZ;
ALTER TABLE code_files ADD COLUMN IF NOT EXISTS tsv TSVECTOR;
ALTER TABLE code_files ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_code_files_tsv ON code_files USING GIN(tsv);

-- CI-2 (15.08.2026): ZWEITE Spalte, an Bezeichnergrenzen zerlegt.
--
-- WARUM: tsv nutzt 'english' und behandelt punktgetrennte Bezeichner als EIN Token
-- (ts_debug: this.foo -> host, Log.d -> file, System.out.println -> host). Die Anfrage
-- sucht 'log' und trifft 'log.d' nie; 'this' ist zusaetzlich ein englisches Stoppwort und
-- faellt ganz aus der Anfrage. GEMESSEN ueber 87.942 Dateien: "this." steht in 2.746
-- Dateien und wurde in KEINER gefunden; System.out 87 % Ausfall, self. 46 %, Log. 38 %.
--
-- WARUM ZUSAETZLICH UND NICHT STATT: 'simple' kennt kein Stemming. Bei "Request" faende
-- die Zerlegung allein 2.399 Dateien NICHT, die 'english' ueber requests/requesting sehr
-- wohl findet (heute: 1.386 verpasst). Erst die ODER-Verknuepfung gewinnt ueberall:
-- Request 759 statt 1.386, await 98 statt 203, this. 12 statt 2.749.
--
-- ⚠️ KAPPUNG BEI 750.000 ZEICHEN, GEMESSEN, NICHT GESCHAETZT: to_tsvector bricht ab
-- 1.048.575 Bytes ERGEBNIS-Groesse ab (nicht Eingabe). 'simple' erzeugt aus demselben Text
-- mehr Lexeme als 'english', weil nichts wegfaellt. Ungekappt reisst genau eine Datei die
-- Grenze (php/jscripts/maintenance/zxcvbn.js, 821 KB), bei 750.000 Zeichen keine einzige.
-- Der Trigger wuerde sonst werfen — und ein fehlgeschlagener Trigger laesst das SPEICHERN
-- der Datei scheitern, nicht nur die Indizierung.
ALTER TABLE code_files ADD COLUMN IF NOT EXISTS tsv_zerlegt TSVECTOR;
CREATE INDEX IF NOT EXISTS idx_code_files_tsv_zerlegt ON code_files USING GIN(tsv_zerlegt);
CREATE INDEX IF NOT EXISTS idx_code_files_hash ON code_files(project, content_hash);

-- KEINE BESCHRAENKUNG BEIM AENDERN (29.09.2026): to_tsvector bricht bei mehr als 1.048.575
-- Bytes ERGEBNIS ab, und ein werfender Trigger liess das SPEICHERN scheitern — gemessen:
-- 150.000 kurze Zeilen (1,1 MB) ergaben 1,6 MB tsvector, commit brach ab. Jetzt wird der
-- Inhalt immer vollstaendig gespeichert. Passt der Index nicht, wird er stueckweise (200.000
-- Zeichen je Stueck) OHNE Positionen (strip) zusammengesetzt, so weit er in die Grenze passt.
-- Wortsuche bleibt, nur Phrasen-/Abstandssuche entfaellt fuer solche Riesendateien. Kleine
-- Inhalte gehen ohne Ausnahmeblock (keine Subtransaktion je Schreibvorgang).
CREATE OR REPLACE FUNCTION code_files_tsv_sicher(cfg regconfig, inhalt text) RETURNS tsvector AS $$
DECLARE
  ergebnis tsvector := ''::tsvector;
  stueck constant integer := 200000;
  pos integer := 1;
BEGIN
  IF length(inhalt) <= 100000 THEN
    RETURN to_tsvector(cfg, inhalt);
  END IF;
  IF length(inhalt) <= 1000000 THEN
    BEGIN
      RETURN to_tsvector(cfg, inhalt);
    EXCEPTION WHEN program_limit_exceeded THEN
      NULL;
    END;
  END IF;
  WHILE pos <= length(inhalt) LOOP
    BEGIN
      ergebnis := ergebnis || strip(to_tsvector(cfg, substr(inhalt, pos, stueck)));
    EXCEPTION WHEN program_limit_exceeded THEN
      RETURN ergebnis;
    END;
    pos := pos + stueck;
  END LOOP;
  RETURN ergebnis;
END
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION code_files_tsv_trigger() RETURNS trigger AS $$
BEGIN
  NEW.tsv := code_files_tsv_sicher('english', COALESCE(NEW.content, ''));
  -- CI-2: zusaetzlich an Nicht-Alphanumerik zerlegt, damit this.foo als 'this' und 'foo'
  -- auffindbar wird. Die Groessengrenze faengt jetzt code_files_tsv_sicher ab (vorher
  -- left(..., 750000), siehe Begruendung oben bei der Spalte) — die ganze Datei wird indiziert.
  NEW.tsv_zerlegt := code_files_tsv_sicher(
    'simple',
    regexp_replace(COALESCE(NEW.content, ''), '[^A-Za-z0-9]+', ' ', 'g')
  );
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_code_files_tsv ON code_files;
CREATE TRIGGER trg_code_files_tsv
  BEFORE INSERT OR UPDATE OF content ON code_files
  FOR EACH ROW EXECUTE FUNCTION code_files_tsv_trigger();

CREATE TABLE IF NOT EXISTS code_symbols (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  file_path TEXT NOT NULL,
  symbol_type TEXT NOT NULL,
  name TEXT,
  value TEXT,
  line_start INTEGER NOT NULL,
  line_end INTEGER,
  parent_symbol TEXT REFERENCES code_symbols(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  params TEXT[],
  return_type TEXT,
  is_exported BOOLEAN DEFAULT false,
  usage_count INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_code_symbols_project ON code_symbols(project);
CREATE INDEX IF NOT EXISTS idx_code_symbols_type ON code_symbols(project, symbol_type);
CREATE INDEX IF NOT EXISTS idx_code_symbols_name ON code_symbols(project, name);
CREATE INDEX IF NOT EXISTS idx_code_symbols_file ON code_symbols(project, file_path);
-- parent_symbol hat einen self-FK (parent_symbol -> id) ON DELETE CASCADE. Ohne Index
-- muss jeder Symbol-DELETE die Tabelle seq-scannen, um Cascade-Kinder zu finden →
-- per-Datei-DELETE wird bei großen/duplizierten Dateien extrem langsam (Minuten).
CREATE INDEX IF NOT EXISTS idx_code_symbols_parent_symbol ON code_symbols(parent_symbol);

CREATE TABLE IF NOT EXISTS code_references (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  symbol_id TEXT NOT NULL REFERENCES code_symbols(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  line_number INTEGER NOT NULL,
  context TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_code_references_symbol ON code_references(symbol_id);
CREATE INDEX IF NOT EXISTS idx_code_references_file ON code_references(project, file_path);
CREATE INDEX IF NOT EXISTS idx_code_references_project ON code_references(project);

CREATE TABLE IF NOT EXISTS code_chunks (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  file_path TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  embedded_at TIMESTAMPTZ,
  FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_code_chunks_file ON code_chunks(project, file_path);
CREATE INDEX IF NOT EXISTS idx_code_chunks_unembedded ON code_chunks(project) WHERE embedded_at IS NULL;

-- GPU-2: verteilte Pull-Claims. Altbestand bleibt claimbar; content_hash wird beim
-- ersten Claim serverseitig aus dem aktuellen Inhalt berechnet. Lease/Token sind
-- reine Arbeitszustaende, embedded_at bleibt die fachliche Quelle der Wahrheit.
ALTER TABLE code_chunks ADD COLUMN IF NOT EXISTS content_hash TEXT;
ALTER TABLE code_chunks ADD COLUMN IF NOT EXISTS claim_token TEXT;
ALTER TABLE code_chunks ADD COLUMN IF NOT EXISTS claimed_by TEXT;
ALTER TABLE code_chunks ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
ALTER TABLE code_chunks ADD COLUMN IF NOT EXISTS claim_attempt INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_code_chunks_claimable
  ON code_chunks(lease_until, project, file_path, chunk_index)
  WHERE embedded_at IS NULL;

-- Ordnung INNERHALB eines Projekts. Der Index oben beginnt mit lease_until und
-- taugt deshalb nicht, wenn die Auswahl zuerst das Projekt festlegt und dann
-- der Reihe nach dessen Chunks nimmt — genau das tut claimEmbeddingChunks seit
-- dem 01.08.2026, weil die einstufige Auswahl 7,9 s je Runde brauchte.
CREATE INDEX IF NOT EXISTS idx_code_chunks_claim_ordnung
  ON code_chunks(project, file_path, chunk_index)
  WHERE embedded_at IS NULL;

-- P15-T12 E4 (11.10.2026): Einzel-Chunk-Steuerung fuer intern(warteschlange_verschieben).
-- prio: NULL = normal (Regelfall); > 0 = vor allen anderen (alle Projekte, hoechster Wert zuerst);
--   < 0 = ans Ende seines Projekts. zurueckgestellt_bis: bis dahin claimt niemand den Chunk.
-- Bewusst KEIN Schein-Claim ueber claimed_by/lease_until: Claims gehoeren Knoten mit Token und
--   Lease; die Diagnose (durchsatz, warum_nicht) wuerde sonst verfaelscht.
-- Beide Spalten ohne DEFAULT: ADD COLUMN ist dann nur eine Katalog-Aenderung, kein Umschreiben.
ALTER TABLE code_chunks ADD COLUMN IF NOT EXISTS prio SMALLINT;
ALTER TABLE code_chunks ADD COLUMN IF NOT EXISTS zurueckgestellt_bis TIMESTAMPTZ;
-- Schritt 0 und 2 der Claim-Abfrage (embedding-claims.ts CLAIM_SQL): leer, solange niemand prio setzt.
CREATE INDEX IF NOT EXISTS idx_code_chunks_prio
  ON code_chunks(prio DESC, project, file_path, chunk_index)
  WHERE embedded_at IS NULL AND prio IS NOT NULL;
-- Zurueckgestellte Chunks finden (warteschlange_liste/_verschieben, warum_nicht) ohne Vollscan.
CREATE INDEX IF NOT EXISTS idx_code_chunks_zurueckgestellt
  ON code_chunks(project, zurueckgestellt_bis)
  WHERE zurueckgestellt_bis IS NOT NULL;

-- ============================================================================
-- CodeIntel Ablauf-Ebene (Statement-/Execution-Flow)
-- code_statements: pro Datei geordnete Statements (top-level + innerhalb Scopes)
-- code_call_edges: Aufruf-Kanten (CallExpression/new/method/await) je Statement
-- ============================================================================
CREATE TABLE IF NOT EXISTS code_statements (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  file_path TEXT NOT NULL,
  scope_type TEXT,                -- 'module' | 'function' | 'method' | 'class' | ...
  scope_name TEXT,                -- Name des umschliessenden Scopes (z.B. Funktionsname)
  statement_type TEXT NOT NULL,   -- 'if' | 'for' | 'while' | 'call' | 'return' | 'assignment' | ...
  node_kind TEXT,                 -- roher AST-Kind-Name (z.B. 'IfStatement', 'CallExpression')
  line_start INTEGER NOT NULL,
  line_end INTEGER,
  order_index INTEGER NOT NULL,   -- Reihenfolge innerhalb des Scopes (0-basiert)
  depth INTEGER NOT NULL DEFAULT 0, -- Verschachtelungstiefe
  parent_statement_id BIGINT REFERENCES code_statements(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  text TEXT,                      -- gekuerzter Quelltext des Statements
  callee TEXT,                    -- bei calls: aufgerufener Name
  receiver TEXT,                  -- bei method-calls: Receiver-Ausdruck (z.B. 'pool')
  assigned_to TEXT,               -- bei assignments: Ziel-Variable
  condition_text TEXT,            -- bei if/while/for: Bedingungstext
  is_top_level BOOLEAN NOT NULL DEFAULT false,
  is_awaited BOOLEAN NOT NULL DEFAULT false,
  metadata JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS idx_code_statements_file ON code_statements(project, file_path);
CREATE INDEX IF NOT EXISTS idx_code_statements_toplevel ON code_statements(project, is_top_level) WHERE is_top_level = true;
CREATE INDEX IF NOT EXISTS idx_code_statements_scope ON code_statements(project, file_path, scope_name);
CREATE INDEX IF NOT EXISTS idx_code_statements_parent ON code_statements(parent_statement_id) WHERE parent_statement_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS code_call_edges (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  file_path TEXT NOT NULL,
  caller_scope TEXT,              -- umschliessender Scope-Name des Aufrufs
  statement_id BIGINT REFERENCES code_statements(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  callee_name TEXT NOT NULL,      -- aufgerufener Funktions-/Methodenname
  callee_receiver TEXT,           -- Receiver-Ausdruck bei method-calls
  target_symbol_id TEXT REFERENCES code_symbols(id) ON DELETE SET NULL, -- aufgeloestes Ziel-Symbol (optional)
  line_number INTEGER NOT NULL,
  call_kind TEXT,                 -- 'function' | 'method' | 'new' | 'await'
  confidence REAL DEFAULT 1.0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS idx_code_call_edges_file ON code_call_edges(project, file_path);
CREATE INDEX IF NOT EXISTS idx_code_call_edges_callee ON code_call_edges(project, callee_name);
CREATE INDEX IF NOT EXISTS idx_code_call_edges_statement ON code_call_edges(statement_id) WHERE statement_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_code_call_edges_target ON code_call_edges(target_symbol_id) WHERE target_symbol_id IS NOT NULL;

-- Migration: FKs auf code_files DEFERRABLE machen (fuer move-Operation).
-- NUR umbauen, wenn der FK noch NICHT deferrable ist (pg_constraint.condeferrable). Vorher lief DROP+ADD bei JEDEM API-Start; das
-- Validieren auf ~11,3 Mio Zeilen brach am statement_timeout (60 s, 57014) und liess den Start mehrfach scheitern (t277).
DO $$ BEGIN
  -- code_symbols FK
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'code_symbols_project_file_path_fkey' AND conrelid = 'code_symbols'::regclass AND NOT condeferrable) THEN
    ALTER TABLE code_symbols DROP CONSTRAINT code_symbols_project_file_path_fkey;
    ALTER TABLE code_symbols ADD CONSTRAINT code_symbols_project_file_path_fkey
      FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
  END IF;
  -- code_references FK
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'code_references_project_file_path_fkey' AND conrelid = 'code_references'::regclass AND NOT condeferrable) THEN
    ALTER TABLE code_references DROP CONSTRAINT code_references_project_file_path_fkey;
    ALTER TABLE code_references ADD CONSTRAINT code_references_project_file_path_fkey
      FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
  END IF;
  -- code_chunks FK
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'code_chunks_project_file_path_fkey' AND conrelid = 'code_chunks'::regclass AND NOT condeferrable) THEN
    ALTER TABLE code_chunks DROP CONSTRAINT code_chunks_project_file_path_fkey;
    ALTER TABLE code_chunks ADD CONSTRAINT code_chunks_project_file_path_fkey
      FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;

-- Watcher Debug-Log (alle rohen chokidar-Events, auch nicht-indexierte)
CREATE TABLE IF NOT EXISTS watcher_events (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  event_type TEXT NOT NULL,
  file_path TEXT NOT NULL,
  details JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_watcher_events_project_time ON watcher_events(project, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_watcher_events_path ON watcher_events(project, file_path);

-- Error Patterns (global, kein Projekt-Filter)
CREATE TABLE IF NOT EXISTS error_patterns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  description TEXT NOT NULL,
  fix TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  model_scope TEXT NOT NULL,
  found_by TEXT NOT NULL,
  found_in_model TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
-- P12-T12 (11.10.2026): error_patterns im Nachzug, Muster wie memories (Bestand = eingebettet).
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE error_patterns ALTER COLUMN embedded_at DROP DEFAULT;
-- P15-T17 E1 (11.10.2026): Muster erkennen den Fehler statt nur das Thema (Konzept thought 6236baf2).
-- Alle Spalten nullable und ohne Default: reine Katalog-Aenderung, keine Tabellen-Umschreibung.
-- status NULL = Bestand = themenhinweis. erkennung/geltung siehe services/fehlermuster-erkennung.ts.
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS titel TEXT;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS warum TEXT;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS erkennung JSONB;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS geltung JSONB;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS verweise JSONB;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS beispiel_falsch TEXT;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS beispiel_richtig TEXT;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS stillgelegt_grund TEXT;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS ersetzt_durch UUID;
ALTER TABLE error_patterns ADD COLUMN IF NOT EXISTS statistik JSONB;

-- Error Pattern Seen Tracking
CREATE TABLE IF NOT EXISTS error_pattern_seen (
  pattern_id UUID REFERENCES error_patterns(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  shown_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (pattern_id, session_id)
);
CREATE INDEX IF NOT EXISTS idx_error_pattern_seen_session
  ON error_pattern_seen(session_id);

-- Specialist Channels (Gruppenchat) — aus agents/schema.ts nach core verschoben
CREATE TABLE IF NOT EXISTS specialist_channels (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  project TEXT NOT NULL,
  description TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(name, project)
);

-- P22-T254: Lesestand des einzelnen Users, getrennt von Agent-Mitgliedschaften.
ALTER TABLE specialist_channels ADD COLUMN IF NOT EXISTS user_last_read_message_id BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS specialist_channel_members (
  channel_id INTEGER REFERENCES specialist_channels(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL,
  joined_at TIMESTAMPTZ DEFAULT NOW(),
  last_read_message_id BIGINT,
  last_notified_message_id BIGINT,
  read_initialized_at TIMESTAMPTZ,
  PRIMARY KEY (channel_id, agent_name)
);

-- CH-5 (15.08.2026): archivieren statt loeschen.
-- Ein ausgewerteter Channel verschwindet aus den Listen, seine Nachrichten bleiben aber
-- vollstaendig erhalten. Loeschen waere unumkehrbar: an specialist_channel_messages haengt
-- ON DELETE CASCADE, der Wortlaut waere weg. Das Memory haelt das AUSGEWERTETE Wissen, nicht
-- jeden Nebensatz — und Speicher kostet hier nichts.
ALTER TABLE specialist_channels ADD COLUMN IF NOT EXISTS archiviert_am TIMESTAMPTZ;

-- CH-8 (15.08.2026): Nachrichten archivieren, ohne den Channel zu schliessen.
-- Fuer den Standardchannel <projekt>-general, der NIE geschlossen wird (CH-7) und deshalb
-- ewig weiter anwaechst: alles bis einschliesslich dieser ID gilt als ausgewertet und wird
-- im Feed per Vorgabe uebersprungen. Ein SCHNITT statt einer Spalte je Nachricht — eine Zahl
-- pro Channel, kein Massen-UPDATE, und durch Setzen auf NULL jederzeit zurueckgenommen.
-- Geloescht wird auch hier nichts: mit archiv=true liefert der Feed alles.
ALTER TABLE specialist_channels ADD COLUMN IF NOT EXISTS archiv_bis_nachricht_id BIGINT;

CREATE TABLE IF NOT EXISTS specialist_channel_messages (
  id SERIAL PRIMARY KEY,
  channel_id INTEGER REFERENCES specialist_channels(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  content TEXT NOT NULL,
  metadata JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE specialist_channel_members ADD COLUMN IF NOT EXISTS last_read_message_id BIGINT;
ALTER TABLE specialist_channel_members ADD COLUMN IF NOT EXISTS last_notified_message_id BIGINT;
ALTER TABLE specialist_channel_members ADD COLUMN IF NOT EXISTS read_initialized_at TIMESTAMPTZ;
UPDATE specialist_channel_members mem
SET last_read_message_id=COALESCE(mem.last_read_message_id,
      (SELECT MAX(msg.id) FROM specialist_channel_messages msg WHERE msg.channel_id=mem.channel_id),0),
    last_notified_message_id=COALESCE(mem.last_notified_message_id,mem.last_read_message_id,
      (SELECT MAX(msg.id) FROM specialist_channel_messages msg WHERE msg.channel_id=mem.channel_id),0),
    read_initialized_at=COALESCE(mem.read_initialized_at,mem.joined_at,NOW())
WHERE mem.last_read_message_id IS NULL OR mem.last_notified_message_id IS NULL
   OR mem.read_initialized_at IS NULL;
ALTER TABLE specialist_channel_members
  ALTER COLUMN last_read_message_id SET DEFAULT 0,
  ALTER COLUMN last_read_message_id SET NOT NULL,
  ALTER COLUMN read_initialized_at SET DEFAULT NOW(),
  ALTER COLUMN read_initialized_at SET NOT NULL;

-- Specialist Inbox (1:1 Messaging)
CREATE TABLE IF NOT EXISTS specialist_inbox (
  id SERIAL PRIMARY KEY,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  content TEXT NOT NULL,
  processed BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  project TEXT
);
ALTER TABLE specialist_inbox ADD COLUMN IF NOT EXISTS project TEXT;

-- Performance Indices (Channels + Inbox)
CREATE INDEX IF NOT EXISTS idx_specialist_inbox_unprocessed
  ON specialist_inbox(to_agent, processed) WHERE processed = false;
CREATE INDEX IF NOT EXISTS idx_specialist_inbox_project_unprocessed
  ON specialist_inbox(project, to_agent, id) WHERE processed = false;
CREATE INDEX IF NOT EXISTS idx_specialist_channel_messages_channel
  ON specialist_channel_messages(channel_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_specialist_channel_messages_created
  ON specialist_channel_messages(channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_specialist_channels_project
  ON specialist_channels(project);
CREATE INDEX IF NOT EXISTS idx_specialist_channel_members_agent
  ON specialist_channel_members(agent_name, channel_id);

-- LISTEN/NOTIFY Trigger fuer Event-Driven Watcher

-- Migration: UNIQUE(name) → UNIQUE(name, project) fuer Multi-Projekt-Support
ALTER TABLE specialist_channels DROP CONSTRAINT IF EXISTS specialist_channels_name_key;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'specialist_channels_name_project_key') THEN
    ALTER TABLE specialist_channels ADD CONSTRAINT specialist_channels_name_project_key UNIQUE(name, project);
  END IF;
END $$;
-- Payload: JSON mit project, sender, type etc. fuer Client-seitiges Filtering

CREATE OR REPLACE FUNCTION notify_chat_message() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('synapse_chat', json_build_object(
    'project', NEW.project,
    'sender_id', NEW.sender_id,
    'recipient_id', COALESCE(NEW.recipient_id, ''),
    'id', NEW.id
  )::text);
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notify_chat_message ON chat_messages;
CREATE TRIGGER trg_notify_chat_message
  AFTER INSERT ON chat_messages
  FOR EACH ROW EXECUTE FUNCTION notify_chat_message();

CREATE OR REPLACE FUNCTION notify_agent_event() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('synapse_event', json_build_object(
    'project', NEW.project,
    'event_type', NEW.event_type,
    'priority', NEW.priority,
    'source_id', NEW.source_id,
    'id', NEW.id
  )::text);
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notify_agent_event ON agent_events;
CREATE TRIGGER trg_notify_agent_event
  AFTER INSERT ON agent_events
  FOR EACH ROW EXECUTE FUNCTION notify_agent_event();

CREATE OR REPLACE FUNCTION notify_channel_message() RETURNS trigger AS $$
DECLARE
  ch_name TEXT;
  ch_project TEXT;
BEGIN
  SELECT name, project INTO ch_name, ch_project
    FROM specialist_channels WHERE id = NEW.channel_id;
  PERFORM pg_notify('synapse_channel', json_build_object(
    'project', COALESCE(ch_project, ''),
    'channel', COALESCE(ch_name, ''),
    'sender', NEW.sender,
    'id', NEW.id
  )::text);
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notify_channel_message ON specialist_channel_messages;
CREATE TRIGGER trg_notify_channel_message
  AFTER INSERT ON specialist_channel_messages
  FOR EACH ROW EXECUTE FUNCTION notify_channel_message();

-- ==========================================================================
-- Shell-Queue (Task 1): shell_jobs + shell_stream_chunks + NOTIFY-Trigger
-- REST-API ↔ FileWatcher-Daemon Shell-Exec via PostgreSQL LISTEN/NOTIFY.
-- ==========================================================================

DO $$ BEGIN
  CREATE TYPE shell_job_status AS ENUM ('pending', 'running', 'done', 'failed', 'rejected', 'timeout');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- P10-T35 E1: reine Katalogdaten; noch keine Ausführungswirkung.
CREATE TABLE IF NOT EXISTS shell_antworttopf (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1,
  beschreibung TEXT NOT NULL, risiko TEXT NOT NULL,
  sicher JSONB NOT NULL DEFAULT '{}', danach TEXT NOT NULL,
  platzhalter JSONB NOT NULL DEFAULT '{}', quelle TEXT NOT NULL,
  os TEXT[] NOT NULL DEFAULT '{}', bereich TEXT NOT NULL DEFAULT 'global' CHECK (bereich IN ('global','projekt')),
  project TEXT, rechner TEXT[] NOT NULL DEFAULT '{}',
  positiv JSONB NOT NULL DEFAULT '[]', negativ JSONB NOT NULL DEFAULT '[]',
  CHECK (bereich <> 'projekt' OR project IS NOT NULL),
  status TEXT NOT NULL DEFAULT 'vorschlag' CHECK (status IN ('aktiv','vorschlag','stillgelegt')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS shell_sicherungsregeln (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1,
  art TEXT NOT NULL CHECK (art IN ('text','lage')),
  stufe TEXT NOT NULL CHECK (stufe IN ('hinweis','anleitung','sperre')),
  os TEXT[] NOT NULL DEFAULT '{}', bereich TEXT NOT NULL DEFAULT 'global' CHECK (bereich IN ('global','projekt')),
  project TEXT, rechner TEXT[] NOT NULL DEFAULT '{}',
  positiv JSONB NOT NULL DEFAULT '[]', negativ JSONB NOT NULL DEFAULT '[]',
  CHECK (bereich <> 'projekt' OR project IS NOT NULL),
  muster JSONB NOT NULL,
  antwort_id TEXT NOT NULL REFERENCES shell_antworttopf(id),
  quelle TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'vorschlag' CHECK (status IN ('aktiv','vorschlag','stillgelegt')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS shell_risiko_verben (
  id TEXT PRIMARY KEY, muster JSONB NOT NULL, quelle TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'vorschlag' CHECK (status IN ('aktiv','vorschlag','stillgelegt')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_shell_sicherung_aktiv
  ON shell_sicherungsregeln(bereich, project, art) WHERE status = 'aktiv';

CREATE TABLE IF NOT EXISTS shell_sicherungs_audit (
  id BIGSERIAL PRIMARY KEY, objekt_art TEXT NOT NULL CHECK (objekt_art IN ('regel','antwort','risiko_verb')),
  objekt_id TEXT NOT NULL, version INTEGER NOT NULL,
  vorher JSONB, nachher JSONB NOT NULL,
  agent_id TEXT NOT NULL, grund TEXT NOT NULL CHECK (length(trim(grund)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_shell_sicherungs_audit_objekt
  ON shell_sicherungs_audit(objekt_art, objekt_id, id);

-- P10-T42 (sol-1): eigener additiver Shell-Altbestand-Markerabschnitt.
${SHELL_ALT_SCHEMA_SQL}
${SHELL_LOG_STROM_SCHEMA_SQL}

CREATE TABLE IF NOT EXISTS shell_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project TEXT NOT NULL,
  command TEXT NOT NULL,
  cwd_relative TEXT,
  timeout_ms INTEGER DEFAULT 30000,
  tail_lines INTEGER DEFAULT 5,
  status shell_job_status NOT NULL DEFAULT 'pending',
  exit_code INTEGER,
  tail JSONB,
  error TEXT,
  stream_id TEXT,
  claimed_by TEXT,
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Additive Migrations: actionable error-message + persistenter Voll-Output.
-- message: getrennt vom error-Code, damit Web-KI-Connectors dem User
--   sagen koennen was zu tun ist ("Projekt im Tray aktivieren").
-- output: Worker schreibt stdout+stderr bei Completion direkt in PG
--   (gecappt 1MB) — REST-API auf Unraid kann ohne Filesystem-Zugriff
--   zur Projekt-Maschine den Log lesen.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS message TEXT;
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS output TEXT;
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS log_strom TEXT;
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS target_hostname TEXT;
CREATE INDEX IF NOT EXISTS idx_shell_jobs_pending_zielhost ON shell_jobs (project, target_hostname, created_at) WHERE status = 'pending';
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS output_truncated BOOLEAN DEFAULT false;
-- agent_id: echte Attribution des dispatchenden Agenten (Multi-Agenten-Aufsicht).
--   Cloud: aus Header abgeleitet (deriveAgentIdFromHeaders); Spezialist: SYNAPSE_AGENT_NAME;
--   sonst explizit. shell(history) + shell(activity) zeigen damit WER den Job absetzte.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS agent_id TEXT;
-- SH-2: Abbruch eines laufenden Jobs. Wer abgebrochen hat und wann.
--   Ein abgebrochener Job bekommt status 'failed' mit error='cancelled' —
--   BEWUSST kein neuer ENUM-Wert: ALTER TYPE ADD VALUE laesst sich innerhalb
--   einer Transaktion nicht im selben Zug verwenden, was ausgerechnet den
--   Schema-Probelauf (BEGIN/ROLLBACK) unzuverlaessig machen wuerde. Die
--   Unterscheidung zu einem echten Fehlschlag traegt error='cancelled'.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS cancelled_by TEXT;
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
-- SH-4: exec_key identifiziert "derselbe Lauf" — Hash aus Projekt, Kommando,
--   cwd und Ziel (local/workspace). NICHT nur das Kommando: derselbe Build im
--   Container und auf dem Daemon sind ZWEI Ergebnisse, nicht eines.
--   attached_agents haelt fest, wer sich an einen laufenden Job gehaengt hat —
--   die muessen beim Abbruch benachrichtigt werden, sonst warten sie auf eine
--   Meldung, die nie kommt.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS exec_key TEXT;
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS attached_agents TEXT[];
-- SH-5: Auf welchem Dateistand beruht dieses Ergebnis. Quelle ist der INDEXIERTE
--   Stand (MAX(code_files.updated_at)), NICHT die Tool-Historie: tool_calls sieht
--   nur Synapse-Tools. Speichert der User im Editor oder schreibt ein Agent per
--   shell (sed -i, git checkout), taucht das dort nie auf — das Ergebnis waere
--   dann faelschlich "noch gueltig", waehrend der Build laengst veraltet ist.
--   Der FileWatcher sieht diese Schreibvorgaenge.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS project_state_at TIMESTAMPTZ;
-- SH-7: Wer diesen Job noch als Hinweis zugestellt bekommt.
--   NULL = alle (Normalfall), Liste = nur diese Agenten, leeres Array = niemand.
--   Gesetzt wird das NACHTRAEGLICH ueber shell(hide) — nicht beim Absetzen, denn
--   ob ein Hinweis stoert, zeigt sich erst hinterher. Die Berechtigung ist wie
--   beim Abbruch gestaffelt (siehe HINWEIS_SCHUTZ_MS), mit einem Unterschied:
--   der Starter bleibt IMMER Empfaenger. Ein Fremder soll ihm die Meldung ueber
--   seinen eigenen fehlgeschlagenen Build nicht wegnehmen koennen.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS hint_agents TEXT[];
-- Teil-Index nur auf laufende Jobs: die Suche nach "laeuft dieser Befehl schon?"
-- interessiert sich ausschliesslich dafuer, und der Index bleibt dadurch winzig.
--   UNIQUE ist Absicht und der Kern der Race-Freiheit: zwei Agenten, die
--   gleichzeitig denselben Befehl absetzen, wuerden bei einer blossen Abfrage
--   beide "laeuft noch nicht" sehen und beide starten — genau die doppelte
--   Ausfuehrung, die verhindert werden soll. Mit dem Index gewinnt einer den
--   INSERT, der andere laeuft in den Konflikt und haengt sich an.
--   NULL-Werte schliesst ein UNIQUE-Index nicht ein: nicht teilbare Befehle
--   (git commit, rm, alles mit &&) bekommen exec_key = NULL und duerfen
--   deshalb beliebig oft gleichzeitig laufen.
CREATE UNIQUE INDEX IF NOT EXISTS idx_shell_jobs_exec_key_aktiv
  ON shell_jobs(exec_key) WHERE status IN ('pending', 'running');

-- SH-3: Wer hat welchen Shell-Hinweis schon bekommen.
-- Vorbild ist der Lesestand bei Channels (specialist_channel_members.
-- last_notified_message_id): ein Hinweis wird atomisch EINMAL beansprucht und
-- danach nie wieder zugestellt. Ohne diese Zeile wuerde derselbe Job bei jedem
-- Tool-Aufruf erneut gemeldet und den Kontext jedes Agenten volllaufen lassen.
-- kind trennt Start- und Fertigmeldung: beide sollen genau einmal kommen.
CREATE TABLE IF NOT EXISTS shell_job_notices (
  job_id UUID NOT NULL REFERENCES shell_jobs(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  notified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (job_id, agent_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_shell_job_notices_agent ON shell_job_notices(agent_id, notified_at DESC);

CREATE INDEX IF NOT EXISTS idx_shell_jobs_project_status ON shell_jobs(project, status);
CREATE INDEX IF NOT EXISTS idx_shell_jobs_created ON shell_jobs(created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_shell_jobs_history ON shell_jobs(project, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shell_jobs_agent ON shell_jobs(agent_id) WHERE agent_id IS NOT NULL;

CREATE OR REPLACE FUNCTION notify_shell_job_created() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify('shell_job_created', NEW.project || ':' || NEW.id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_shell_jobs_notify ON shell_jobs;
CREATE TRIGGER trg_shell_jobs_notify
  AFTER INSERT ON shell_jobs
  FOR EACH ROW EXECUTE FUNCTION notify_shell_job_created();

CREATE TABLE IF NOT EXISTS shell_stream_chunks (
  id BIGSERIAL PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES shell_jobs(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  line TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shell_stream_chunks_job ON shell_stream_chunks(job_id, chunk_index); ${SHELL_AUSGABE_SCHEMA_SQL}

-- ==========================================================================
-- Tool-Call Activity-Store: zentraler Audit-Log ALLER MCP-Tool-Aufrufe.
-- Quelle der Multi-Agenten-Aufsicht via shell(action:"activity"). Shell-Jobs
-- werden als tool='shell'-Metazeile mit-interleaved; ihr voller Output bleibt
-- in shell_jobs. agent_id ist die echte Attribution (source nur Fallback).
-- Basis-Tabelle existiert bereits in produktiver DB (CREATE IF NOT EXISTS = no-op);
-- die ALTER-Spalten sind die additive Activity-Store-Erweiterung.
-- ==========================================================================
CREATE TABLE IF NOT EXISTS tool_calls (
  id BIGSERIAL PRIMARY KEY,
  project TEXT,
  tool_name TEXT NOT NULL,
  action TEXT,
  source TEXT,
  args_preview TEXT,
  ok BOOLEAN DEFAULT true,
  ts TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS agent_id         TEXT;
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS duration_ms      INTEGER;
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS error            TEXT;
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS result           TEXT;
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS result_bytes     INTEGER;
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS result_truncated BOOLEAN DEFAULT false;
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS is_mutation      BOOLEAN DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_tool_calls_project_ts ON tool_calls(project, ts DESC);
CREATE INDEX IF NOT EXISTS idx_tool_calls_agent ON tool_calls(agent_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_tool_calls_tool  ON tool_calls(tool_name, ts DESC);
CREATE INDEX IF NOT EXISTS idx_tool_calls_mut   ON tool_calls(ts DESC) WHERE is_mutation;
-- P14-T4: reiner Zeit-Index fuer intern(action:'langsam') (Fenster ts > now() - N min ueber alle Projekte;
-- ohne ihn Seq-Scan ueber die 90-Tage-Retention). Stand 11.10.2026 ~213k Zeilen -> Anlage weit unter 60 s.
CREATE INDEX IF NOT EXISTS idx_tool_calls_ts    ON tool_calls(ts);

${TOOL_AKTIVITAET_SCHEMA_SQL}

-- ==========================================================================
-- Specialist-Queue: REST-API ↔ FileWatcher-Daemon Specialist-Calls.
-- Alle Specialist-Actions (spawn, stop, purge, wake, etc.) werden via PG
-- Queue an den lokalen Daemon delegiert. Erlaubt Web-KIs (REST) Spezialisten
-- auf dem Host-PC zu spawnen wo Claude-CLI + FS verfuegbar sind.
-- ==========================================================================

DO $$ BEGIN
  CREATE TYPE specialist_job_status AS ENUM ('pending', 'running', 'done', 'failed', 'rejected', 'timeout');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS specialist_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project TEXT NOT NULL,
  action TEXT NOT NULL,
  args JSONB NOT NULL,
  status specialist_job_status NOT NULL DEFAULT 'pending',
  result JSONB,
  error TEXT,
  message TEXT,
  claimed_by TEXT,
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_specialist_jobs_project_status ON specialist_jobs(project, status);
CREATE INDEX IF NOT EXISTS idx_specialist_jobs_created ON specialist_jobs(created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_specialist_jobs_history ON specialist_jobs(project, created_at DESC);

CREATE OR REPLACE FUNCTION notify_specialist_job_created() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify('specialist_job_created', NEW.project || ':' || NEW.id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_specialist_jobs_notify ON specialist_jobs;
CREATE TRIGGER trg_specialist_jobs_notify
  AFTER INSERT ON specialist_jobs
  FOR EACH ROW EXECUTE FUNCTION notify_specialist_job_created();

-- ==========================================================================
-- Project-Init-Queue: REST-API ↔ FileWatcher-Daemon Project-Bootstrap.
-- Web-KIs (REST) koennen neue Projekte anlegen ohne Filesystem-Zugriff —
-- der Daemon auf dem Ziel-PC resolved den Workspace-Root, mkdir, git init,
-- registriert in projects-Tabelle und startet ggf. den FileWatcher.
-- ==========================================================================

DO $$ BEGIN
  CREATE TYPE project_init_status AS ENUM ('pending', 'running', 'done', 'failed', 'rejected', 'timeout');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS project_init_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  hostname TEXT,
  template TEXT,
  requested_by TEXT,
  status project_init_status NOT NULL DEFAULT 'pending',
  resolved_path TEXT,
  error TEXT,
  message TEXT,
  claimed_by TEXT,
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_init_jobs_status ON project_init_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_project_init_jobs_pending ON project_init_jobs(created_at) WHERE status = 'pending';

-- Projekt-DB (Spielwiese je Projekt auf 192.168.50.65:5433): Zugangsdaten fuer project(action projekt_db) und die Web-UI.
-- Bewusst eigene Tabelle: nie in memories/thoughts/code_files, damit nichts davon in Suchindex oder Embeddings landet.
CREATE TABLE IF NOT EXISTS projekt_datenbanken (
  project TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  db TEXT NOT NULL,
  db_user TEXT NOT NULL,
  passwort TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION notify_project_init_job_created() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify('project_init_job_created', NEW.id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_project_init_jobs_notify ON project_init_jobs;
CREATE TRIGGER trg_project_init_jobs_notify
  AFTER INSERT ON project_init_jobs
  FOR EACH ROW EXECUTE FUNCTION notify_project_init_job_created();

-- ==========================================================================
-- Multi-File Edit-Plans: Plan/Commit-Phase fuer atomare Multi-Datei-Aenderungen.
-- Eine KI/Agent ruft files.plan(ops[]) -> erhaelt plan_id + previews.
-- files.commit(plan_id) wendet alle Ops in einer TX an, prueft expected_hashes
-- gegen aktuellen Stand. Bei Mismatch -> stale. Erfolgreicher Commit setzt
-- batch_id in jedem file_versions-Snapshot -> restore_batch funktioniert.
-- ==========================================================================

DO $$ BEGIN
  CREATE TYPE file_batch_status AS ENUM ('open', 'committed', 'cancelled', 'expired', 'stale', 'conflict');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
ALTER TYPE file_batch_status ADD VALUE IF NOT EXISTS 'conflict';

CREATE TABLE IF NOT EXISTS file_batch_plans (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  owner_agent_id TEXT,
  ops JSONB NOT NULL,
  expected_hashes JSONB NOT NULL,
  previews JSONB NOT NULL,
  status file_batch_status NOT NULL DEFAULT 'open',
  open_for_coedit BOOLEAN NOT NULL DEFAULT TRUE,
  notify_channel TEXT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '5 minutes',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  committed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_file_batch_plans_status ON file_batch_plans(project, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_file_batch_plans_open ON file_batch_plans(project, expires_at) WHERE status = 'open';
ALTER TABLE file_batch_plans ADD COLUMN IF NOT EXISTS reason TEXT;
-- P15-T17 E3: Pruefbefunde (Syntax/Fehlermuster) je Op des Plans; nullable, ohne Default.
-- Der Plan-Schatten selbst wird NIE gespeichert, nur die kleinen Befunde (Sperre ueberlebt Neustart).
ALTER TABLE file_batch_plans ADD COLUMN IF NOT EXISTS befunde JSONB;

-- ==========================================================================
-- Kooperative Dateireservierungen (Co-Edit CE-1).
-- Reine Buchfuehrung: diese Tabelle blockiert plan/commit noch nicht.
-- Mehrere Agenten duerfen denselben (project, file_path) reservieren.
-- ==========================================================================
CREATE TABLE IF NOT EXISTS file_reservations (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '20 minutes',
  released_at TIMESTAMPTZ,
  plan_id BIGINT,
  content_hash_at_reservation TEXT NOT NULL,
  last_extended_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  taken_over_at TIMESTAMPTZ,
  taken_over_by TEXT
);
ALTER TABLE file_reservations ADD COLUMN IF NOT EXISTS content_hash_at_reservation TEXT;
ALTER TABLE file_reservations ADD COLUMN IF NOT EXISTS last_extended_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE file_reservations ADD COLUMN IF NOT EXISTS taken_over_at TIMESTAMPTZ;
ALTER TABLE file_reservations ADD COLUMN IF NOT EXISTS taken_over_by TEXT;
UPDATE file_reservations r
   SET content_hash_at_reservation = COALESCE(
         (SELECT cf.content_hash FROM code_files cf
           WHERE cf.project = r.project AND cf.file_path = r.file_path
             AND cf.deleted_at IS NULL LIMIT 1),
         'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
       )
 WHERE r.content_hash_at_reservation IS NULL;
ALTER TABLE file_reservations ALTER COLUMN content_hash_at_reservation SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_file_reservations_path
  ON file_reservations(project, file_path);
CREATE INDEX IF NOT EXISTS idx_file_reservations_agent
  ON file_reservations(project, agent_id);
CREATE INDEX IF NOT EXISTS idx_file_reservations_due
  ON file_reservations(project, expires_at)
  WHERE released_at IS NULL;
-- Absichtlich partiell UND dreispaltig: Retry desselben Agenten ist idempotent,
-- verschiedene Agenten duerfen denselben Pfad gleichzeitig reservieren.
-- NIEMALS zu UNIQUE(project, file_path) "vereinfachen" — das zerstoert Co-Edit.
CREATE UNIQUE INDEX IF NOT EXISTS idx_file_reservations_active_agent_file
  ON file_reservations(project, agent_id, file_path)
  WHERE released_at IS NULL;


-- ============================================================================
-- CE-2/CE-3: Persistente Waits und Lifecycle fuer gemeinsame Primaerplaene.
-- Kommentare in SCHEMA_SQL sind immer SQL-Kommentare mit --.
-- ============================================================================
CREATE TABLE IF NOT EXISTS file_batch_waits (
  wait_token UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_plan_id BIGINT NOT NULL,
  project TEXT NOT NULL,
  waiting_agent TEXT,
  primary_agent TEXT NOT NULL,
  shared_files TEXT[] NOT NULL CHECK (cardinality(shared_files) > 0),
  deferred_ops JSONB NOT NULL CHECK (jsonb_typeof(deferred_ops) = 'array'),
  deferred_op_indexes INTEGER[] NOT NULL,
  primary_plan_id BIGINT,
  status TEXT NOT NULL DEFAULT 'waiting',
  contributed_files TEXT[] NOT NULL DEFAULT '{}',
  no_change_files TEXT[] NOT NULL DEFAULT '{}',
  consumed_deferred_op_indexes INTEGER[] NOT NULL DEFAULT '{}',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ready_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE file_batch_waits ADD COLUMN IF NOT EXISTS primary_plan_id BIGINT;
ALTER TABLE file_batch_waits ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'waiting';
ALTER TABLE file_batch_waits ADD COLUMN IF NOT EXISTS contributed_files TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE file_batch_waits ADD COLUMN IF NOT EXISTS no_change_files TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE file_batch_waits ADD COLUMN IF NOT EXISTS consumed_deferred_op_indexes INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE file_batch_waits ADD COLUMN IF NOT EXISTS ready_at TIMESTAMPTZ;
ALTER TABLE file_batch_waits ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_file_batch_waits_source_plan
  ON file_batch_waits(source_plan_id);
CREATE INDEX IF NOT EXISTS idx_file_batch_waits_active
  ON file_batch_waits(project, expires_at);
CREATE INDEX IF NOT EXISTS idx_file_batch_waits_primary_plan
  ON file_batch_waits(project, primary_plan_id, waiting_agent);

-- Serverseitige Skill-Hooks: Dedup gilt bewusst global je Agent und Skill.
-- Wechselnde Agent-IDs duerfen erneut vorgeschlagen bekommen.
CREATE TABLE IF NOT EXISTS skill_hook_deliveries (
  agent_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  hook_name TEXT NOT NULL,
  suggested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (agent_id, skill_name)
);

-- Vorberechnete HOOK-4-Treffer. Feed liest nur diese Tabelle und startet nie Embeddings.
-- SKILLNAMEN ALS EIGENE TABELLE (Idee des Users, 02.08.2026).
--
-- WARUM NICHT AUS DER VEKTORDATENBANK: ein Name ist reiner Text und braucht kein Embedding.
-- Gemessen am selben Tag: ein Channel-Text, der drei Skills beim Namen nennt, ergab einen
-- Vektor mit Score 0,042 zum besten Treffer — verwaschen, weil er von allem etwas enthaelt.
-- Der ausgeschriebene Name ist das verlaesslichere Signal, und er gehoert dorthin, wo man
-- ihn billig und unscharf durchsuchen kann.
--
-- Die Trigram-Suche faengt, was exaktes Vergleichen nie erwischt: "scarlet" statt
-- "scarlett", "phaser gamedev" mit Leerzeichen, Tippfehler. Sie laeuft VOR dem Embedding;
-- die semantische Suche bleibt daneben bestehen und findet weiterhin Themen, die niemand
-- beim Namen nennt.
CREATE TABLE IF NOT EXISTS skill_names (
  skill_name TEXT PRIMARY KEY,
  section_count INTEGER NOT NULL DEFAULT 0,
  aktualisiert_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_skill_names_trgm
  ON skill_names USING gin (skill_name gin_trgm_ops);

-- SKILL-INHALTE ALS QUELLE DER WAHRHEIT (P12-T13, 11.10.2026).
--
-- Bis hierher lagen die Skill-Sections NUR als Payload in der Qdrant-Collection 'skills'
-- (skill-db.mjs schrieb direkt dorthin). Ein Reset dieser Collection - z. B. beim Wechsel
-- des Embedding-Modells - haette alle Skills vernichtet; skill_names oben kennt nur Namen.
-- Jetzt steht jeder Abschnitt hier, Qdrant haelt nur noch den Vektor dazu.
--
-- punkt_id = ID des Qdrant-Punktes (skill-db vergibt Ganzzahlen). Dadurch bleiben Import,
-- Re-Embedding und Loeschen deckungsgleich, ohne zweite Zuordnungstabelle.
-- scope darf NULL sein: 12 Bestandseintraege haben keinen; die Suche behandelt das wie global.
-- embedded_at / embedding_modell: welcher Vektor in Qdrant liegt (P12-T6). NULL = unbekannt
-- bzw. noch nicht eingebettet - nicht als "fertig" werten.
CREATE TABLE IF NOT EXISTS skill_sections (
  punkt_id BIGINT PRIMARY KEY,
  skill_name TEXT NOT NULL,
  section TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  scope TEXT,
  project TEXT,
  agent TEXT,
  content_hash TEXT,
  aktualisiert_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  embedded_at TIMESTAMPTZ,
  embedding_modell TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_sections_eindeutig
  ON skill_sections (skill_name, section, COALESCE(scope, 'global'), COALESCE(project, ''), COALESCE(agent, ''));
CREATE INDEX IF NOT EXISTS idx_skill_sections_skill ON skill_sections (skill_name);
CREATE INDEX IF NOT EXISTS idx_skill_sections_offen ON skill_sections (punkt_id) WHERE embedded_at IS NULL;


-- VORBERECHNETE SKILL-KANDIDATEN, QUELLENNEUTRAL (umgebaut 02.08.2026).
--
-- ⚠️ DER CHANNEL IST NUR EINER VON MEHREREN HINWEISGEBERN (Vorgabe des Users).
-- Ein Skillname steht genauso in einer Memory, einem Gedanken oder einer Task. Solange der
-- Vorrat an specialist_channel_messages haengt, bekommt ein Agent, der nie in einen Channel
-- geht, auch nie einen Vorschlag — obwohl er die ganze Zeit mit Texten arbeitet, die Skills
-- beim Namen nennen. Deshalb steht hier jetzt (source_type, source_id) statt message_id.
--
-- source_type: 'channel' | 'memory' | 'thought' | 'task'
-- source_id:   die ID der Quelle als Text (Channel-Nachricht, Memory-Name, Thought-UUID,
--              Task-ID). Text, weil die Quellen verschiedene Schluesseltypen haben.
--
-- MEHRERE KANDIDATEN JE QUELLE UND AGENT: bis zum 02.08.2026 lag der Schluessel auf
-- (message_id, agent_id) — also genau EIN Vorschlag. Da jeder Skill einem Agenten nur einmal
-- gezeigt wird, war die Quelle danach verbraucht und der zweitbeste Treffer verloren.
--
-- ⚠️ KEIN FREMDSCHLUESSEL MEHR, und das ist Absicht: eine Spalte kann nicht auf vier
-- verschiedene Tabellen zeigen. Der Preis ist, dass Kandidaten einer geloeschten Quelle
-- stehen bleiben. Sie schaden nicht (ausgeliefert wird jeder Skill je Agent ohnehin nur
-- einmal, siehe skill_hook_deliveries) und sind ein paar Zeilen gross.
CREATE TABLE IF NOT EXISTS skill_hook_preparations (
  source_type TEXT NOT NULL DEFAULT 'channel',
  source_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  score DOUBLE PRECISION NOT NULL,
  reason TEXT NOT NULL,
  prepared_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source_type, source_id, agent_id, skill_name)
);

-- Migration bestehender Installationen: aus channel_skill_preparations wird die
-- quellenneutrale Tabelle. Der Bestand ist per Definition vom Typ 'channel'.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables
              WHERE table_name = 'channel_skill_preparations')
  THEN
    INSERT INTO skill_hook_preparations
      (source_type, source_id, agent_id, skill_name, score, reason, prepared_at)
    SELECT 'channel', message_id::text, agent_id, skill_name, score, reason, prepared_at
      FROM channel_skill_preparations
    ON CONFLICT DO NOTHING;
    DROP TABLE channel_skill_preparations;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_skill_hook_preparations_agent
  ON skill_hook_preparations(agent_id, prepared_at DESC);
CREATE INDEX IF NOT EXISTS idx_skill_hook_preparations_quelle
  ON skill_hook_preparations(source_type, source_id);

CREATE TABLE IF NOT EXISTS skill_hook_metrics (
  hook_name TEXT PRIMARY KEY,
  suggested_count BIGINT NOT NULL DEFAULT 0,
  dedup_suppressed_count BIGINT NOT NULL DEFAULT 0,
  load_skipped_count BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- File-Change-Notify: jeder INSERT in file_versions feuert pg_notify('synapse_file', ...)
-- damit Wrapper bei File-Aenderungen sofort reagieren koennen (Heartbeat-Reset auf 10s
-- + buffered wake-message mit "welche Datei wurde von wem geaendert").
CREATE OR REPLACE FUNCTION notify_file_change() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('synapse_file', json_build_object(
    'project', NEW.project,
    'file_path', NEW.file_path,
    'edit_action', NEW.edit_action,
    'agent_id', COALESCE(NEW.agent_id, ''),
    'id', NEW.id::text
  )::text);
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notify_file_change ON file_versions;
CREATE TRIGGER trg_notify_file_change
  AFTER INSERT ON file_versions
  FOR EACH ROW EXECUTE FUNCTION notify_file_change();

-- ==========================================================================
-- model_registry: zentrale Source-of-Truth fuer Spezialisten-Modelle.
-- Web-UI/REST kann neue Modelle anlegen ohne Recompile.
-- Wrapper macht 1x Lookup beim Start, In-Memory-Cache fuer Lebensdauer (DB-1).
-- Multi-Daemon: kein Cache-Drift weil Sessions PK haben + Modell pro Spawn fixiert (DB-2 nicht relevant).
-- ALTER TABLE-Risiko bei vielen agent_sessions Rows (>10k): siehe DB-3 Doku.
-- Unbekannter Alias bei Spawn: clear error mit listAliases-Output (DB-4).
-- ==========================================================================
CREATE TABLE IF NOT EXISTS model_registry (
  alias TEXT PRIMARY KEY,
  full_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  context_window INT NOT NULL,
  output_limit INT,
  env_required TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  runtime_binary TEXT NOT NULL DEFAULT 'claude',  -- 'binary' ist SQL-reserved
  runtime_path TEXT,
  corridor_min INT NOT NULL,
  corridor_max INT NOT NULL,
  pricing_input_usd_per_mtok NUMERIC(10,4),
  pricing_output_usd_per_mtok NUMERIC(10,4),
  pricing_cache_usd_per_mtok NUMERIC(10,4),
  cutoff_date DATE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Provider-Credentials (optional — wenn SYNAPSE_GEMINI_USE_EMBEDDING_KEY=false)
CREATE TABLE IF NOT EXISTS provider_credentials (
  provider TEXT PRIMARY KEY,
  api_key TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- agent_sessions: Provider + Model-Full-ID nachtraeglich
ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS model_full_id TEXT;

-- Initial-Seed (idempotent via ON CONFLICT)
-- Claude: Output-Limit, Preise ($ je 1M: input/output/cache_read) und Cutoff JE VERSION
-- (full_id), Quelle models.dev 29.09.2026 — dieselben Werte wie STATIC_FALLBACK in
-- packages/agents/src/models.ts (scripts/test-kontext-korridor.mjs vergleicht beide).
-- Kontext = Abo-Kontext der CLI (200k, [1m] = 1M, fable und der CLI-Alias sonnet (Sonnet 5.5) nativ 1M,
-- gemessen 29.09.2026: 229-236k Kontext ohne [1m] ohne API-Fehler; opus ohne [1m] noch ungemessen = 200k).
-- Korridore je Groessenklasse (Token-Budget: services/kontext-korridor.ts):
--   200k = 73/88 (Handoff 146k, Rotation 176k, 24k Rest), 1M = 80/97 (800k/950k/970k).
INSERT INTO model_registry
  (alias, full_id, provider, context_window, env_required, runtime_binary, runtime_path, corridor_min, corridor_max, pricing_input_usd_per_mtok, pricing_output_usd_per_mtok, pricing_cache_usd_per_mtok, cutoff_date, output_limit)
VALUES
  ('opus',              'claude-opus-5-5',                'anthropic',  200000, ARRAY[]::TEXT[],          'claude', NULL,                                73, 88,  4.00, 20.00, 0.20, '2026-06-01', 128000),
  ('sonnet',            'claude-sonnet-5-5',              'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  2.00, 10.00, 0.20, '2026-06-01', 128000),
  ('haiku',             'claude-haiku-5-5',               'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  0.10,  0.50, 0.01, '2026-06-01', 128000),
  ('haiku-4.5',         'claude-haiku-4-5-20251001',      'anthropic',  200000, ARRAY[]::TEXT[],          'claude', NULL,                                73, 88,  1.00,  5.00, 0.10, '2025-02-28',  64000),
  ('opus[1m]',          'claude-opus-5-5',                'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  4.00, 20.00, 0.20, '2026-06-01', 128000),
  ('sonnet[1m]',        'claude-sonnet-5-5',              'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  2.00, 10.00, 0.20, '2026-06-01', 128000),
  -- fable: 1M nativ ([1m] nimmt die CLI an, ignoriert es aber)
  ('fable',             'claude-fable-5-1',               'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97, 10.00, 50.00, 0.25, '2026-06-01', 128000),
  -- Versionierte Aliase: aeltere Claude-Versionen gezielt waehlbar. Die CLI kennt diese
  -- Aliase nicht; process.ts gibt ihr full_id (plus [1m]) statt des Alias (cliModelArg).
  -- sonnet-4.6[1m] fehlt bewusst: 1M-Kontext fuer Sonnet 4.6 ist nicht im Abo (API-Credits noetig).
  -- fable-5: Anthropic nennt keinen Cutoff, 2026-01-31 aus models.dev (vertex).
  ('opus-5',            'claude-opus-5',                  'anthropic',  200000, ARRAY[]::TEXT[],          'claude', NULL,                                73, 88,  5.00, 25.00, 0.50, '2026-05-01', 128000),
  ('opus-5[1m]',        'claude-opus-5',                  'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  5.00, 25.00, 0.50, '2026-05-01', 128000),
  ('sonnet-5',          'claude-sonnet-5',                'anthropic',  200000, ARRAY[]::TEXT[],          'claude', NULL,                                73, 88,  2.00, 10.00, 0.20, '2026-01-31', 128000),
  ('sonnet-5[1m]',      'claude-sonnet-5',                'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  2.00, 10.00, 0.20, '2026-01-31', 128000),
  ('fable-5',           'claude-fable-5',                 'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97, 10.00, 50.00, 1.00, '2026-01-31', 128000),
  ('opus-4.8',          'claude-opus-4-8',                'anthropic',  200000, ARRAY[]::TEXT[],          'claude', NULL,                                73, 88,  5.00, 25.00, 0.50, '2026-01-01', 128000),
  ('opus-4.8[1m]',      'claude-opus-4-8',                'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  5.00, 25.00, 0.50, '2026-01-01', 128000),
  ('opus-4.7',          'claude-opus-4-7',                'anthropic',  200000, ARRAY[]::TEXT[],          'claude', NULL,                                73, 88,  5.00, 25.00, 0.50, '2026-01-31', 128000),
  ('opus-4.7[1m]',      'claude-opus-4-7',                'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  5.00, 25.00, 0.50, '2026-01-31', 128000),
  ('opus-4.6',          'claude-opus-4-6',                'anthropic',  200000, ARRAY[]::TEXT[],          'claude', NULL,                                73, 88,  5.00, 25.00, 0.50, '2025-05-31', 128000),
  ('opus-4.6[1m]',      'claude-opus-4-6',                'anthropic', 1000000, ARRAY[]::TEXT[],          'claude', NULL,                                80, 97,  5.00, 25.00, 0.50, '2025-05-31', 128000),
  ('sonnet-4.6',        'claude-sonnet-4-6',              'anthropic',  200000, ARRAY[]::TEXT[],          'claude', NULL,                                73, 88,  3.00, 15.00, 0.30, '2025-08-31', 128000),
  ('gemini-flash-lite', 'gemini-3.1-flash-lite-preview',  'google',    1000000, ARRAY['GOOGLE_API_KEY'],  'node',   '@synapse/agents-gemini/runtime',    80, 88,  0.25,  1.50, 0.025, '2025-01-01', NULL),
  ('gemini-flash',      'gemini-3-flash-preview',         'google',    1000000, ARRAY['GOOGLE_API_KEY'],  'node',   '@synapse/agents-gemini/runtime',    80, 88,  0.50,  3.00, 0.05,  '2025-01-01', NULL),
  ('gemini-pro',        'gemini-2.5-pro',                 'google',    1000000, ARRAY['GOOGLE_API_KEY'],  'node',   '@synapse/agents-gemini/runtime',    80, 88,  1.25, 10.00, 0.13,  '2025-01-01', NULL),
  -- agy-CLI: Pro-Abo via Keyring, KEIN API-Key (env_required leer), provider 'antigravity' (getrennt von 'google')
  ('antigravity',       'agy-1.0.2',                      'antigravity', 1000000, ARRAY[]::TEXT[],         'node',   '@synapse/agents-antigravity/runtime', 95, 99, NULL,  NULL,  NULL,  NULL, NULL),
  -- P22-T8: Claude per API-Key (kostenpflichtig, Budget api_agent_budget). Provider 'anthropic-api' getrennt von den Abo-CLIs
  -- ('anthropic'); node-Runtime = API-Worker im Wrapper. Preise = API-Listenpreise je Version (wie die Claude-Zeilen oben).
  ('api-opus',          'claude-opus-5-5',                'anthropic-api', 1000000, ARRAY[]::TEXT[],       'node',   '@synapse/agents/api-worker',          80, 97,  4.00, 20.00, 0.20, '2026-06-01', 128000),
  ('api-sonnet',        'claude-sonnet-5-5',              'anthropic-api', 1000000, ARRAY[]::TEXT[],       'node',   '@synapse/agents/api-worker',          80, 97,  2.00, 10.00, 0.20, '2026-06-01', 128000),
  ('api-haiku',         'claude-haiku-4-5-20251001',      'anthropic-api',  200000, ARRAY[]::TEXT[],       'node',   '@synapse/agents/api-worker',          73, 88,  1.00,  5.00, 0.10, '2025-02-28',  64000),
  ('api-fable',         'claude-fable-5-1',               'anthropic-api', 1000000, ARRAY[]::TEXT[],       'node',   '@synapse/agents/api-worker',          80, 97, 10.00, 50.00, 0.25, '2026-06-01', 128000)
ON CONFLICT (alias) DO NOTHING;

-- Effort je Modell (29.09.2026): Stufen fuer claude --effort und Standard, wenn der Spawn
-- keine nennt. Vorher lief jeder Spezialist ohne --effort und erbte still effortLevel aus
-- ~/.claude/settings.json des Users. effort_stufen = die Stufen, die das Modell wirklich
-- bekommt; leer oder NULL = kein Flag. Kann ein Modell eine Stufe nicht, weicht die CLI
-- STILL aus (xhigh -> high bei opus-4.6/sonnet-4.6, haiku verwirft --effort ganz), darum
-- lehnt Synapse solche Stufen beim Spawn ab. Belege je Version: CLAUDE_VERSIONEN in
-- packages/agents/src/models.ts; scripts/test-effort.mjs vergleicht beide.
-- Das UPDATE fuellt nur bekannte Claude-Versionen ohne Wert (effort_stufen IS NULL):
-- einmal nach dem Anlegen der Spalten und fuer neue Seed-Zeilen, nie ueber gepflegte
-- Werte. Bestehende Zeilen aendert sonst nur scripts/modelle-2026-09-aktualisieren.mjs.
ALTER TABLE model_registry ADD COLUMN IF NOT EXISTS default_effort TEXT;
ALTER TABLE model_registry ADD COLUMN IF NOT EXISTS effort_stufen TEXT[];
UPDATE model_registry
   SET effort_stufen = CASE
         WHEN full_id IN ('claude-haiku-4-5-20251001') THEN ARRAY[]::TEXT[]
         WHEN full_id IN ('claude-opus-4-6', 'claude-sonnet-4-6')
           THEN ARRAY['low', 'medium', 'high', 'max']
         WHEN full_id IN ('claude-fable-5-1', 'claude-fable-5', 'claude-opus-5-5', 'claude-opus-5',
                          'claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5')
           THEN ARRAY['low', 'medium', 'high', 'xhigh', 'max']
       END,
       default_effort = CASE WHEN full_id IN ('claude-haiku-4-5-20251001') THEN NULL ELSE 'medium' END
 WHERE runtime_binary = 'claude' AND effort_stufen IS NULL
   AND full_id IN ('claude-haiku-4-5-20251001', 'claude-opus-4-6', 'claude-sonnet-4-6',
                   'claude-fable-5-1', 'claude-fable-5', 'claude-opus-5-5', 'claude-opus-5',
                   'claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5');

-- P22-T75: haiku (CLI-Alias = neueste Version) von Haiku 4.5 auf 5.5 ziehen, nur solange er noch auf 4.5 steht; haiku-4.5 steht im Seed oben.
${MODELL_HAIKU_55_NACHZUG_SQL};
-- P22-T126: opus/sonnet-5 auf 1M Kontext (idempotent, nur alter 200k-Stand).
${MODELL_KONTEXT_1M_NACHZUG_SQL};

-- ==========================================================================
-- model_cutoffs: Wissensstand (knowledge cutoff) je Modell-ID, datengetrieben.
-- Ersetzt die frueher hart codierte Liste in services/chat.ts. Aufloesung und
-- Politik (bekannter Cutoff schlaegt Selbstauskunft): services/model-cutoffs.ts.
-- Derselbe Stand steht als MODEL_CUTOFF_SEED im Code; scripts/test-modelle-cutoffs.mjs
-- vergleicht beide. ON CONFLICT DO NOTHING: bestehende Zeilen aendert nur
-- scripts/modelle-2026-09-aktualisieren.mjs (UPSERT).
-- ==========================================================================
CREATE TABLE IF NOT EXISTS model_cutoffs (
  model_id TEXT PRIMARY KEY,
  cutoff_date DATE NOT NULL,
  quelle TEXT,
  aktualisiert_am TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO model_cutoffs (model_id, cutoff_date, quelle) VALUES
  ('claude-fable-5-1',       '2026-06-01', 'platform.claude.com'),
  ('claude-opus-5-5',        '2026-06-01', 'platform.claude.com'),
  ('claude-sonnet-5-5',      '2026-06-01', 'platform.claude.com'),
  ('claude-haiku-5-5',       '2026-06-01', 'platform.claude.com'),
  ('claude-haiku-4-5',       '2025-02-28', 'platform.claude.com'),
  ('claude-opus-5',          '2026-05-01', 'models.dev'),
  ('claude-sonnet-5',        '2026-01-31', 'models.dev'),
  ('claude-opus-4-8',        '2026-01-01', 'models.dev'),
  ('claude-opus-4-7',        '2026-01-31', 'models.dev'),
  ('claude-sonnet-4-6',      '2025-08-31', 'models.dev'),
  ('claude-opus-4-6',        '2025-05-31', 'models.dev'),
  ('claude-sonnet-4-5',      '2025-07-31', 'models.dev'),
  ('claude-opus-4-5',        '2025-05-01', 'models.dev'),
  ('claude-fable-5',         '2026-01-31', 'models.dev (vertex)'),
  ('gpt-6-astra',            '2026-04-30', 'models.dev'),
  ('gpt-6-sol',              '2026-04-20', 'models.dev'),
  ('gpt-6.1-terra',          '2026-06-01', 'developers.openai.com'),
  ('gpt-6.2-sol',            '2026-06-01', 'developers.openai.com'),
  ('gpt-6-luna',             '2026-05-18', 'models.dev'),
  ('gpt-5.6',                '2026-02-16', 'models.dev'),
  ('gpt-5.6-sol',            '2026-02-16', 'models.dev'),
  ('gpt-5.6-terra',          '2026-02-16', 'models.dev'),
  ('gpt-5.6-luna',           '2026-02-16', 'models.dev'),
  ('gpt-5.5',                '2025-12-01', 'models.dev'),
  ('gpt-5.4',                '2025-08-31', 'models.dev'),
  ('gpt-5.3-codex',          '2025-08-31', 'models.dev'),
  ('gpt-5.2',                '2025-08-31', 'models.dev'),
  ('gpt-5.1',                '2024-09-30', 'models.dev'),
  ('gpt-5',                  '2024-09-30', 'models.dev'),
  ('gpt-5-mini',             '2024-05-30', 'models.dev'),
  ('gpt-5-nano',             '2024-05-30', 'models.dev'),
  ('gpt-4o',                 '2023-09-01', 'models.dev'),
  ('gpt-4o-mini',            '2023-09-01', 'models.dev'),
  ('gpt-4-turbo',            '2023-12-01', 'models.dev'),
  ('gemini-3.8-flash',       '2026-03-01', 'ai.google.dev'),
  ('gemini-3.7-flash',       '2026-03-01', 'deepmind-model-card'),
  ('gemini-3.6-flash',       '2026-03-01', 'models.dev'),
  ('gemini-3.5-flash-lite',  '2026-03-01', 'models.dev'),
  ('gemini-3.5-flash',       '2025-01-01', 'models.dev'),
  ('gemini-3.1-flash-lite',  '2025-01-01', 'models.dev'),
  ('gemini-3.1-pro-preview', '2025-01-01', 'models.dev'),
  ('gemini-3-flash-preview', '2025-01-01', 'models.dev'),
  ('gemini-2.5-pro',         '2025-01-01', 'models.dev'),
  ('gemini-2.5-flash',       '2025-01-01', 'models.dev'),
  ('grok-4.7',               '2026-05-01', 'models.dev'),
  ('grok-4.6',               '2026-02-01', 'models.dev')
ON CONFLICT (model_id) DO NOTHING;

-- ==========================================================================
-- wrapper_status: Source-of-Truth fuer laufende Wrapper/Spezialisten.
-- Ersetzt .synapse/agents/status.json als primaere Datenquelle.
-- Beide Eingangs-Pfade (stdio-MCP + REST) lesen/schreiben diese Tabelle.
-- status.json bleibt als optionaler Cache fuer Backward-Compat.
-- ==========================================================================

CREATE TABLE IF NOT EXISTS wrapper_status (
  agent_name TEXT NOT NULL,
  project TEXT NOT NULL,
  wrapper_pid INTEGER,
  inner_pid INTEGER,
  socket_path TEXT,
  model TEXT,
  model_full_id TEXT,
  provider TEXT,
  status TEXT NOT NULL DEFAULT 'idle',  -- running/idle/crashed/stopped
  busy BOOLEAN NOT NULL DEFAULT false,
  current_task TEXT,
  context_ceiling INTEGER,
  tokens_input INTEGER,
  tokens_output INTEGER,
  tokens_percent NUMERIC(5,2),
  channels TEXT[] NOT NULL DEFAULT '{}',
  connected_mcp BOOLEAN NOT NULL DEFAULT false,
  last_activity TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (agent_name, project)
);

CREATE INDEX IF NOT EXISTS idx_wrapper_status_project ON wrapper_status(project);
CREATE INDEX IF NOT EXISTS idx_wrapper_status_last_activity ON wrapper_status(last_activity);
-- Reaper-Query-Index: WHERE status='running' AND last_activity < NOW() - INTERVAL '3 min'
CREATE INDEX IF NOT EXISTS idx_wrapper_status_status ON wrapper_status(status, last_activity);

-- P7-T52: Inbox-Bestand erst nach Anlage von wrapper_status zuordnen.
WITH kandidaten AS (
  SELECT agent_name AS agent, project FROM wrapper_status
  UNION
  SELECT id AS agent, project FROM agent_sessions
), eindeutig AS (
  SELECT agent, MIN(project) AS project FROM kandidaten GROUP BY agent HAVING COUNT(DISTINCT project) = 1
)
UPDATE specialist_inbox i SET project = e.project
  FROM eindeutig e WHERE i.to_agent = e.agent AND i.project IS NULL;

-- Heartbeat-Steuerung je Spezialist (02.08.2026).
-- Vorher war der Takt fest in packages/agents/src/heartbeat-state.ts verdrahtet und
-- von aussen nicht zu beeinflussen: ein Spezialist, der nur auf Zuruf arbeiten soll,
-- pollte trotzdem im selben Rhythmus wie einer, der eine Aufgabe abarbeitet.
--   heartbeat_enabled     = false → der Wrapper schlaegt gar nicht mehr von selbst.
--                           Er bleibt erreichbar: wake und LISTEN/NOTIFY wirken weiter.
--   heartbeat_interval_ms = NULL  → adaptive Ladder wie bisher (10s bis 60min).
--                           Zahl → genau dieser Takt, ohne Backoff.
-- Zugestellt wird ohne neuen Weg: trg_notify_wrapper_status_change feuert schon heute
-- bei jedem UPDATE dieser Tabelle.
ALTER TABLE wrapper_status ADD COLUMN IF NOT EXISTS heartbeat_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE wrapper_status ADD COLUMN IF NOT EXISTS heartbeat_interval_ms INTEGER;

-- Effort-Stufe, mit der der Spezialist laeuft (claude --effort, 29.09.2026). NULL = kein
-- Flag (haiku, Gemini). Nur Anzeige in specialist(status): Rotation und keep_alive starten
-- den inneren Prozess im selben Wrapper neu, die Stufe kommt dort aus SYNAPSE_AGENT_EFFORT -
-- derselbe Weg wie das Modell (SYNAPSE_AGENT_MODEL). Kleine Tabelle, kein Index.
ALTER TABLE wrapper_status ADD COLUMN IF NOT EXISTS effort TEXT;

-- Mehrere Plaene je Projekt + Kurz-IDs (Task 137fabaf, 29.09.2026): kurz_id "P<n>", genau ein
-- aktiver Plan je Projekt, Zaehler fuer Task-Kurz-IDs "P<n>-T<m>" (nie wiederverwendet).
-- Kleine Tabelle (68 Zeilen). Das Befuellen des Bestands und die Unique-Indizes macht
-- scripts/plaene-kurz-ids.mjs (Trockenlauf, --apply) - bewusst NICHT hier.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS kurz_id TEXT;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS aktiv BOOLEAN;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS naechste_task_nr INTEGER;
-- Plan-Prioritaet (P3-T2, 29.09.2026): hoch|mittel|niedrig, NULL = mittel. Nur ADD COLUMN, keine Sperre.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS prioritaet TEXT;
-- Wiedervorlage (P3-T3, 29.09.2026): Plan bis zu diesem Zeitpunkt aus list/Onboarding ausgeblendet. Nur ADD COLUMN, keine Sperre.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS zurueckgestellt_bis TIMESTAMPTZ;

-- NOTIFY-Trigger fuer wrapper_status Aenderungen
CREATE OR REPLACE FUNCTION notify_wrapper_status_change() RETURNS trigger AS $$
DECLARE
  proj TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    proj := OLD.project;
  ELSE
    proj := NEW.project;
  END IF;
  PERFORM pg_notify('synapse_specialist_status_change', json_build_object(
    'project', proj,
    'agent_name', CASE WHEN TG_OP = 'DELETE' THEN OLD.agent_name ELSE NEW.agent_name END,
    'status', CASE WHEN TG_OP = 'DELETE' THEN 'deleted' ELSE NEW.status END
  )::text);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notify_wrapper_status_change ON wrapper_status;
CREATE TRIGGER trg_notify_wrapper_status_change
  AFTER INSERT OR UPDATE OR DELETE ON wrapper_status
  FOR EACH ROW EXECUTE FUNCTION notify_wrapper_status_change();

-- ============================================================================
-- project_workspaces — Lifecycle-Tracking pro-Projekt Docker-Container
-- ============================================================================
-- Server-seitige Sandbox-Container fuer Shell-Jobs/File-Sync, lazy-gestartet
-- + idle-gestoppt. PG ist Single-Source-of-Truth fuer den Workspace-Status,
-- damit Orchestrator-Restarts (synapse-api Container) den Stand wiederfinden.
CREATE TABLE IF NOT EXISTS project_workspaces (
  project           TEXT PRIMARY KEY,
  container_id      TEXT,                          -- Docker-Container-ID (NULL wenn cold)
  status            TEXT NOT NULL DEFAULT 'cold',  -- cold | warming | active | stopping | error
  image             TEXT NOT NULL DEFAULT 'synapse-workspace:latest',
  volume_name       TEXT,                          -- z.B. synapse-workspace-<project>
  cpu_limit         REAL NOT NULL DEFAULT 1.0,     -- CPUs
  mem_limit_mb      INT  NOT NULL DEFAULT 512,     -- MB
  pids_limit        INT  NOT NULL DEFAULT 200,
  tmpfs_mb          INT  NOT NULL DEFAULT 256,    -- /tmp tmpfs-Groesse in MB (Container-Start)
  pinned            BOOLEAN NOT NULL DEFAULT FALSE, -- LRU verschont gepinte
  last_activity_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_started_at   TIMESTAMPTZ,
  last_stopped_at   TIMESTAMPTZ,
  last_error        TEXT,                          -- letzter Container-Start/Exec-Fehler
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Migration fuer Bestands-DBs (CREATE TABLE IF NOT EXISTS migriert nicht):
ALTER TABLE project_workspaces ADD COLUMN IF NOT EXISTS tmpfs_mb INT NOT NULL DEFAULT 256;

-- WS3: Multi-Workspace pro Projekt — Identitaet wird (project, name).
-- Bestandszeilen werden automatisch zum Workspace 'main' (DEFAULT), die
-- Container-/Volume-/DNS-Namen von 'main' bleiben unveraendert (Kompat).
ALTER TABLE project_workspaces ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT 'main';
-- PK-Umbau project -> (project, name), idempotent: greift nur, solange der
-- PK noch 1-spaltig ist. Laeuft im selben pool.query(SCHEMA_SQL)-Aufruf
-- (Simple-Query, kein Statement-Splitting — DO-Block bleibt intakt).
DO $ws3$
BEGIN
  IF (SELECT array_length(conkey, 1) FROM pg_constraint
       WHERE conrelid = 'project_workspaces'::regclass AND contype = 'p') = 1 THEN
    ALTER TABLE project_workspaces DROP CONSTRAINT project_workspaces_pkey;
    ALTER TABLE project_workspaces ADD PRIMARY KEY (project, name);
  END IF;
END
$ws3$;
-- LRU-/Idle-Stopper-Query: WHERE status='active' ORDER BY last_activity_at
CREATE INDEX IF NOT EXISTS idx_project_workspaces_active_activity
  ON project_workspaces(last_activity_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_project_workspaces_status
  ON project_workspaces(status);

-- WS4: Workspace-Rollen — Rolle = Template, Workspace = Instanz.
-- Eine Rolle definiert Defaults (image/caps/init_command); sie ist beliebig
-- oft instanziierbar (db-1, db-2, app, qa ...). project NULL = globale Rolle,
-- projekt-scoped Rollen ueberschreiben globale gleichen Namens. init_command
-- laeuft nach jedem Container-Start als User synapse (Dienste hochfahren,
-- z.B. initdb+pg_ctl) — Fehler landen in project_workspaces.last_error.
CREATE TABLE IF NOT EXISTS workspace_roles (
  id            BIGSERIAL PRIMARY KEY,
  project       TEXT,                                -- NULL = globale Rolle
  role          TEXT NOT NULL,
  image         TEXT NOT NULL DEFAULT 'synapse-workspace:latest',
  cpu_limit     REAL NOT NULL DEFAULT 1.0,
  mem_limit_mb  INT  NOT NULL DEFAULT 512,
  pids_limit    INT  NOT NULL DEFAULT 200,
  tmpfs_mb      INT  NOT NULL DEFAULT 256,
  init_command  TEXT,
  description   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Eindeutigkeit auch fuer globale Rollen (project NULL): Expression-Index.
CREATE UNIQUE INDEX IF NOT EXISTS uq_workspace_roles_scope_role
  ON workspace_roles ((COALESCE(project, '')), role);
-- Instanz merkt sich ihr Herkunfts-Template (informativ + Template-Lookup
-- fuer init_command bei jedem Start; Template-Edits wirken ab naechstem Start).
ALTER TABLE project_workspaces ADD COLUMN IF NOT EXISTS role TEXT;

-- WS5: Privilegierte Rollen-Optionen fuer Container-Builds (rootless Podman).
-- devices: enge Whitelist (/dev/fuse fuer fuse-overlayfs; /dev/kvm spaeter fuer
-- Android/QEMU-KVM; /dev/net/tun fuer VPN-/Netz-Tests). security_opts: feste
-- Whitelist (seccomp=unconfined, apparmor=unconfined, label=disable).
-- NIEMALS --privileged, NIEMALS docker.sock-Mount. Der Orchestrator wendet die
-- Optionen NUR an, wenn die Rolle in ENV SYNAPSE_WS_PRIVILEGED_ROLES
-- (Komma-Liste) allowlisted ist — sonst wird der Start hart verweigert.
ALTER TABLE workspace_roles ADD COLUMN IF NOT EXISTS devices       TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE workspace_roles ADD COLUMN IF NOT EXISTS security_opts TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE workspace_roles ADD COLUMN IF NOT EXISTS cap_add       TEXT[] NOT NULL DEFAULT '{}';

-- WS4-Seed: globale Start-Rollen — NUR Startpunkt, NICHTS ist fest:
-- role_set ueberschreibt/ergaenzt, role_delete entfernt, jede Rolle ist
-- beliebig oft instanziierbar (db-1, db-2, app, qa, ...).
-- ON CONFLICT DO NOTHING: User-Edits an Seed-Rollen gewinnen bei jedem Boot.
INSERT INTO workspace_roles (project, role, image, cpu_limit, mem_limit_mb, tmpfs_mb, init_command, description)
VALUES
  (NULL, 'dev', 'synapse-workspace:latest', 1.0, 512, 256, NULL,
   'Allzweck-Dev-Sandbox (Standard-Image, kein init).'),
  (NULL, 'server', 'synapse-workspace:latest', 1.0, 1024, 256, NULL,
   'Backend-/Service-Instanz — Dienst via exec starten, Ports via expose_ports, DNS synapse-ws-<projekt>-<name>.'),
  (NULL, 'app', 'synapse-workspace:latest', 1.0, 1024, 256, NULL,
   'Client-/App-Instanz — spricht andere Instanzen ueber proxynet-DNS an, wie ein eigenes Geraet im Netz.'),
  (NULL, 'wine-qa', 'synapse-workspace:latest', 1.0, 1024, 1024, NULL,
   'Windows-QA: MinGW-Builds mit wine app.exe testen (Launcher heisst wine, nicht wine64; GUI/SDL headless via xvfb-run; WINEPREFIX im persistenten HOME).'),
  (NULL, 'db-postgres', 'synapse-workspace:latest', 1.0, 1024, 256,
   $wsr1$export PGDATA="$HOME/pgdata"; if [ ! -s "$PGDATA/PG_VERSION" ]; then initdb -D "$PGDATA" -U synapse --auth=trust >/dev/null; { echo "listen_addresses='*'"; echo "unix_socket_directories='/tmp'"; } >> "$PGDATA/postgresql.conf"; echo "host all all 0.0.0.0/0 trust" >> "$PGDATA/pg_hba.conf"; fi; pg_ctl -D "$PGDATA" status >/dev/null 2>&1 || pg_ctl -D "$PGDATA" -l "$HOME/pg.log" -w start$wsr1$,
   'PostgreSQL-15-Instanz: Daten in $HOME/pgdata (reset_home = DB-Reset), trust-Auth im Sandbox-Netz, erreichbar via synapse-ws-<projekt>-<name>:5432; lokal psql -h /tmp.'),
  (NULL, 'db-redis', 'synapse-workspace:latest', 1.0, 512, 256,
   $wsr2$redis-cli -h 127.0.0.1 ping >/dev/null 2>&1 || redis-server --daemonize yes --dir "$HOME" --bind 0.0.0.0 --protected-mode no$wsr2$,
   'Redis-Instanz: Persistenz in $HOME, erreichbar via synapse-ws-<projekt>-<name>:6379 (Sandbox: protected-mode off).')
ON CONFLICT ((COALESCE(project, '')), role) DO NOTHING;

-- WS5-Seed: container-builder — rootless Podman/Buildah (Tier-2-Image, FROM
-- synapse-workspace:latest). Daemonless: kein init_command noetig; Image-Storage
-- (graphroot) liegt im persistenten HOME (reset_home = Registry-Reset).
-- Start wird vom Orchestrator VERWEIGERT solange die Rolle nicht in
-- SYNAPSE_WS_PRIVILEGED_ROLES steht (bewusstes Opt-in pro Deployment).
INSERT INTO workspace_roles (project, role, image, cpu_limit, mem_limit_mb, pids_limit, tmpfs_mb, init_command, description, devices, security_opts, cap_add)
VALUES
  (NULL, 'container-builder', 'synapse-workspace-podman:latest', 2.0, 2048, 400, 1024, NULL,
   'Container-Builds: docker/podman build, run und compose der User-Projekte testen (docker = podman-Alias, rootless, fuse-overlayfs). Benoetigt ENV SYNAPSE_WS_PRIVILEGED_ROLES=container-builder + Tier-2-Image.',
   ARRAY['/dev/fuse'], ARRAY['seccomp=unconfined','apparmor=unconfined'], ARRAY['SETUID','SETGID'])
ON CONFLICT ((COALESCE(project, '')), role) DO NOTHING;
-- WS5-4: rootless Podman braucht CAP_SETUID/SETGID (newuidmap/newgidmap -> uid_map).
-- Bestands-DBs nachziehen (Seed oben greift wegen ON CONFLICT DO NOTHING nicht).
UPDATE workspace_roles SET cap_add = ARRAY['SETUID','SETGID']
 WHERE project IS NULL AND role = 'container-builder' AND (cap_add IS NULL OR cap_add = '{}');

-- daemon_heartbeats — pro Projekt: laeuft ein lokaler FileWatcher-Daemon?
-- Der lokale Daemon UPSERTed last_seen=NOW() alle 10s pro aktivem Projekt.
-- shell-Tool nutzt die Tabelle fuer Auto-Routing:
--   last_seen > NOW() - 30s  → exec via shell-queue (lokaler Daemon)
--   sonst                    → exec via Workspace-Container (synapse-api)
CREATE TABLE IF NOT EXISTS daemon_heartbeats (
  project TEXT PRIMARY KEY,
  hostname TEXT NOT NULL,
  daemon_pid INTEGER,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_daemon_heartbeats_last_seen
  ON daemon_heartbeats(last_seen DESC);

CREATE TABLE IF NOT EXISTS daemon_host_heartbeats (
  project TEXT NOT NULL,
  hostname TEXT NOT NULL,
  daemon_pid INTEGER,
  last_seen TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (project, hostname)
);

-- NOTIFY-Trigger fuer code_files Aenderungen → WorkspaceOrchestrator hoert
-- per LISTEN und materialisiert geaenderte Datei in aktive Container.
-- Pattern: "PG ist Source-of-Truth, Container ist live-Mirror der relevanten Files."
-- Behandelt drei Faelle:
--   INSERT mit content                            → action='INSERT' (materialize)
--   UPDATE content/content_hash veraendert        → action='UPDATE' (materialize)
--   UPDATE content NULL OR DELETE row             → action='DELETE' (im Container loeschen)
CREATE OR REPLACE FUNCTION notify_code_file_change() RETURNS trigger AS $$
BEGIN
  -- DELETE: row weg
  IF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('synapse_code_file_change', json_build_object(
      'project', OLD.project, 'file_path', OLD.file_path, 'action', 'DELETE'
    )::text);
    RETURN OLD;
  END IF;
  -- UPDATE soft-delete (content wird NULL)
  IF TG_OP = 'UPDATE' AND OLD.content IS NOT NULL AND NEW.content IS NULL THEN
    PERFORM pg_notify('synapse_code_file_change', json_build_object(
      'project', NEW.project, 'file_path', NEW.file_path, 'action', 'DELETE'
    )::text);
    RETURN NEW;
  END IF;
  -- INSERT/UPDATE mit content → materialize
  IF NEW.content IS NOT NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.content IS NOT NULL AND OLD.content_hash = NEW.content_hash THEN
      RETURN NEW;   -- Hash unveraendert → kein Sync noetig.
    END IF;
    PERFORM pg_notify('synapse_code_file_change', json_build_object(
      'project', NEW.project, 'file_path', NEW.file_path, 'action', TG_OP
    )::text);
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notify_code_file_change ON code_files;
CREATE TRIGGER trg_notify_code_file_change
  AFTER INSERT OR UPDATE OR DELETE ON code_files
  FOR EACH ROW EXECUTE FUNCTION notify_code_file_change();

-- ==========================================================================
-- project_ignore_rules (IGN-1): Ignore-Regeln je Projekt in PG statt in der
-- Datei .synapseignore auf der Platte.
--
-- WARUM: Lokaler Daemon und API lasen die Datei bisher jeder fuer sich vom FS.
-- Damit hatte jeder Prozess seine eigene Wahrheit, und ein Umschalten wirkte
-- je nach Prozess zu unterschiedlichen Zeitpunkten. Die Tabelle ist die
-- gemeinsame Quelle, ueber die beide dieselben Regeln sehen.
--
-- SEMANTIK wie bei gitignore:
--   sort_order  bestimmt die Reihenfolge; die spaetere Regel gewinnt.
--   pattern     beginnt mit ! fuer eine Ausnahme von einer breiteren Regel.
--   scope       begrenzt ein Muster auf einen Teilbaum (NULL = ganzes Projekt).
--   enabled     schaltet eine Regel ab, OHNE sie zu verlieren — der Kernzweck.
--   locked      Regeln, die nicht abgeschaltet werden duerfen (node_modules,
--               .git, dist, .env). Schutz davor, dass ein versehentliches
--               Freigeben heruntergeladene Pakete in den Index zieht.
--
-- .gitignore bleibt zusaetzlich aktiv und wird weiter vom FS gelesen, sonst
-- muesste man node_modules/dist doppelt pflegen.
-- ==========================================================================
CREATE TABLE IF NOT EXISTS project_ignore_rules (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  pattern TEXT NOT NULL,
  scope TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  locked BOOLEAN NOT NULL DEFAULT FALSE,
  kommentar TEXT,
  sort_order INT NOT NULL DEFAULT 100,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_project_ignore_rules_eindeutig
  ON project_ignore_rules(project, pattern, COALESCE(scope, ''));
CREATE INDEX IF NOT EXISTS idx_project_ignore_rules_aktiv
  ON project_ignore_rules(project, sort_order) WHERE enabled;

-- IGN-9 (28.07.2026): modus trennt zwei Dinge, die vorher eines waren.
--
--   'gesperrt'      Der Inhalt darf NIE in die Datenbank. Der lokale Daemon
--                   fragt vor dem Senden und schickt gar nicht erst los.
--                   Gilt in BEIDEN Richtungen, also auch fuer PG->FS.
--                   Dafuer da: Secrets, Paketordner, Build-Ausgaben und alles,
--                   was ein kuenftiges Framework mitbringt und wofuer es noch
--                   keine fest einprogrammierte Regel gibt.
--
--   'ausgeblendet'  Nur die SICHTBARKEIT in code_intel ist betroffen, sowohl
--                   die lexikalische als auch die semantische Suche (Embeddings
--                   und Inhalte ueber PG). Zweck ist es, Rauschen aus dem
--                   KI-Kontext zu halten.
--                   ⚠️ Die Datei laeuft trotzdem voellig normal zwischen
--                   Dateisystem und Datenbank hin und her. Ausblenden heisst
--                   NICHT, dass sie verschwindet.
--
-- WARUM DIE TRENNUNG: bis zum 28.07. galt beides als dasselbe. Eine Datei unter
-- einer Ausblend-Regel wurde in PG angelegt, aber nie auf die Platte
-- geschrieben — der Daemon versuchte es nicht einmal. Wer eine Fixture unter
-- __testdata__/ anlegte, bekam ein erfolgreiches ok:true und eine Datei, die es
-- auf der Platte nie gab. Der Hinweistext sprach von "wird aus Suche/Baum
-- ausgeblendet" und liess damit genau den Teil weg, der wehtut.
--
-- MIGRATION: die bisherigen locked-Regeln (node_modules, .git, dist, .env,
-- .mcp.json) werden 'gesperrt', alle uebrigen 'ausgeblendet'. Damit aendert
-- sich fuer den Schutz nichts, waehrend ausgeblendete Pfade ihren Weg auf die
-- Platte zurueckbekommen.
ALTER TABLE project_ignore_rules
  ADD COLUMN IF NOT EXISTS modus TEXT NOT NULL DEFAULT 'ausgeblendet';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.constraint_column_usage
    WHERE table_name = 'project_ignore_rules' AND constraint_name = 'project_ignore_rules_modus_check'
  ) THEN
    ALTER TABLE project_ignore_rules
      ADD CONSTRAINT project_ignore_rules_modus_check
      CHECK (modus IN ('gesperrt', 'ausgeblendet'));
  END IF;
END $$;

-- Einmalige Migration des Altbestands: locked war bisher der einzige Hinweis
-- darauf, dass eine Regel schuetzen und nicht nur aufraeumen soll.
UPDATE project_ignore_rules SET modus = 'gesperrt' WHERE locked AND modus = 'ausgeblendet';

CREATE INDEX IF NOT EXISTS idx_project_ignore_rules_modus
  ON project_ignore_rules(project, modus) WHERE enabled;

-- IGN-10 (28.07.2026): befristete Einblendung.
--
-- WOFUER: eine KI braucht gelegentlich genau die Datei, die jemand bewusst
-- ausgeblendet hat — weil sie den Kontext zumuellt, aber eben doch die Antwort
-- enthaelt. Sie soll sie sich holen koennen, OHNE die Regel dauerhaft zu
-- kippen und ohne daran denken zu muessen, sie wieder einzuschalten.
-- eingeblendet_bis hebt die Regel bis zu diesem Zeitpunkt auf; danach greift
-- sie von selbst wieder. Ein vergessenes Zuruecksetzen kann es damit nicht
-- geben.
--
-- NULL = keine Befristung, die Regel wirkt normal.
-- Wirkt NUR fuer modus='ausgeblendet'. Eine Sperre laesst sich nicht auf Zeit
-- aufheben: sie haelt Inhalte aus der Datenbank heraus, und was einmal drin
-- ist, ist drin — eine Frist waere dort eine Zusage, die niemand einhalten kann.
ALTER TABLE project_ignore_rules
  ADD COLUMN IF NOT EXISTS eingeblendet_bis TIMESTAMPTZ;
-- Regel-Aenderung sofort an alle Prozesse melden (Daemon, API, Parser-Worker).
-- Ohne diese Benachrichtigung haelt jeder Prozess seinen alten Stand und die
-- Zusage "innerhalb einer Minute sichtbar bzw. unsichtbar" waere nicht haltbar.
CREATE OR REPLACE FUNCTION notify_ignore_rules_change() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('synapse_ignore_rules', COALESCE(NEW.project, OLD.project));
  RETURN NULL;
END
$$ LANGUAGE plpgsql;

-- IGN-4: Markierung der ausgeblendeten Dateien. Materialisiert, damit die
-- Lesepfade mit einem simplen "NOT ignored" filtern koennen, statt bei jeder
-- Abfrage saemtliche Muster gegen jeden Pfad zu pruefen. Wird bei jeder
-- Regel-Aenderung neu berechnet (markiereIgnorierteDateien).
ALTER TABLE code_files ADD COLUMN IF NOT EXISTS ignored BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_code_files_sichtbar ON code_files(project, file_path) WHERE NOT ignored;

DROP TRIGGER IF EXISTS trg_notify_ignore_rules ON project_ignore_rules;
CREATE TRIGGER trg_notify_ignore_rules
  AFTER INSERT OR UPDATE OR DELETE ON project_ignore_rules
  FOR EACH ROW EXECUTE FUNCTION notify_ignore_rules_change();

-- ===========================================================================
-- PARSE-COVERAGE: wieviel hat der Parser in einer Datei tatsaechlich erkannt?
--
-- WARUM: Der Index konnte bisher nicht zwischen "in der Datei ist nichts" und
-- "der Parser hat nichts erkannt" unterscheiden. index.html stand mit 100.001
-- Zeilen und 0 Funktionen im Index, ohne dass irgendetwas darauf hinwies.
-- parse_failures erfasst nur Totalausfaelle (Timeout); diese Tabelle erfasst,
-- was INNERHALB erfolgreich geparster Dateien herauskam.
--
-- EIN DATENSATZ JE DATEI, per Upsert bei jedem Parse. Kein Eintrag pro Zeile --
-- bei einer 100.001-Zeilen-Datei waere das die falsche Groessenordnung.
--
-- BEWUSST OHNE SPALTE "auffaellig": ein gespeicherter Schwellwert veraltet
-- still, und genau diese Sorte Fehler soll die Tabelle aufdecken. Die Bewertung
-- entsteht bei jeder Abfrage neu (siehe services/parser-health.ts).
CREATE TABLE IF NOT EXISTS parse_coverage (
  project         TEXT NOT NULL,
  file_path       TEXT NOT NULL,
  file_type       TEXT,
  parser          TEXT,
  parser_version  INTEGER,
  datei_bytes     INTEGER,
  zeilen_gesamt   INTEGER NOT NULL DEFAULT 0,
  belegte_zeilen  INTEGER NOT NULL DEFAULT 0,
  n_symbole       INTEGER NOT NULL DEFAULT 0,
  n_funktionen    INTEGER NOT NULL DEFAULT 0,
  n_klassen       INTEGER NOT NULL DEFAULT 0,
  n_variablen     INTEGER NOT NULL DEFAULT 0,
  n_imports       INTEGER NOT NULL DEFAULT 0,
  n_text_symbole  INTEGER NOT NULL DEFAULT 0,
  n_statements    INTEGER NOT NULL DEFAULT 0,
  n_call_edges    INTEGER NOT NULL DEFAULT 0,
  dauer_ms        INTEGER,
  gemessen_am     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project, file_path)
);
CREATE INDEX IF NOT EXISTS idx_parse_coverage_parser ON parse_coverage(project, parser);

-- Migration: parse_coverage an code_files binden (ON DELETE CASCADE).
--
-- WARUM: diese Tabelle wurde als einzige datei-abgeleitete Tabelle OHNE FK
-- angelegt. code_symbols, code_chunks, code_references, code_statements und
-- code_call_edges haengen alle per FK an code_files und verschwinden mit ihr --
-- parse_coverage blieb stehen. Es gibt drei Stellen, die code_files hart
-- loeschen (watcher/index.ts, mcp-server/tools/init.ts, migrate-to-relative-paths.ts),
-- und keine davon hat parse_coverage mitgeraeumt. Gemessen waren es 3.944
-- Karteileichen: 5.477 Eintraege gegen 1.533 code_files.
--
-- Der Riegel gehoert deshalb hierher und nicht in die Aufrufer. In
-- tools/init.ts stand die Buchfuehrung darueber, welche Tabellen keinen FK
-- haben, sogar als Kommentar im Code -- und war unvollstaendig. Eine Regel,
-- die an drei Stellen gepflegt wird, laeuft auseinander; eine Constraint gilt
-- auch fuer den vierten Loeschweg, den noch niemand geschrieben hat.
--
-- FOLGE FUER DIE ANZEIGE: Eintraege ohne Datei waren fuer parser-health nicht
-- von echten zu unterscheiden (es fragt parse_coverage ohne Join ab) und haben
-- ueber ermittleMedianDichte -- das projektuebergreifend aggregiert -- den
-- Dichte-Massstab ALLER Projekte verzogen.
--
-- DEFERRABLE INITIALLY DEFERRED wie bei den Geschwistern: renameCodeFile
-- schreibt Pfade innerhalb einer Transaktion um und braucht das.
--
-- Das DELETE davor ist Pflicht, nicht Kosmetik: ADD CONSTRAINT validiert die
-- Tabelle und wirft bei jeder Waise -- ensureSchema laeuft bei JEDEM Start und
-- wuerde daran haengenbleiben. Es trifft ausschliesslich Zeilen, zu denen es
-- kein code_files-Gegenstueck mit gleichem project UND file_path gibt; ein
-- Filter auf Projekt oder Parser allein waere hier zu breit.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'parse_coverage'::regclass AND conname = 'parse_coverage_project_file_path_fkey'
  ) THEN
    DELETE FROM parse_coverage pc
     WHERE NOT EXISTS (
       SELECT 1 FROM code_files cf
        WHERE cf.project = pc.project AND cf.file_path = pc.file_path
     );
    ALTER TABLE parse_coverage ADD CONSTRAINT parse_coverage_project_file_path_fkey
      FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path)
      ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;

-- ===========================================================================
-- ASSET-INTEL (P4-T67/T70): abgeleitete Daten zu Nicht-Quellcode-Dateien.
-- BEWUSST EIGENE TABELLEN, NICHT code_files: verifyProjectAgainstFilesystem
-- entfernt code_files-Zeilen, die der Walk nicht liefert (Binaerdateien), und
-- der PG->FS-Sync loescht danach die Datei auf der Platte. Kein Rohinhalt in PG;
-- die Originaldatei bleibt Quelle der Wahrheit. Geschrieben nur vom lokalen
-- Watcher-Prozess (sieht die Datei), gelesen ueberall.
-- Nur CREATE ... IF NOT EXISTS auf neuen, anfangs leeren Tabellen: jede
-- Anweisung laeuft in Millisekunden, kein ALTER auf Bestandstabellen.
-- Spiegel: schema-sql/95_asset_intel.sql (von Hand gepflegt, gleicher Text).
-- ===========================================================================
CREATE TABLE IF NOT EXISTS asset_files (
  id                BIGSERIAL PRIMARY KEY,
  project           TEXT NOT NULL,
  file_path         TEXT NOT NULL,
  file_name         TEXT NOT NULL,
  extension         TEXT,
  asset_type        TEXT NOT NULL DEFAULT 'unbekannt',
  format            TEXT,
  status            TEXT NOT NULL,
  inspector         TEXT,
  parser_version    INTEGER NOT NULL DEFAULT 0,
  file_size         BIGINT NOT NULL DEFAULT 0,
  sha256            TEXT,
  mtime             TIMESTAMPTZ,
  metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
  format_specific   JSONB NOT NULL DEFAULT '{}'::jsonb,
  warnings          JSONB NOT NULL DEFAULT '[]'::jsonb,
  n_objects         INTEGER NOT NULL DEFAULT 0,
  n_references      INTEGER NOT NULL DEFAULT 0,
  objekte_gekappt   BOOLEAN NOT NULL DEFAULT false,
  extracted_at      TIMESTAMPTZ,
  quelle_fehlt_seit TIMESTAMPTZ,
  inspiziert_von    TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT asset_files_project_file_path_key UNIQUE (project, file_path),
  CONSTRAINT asset_files_status_check CHECK (status IN ('ok','teilweise','nicht_erkannt','fehler','quelle_nicht_gefunden'))
);
-- P13-T20/A2: Transportzustand getrennt vom bestehenden Inspektionsstatus.
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS mime_type TEXT;
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS storage_kind TEXT CHECK (storage_kind IN ('assets','binaries'));
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS storage_key TEXT;
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS transport_sha256 TEXT CHECK (transport_sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS transport_revision BIGINT CHECK (transport_revision >= 0);
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS storage_status TEXT DEFAULT 'legacy_local';
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS inspection_revision BIGINT CHECK (inspection_revision >= 0);
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS restore_until TIMESTAMPTZ;
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS reverse_id TEXT;
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS reverse_quellpfad TEXT;
ALTER TABLE asset_files ADD COLUMN IF NOT EXISTS reverse_quellhash TEXT CHECK (reverse_quellhash ~ '^[0-9a-f]{64}$');
-- Kein erfundener Transporthash aus alten Inspektionshashes.
UPDATE asset_files SET storage_status = 'legacy_local'
 WHERE storage_key IS NULL AND storage_status IS NULL;
CREATE INDEX IF NOT EXISTS idx_asset_files_transport ON asset_files(project, transport_revision);
CREATE INDEX IF NOT EXISTS idx_asset_files_restore ON asset_files(restore_until) WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_asset_files_format    ON asset_files(project, format);
CREATE INDEX IF NOT EXISTS idx_asset_files_typ       ON asset_files(project, asset_type);
CREATE INDEX IF NOT EXISTS idx_asset_files_status    ON asset_files(project, status) WHERE status <> 'ok';
CREATE INDEX IF NOT EXISTS idx_asset_files_sha256    ON asset_files(project, sha256) WHERE sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_files_pfad_trgm ON asset_files USING gin (file_path gin_trgm_ops);

-- Ein Objekt je Eintrag in AssetResult.objects (Reihenfolge = ordnung), hoechstens
-- SYNAPSE_ASSET_MAX_OBJEKTE (Standard 2000) je Datei, Rest -> objekte_gekappt.
-- Position in der Originaldatei: Bytebereich ODER Zeilenbereich (AssetSourceRange).
CREATE TABLE IF NOT EXISTS asset_objects (
  id          BIGSERIAL PRIMARY KEY,
  asset_id    BIGINT NOT NULL REFERENCES asset_files(id) ON DELETE CASCADE,
  project     TEXT NOT NULL,
  ordnung     INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  name        TEXT,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  byte_offset BIGINT,
  byte_length BIGINT,
  line_start  INTEGER,
  line_end    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_asset_objects_asset     ON asset_objects(asset_id, ordnung);
CREATE INDEX IF NOT EXISTS idx_asset_objects_kind      ON asset_objects(project, kind);
CREATE INDEX IF NOT EXISTS idx_asset_objects_name_trgm ON asset_objects USING gin (name gin_trgm_ops) WHERE name IS NOT NULL;

-- Beziehungen als eigene Zeilen (T67). target = wie im Asset; ziel_pfad = projekt-
-- relativ aufgeloest (Grundlage fuer used_by/graph); aufloesung = Ergebnis der
-- Pruefung; inspektor_resolved = Urteil des Inspektors (NULL = nicht versucht).
CREATE TABLE IF NOT EXISTS asset_references (
  id                 BIGSERIAL PRIMARY KEY,
  asset_id           BIGINT NOT NULL REFERENCES asset_files(id) ON DELETE CASCADE,
  project            TEXT NOT NULL,
  ordnung            INTEGER NOT NULL,
  kind               TEXT NOT NULL,
  target             TEXT NOT NULL,
  ziel_pfad          TEXT,
  aufloesung         TEXT NOT NULL,
  inspektor_resolved BOOLEAN,
  CONSTRAINT asset_references_aufloesung_check CHECK (aufloesung IN ('datei','fehlt','intern','extern','eingebettet','ausserhalb','unbekannt'))
);
CREATE INDEX IF NOT EXISTS idx_asset_refs_asset       ON asset_references(asset_id, ordnung);
CREATE INDEX IF NOT EXISTS idx_asset_refs_ziel        ON asset_references(project, ziel_pfad) WHERE ziel_pfad IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_refs_fehlt       ON asset_references(project) WHERE aufloesung = 'fehlt';
CREATE INDEX IF NOT EXISTS idx_asset_refs_target_trgm ON asset_references USING gin (target gin_trgm_ops);

-- P13-T20/A2: Metadaten des Asset-Transports, niemals Originalbytes/Base64.
-- Spiegel des ausgeführten Blocks in schema.ts. FK auf reverse_eintraege folgt RV3.
CREATE TABLE IF NOT EXISTS asset_upload_sitzungen (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bereich TEXT NOT NULL CHECK (bereich IN ('projekt','reverse')),
  ziel_ref TEXT NOT NULL,
  logischer_pfad TEXT NOT NULL,
  groesse BIGINT NOT NULL CHECK (groesse >= 0),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bestaetigte_bytes BIGINT NOT NULL DEFAULT 0 CHECK (bestaetigte_bytes >= 0 AND bestaetigte_bytes <= groesse),
  "offset" BIGINT GENERATED ALWAYS AS (bestaetigte_bytes) STORED,
  -- Fail-closed: eine wirksame Lease verlängert A6 aus PG-Zeit und konfigurierter Dauer.
  lease_bis TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  idempotency_key TEXT NOT NULL UNIQUE,
  host_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'offen'
    CHECK (status IN ('offen','laeuft','vollstaendig','finalisiert','abgebrochen','abgelaufen','fehler')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finalisiert_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_asset_upload_ziel ON asset_upload_sitzungen(bereich,ziel_ref,status);
CREATE INDEX IF NOT EXISTS idx_asset_upload_lease ON asset_upload_sitzungen(lease_bis) WHERE status IN ('offen','laeuft');

CREATE TABLE IF NOT EXISTS asset_revisionen (
  asset_id BIGINT NOT NULL REFERENCES asset_files(id) ON DELETE RESTRICT,
  revision BIGINT NOT NULL CHECK (revision > 0),
  sha256 TEXT CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  groesse BIGINT NOT NULL CHECK (groesse >= 0),
  storage_key TEXT,
  tombstone BOOLEAN NOT NULL DEFAULT false,
  quelle TEXT NOT NULL CHECK (quelle IN ('pc','share','reverse')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (asset_id,revision),
  CHECK (tombstone OR (sha256 IS NOT NULL AND storage_key IS NOT NULL))
);

-- Stand ist eine Commit-Wasserlinie je Projekt, KEIN BIGSERIAL-/Zeit-Cursor.
-- Der kurze Publikationsabschnitt sperrt nur diese Projektzeile bis zum Commit.
CREATE TABLE IF NOT EXISTS asset_aenderungsstaende (
  project TEXT PRIMARY KEY,
  stand BIGINT NOT NULL DEFAULT 0 CHECK (stand >= 0)
);
CREATE TABLE IF NOT EXISTS asset_aenderungen (
  id BIGSERIAL PRIMARY KEY,
  project TEXT NOT NULL,
  stand BIGINT NOT NULL,
  asset_id BIGINT REFERENCES asset_files(id) ON DELETE RESTRICT,
  revision BIGINT CHECK (revision > 0),
  art TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(project,stand)
);
CREATE OR REPLACE FUNCTION asset_aenderung_wasserlinie() RETURNS trigger
LANGUAGE plpgsql AS $asset_wasserlinie$
BEGIN
  INSERT INTO asset_aenderungsstaende(project) VALUES(NEW.project) ON CONFLICT DO NOTHING;
  UPDATE asset_aenderungsstaende SET stand=stand+1 WHERE project=NEW.project RETURNING stand INTO NEW.stand;
  RETURN NEW;
END
$asset_wasserlinie$;
CREATE OR REPLACE TRIGGER asset_aenderung_commit_cursor
BEFORE INSERT ON asset_aenderungen FOR EACH ROW EXECUTE FUNCTION asset_aenderung_wasserlinie();

-- A13: Beobachtungen/Hash-Checkpoints je vertrauenswürdiger Scannerwurzel, keine Bytes.
CREATE TABLE IF NOT EXISTS asset_scan_checkpoints (
  root_key TEXT PRIMARY KEY,
  stand JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- M4: dauerhafte Retention-Referenzen für A15 und laufende Leser.
CREATE TABLE IF NOT EXISTS asset_retention_referenzen (
 ref_key TEXT PRIMARY KEY,
 asset_id BIGINT NOT NULL REFERENCES asset_files(id) ON DELETE RESTRICT,
 revision BIGINT NOT NULL CHECK(revision>0),
 art TEXT NOT NULL CHECK(art IN('ansicht','transfer')),
 expires_at TIMESTAMPTZ NOT NULL,
 released_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_asset_retention_asset ON asset_retention_referenzen(asset_id);
CREATE TABLE IF NOT EXISTS asset_host_checkpoints (
  host_id TEXT NOT NULL,
  project TEXT NOT NULL,
  stand BIGINT NOT NULL DEFAULT 0 CHECK (stand >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(host_id,project)
);
-- NULL = erbt validierte Betreiber-Konfiguration, keine kopierten Defaults.
CREATE TABLE IF NOT EXISTS asset_projekt_optionen (
  project TEXT PRIMARY KEY,
  richtung TEXT CHECK (richtung IN ('both','pc_to_share','share_to_pc')),
  loeschfenster_ms BIGINT CHECK (loeschfenster_ms >= 0),
  max_datei_bytes BIGINT CHECK (max_datei_bytes >= 0),
  max_projekt_bytes BIGINT CHECK (max_projekt_bytes >= 0),
  max_projekt_dateien BIGINT CHECK (max_projekt_dateien >= 0),
  erlaubte_typen TEXT[],
  policy_revision BIGINT NOT NULL DEFAULT 0 CHECK (policy_revision >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS asset_konflikte (
  id BIGSERIAL PRIMARY KEY,
  asset_id BIGINT NOT NULL REFERENCES asset_files(id) ON DELETE RESTRICT,
  basis_revision BIGINT NOT NULL CHECK (basis_revision >= 0),
  share_revision BIGINT NOT NULL CHECK (share_revision > 0),
  pc_revision BIGINT NOT NULL CHECK (pc_revision > 0),
  status TEXT NOT NULL DEFAULT 'offen' CHECK (status IN ('offen','uebernommen_pc','verworfen_pc')),
  erledigt_von TEXT,
  erledigt_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (status='offen' OR (erledigt_von IS NOT NULL AND erledigt_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_konflikt_offen ON asset_konflikte(asset_id) WHERE status='offen';

-- P10-T37: Spiegel schema-sql/61_shell_sicherungs_audit.sql, Altbestand bleibt NULL.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS sicherung JSONB;

-- P10-T73: Spiegel schema-sql/62_shell_demaskierungen.sql. Additiv: Gefahrkennzeichen + Stufe rueckfrage
-- im Katalog, kleine Liste bestaetigt demaskierter Jobs (Worker maskiert nur diese nach).
ALTER TABLE shell_sicherungsregeln ADD COLUMN IF NOT EXISTS gefaehrlich JSONB;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='shell_sicherungsregeln_stufe_check'
                 AND pg_get_constraintdef(oid) LIKE '%rueckfrage%') THEN
    ALTER TABLE shell_sicherungsregeln DROP CONSTRAINT IF EXISTS shell_sicherungsregeln_stufe_check;
    ALTER TABLE shell_sicherungsregeln ADD CONSTRAINT shell_sicherungsregeln_stufe_check
      CHECK (stufe IN ('hinweis','anleitung','rueckfrage','sperre'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS shell_demaskierungen (
  job_id UUID PRIMARY KEY REFERENCES shell_jobs(id) ON DELETE CASCADE,
  bestaetigung_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  project TEXT NOT NULL,
  grund TEXT NOT NULL CHECK (length(trim(grund)) >= 10),
  demaskiert_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  maskieren_bis TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shell_demaskierungen_faellig ON shell_demaskierungen(maskieren_bis);
-- M3: abgewiesene Rueckfrage-Jobs werden hier vorgemerkt; der Worker loescht per Primaerschluessel (kein Scan).
CREATE TABLE IF NOT EXISTS shell_rueckfrage_jobs (
  job_id UUID PRIMARY KEY REFERENCES shell_jobs(id) ON DELETE CASCADE,
  verfaellt_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shell_rueckfrage_jobs_verfall ON shell_rueckfrage_jobs(verfaellt_at);

${HINWEIS_SCHEMA_SQL}

-- P20-T14/R2.1: generische Jobs/Leases; additiv, keine code_chunks-Ausführung.
${WORK_JOBS_SCHEMA_SQL}
${COMPUTE_ADMISSION_SCHEMA_SQL}
${COMPUTE_CONTROL_SCHEMA_SQL}
${TOOL_CONTAINER_SCHEMA_SQL}
-- P18-T13/RV3: nach A2 und P20, keine Änderung bestehender Tabellen.
${REVERSE_SCHEMA_SQL}
${REVERSE_PIPELINE_SCHEMA_SQL}
${REVERSE_F3_BEREINIGUNG_SCHEMA_SQL}

-- P13-T24/A6: resumierbare Uploadteile, Prepared-Owner und Recoverymetadaten.
${ASSET_UPLOAD_SCHEMA_SQL}

-- P13-T25/A7: konsistente Seiten, Pfadmutationen und historische Deltametadaten.
${ASSET_MANIFEST_SCHEMA_SQL}
${BLENDER_SCHEMA_SQL}
-- P33: Spiegel schema-sql/201_modell_endpunkte.sql (nach model_registry).
${MODELL_ENDPUNKTE_SCHEMA_SQL}
${ASSET_INSPEKTIONS_SCHEMA_SQL}
${ASSET_KONFLIKT_SCHEMA_SQL}
${ASSET_PC_ZUSTELLUNG_SCHEMA_SQL}
-- P16-T16 E1: Spiegel schema-sql/101_build_pruefung.sql
${BUILD_PRUEFUNG_SCHEMA_SQL}
-- P9-T31: Spiegel schema-sql/103_loesch_token.sql
${LOESCH_TOKEN_SCHEMA_SQL}
-- P13-T33/A15: Spiegel schema-sql/102_asset_ansicht_links.sql (nach asset_files/A2).
${ASSET_ANSICHT_LINK_SCHEMA_SQL}
-- P18-T26/RV16: Spiegel schema-sql/104_reverse_ansicht.sql (nach reverse_* und ansicht_tokens).
${REVERSE_ANSICHT_SCHEMA_SQL}



`;

const AUTH_SCHEMA_SQL = `
-- ==========================================================================
-- PLAN-002: 2FA / Auth — Synapse-System-Tabellen (KEINE Projekt-Daten!).
-- Ersetzen die In-Memory-Maps aus rest-api/src/routes/oauth.ts (persistent).
-- ==========================================================================

-- TOTP-Secret (Single-Row, id=1). Bootstrap optional aus ENV SYNAPSE_TOTP_SECRET.
CREATE TABLE IF NOT EXISTS auth_totp (
  id INTEGER PRIMARY KEY DEFAULT 1,
  secret TEXT NOT NULL,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT auth_totp_singleton CHECK (id = 1)
);

-- P31-T7: persistente Versuchsgrenzen für den Login-TOTP, gemeinsam für alle Endpunkte.
ALTER TABLE auth_totp ADD COLUMN IF NOT EXISTS letzter_zeitschritt BIGINT;
CREATE TABLE IF NOT EXISTS auth_totp_versuche (
  quelle TEXT PRIMARY KEY,
  fehlversuche INTEGER NOT NULL,
  fenster_ab TIMESTAMPTZ NOT NULL,
  sperre_bis TIMESTAMPTZ,
  stufe INTEGER NOT NULL,
  zuletzt TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_totp_versuche_zuletzt ON auth_totp_versuche (zuletzt);

-- Registrierte OAuth-Clients (ersetzt In-Memory registeredClients).
CREATE TABLE IF NOT EXISTS auth_oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_secret TEXT,
  redirect_uris TEXT[] DEFAULT '{}',
  client_name TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Tokens: access | refresh | authcode | session | service.
-- token_hash = SHA-256 des Klartext-Tokens (Klartext wird NIE gespeichert).
-- parent_token: Refresh->Access bzw. Rotations-Kette. code_challenge/redirect_uri: PKCE-authcode.
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  client_id TEXT REFERENCES auth_oauth_clients(client_id) ON DELETE CASCADE,
  scope TEXT,
  label TEXT,
  redirect_uri TEXT,
  code_challenge TEXT,
  parent_token TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_kind_expires ON auth_tokens(kind, expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_client ON auth_tokens(client_id);

-- GPU-1: Registry externer Ollama-Compute-Knoten. ollama_url ist reine
-- Information und wird serverseitig niemals abgerufen.
CREATE TABLE IF NOT EXISTS embedding_knoten (
  node_id TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  ollama_url TEXT NOT NULL,
  modell TEXT NOT NULL,
  modell_digest TEXT NOT NULL CHECK (modell_digest ~ '^[0-9a-f]{64}$'),
  quantisierung TEXT,
  native_dimension INTEGER NOT NULL CHECK (native_dimension > 0),
  ziel_dimension INTEGER NOT NULL CHECK (ziel_dimension > 0),
  num_ctx INTEGER NOT NULL CHECK (num_ctx > 0),
  vram_gesamt_mb INTEGER NOT NULL CHECK (vram_gesamt_mb >= 0),
  vram_frei_mb INTEGER NOT NULL CHECK (vram_frei_mb >= 0),
  system_memory_mb INTEGER,
  cpu_cores INTEGER,
  gpu_name TEXT,
  max_concurrency INTEGER NOT NULL CHECK (max_concurrency > 0),
  active_jobs INTEGER NOT NULL DEFAULT 0 CHECK (active_jobs >= 0),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','busy','locked','failed')),
  gesperrt_vom_user BOOLEAN NOT NULL DEFAULT FALSE,
  sperrgrund TEXT,
  service_token_hash TEXT NOT NULL UNIQUE REFERENCES auth_tokens(token_hash) ON DELETE CASCADE,
  agent_version TEXT,
  boot_id TEXT NOT NULL,
  last_sequence BIGINT NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  boot_started_at TIMESTAMPTZ NOT NULL,
  registriert_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  letzter_kontakt TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  aktualisiert_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_embedding_knoten_letzter_kontakt
  ON embedding_knoten(letzter_kontakt);

-- P20-T11/R1.1: bestehende Registry additiv erweitern; Legacy-Werte bleiben unknown.
ALTER TABLE embedding_knoten ADD COLUMN IF NOT EXISTS contract_version INTEGER;
ALTER TABLE embedding_knoten ADD COLUMN IF NOT EXISTS features TEXT[];
ALTER TABLE embedding_knoten ADD COLUMN IF NOT EXISTS capability_revision BIGINT;
ALTER TABLE embedding_knoten ADD COLUMN IF NOT EXISTS policy_revision BIGINT;
ALTER TABLE embedding_knoten ADD COLUMN IF NOT EXISTS location TEXT;
ALTER TABLE embedding_knoten ADD COLUMN IF NOT EXISTS host_resource_domain TEXT;
ALTER TABLE embedding_knoten ADD COLUMN IF NOT EXISTS ressourcen JSONB;
ALTER TABLE embedding_knoten ADD COLUMN IF NOT EXISTS capabilities JSONB;
CREATE INDEX IF NOT EXISTS idx_embedding_knoten_resource_domain ON embedding_knoten(host_resource_domain);

-- P20-T13: CPUonly nach vorhandener Registry/R1.1; Activation compute_cpu_only bleibt default AUS.
${CPU_NODES_SCHEMA_SQL}

-- P20-T18/R4.3: eigene additive Executor-Spalte, keine fremden DDL-Blöcke verändern.
${SERVER_EXECUTOR_SCHEMA_SQL}

${COMPUTE_POLICY_SCHEMA_SQL}

-- EMBEDDING-KENNUNG JE QDRANT-COLLECTION (P12-T6, 11.10.2026).
-- Welches Modell (Kennung aus core/embeddings/modell-profil.ts: Provider, Modell, Digest,
-- Zieldimension, Dokument-Praefix) eine Collection fuellt. Bisher verglich Synapse nur die
-- Dimension - der Wechsel Google -> qwen3 (beide 3072d) blieb unbemerkt (P5-T9).
-- quelle: 'angelegt' = beim Anlegen registriert; 'bestand-ungeprueft' = beim ersten Blick
-- uebernommen, Inhalt kann noch aus einem frueheren Modell stammen.
-- Das Register MELDET Abweichungen nur (qdrant/kennung-register.ts), es loescht nichts.
CREATE TABLE IF NOT EXISTS embedding_collections (
  collection TEXT PRIMARY KEY,
  modell_kennung TEXT NOT NULL,
  dimension INTEGER,
  quelle TEXT NOT NULL DEFAULT 'angelegt',
  angelegt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  aktualisiert_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- EMBEDDING-MODELLPROFILE (P15-T8, 11.10.2026, User-Vorgabe): Kalibrierung JE MODELL zentral in PG
-- statt als Zahl/Name im Code. Ist Modell X aktiv, gelten die Werte von X (core/embeddings/
-- modell-profil.ts, aktivesModellprofil). digest '' = gilt fuer jeden Digest des Modells, sonst
-- Anfang des sha256 (mind. 12 Zeichen) - der laengste passende gewinnt.
-- NULL in einem Feld = NICHT kalibriert: der Code meldet modell_nicht_kalibriert statt einen
-- Ersatzwert zu nehmen. '' bei einem Praefix = bewusst ohne Praefix.
-- score_schwellen: {"<zweck>": <zahl>}, Zwecke siehe SCORE_ZWECKE in modell-profil.ts.
-- ziel_dimension ist nur ein Kontrollwert (wirksam bleibt EMBEDDING_TARGET_DIM).
-- Gepflegt ueber intern(modellprofil_setzen / modellprofil_kalibrieren).
CREATE TABLE IF NOT EXISTS embedding_modell_profile (
  modell TEXT NOT NULL,
  digest TEXT NOT NULL DEFAULT '',
  query_praefix TEXT,
  dok_praefix TEXT,
  ziel_dimension INTEGER,
  num_ctx INTEGER,
  num_batch INTEGER,
  max_stueck_zeichen INTEGER,
  score_schwellen JSONB NOT NULL DEFAULT '{}'::jsonb,
  kalibriert_am TIMESTAMPTZ,
  kalibriert_von TEXT,
  notiz TEXT,
  messwerte JSONB,
  angelegt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  aktualisiert_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (modell, digest),
  CONSTRAINT embedding_modell_profile_digest_form CHECK (digest = '' OR digest ~ '^[a-f0-9]{12,64}$')
);

-- INTERN-SCHALTER (P14-T1, 11.10.2026): Anhalte-Schalter fuer interne Ablaeufe (embedding, parser,
-- context7), gesetzt ueber das Tool 'intern' (nur bei SYNAPSE_INTERN_TOOL=1), gelesen von den Workern
-- je Tick (services/intern-schalter.ts). aktiv = Eingriff wirkt; bis = Ablauf (NULL nur bei
-- ausdruecklich dauerhaft). Abgelaufene Zeilen gelten als aus und bleiben zur Einsicht stehen.
CREATE TABLE IF NOT EXISTS intern_schalter (
  name TEXT PRIMARY KEY,
  aktiv BOOLEAN NOT NULL DEFAULT false,
  modus TEXT,
  bis TIMESTAMPTZ,
  grund TEXT,
  gesetzt_von TEXT,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- API-Bruecke Schritt 4: das Wissen eines Spezialisten in der Datenbank statt als
-- Datei unter .synapse/agents/<name>/. Bildet packages/agents/src/skills.ts ab:
--   meta.yaml -> art='meta' (Inhalt JSON), rules/errors/patterns/context.md ->
--   art='regeln'/'fehler'/'muster'/'kontext', system-prompt.txt -> art='system_prompt'.
-- ZWEI FORMEN, weil der Dateiweg zwei Zugriffsarten kennt und sonst eine davon
-- gefaelscht werden muesste:
--   form='block'   = Ergebnis von writeSkillFile (ein ganzer Text)
--   form='eintrag' = Ergebnis von appendToSkillFile (ein Bullet mit Datum)
-- Die Spalte tag ersetzt die Datums-Kopfzeile "## JJJJ-MM-TT", die im Dateiweg
-- Fliesstext ist und per includes() gesucht wird; als Spalte kann sie nicht mehr
-- versehentlich im Fliesstext getroffen werden.
-- ⚠️ KEIN FREMDSCHLUESSEL, und das ist Absicht: das Wissen eines Agenten muss auch
-- dann existieren koennen, wenn gerade kein Wrapper laeuft. Ein FK auf
-- wrapper_status wuerde das Wissen an die Laufzeit koppeln. Nicht "vergessen".
CREATE TABLE IF NOT EXISTS agent_wissen (
  id              BIGSERIAL PRIMARY KEY,
  project         TEXT NOT NULL,
  agent_name      TEXT NOT NULL,
  art             TEXT NOT NULL CHECK (art IN ('regeln','fehler','muster','kontext','meta','system_prompt')),
  form            TEXT NOT NULL DEFAULT 'eintrag' CHECK (form IN ('block','eintrag')),
  inhalt          TEXT NOT NULL,
  tag             DATE NOT NULL DEFAULT CURRENT_DATE,
  quelle          TEXT,
  erstellt_am     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  aktualisiert_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_agent_wissen_agent
  ON agent_wissen(project, agent_name, art, tag, id);
-- Einmaligkeit gilt NUR fuer den Block, nicht fuer die Eintraege. Dieser Teilindex
-- ist zugleich die Bedingung, die legeAgentWissenAn race-sicher macht
-- (INSERT ... ON CONFLICT (project, agent_name, art) WHERE form='block' DO NOTHING):
-- zwei gleichzeitige Spawns desselben Namens koennen einander das gelernte Wissen
-- damit nicht mehr wegraeumen.
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_wissen_block
  ON agent_wissen(project, agent_name, art) WHERE form = 'block';

-- AR-1: Generische produktive Agent-Runtimes. Rolle und Runtime sind getrennt:
-- role='main' ist der erste produktive Agent; driver='codex' ist austauschbar.
-- Root/Image/Assignment leben in PG als Source of Truth. Container-IDs und
-- beobachtete Login-/Installationswerte sind nur Runtime-Zustand.
CREATE TABLE IF NOT EXISTS agent_runtime_instances (
  runtime             TEXT PRIMARY KEY,
  driver              TEXT NOT NULL,
  role                TEXT NOT NULL CHECK (role IN ('main','specialist')),
  root_path           TEXT NOT NULL,
  image               TEXT NOT NULL,
  model               TEXT,
  container_name      TEXT NOT NULL UNIQUE,
  container_id        TEXT,
  status              TEXT NOT NULL DEFAULT 'not_created'
                      CHECK (status IN ('not_created','created','running','stopped','error')),
  installed           BOOLEAN NOT NULL DEFAULT FALSE,
  auth_status         TEXT NOT NULL DEFAULT 'unknown'
                      CHECK (auth_status IN ('authenticated','not_authenticated','unknown')),
  auth_method         TEXT,
  version             TEXT,
  last_error          TEXT,
  assigned_to_main    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE agent_runtime_instances ADD COLUMN IF NOT EXISTS model TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_runtime_main_assignment
  ON agent_runtime_instances (assigned_to_main) WHERE assigned_to_main = TRUE;

-- Chat-Sessions speichern nur die CLI-Thread-ID und Context-Metadaten.
-- Nachrichteninhalte/Files/Memories/Tools sind in AR-1 ausdruecklich nicht Teil
-- dieser Tabelle und werden nicht an andere Synapse-Dienste gekoppelt.
CREATE TABLE IF NOT EXISTS agent_runtime_sessions (
  id                  UUID PRIMARY KEY,
  agent_role          TEXT NOT NULL CHECK (agent_role = 'main'),
  runtime             TEXT NOT NULL REFERENCES agent_runtime_instances(runtime),
  runtime_session_id  TEXT,
  status              TEXT NOT NULL DEFAULT 'ready'
                      CHECK (status IN ('ready','running','completed','error')),
  context             JSONB,
  last_error          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_agent_runtime_sessions_runtime
  ON agent_runtime_sessions(runtime, updated_at DESC);

-- ART-1: Artefakte des Hauptagenten (Tool "artefakt"). DIE PG-ZEILE IST DIE
-- WAHRHEIT; HTML-/PNG-Datei im Runtime-Container sind nur das Abbild fuers
-- Rendern. Laufen Zeile und Datei auseinander, gewinnt PG (Auflage 26.08.2026).
CREATE TABLE IF NOT EXISTS agent_artifacts (
  id            UUID PRIMARY KEY,
  session_id    UUID NOT NULL REFERENCES agent_runtime_sessions(id),
  title         TEXT,
  html          TEXT NOT NULL,
  column_pos    INTEGER,
  column_span   INTEGER,
  row_pos       INTEGER,
  row_span      INTEGER,
  min_height    INTEGER,
  revision      INTEGER NOT NULL DEFAULT 1,
  html_path     TEXT,
  image_path    TEXT,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_agent_artifacts_session
  ON agent_artifacts(session_id, created_at DESC);

-- FP-1: Modell-Pool. Synapse pflegt hier KEINE Modelllisten — die kommen live
-- aus den Katalogen der Anbieter. Gespeichert wird nur, was Synapse selbst
-- entscheidet oder beobachtet: Freigaben, Zugangsdaten, Sperren, Verlauf.

-- Beobachteter Zustand je Anbieter. Ohne diese Tabelle beginnt jeder Neustart
-- bei null und ein nachweislich gesperrter Anbieter wird erneut angeboten.
CREATE TABLE IF NOT EXISTS free_pool_providers (
  id                  TEXT PRIMARY KEY,
  enabled             BOOLEAN NOT NULL DEFAULT TRUE,
  reachability        TEXT NOT NULL DEFAULT 'unverified'
                      CHECK (reachability IN ('ready','unverified','blocked','no_credential')),
  reachability_note   TEXT,
  probed_at           TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Mehrere Zugaenge je Anbieter: drei Konten verdreifachen das kostenlose
-- Kontingent. provider_credentials taugt dafuer nicht, dort ist provider der
-- Primaerschluessel.
-- secret_ref speichert, WOHER der Schluessel kommt (Name einer Umgebungsvariablen).
-- api_key haelt ihn im Klartext und ist nur fuer den Fall gedacht, dass es keine
-- andere Quelle gibt — Datenbank-Sicherungen enthalten ihn dann.
CREATE TABLE IF NOT EXISTS free_pool_credentials (
  id                  UUID PRIMARY KEY,
  provider            TEXT NOT NULL,
  label               TEXT NOT NULL,
  source              TEXT NOT NULL DEFAULT 'env'
                      CHECK (source IN ('env','database','manual')),
  secret_ref          TEXT,
  api_key             TEXT,
  -- Sicherer Standard: solange niemand ausdruecklich das Gegenteil sagt, gilt
  -- ein Zugang als abrechenbar. Ein zu vorsichtiges Ja kostet nichts, ein zu
  -- optimistisches Nein kostet Geld.
  has_payment_method  BOOLEAN NOT NULL DEFAULT TRUE,
  priority            INT NOT NULL DEFAULT 0,
  enabled             BOOLEAN NOT NULL DEFAULT TRUE,
  request_count       BIGINT NOT NULL DEFAULT 0,
  monthly_budget_usd  NUMERIC(10,2),
  spent_usd           NUMERIC(12,6) NOT NULL DEFAULT 0,
  last_status         TEXT,
  last_error_code     INT,
  last_error_reason   TEXT,
  last_error_message  TEXT,
  -- Zeitpunkt, zu dem der Anbieter SELBST wieder Kapazitaet zugesagt hat.
  last_error_reset_at TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_free_pool_credentials_label UNIQUE (provider, label)
);
CREATE INDEX IF NOT EXISTS idx_free_pool_credentials_provider
  ON free_pool_credentials(provider, priority, id);

-- Erkannte Modelle: ein Spiegel des Anbieterkatalogs plus unsere Entscheidungen.
-- Der Spiegel ist jederzeit neu befuellbar; verloren gehen darf nur, was Synapse
-- selbst gesetzt hat (allowed, data_use).
CREATE TABLE IF NOT EXISTS free_pool_models (
  ref                 TEXT PRIMARY KEY,
  provider            TEXT NOT NULL,
  model_id            TEXT NOT NULL,
  display_name        TEXT,
  family              TEXT,
  cost_class          TEXT NOT NULL DEFAULT 'unknown'
                      CHECK (cost_class IN ('free','paid','unknown')),
  price_in_per_mtok   NUMERIC(16,6),
  price_out_per_mtok  NUMERIC(16,6),
  context_length      INT,
  max_output_tokens   INT,
  capabilities        TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  -- Was der Anbieter mit den Daten macht. 'unknown' wird wie 'retained'
  -- behandelt: keine Angabe ist keine Zusage.
  data_use            TEXT NOT NULL DEFAULT 'unknown'
                      CHECK (data_use IN ('private','retained','training','unknown')),
  -- Dreiwertig mit Absicht: NULL heisst "nicht entschieden", dann gilt die
  -- Standardregel (kostenlos ja, alles andere nein). TRUE/FALSE ist eine
  -- ausdrueckliche Entscheidung und ueberstimmt sie — so laesst sich auch ein
  -- kostenloses Modell gezielt sperren.
  allowed             BOOLEAN,
  deprecated          BOOLEAN NOT NULL DEFAULT FALSE,
  metadata_source     TEXT,
  -- Aus dem Katalog verschwunden. Nicht loeschen: sonst geht die Freigabe
  -- verloren, wenn das Modell zurueckkommt.
  stale               BOOLEAN NOT NULL DEFAULT FALSE,
  cooldown_until      TIMESTAMPTZ,
  cooldown_reason     TEXT,
  failure_count       INT NOT NULL DEFAULT 0,
  first_seen_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_ok_at          TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Bestandsspalten nachziehen: NUMERIC(12,6) lief bei einem Katalog ueber, der
-- Preise in einer anderen Einheit liefert als angenommen.
ALTER TABLE free_pool_models ALTER COLUMN price_in_per_mtok TYPE NUMERIC(16,6);
ALTER TABLE free_pool_models ALTER COLUMN price_out_per_mtok TYPE NUMERIC(16,6);
CREATE INDEX IF NOT EXISTS idx_free_pool_models_auswahl
  ON free_pool_models(cost_class, provider, stale, deprecated);
CREATE INDEX IF NOT EXISTS idx_free_pool_models_freigabe
  ON free_pool_models(allowed) WHERE allowed IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_free_pool_models_sperre
  ON free_pool_models(cooldown_until) WHERE cooldown_until IS NOT NULL;

-- Aenderungsprotokoll: was kam dazu, was verschwand, was wurde teurer, wer hat
-- was freigegeben. Ohne das ist eine Katalogaenderung im Nachhinein nicht
-- nachvollziehbar.
CREATE TABLE IF NOT EXISTS free_pool_events (
  id                  BIGSERIAL PRIMARY KEY,
  at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  kind                TEXT NOT NULL
                      CHECK (kind IN ('model_added','model_gone','model_back','price_changed',
                                      'cost_class_changed','allowed_changed','cooldown','probe',
                                      'credential_changed')),
  provider            TEXT,
  ref                 TEXT,
  detail              JSONB
);
CREATE INDEX IF NOT EXISTS idx_free_pool_events_zeit
  ON free_pool_events(at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_free_pool_events_ref
  ON free_pool_events(ref, at DESC) WHERE ref IS NOT NULL;
${PROJECT_RESTORE_SCHEMA_SQL}
${PLAN_TASK_SCHEMA_SQL}
${AGENT_IDENTITAET_SCHEMA_SQL}
-- P31-Kontozuordnung und Teilprojekt-Freigaben brauchen beide Identitätstabellen.
${AUTH_ACCOUNT_SCHEMA_SQL}
${AUTH_ACCOUNT_TOTP_SCHEMA_SQL}
-- P33: Spiegel schema-sql/202_modell_endpunkt_freigaben.sql (braucht auth_accounts und modell_endpunkte).
${MODELL_ENDPUNKT_FREIGABEN_SCHEMA_SQL}
-- P33-T6: Spiegel schema-sql/204 (nach 202). P33-T8: Spiegel 206. P34-T2: Spiegel 203 (nach auth_accounts).
${MODELL_ENDPUNKT_FREIGABEKETTE_SCHEMA_SQL}
${MODELL_ENDPUNKT_TRAY_SCHEMA_SQL}
-- P30-T13: Vom kontogebundenen Host-Daemon bezeugte interaktive CLI-Sitzungen.
CREATE TABLE IF NOT EXISTS cli_sitzungen (
  sitzungs_id TEXT PRIMARY KEY CHECK (sitzungs_id ~ '^[0-9a-f]{64}$'),
  account_id UUID NOT NULL,
  host TEXT NOT NULL,
  pid INTEGER NOT NULL CHECK (pid > 1),
  boot UUID NOT NULL,
  prozess_start TEXT NOT NULL,
  bind_hash TEXT NOT NULL CHECK (bind_hash ~ '^[0-9a-f]{64}$'),
  gueltig_bis TIMESTAMPTZ NOT NULL,
  lauf_id TEXT UNIQUE REFERENCES agent_identitaet_laeufe(id) ON DELETE CASCADE
);
ALTER TABLE cli_sitzungen ADD COLUMN IF NOT EXISTS antwort_hinweis_am TIMESTAMPTZ;
-- P30-T25: einmalig bestätigter Agentenstart mit Audit ohne Startprompt.
CREATE TABLE IF NOT EXISTS agenten_start_bestaetigungen (
  id UUID PRIMARY KEY,
  projekt TEXT NOT NULL,
  aufrufer TEXT NOT NULL,
  agents JSONB,
  gueltig_bis TIMESTAMPTZ NOT NULL,
  bestaetigt_am TIMESTAMPTZ,
  grund TEXT,
  CHECK ((bestaetigt_am IS NULL) = (grund IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_agenten_start_offen ON agenten_start_bestaetigungen(gueltig_bis) WHERE agents IS NOT NULL;
ALTER TABLE agent_identitaeten ADD COLUMN IF NOT EXISTS agent_startart TEXT
  CHECK (agent_startart IN ('desktop_cli','container_cli','api_agent'));
-- P30-T26: Windows-PC-Auftragsabruf ohne lokal registriertes Projekt.
CREATE TABLE IF NOT EXISTS desktop_konto_abrufe (
  account_id UUID NOT NULL,
  hostname TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  zuletzt TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, hostname, token_hash)
);
ALTER TABLE specialist_jobs ADD COLUMN IF NOT EXISTS desktop_konto_id UUID;
ALTER TABLE specialist_jobs ADD COLUMN IF NOT EXISTS desktop_claim_token TEXT;
CREATE INDEX IF NOT EXISTS idx_specialist_desktop_konto_pending
  ON specialist_jobs(desktop_konto_id, (args->>'target_hostname'), created_at)
  WHERE desktop_konto_id IS NOT NULL AND status='pending';

-- P30-T26: Desktop-Entscheidung je Konto, Projekt und Rechner.
CREATE TABLE IF NOT EXISTS desktop_cli_praeferenzen (
  konto TEXT NOT NULL, projekt TEXT NOT NULL, hostname TEXT NOT NULL,
  entscheidung TEXT NOT NULL CHECK (entscheidung IN ('lokal','plattform','spaeter')),
  geaendert_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (konto,projekt,hostname)
);

CREATE TABLE IF NOT EXISTS desktop_cli_angebote (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  konto TEXT NOT NULL, projekt TEXT NOT NULL, hostname TEXT NOT NULL,
  cli TEXT NOT NULL CHECK (cli IN ('claude','codex','agy','gemini')),
  name TEXT NOT NULL, pruefung JSONB NOT NULL, erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verbraucht_am TIMESTAMPTZ, entscheidung TEXT, grund TEXT, kontext_aktiv BOOLEAN NOT NULL DEFAULT FALSE
);
ALTER TABLE desktop_cli_angebote ADD COLUMN IF NOT EXISTS kontext_aktiv BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_desktop_cli_angebote_offen
  ON desktop_cli_angebote(konto,projekt,hostname,cli) WHERE verbraucht_am IS NULL;

CREATE TABLE IF NOT EXISTS desktop_cli_kontext (
  identity_id TEXT PRIMARY KEY REFERENCES agent_identitaeten(id) ON DELETE CASCADE,
  aktiv BOOLEAN NOT NULL, seit TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
${ENV_GEHEIMNISSE_SCHEMA_SQL}
-- t375: Spiegel schema-sql/207 (P30-T13), 208 (P30-T25), 209 (P30-T26).
${CLI_SITZUNGEN_SCHEMA_SQL}
${AGENTEN_START_SCHEMA_SQL}
${DESKTOP_CLI_START_SCHEMA_SQL}
${TEILPROJEKT_FREIGABE_SCHEMA_SQL}
${AGENT_BEZUG_SCHEMA_SQL}
-- P35-T31: Einmalige Inbox-Aufbereitung je logischem Lauf, Alttexte bleiben lesbar.
ALTER TABLE agent_identitaet_laeufe ADD COLUMN IF NOT EXISTS inbox_neustart_geprueft_am TIMESTAMPTZ;
ALTER TABLE specialist_inbox ADD COLUMN IF NOT EXISTS neustart_veraltet_lauf_id TEXT;
ALTER TABLE specialist_inbox ADD COLUMN IF NOT EXISTS neustart_hinweis_lauf_id TEXT;
CREATE INDEX IF NOT EXISTS idx_specialist_inbox_neustart_veraltet
  ON specialist_inbox(to_identity_id,id DESC) WHERE neustart_veraltet_lauf_id IS NOT NULL AND neustart_hinweis_lauf_id IS NULL;
${AGENT_PROFIL_SCHEMA_SQL}
${AGENT_AUSWEIS_SCHEMA_SQL}
${AGENT_AUSWEIS_NR_SCHEMA_SQL}
${AGENT_RUNTIME_AUFTRAEGE_SCHEMA_SQL}
${AGENT_AUSWEIS_FRISTEN_SCHEMA_SQL}
${AGENT_AUSWEIS_PROJEKTE_SCHEMA_SQL}
${AGENT_VERBRAUCH_SCHEMA_SQL}
${AGENT_API_BUDGET_SCHEMA_SQL}
${AGENT_ZUSTELLUNGEN_SCHEMA_SQL}
${RUNTIME_UEBERWACHUNG_SCHEMA_SQL}
${HAUPTAGENT_VERLAUF_SCHEMA_SQL}
${MAIN_WARTESCHLANGE_SCHEMA_SQL}
${AGENT_ENTFERNUNG_SCHEMA_SQL}
${AGENT_UMBENENNUNG_SCHEMA_SQL}
${AGENT_STARTKONTEXT_SCHEMA_SQL}
${AGENT_CONTAINER_SCHEMA_SQL}
${AGENT_START_ORT_SCHEMA_SQL}
${WRAPPER_ENDE_SCHEMA_SQL}${ARTEFAKT_BEWERTUNG_SCHEMA_SQL}
${ARTEFAKT_BEWERTUNG_NOTIFY_SCHEMA_SQL}
${ARTEFAKT_VORLAGEN_SCHEMA_SQL}
-- P22-T256: nur Metadaten, keine Dateiinhalte in NOTIFY.
CREATE OR REPLACE FUNCTION editor_plan_benachrichtigen() RETURNS trigger AS $fn$
BEGIN
 IF TG_OP = 'DELETE' THEN
  PERFORM pg_notify('synapse_editor_plan',json_build_object('project',OLD.project,'plan_id',OLD.id::text,'op',TG_OP)::text);
 ELSE
  PERFORM pg_notify('synapse_editor_plan',json_build_object('project',NEW.project,'plan_id',NEW.id::text,'op',TG_OP)::text);
 END IF;
 RETURN NULL;
END;
$fn$ LANGUAGE plpgsql;
DO $block$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_editor_plan_benachrichtigen' AND tgrelid='file_batch_plans'::regclass) THEN
  CREATE TRIGGER trg_editor_plan_benachrichtigen AFTER INSERT OR UPDATE OR DELETE ON file_batch_plans FOR EACH ROW EXECUTE FUNCTION editor_plan_benachrichtigen();
 END IF;
END;
$block$;

-- P22-T256: unveränderliches PG-Abbild für einen User-Editor, ohne Datei-/Agentenreservierung.
CREATE TABLE IF NOT EXISTS editor_abbilder (
  id UUID PRIMARY KEY,
  project TEXT NOT NULL,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_editor_abbilder_project ON editor_abbilder(project, erstellt_am DESC);
CREATE TABLE IF NOT EXISTS editor_abbild_dateien (
  abbild_id UUID NOT NULL REFERENCES editor_abbilder(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  inhalt TEXT NOT NULL,
  basis_hash TEXT NOT NULL,
  maskiert BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (abbild_id, file_path)
);
-- P22-T272 (User 01.11.2026 ~13:40 MEZ "Ja, natuerlich wird es geloescht"): editor_pruefplaene (P22-T256, Rest des nie bestellten
-- Tools editor_pruefplan) ist entfernt; seit P22-T264 liest/schreibt sie niemand. Indizes gehen mit der Tabelle, Trigger/Funktion
-- gab es nicht mehr, keine eingehenden Fremdschluessel. Idempotent.
DROP TABLE IF EXISTS editor_pruefplaene;
-- P22-T264: Der Web-Editor speichert in EINEN normalen
-- offenen files-Plan des Users; editor_userplan setzt nur file-batch.ts schreibeEditorUserPlan (belegte Web-Editor-Herkunft).
ALTER TABLE file_batch_plans ADD COLUMN IF NOT EXISTS editor_userplan BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_editor_userplan_offen ON file_batch_plans(project) WHERE editor_userplan AND status = 'open';



-- P22-T164: Layout des authentifizierten Synapse-Users, pro Artefakt und Renderprojekt.
CREATE TABLE IF NOT EXISTS user_live_artefakt_layout (
  user_key TEXT NOT NULL,
  artefakt_id UUID NOT NULL REFERENCES agent_artifacts(id) ON DELETE CASCADE,
  project TEXT NOT NULL,
  x DOUBLE PRECISION NOT NULL,
  y DOUBLE PRECISION NOT NULL,
  breite DOUBLE PRECISION NOT NULL,
  hoehe DOUBLE PRECISION NOT NULL,
  revision BIGINT NOT NULL DEFAULT 1,
  aktualisiert TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_key, artefakt_id, project)
);
-- P22-T259 L3/L4 (User 01.11.2026, thought c737a806): Was auf der Leinwand liegt, haelt dieselbe Zeile (auf_leinwand). Neue
-- Live-Artefakte erscheinen nicht mehr automatisch, der User legt sie mit "+" darauf und nimmt sie wieder herunter (Zeile bleibt mit
-- Lage und Groesse). Einmal-Umstieg NUR beim Anlegen der Spalte: jedes heutige Katalogpaar ohne Zeile bekommt seine bisherige
-- Standardlage (Reihenfolge und Formel wie LiveArtefakte.tsx), damit nach dem Deploy alle heutigen Kacheln an ihrem Platz bleiben.
DO $block$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='user_live_artefakt_layout' AND column_name='auf_leinwand') THEN
  ALTER TABLE user_live_artefakt_layout ADD COLUMN auf_leinwand BOOLEAN NOT NULL DEFAULT TRUE;
  IF to_regclass('artefakt_renderungen') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='agent_artifacts' AND column_name='vorlage') THEN
   INSERT INTO user_live_artefakt_layout(user_key,artefakt_id,project,x,y,breite,hoehe)
   SELECT 'user', k.artefakt_id, k.project, ((k.nr-1)%2)*50, ((k.nr-1)/2)*340, 48, 320
   FROM (SELECT p.artefakt_id, p.project, row_number() OVER (ORDER BY p.artefakt_id::text, p.project) AS nr FROM (
     SELECT id AS artefakt_id, standard_project AS project FROM agent_artifacts
     WHERE modus='live' AND vorlage IS NOT NULL AND standard_project IS NOT NULL AND standard_project <> ''
     UNION
     SELECT a.id, r.project FROM agent_artifacts a JOIN artefakt_renderungen r ON r.artefakt_id=a.id
     WHERE a.modus='live' AND a.vorlage IS NOT NULL AND r.project <> '') p) k
   ON CONFLICT (user_key,artefakt_id,project) DO NOTHING;
  END IF;
 END IF;
END;
$block$;

${ARTEFAKT_DATEIEN_SCHEMA_SQL}
${CACHE_WAECHTER_SCHEMA_SQL}
${QUELLENANMERKUNGEN_SCHEMA_SQL}
${VERLAUF_STUECKE_SCHEMA_SQL}
${CHAT_ZITATE_SCHEMA_SQL}
${AGENT_AKTUELLE_TASK_SCHEMA_SQL}
${AGENT_NAMENS_ALIAS_SCHEMA_SQL}
${WARTESCHLANGEN_ALTBESTAND_SCHEMA_SQL}
${WARTESCHLANGEN_ALTBESTAND_COEDIT_SCHEMA_SQL}
${API_AGENT_SCHLUESSEL_SCHEMA_SQL}
${API_AGENT_FREIGABEN_SCHEMA_SQL}
${ANBINDUNG_FREIGABEN_SCHEMA_SQL}
${ANBINDUNG_ABGLEICH_SCHEMA_SQL}
${ANBINDUNG_BUDGET_SCHEMA_SQL}
${ANBINDUNG_ROUTER_SCHEMA_SQL}
${AGENT_MELDUNGEN_SCHEMA_SQL}
${SPEICHER_AEHNLICHKEIT_SCHEMA_SQL}
${PLAN_WIEDERKEHR_SCHEMA_SQL}
${COEDIT_OHNE_GATE_SCHEMA_SQL}
${API_AGENT_LAUF_SCHEMA_SQL}
${VENICE_SCHEMA_SQL}
${HEX_SCHEMA_SQL}
${HEX_ANALYSEN_SCHEMA_SQL}
${HEX_FORMATE_SCHEMA_SQL}
${HEX_EXE_FORMATE_SCHEMA_SQL}
${AGENTENNETZWERK_SCHEMA_SQL}
${REVERSE_VERKNUEPFUNGEN_SCHEMA_SQL}
${REVERSE_CODE_STUECKE_SCHEMA_SQL}
${REVERSE_ERKENNTNISSE_SCHEMA_SQL}
${REVERSE_EINSTELLWERTE_SCHEMA_SQL}
${REVERSE_PARSER_SCHEMA_SQL}
${REVERSE_LESER_SCHEMA_SQL}
${REVERSE_LESER_NACHZUG_SCHEMA_SQL}
${REVERSE_LESER_RUNTIME_SCHEMA_SQL}
${REVERSE_ANALYSE_POLICY_SCHEMA_SQL}
${REVERSE_FEHLERLOG_SCHEMA_SQL}
${REVERSE_BELEGUNG_SCHEMA_SQL}
${REVERSE_AUFTRAEGE_VORGABEN_SCHEMA_SQL}
${ZWANGS_PIN_SCHEMA_SQL}
${AGENT_PROFIL_SCHALTER_ZIEL_SCHEMA_SQL}
${EMBEDDING_AUFTRAG_EINSTELLUNGEN_SCHEMA_SQL}
${RUNTIME_KNOTEN_SCHEMA_SQL}
${CLI_KATALOG_SCHEMA_SQL}
${RUNTIME_INSTANZ_SCHEMA_SQL}
${RUNTIME_INSTANZ_CLAIM_SCHEMA_SQL}
${RUNTIME_INSTANZ_DAEMON_SCHEMA_SQL}
${RUNTIME_INSTANZ_SHARE_SCHEMA_SQL}
${RUNTIME_INSTANZ_PROVISION_SCHEMA_SQL}
${RUNTIME_INSTANZ_DAEMON_HEARTBEAT_SCHEMA_SQL}
${GOOGLE_OLLAMA_API_SCHEMA_SQL}
`;

/** Fehlercodes, bei denen ein neuer Versuch sinnvoll ist: Deadlock, Sperre nicht zu bekommen, Serialisierung. */
const SCHEMA_WIEDERHOLBAR = new Set(['40P01', '55P03', '40001']);
/** Marker im Fehlertext: eine Tabelle war beim Einsammeln belegt (kein Fehler, neue Sperr-Runde). */
const SPERRE_BELEGT = 'SYNAPSE_SCHEMA_SPERRE_BELEGT';
/** Marker im Fehlertext: Probelauf fertig — der Abbruch rollt die implizite Transaktion zurueck. */
const PROBE_ENDE = 'SYNAPSE_SCHEMA_PROBE_ENDE';

/**
 * Kennung dieses Builds: sha256 ueber SCHEMA_SQL + AUTH_SCHEMA_SQL. ensureSchema schreibt sie nach Erfolg in
 * schema_stand; pruefeSchema vergleicht sie LESEND. Aendert sich das Schema, aendert sich die Kennung.
 */
export const SCHEMA_KENNUNG = createHash('sha256').update(SCHEMA_SQL).update('\n;\n').update(AUTH_SCHEMA_SQL).digest('hex');

export type SchemaStandArt = 'aktuell' | 'veraltet' | 'unbekannt' | 'leer';

export interface SchemaPruefung {
  /** aktuell = Kennung gleich; veraltet = andere Kennung; unbekannt = keine Kennung/Timeout/Fehler; leer = DB ohne Daten-Tabellen */
  stand: SchemaStandArt;
  erwartet: string;
  vorhanden: string | null;
  grund?: string;
}

/** Kurzer statement_timeout fuer die Pruefung: ein haengendes SELECT darf keinen Start blockieren */
const PRUEF_TIMEOUT_MS = 3000;

/**
 * Schema PRUEFEN, nicht aendern (P7-T14): reines Lesen (ACCESS SHARE), kein DDL, kein LOCK, kein INSERT.
 * Wirft nie. Fehler/Timeout -> 'unbekannt'. Jede Nachricht ist ein Server-Aufruf mit LOCAL-Timeout
 * (implizite Transaktion, keine Rundreise mit gehaltener Sperre).
 */
export async function pruefeSchema(): Promise<SchemaPruefung> {
  const basis = { erwartet: SCHEMA_KENNUNG };
  const mitTimeout = (sql: string) => `SELECT set_config('statement_timeout', '${PRUEF_TIMEOUT_MS}', true); ${sql}`;
  const letzteZeilen = (antwort: unknown): Array<Record<string, unknown>> => {
    const letzte = (Array.isArray(antwort) ? antwort[antwort.length - 1] : antwort) as { rows?: Array<Record<string, unknown>> } | undefined;
    return letzte?.rows ?? [];
  };
  try {
    const pool = getPool();
    const sentinel = letzteZeilen(await pool.query(
      mitTimeout(`SELECT to_regclass('public.memories') IS NOT NULL AS hat_daten, to_regclass('public.schema_stand') IS NOT NULL AS hat_stand`),
    ))[0] ?? {};
    if (sentinel.hat_daten !== true) return { ...basis, stand: 'leer', vorhanden: null };
    if (sentinel.hat_stand !== true) return { ...basis, stand: 'unbekannt', vorhanden: null, grund: 'schema_stand fehlt (API mit diesem Build noch nicht gestartet)' };
    const zeile = letzteZeilen(await pool.query(mitTimeout(`SELECT hash FROM schema_stand WHERE id = 1`)))[0];
    if (!zeile || typeof zeile.hash !== 'string') {
      return { ...basis, stand: 'unbekannt', vorhanden: null, grund: 'schema_stand leer (API mit diesem Build noch nicht gestartet)' };
    }
    return { ...basis, stand: zeile.hash === SCHEMA_KENNUNG ? 'aktuell' : 'veraltet', vorhanden: zeile.hash };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      ...basis,
      stand: 'unbekannt',
      vorhanden: null,
      grund: code === '57014' ? 'timeout' : (error instanceof Error ? error.message : String(error)),
    };
  }
}

export type SchemaModus = 'ausfuehren' | 'pruefen' | 'aus';

/**
 * Modus aus der Umgebung (SYNAPSE_SCHEMA=ausfuehren|pruefen|aus); ungueltige/fehlende Werte -> Standard des
 * Aufrufers. Die Umgebung gewinnt: wer ohne API arbeitet, setzt SYNAPSE_SCHEMA=ausfuehren.
 */
export function schemaModus(standard: SchemaModus): SchemaModus {
  const roh = process.env.SYNAPSE_SCHEMA?.trim().toLowerCase();
  return roh === 'ausfuehren' || roh === 'pruefen' || roh === 'aus' ? roh : standard;
}

let schemaWarnungGeloggt = false;
/** Nur fuer Tests: die Einmal-je-Prozess-Sperre der Warnung zuruecksetzen */
export function leereSchemaWarnung(): void {
  schemaWarnungGeloggt = false;
}

export interface SchemaSicherErgebnis {
  modus: SchemaModus;
  aktion: 'ausgefuehrt' | 'geprueft' | 'uebersprungen';
  pruefung?: SchemaPruefung;
}

/**
 * Schema fuer diesen Prozess sicherstellen (P7-T14). ensureSchema sperrt ALLE Produktions-Tabellen ~2,3 s;
 * das darf nur der API-Start ('ausfuehren'). Alle anderen ('pruefen', Standard) lesen nur:
 *  - aktuell -> nichts; veraltet/unbekannt -> EINE Hinweiszeile je Prozessstart (kein Fehler: vor dem ersten
 *    API-Start mit diesem Build meldet jeder 'unbekannt', das ist erwartet);
 *  - leer (frische DB, nichts zu sperren) -> einmal ausfuehren (Erstinstallation ohne API).
 * 'aus' tut nichts. deps.ausfuehren ersetzt ensureSchema (Tests).
 */
export async function stelleSchemaSicher(
  standard: SchemaModus = 'pruefen',
  deps: { ausfuehren?: () => Promise<unknown> } = {},
): Promise<SchemaSicherErgebnis> {
  const modus = schemaModus(standard);
  const ausfuehren = deps.ausfuehren ?? (() => ensureSchema());
  if (modus === 'aus') return { modus, aktion: 'uebersprungen' };
  if (modus === 'ausfuehren') {
    await ausfuehren();
    return { modus, aktion: 'ausgefuehrt' };
  }
  const pruefung = await pruefeSchema();
  if (pruefung.stand === 'leer') {
    console.error('[Synapse] Schema: Datenbank ist leer — Erstinstallation, Schema wird einmal angelegt');
    await ausfuehren();
    return { modus, aktion: 'ausgefuehrt', pruefung };
  }
  if ((pruefung.stand === 'veraltet' || pruefung.stand === 'unbekannt') && !schemaWarnungGeloggt) {
    schemaWarnungGeloggt = true;
    console.error(
      `[Synapse] Schema-Hinweis: Stand ${pruefung.stand}${pruefung.grund ? ` (${pruefung.grund})` : ''} — ` +
      'dieser Prozess aendert das Schema nicht; die API (Start mit diesem Build) legt es an. Mit SYNAPSE_SCHEMA=ausfuehren erzwingbar.',
    );
  }
  return { modus, aktion: 'geprueft', pruefung };
}

export interface SchemaErgebnis {
  versuche: number;
  /** Wie oft das Einsammeln der Sperren neu begonnen wurde (Tabelle gerade belegt, kein Fehler). */
  sperr_runden: number;
  /** Wie lange alle Tabellen exklusiv gehalten wurden (so lange stehen Schreiber), serverseitig gemessen. */
  sperre_ms: number;
  /** Wie lange das Einsammeln der Sperren in der erfolgreichen Runde dauerte. */
  warte_ms: number;
  gesamt_ms: number;
  probe: boolean;
  /** Die in der Schema-Transaktion wirksamen Timeouts (Beleg). */
  timeouts: { lock_timeout: string; statement_timeout: string; idle_in_transaction_session_timeout: string };
}

/**
 * Die komplette Schema-Transaktion als EINE Nachricht an den Server (Simple Query, mehrere
 * Anweisungen = eine implizite Transaktion): Timeouts setzen, alle Tabellen einzeln sperren,
 * SQL ausfuehren, Messwerte liefern. Zwischen erster Sperre und Transaktionsende gibt es KEINE
 * Rundreise zum Client — niemand kann dazwischen warten. Scheitert eine Anweisung, rollt der Server
 * die ganze Transaktion selbst zurueck (gemessen 29.09.2026: danach ist die Sitzung frei, kein
 * ROLLBACK vom Client noetig). Der Probelauf endet mit einer absichtlichen Ausnahme: gleicher Weg.
 */
function schemaNachricht(o: {
  sperrSchema: string;
  koerper: string;
  nurProbe: boolean;
  lockMs: number;
  statementMs: number;
  idleMs: number;
}): string {
  const ausdruecke = [
    `extract(epoch FROM clock_timestamp() - current_setting('synapse.schema_gesperrt')::timestamptz) * 1000`,
    `extract(epoch FROM current_setting('synapse.schema_gesperrt')::timestamptz - current_setting('synapse.schema_start')::timestamptz) * 1000`,
    `current_setting('lock_timeout')`,
    `current_setting('statement_timeout')`,
    `current_setting('idle_in_transaction_session_timeout')`,
  ];
  const messung = ausdruecke.join(', ');
  return [
    // lock_timeout 200 ms beim Einsammeln: kuerzer als deadlock_timeout (1 s) — wartet eine
    // Live-Transaktion auf eine schon gesperrte Tabelle, bricht UNSER Warten ab, bevor ein Deadlock
    // entsteht. statement_timeout je Anweisung, idle_in_transaction nur als Absicherung.
    `SELECT set_config('statement_timeout', '${o.statementMs}ms', true),
       set_config('idle_in_transaction_session_timeout', '${o.idleMs}ms', true),
       set_config('lock_timeout', '200ms', true),
       set_config('synapse.schema_start', clock_timestamp()::text, true),
       set_config('application_name', 'synapse-ensure-schema', true)`,
    // Reihenfolge: Tabellen, auf die viele verweisen, zuletzt (Live-Transaktionen schreiben erst die
    // Kindtabelle und sperren dann per Fremdschluessel die Eltern). Belegt -> Marker, neue Runde.
    `DO $synapse_sperren$ DECLARE t record; BEGIN
      FOR t IN
        SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
         WHERE schemaname = '${o.sperrSchema}'
         ORDER BY (SELECT COUNT(*) FROM pg_constraint c
                    WHERE c.contype = 'f' AND c.confrelid = format('%I.%I', schemaname, tablename)::regclass
                      AND c.conrelid <> c.confrelid), tablename
      LOOP
        BEGIN
          EXECUTE 'LOCK TABLE ' || t.name || ' IN ACCESS EXCLUSIVE MODE';
        EXCEPTION WHEN lock_not_available THEN
          RAISE EXCEPTION '${SPERRE_BELEGT} %', t.name USING ERRCODE = '55P03';
        END;
      END LOOP;
      PERFORM set_config('synapse.schema_gesperrt', clock_timestamp()::text, true);
    END $synapse_sperren$`,
    `SELECT set_config('lock_timeout', '${o.lockMs}ms', true)`,
    o.koerper,
    o.nurProbe
      ? `DO $synapse_probe$ DECLARE s numeric; w numeric; l text; st text; i text; BEGIN
          SELECT ${messung} INTO s, w, l, st, i;
          RAISE EXCEPTION '${PROBE_ENDE}|%|%|%|%|%', round(s), round(w), l, st, i USING ERRCODE = 'P0001';
        END $synapse_probe$`
      : `SELECT ${ausdruecke.map((ausdruck, index) => `${ausdruck} AS m${index}`).join(', ')}`,
  ].join(';\n');
}

/**
 * Schema sicherstellen (beim Start). Entscheidung 29.09.2026 nach Probelaeufen unter Last und einem
 * Vorfall: das SCHEMA_SQL lief ohne Sperr-Konzept und endete unter Last oft in "deadlock detected";
 * eine erste Loesung hielt Tabellensperren ueber mehrere Client-Rundreisen, und ein Test-Hook wartete
 * dazwischen auf Client-Code — 132 s "idle in transaction", die Produktion stand.
 * Jetzt: jede Runde ist EIN Server-Aufruf (schemaNachricht) — alle Tabellen einzeln sperren (200 ms
 * Wartegrenze), dann SCHEMA_SQL + AUTH_SCHEMA_SQL, alles in einer impliziten Transaktion ohne
 * Rundreise; lock_timeout danach 5 s, statement_timeout 60 s je Anweisung, idle_in_transaction 10 s.
 * Belegte Tabelle -> neue Sperr-Runde (Frist 120 s); 40P01/55P03/40001 -> Neuversuch mit Backoff
 * (Default 5). Endgueltig gescheitert: klare Log-Zeile und Fehler — der Server hat alles
 * zurueckgerollt, es gilt das ALTE Schema vollstaendig, nie ein halbes.
 * nurProbe: alles ausfuehren, am Ende absichtlicher Abbruch = Rollback (Pflicht-Probelauf).
 * Nur fuer Tests: vorAufruf laeuft VOR jedem Server-Aufruf (keine Sperre gehalten); sperrSchema und
 * koerper ersetzen public und SCHEMA_SQL, damit Tests nur eigene Hilfsobjekte sperren.
 */
export async function ensureSchema(optionen: {
  versuche?: number;
  wartezeitMs?: number;
  nurProbe?: boolean;
  lockTimeoutMs?: number;
  statementTimeoutMs?: number;
  idleTimeoutMs?: number;
  /** Wie lange insgesamt Sperren eingesammelt werden (Default 120 s), bevor aufgegeben wird. */
  sperrFristMs?: number;
  vorAufruf?: (versuch: number, runde: number) => Promise<void> | void;
  sperrSchema?: string;
  koerper?: string;
} = {}): Promise<SchemaErgebnis> {
  const pool = getPool();
  const maxVersuche = Math.max(1, optionen.versuche ?? 5);
  const basisWarten = optionen.wartezeitMs ?? 500;
  const sperrFrist = optionen.sperrFristMs ?? 120000;
  const sperrSchema = optionen.sperrSchema ?? 'public';
  if (!/^[a-z_][a-z0-9_]*$/.test(sperrSchema)) throw new Error(`ungueltiges sperrSchema: ${sperrSchema}`);
  const nachricht = schemaNachricht({
    sperrSchema,
    koerper: optionen.koerper ?? `${SCHEMA_SQL}\n;\n${AUTH_SCHEMA_SQL}`,
    nurProbe: optionen.nurProbe === true,
    lockMs: Math.max(200, Math.round(optionen.lockTimeoutMs ?? 5000)),
    statementMs: Math.max(1000, Math.round(optionen.statementTimeoutMs ?? 60000)),
    idleMs: Math.max(1000, Math.round(optionen.idleTimeoutMs ?? 10000)),
  });
  const start = Date.now();
  let sperrRunden = 0;
  const fertig = (probe: boolean, versuch: number, s: unknown, w: unknown, l: unknown, st: unknown, i: unknown): SchemaErgebnis => {
    const ergebnis: SchemaErgebnis = {
      versuche: versuch,
      sperr_runden: sperrRunden + 1,
      sperre_ms: Math.round(Number(s)),
      warte_ms: Math.round(Number(w)),
      gesamt_ms: Date.now() - start,
      probe,
      timeouts: { lock_timeout: String(l), statement_timeout: String(st), idle_in_transaction_session_timeout: String(i) },
    };
    console.error(`[Synapse] PostgreSQL Schema ${probe ? 'Probelauf bestanden (Rollback)' : 'bereit'} — Versuch ${versuch}, Sperr-Runden ${ergebnis.sperr_runden}, Sperre ${ergebnis.sperre_ms} ms, Einsammeln ${ergebnis.warte_ms} ms`);
    return ergebnis;
  };
  for (let versuch = 1; ; ) {
    const client = await pool.connect();
    try {
      if (optionen.vorAufruf) await optionen.vorAufruf(versuch, sperrRunden + 1);
      const antwort = await client.query(nachricht) as unknown;
      const letzte = (Array.isArray(antwort) ? antwort[antwort.length - 1] : antwort) as { rows: Array<Record<string, unknown>> };
      const z = letzte.rows[0] ?? {};
      const ergebnis = fertig(false, versuch, z.m0, z.m1, z.m2, z.m3, z.m4);
      // P7-T14: Kennung NACH dem DDL in eigener Kurz-Anweisung (nur die Mini-Tabelle, keine Grosssperre).
      // Nicht bei Test-Koerper: der ersetzt SCHEMA_SQL und darf keine Produktions-Kennung schreiben.
      if (optionen.koerper === undefined) {
        await client.query(
          `INSERT INTO schema_stand (id, hash, angewandt_am) VALUES (1, $1, NOW()) ON CONFLICT (id) DO UPDATE SET hash = EXCLUDED.hash, angewandt_am = NOW()`,
          [SCHEMA_KENNUNG],
        ).catch((e: unknown) => console.error(`[Synapse] schema_stand konnte nicht geschrieben werden: ${e instanceof Error ? e.message : String(e)}`));
      }
      return ergebnis;
    } catch (error) {
      const code = (error as { code?: string }).code;
      const meldung = error instanceof Error ? error.message : String(error);
      if (optionen.nurProbe && meldung.includes(PROBE_ENDE)) {
        const [, s, w, l, st, i] = meldung.slice(meldung.indexOf(PROBE_ENDE)).split('|');
        return fertig(true, versuch, s, w, l, st, i);
      }
      const detail = (error as { detail?: string }).detail;
      const text = meldung + (detail ? ` | ${detail.replace(/\s+/g, ' ')}` : '');
      if (code === '55P03' && meldung.includes(SPERRE_BELEGT) && Date.now() - start < sperrFrist) {
        // Tabelle gerade belegt: kein Fehler, neu einsammeln (zaehlt nicht als Versuch).
        sperrRunden++;
        await new Promise((resolve) => setTimeout(resolve, 50 + Math.floor(Math.random() * 200)));
        continue;
      }
      if (code && SCHEMA_WIEDERHOLBAR.has(code) && versuch < maxVersuche) {
        const warten = basisWarten * 2 ** (versuch - 1) + Math.floor(Math.random() * basisWarten);
        console.error(`[Synapse] Schema-Update Versuch ${versuch}/${maxVersuche} abgebrochen (${code}: ${text}) — vom Server zurueckgerollt, neuer Versuch in ${warten} ms`);
        versuch++;
        await new Promise((resolve) => setTimeout(resolve, warten));
        continue;
      }
      console.error(`[Synapse] SCHEMA-UPDATE FEHLGESCHLAGEN nach ${versuch} Versuch(en) und ${sperrRunden + 1} Sperr-Runde(n) (${code ?? 'ohne Code'}: ${text}) — nichts geaendert (vom Server zurueckgerollt), es gilt das ALTE Schema vollstaendig. Neustart oder Ursache beheben.`);
      throw error;
    } finally {
      client.release();
    }
  }
}
