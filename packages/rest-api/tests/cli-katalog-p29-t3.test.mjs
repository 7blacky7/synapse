/**
 * P29-T3 C: cli-katalog-dienst.ts setzeAuswahl für die Image-CLI, kein Browser oder echter Installer.
 * P29-T3 S1/S2: CLI-Katalog - Schema, Seeds, Auswahl, Befehlsbau, Schalter. Nur gegen synapse_test (DATABASE_URL aus der Synapse-Shell).
 *   node --test packages/rest-api/tests/cli-katalog-p29-t3.test.mjs
 * Herkunft: Muster runtime-knoten-api-p24-t23.test.mjs (Schema idempotent anwenden, danach aufraeumen).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const wurzel = new URL('../../../', import.meta.url).pathname;
const lade = (rel) => import(pathToFileURL(join(wurzel, rel)).href);
const core = await lade('packages/core/dist/index.js');
const { CLI_KATALOG_SCHEMA_SQL } = await lade('packages/core/dist/db/cli-katalog-schema.js');
const A = await lade('packages/rest-api/dist/services/agent-runtime/cli-katalog-ausfuehrung.js');
const mitDb = /synapse_test/.test(process.env.DATABASE_URL ?? '');

test('Befehlsbau: install/update schalten per cli update, rollback/list, Akteur bereinigt', () => {
  assert.deepEqual(A.baueKatalogBefehl('install', 'opencode', null, 'claude-linde'), ['synapse-runtime', 'cli', 'update', 'opencode', 'latest', '--akteur', 'katalog:claude-linde']);
  assert.deepEqual(A.baueKatalogBefehl('update', 'qwen', '1.2.3', 'x'), ['synapse-runtime', 'cli', 'update', 'qwen', '1.2.3', '--akteur', 'katalog:x']);
  assert.deepEqual(A.baueKatalogBefehl('rollback', 'kimi', null, 'a b;rm'), ['synapse-runtime', 'cli', 'rollback', 'kimi', '--akteur', 'katalog:a_b_rm']);
  assert.deepEqual(A.baueKatalogBefehl('list', 'amp', null, 'u'), ['synapse-runtime', 'cli', 'list', 'amp']);
});

test('Versionsziel: exakt oder dist-tag, sonst abgelehnt; Containername nur synapse-runtime-*', () => {
  assert.equal(core.pruefeVersionsZiel(null), null);
  assert.equal(core.pruefeVersionsZiel(''), null);
  assert.equal(core.pruefeVersionsZiel('1.2.3'), '1.2.3');
  assert.equal(core.pruefeVersionsZiel('latest'), 'latest');
  for (const schlecht of ['1.2', '../x', 'a b', '$(rm)', 'x'.repeat(70) + '!', 5]) assert.throws(() => core.pruefeVersionsZiel(schlecht), (e) => e.code === 'ziel_ungueltig', String(schlecht));
});

test('Schalter: Env-Notbremse, Katalog-Registrierung, Standard AUS (nur ausdruecklich)', async () => {
  process.env.SYNAPSE_CLI_KATALOG = '0';
  assert.deepEqual(await core.leseCliKatalogSchalter(null), { aktiv: false, quelle: 'env' });
  delete process.env.SYNAPSE_CLI_KATALOG;
  assert.equal(core.CLI_KATALOG_FUNKTION, 'cli_katalog');
  assert.ok(core.PROFIL_PRODUKT_FUNKTIONEN.includes('cli_katalog'));
  assert.ok(core.NUR_AUSDRUECKLICH.includes('cli_katalog'));
});

test('Seeds: 13 Eintraege, Allow-List-Konsistenz (npm nur mit Paket), proprietaer mit Lizenzhinweis', () => {
  assert.equal(core.KATALOG_SEEDS.length, 13);
  const ids = new Set(core.KATALOG_SEEDS.map((s) => s.id));
  assert.equal(ids.size, 13);
  assert.ok(!ids.has('gemini'), 'P29-T19: Gemini CLI ist kein Seed mehr');
  for (const s of core.KATALOG_SEEDS) {
    assert.match(s.id, /^[a-z][a-z0-9-]{1,20}$/);
    if (s.installer_art === 'npm') assert.ok(s.paket, s.id);
    assert.equal(s.status === 'ungeprueft' || s.status === 'auslaufend', true, s.id);
  }
  for (const id of ['claude', 'codex']) assert.equal(core.KATALOG_SEEDS.find((s) => s.id === id).treiber_stufe, 'treiber');
  assert.equal(core.KATALOG_SEEDS.find((s) => s.id === 'agy').installer_art, 'keiner');
});

// P29-T3 Y1 (Plan 91bd311d, Opus cdb2938d): gleicher Containername auf Server und Knoten = getrennte Auswahl; Fehlercodes; grosses Ergebnis. Muss VOR dem Test laufen, der den Pool beendet.
test('Y1 Instanz: getrennte Auswahl je Instanz, instanz_unbekannt, grosses Ergebnis gueltig gespeichert', { skip: !mitDb && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  const knoten = 'y1-' + process.pid;
  try {
    await pool.query(CLI_KATALOG_SCHEMA_SQL);
    await pool.query('DELETE FROM cli_container_auswahl');
    await pool.query('DELETE FROM cli_katalog');
    await core.stelleKatalogSicher();
    const s = await core.setzeAuswahl('synapse-runtime-cli', 'opencode', { installieren: true }, 'test');
    assert.equal(s.ort, 'server');
    assert.equal(s.knoten_id, '');
    assert.equal(s.besitzer, null);
    await pool.query("INSERT INTO cli_container_auswahl (ort, knoten_id, container_name, cli_id, installieren, kanal) VALUES ('knoten', $1, 'synapse-runtime-cli', 'opencode', false, 'next')", [knoten]);
    const serverAuswahl = await core.leseAuswahl('synapse-runtime-cli');
    assert.equal(serverAuswahl.length, 1);
    assert.equal(serverAuswahl[0].installieren, true);
    assert.equal(serverAuswahl[0].kanal, 'latest');
    const knotenAuswahl = await core.leseAuswahl('synapse-runtime-cli', { ort: 'knoten', knoten_id: knoten });
    assert.equal(knotenAuswahl.length, 1);
    assert.equal(knotenAuswahl[0].installieren, false);
    assert.equal(knotenAuswahl[0].kanal, 'next');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'opencode', {}, 't', { ort: 'knoten', knoten_id: knoten }), (e) => e.code === 'instanz_unbekannt');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-unbekannt', 'opencode', {}, 't'), (e) => e.code === 'instanz_unbekannt');
    await assert.rejects(core.pruefeInstanzBekannt('synapse-runtime-cli', { ort: 'server', knoten_id: 'x' }), (e) => e.code === 'instanz_ungueltig');
    assert.equal(await core.speichereInstallErgebnis('synapse-runtime-cli', 'opencode', { text: 'x'.repeat(50000) }), true);
    const nach = (await core.leseAuswahl('synapse-runtime-cli'))[0];
    assert.equal(nach.zuletzt_ergebnis.abgeschnitten, true);
    assert.ok(nach.zuletzt_ergebnis.laenge > 20000);
    assert.equal(await core.speichereInstallErgebnis('synapse-runtime-cli', 'qwen', { ok: true }), false, 'ohne Zeile false statt Fehler');
    assert.equal(await core.speichereInstallErgebnis('synapse-runtime-cli', 'opencode', { ok: true }, { ort: 'knoten', knoten_id: knoten }), true);
    assert.equal((await core.leseAuswahl('synapse-runtime-cli'))[0].zuletzt_ergebnis.abgeschnitten, true, 'Server-Zeile bleibt unberuehrt');
  } finally {
    await pool.query('DELETE FROM cli_container_auswahl').catch(() => {});
    await pool.query('DELETE FROM cli_katalog').catch(() => {});
  }
});

// P29-T19: Gemini CLI entfernt - die Katalogzeile wird beim Start nur DEAKTIVIERT (kein DELETE), eine vorhandene Auswahl bleibt lesbar. Muss VOR dem Test laufen, der den Pool beendet.
test('P29-T19 gemini: stelleKatalogSicher deaktiviert die Zeile, Katalog zeigt sie nicht, setzeAuswahl cli_unbekannt, Altauswahl bleibt lesbar', { skip: !mitDb && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  try {
    await pool.query(CLI_KATALOG_SCHEMA_SQL);
    await pool.query('DELETE FROM cli_container_auswahl');
    await pool.query('DELETE FROM cli_katalog');
    await pool.query("INSERT INTO cli_katalog (id, anzeige, bin_name) VALUES ('gemini', 'Gemini CLI', 'gemini')");
    await pool.query("INSERT INTO cli_container_auswahl (container_name, cli_id) VALUES ('synapse-runtime-cli', 'gemini')");
    await core.stelleKatalogSicher();
    await core.stelleKatalogSicher();
    assert.equal((await pool.query("SELECT aktiv FROM cli_katalog WHERE id = 'gemini'")).rows[0].aktiv, false, 'Zeile bleibt erhalten, aktiv=false');
    assert.equal((await core.listeKatalog()).find((z) => z.id === 'gemini'), undefined, 'Katalog zeigt Gemini nicht mehr');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'gemini', { installieren: true }, 'test'), (e) => e.code === 'cli_unbekannt');
    assert.deepEqual((await core.leseAuswahl('synapse-runtime-cli')).map((z) => z.cli_id), ['gemini'], 'Altauswahl bleibt lesbar, kein Fehler');
  } finally {
    await pool.query('DELETE FROM cli_container_auswahl').catch(() => {});
    await pool.query('DELETE FROM cli_katalog').catch(() => {});
  }
});

test('Testdatenbank: Schema idempotent, Seeds einmalig, Auswahl mit Pruefungen, Aufraeumen', { skip: !mitDb && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  try {
    await pool.query(CLI_KATALOG_SCHEMA_SQL);
    await pool.query(CLI_KATALOG_SCHEMA_SQL);
    await pool.query('DELETE FROM cli_container_auswahl');
    await pool.query('DELETE FROM cli_katalog');
    const e1 = await core.stelleKatalogSicher();
    const e2 = await core.stelleKatalogSicher();
    assert.equal(e1.eingefuegt, 13);
    assert.equal(e2.eingefuegt, 0, 'Seeds ueberschreiben nie');
    const liste = await core.listeKatalog();
    assert.equal(liste.length, 13);
    const opencode = liste.find((z) => z.id === 'opencode');
    assert.equal(opencode.installierbar, true);
    assert.equal(opencode.lizenz_hinweis, null);
    assert.ok(liste.find((z) => z.id === 'copilot').lizenz_hinweis.includes('Proprietaer'));
    assert.equal(liste.find((z) => z.id === 'agy').installierbar, false);
    assert.deepEqual(liste.find((z) => z.id === 'kimi').auth_arten, ['device', 'schluessel']);

    const a = await core.setzeAuswahl('synapse-runtime-cli', 'opencode', { installieren: true, version_wunsch: '0.9.9' }, 'test');
    assert.equal(a.installieren, true);
    assert.equal(a.version_wunsch, '0.9.9');
    assert.equal(a.kanal, 'latest');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'agy', { installieren: true }, 't'), (e) => e.code === 'nicht_installierbar');
    // Die Image-Auswahl ist unabhängig vom weiterhin gesperrten Skript-Installer.
    const label = 'P29-T3 cli-katalog-dienst.ts setzeAuswahl agy synapse-runtime-cli';
    const aktiv = await core.setzeAuswahl('synapse-runtime-cli', 'agy', { installieren: true, kanal: 'image' }, 't');
    assert.deepEqual([aktiv.installieren, aktiv.kanal], [true, 'image'], label + ' erwartet=true/image tatsächlich=' + aktiv.installieren + '/' + aktiv.kanal);
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'agy', { installieren: true, kanal: 'image', autoupdate: true }, 't'),
      {code: 'nicht_installierbar'}, label + ' Auto-Update gesperrt');
    const aus = await core.setzeAuswahl('synapse-runtime-cli', 'agy', { installieren: false }, 't');
    assert.equal(aus.installieren, false, label + ' erwartet=false tatsächlich=' + aus.installieren);
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'gibtsnicht', {}, 't'), (e) => e.code === 'cli_unbekannt');
    await assert.rejects(core.setzeAuswahl('postgres', 'opencode', {}, 't'), (e) => e.code === 'container_ungueltig');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-unbekannt', 'opencode', {}, 't'), (e) => e.code === 'instanz_unbekannt');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'opencode', { version_wunsch: '1.2' }, 't'), (e) => e.code === 'ziel_ungueltig');
    await core.speichereInstallErgebnis('synapse-runtime-cli', 'opencode', { aktion: 'install', ok: true });
    const auswahl = await core.leseAuswahl('synapse-runtime-cli');
    assert.equal(auswahl.length, 2);
    assert.equal(auswahl.find((z) => z.cli_id === 'opencode').zuletzt_ergebnis.ok, true);
    assert.ok(auswahl.find((z) => z.cli_id === 'opencode').zuletzt_am);
  } finally {
    await pool.query('DELETE FROM cli_container_auswahl').catch(() => {});
    await pool.query('DELETE FROM cli_katalog').catch(() => {});
    await pool.end().catch(() => {});
  }
});
