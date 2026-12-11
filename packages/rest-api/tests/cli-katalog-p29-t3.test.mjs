/**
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
  assert.deepEqual(A.baueKatalogBefehl('install', 'gemini', null, 'claude-linde'), ['synapse-runtime', 'cli', 'update', 'gemini', 'latest', '--akteur', 'katalog:claude-linde']);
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

test('Seeds: 14 Eintraege, Allow-List-Konsistenz (npm nur mit Paket), proprietaer mit Lizenzhinweis', () => {
  assert.equal(core.KATALOG_SEEDS.length, 14);
  const ids = new Set(core.KATALOG_SEEDS.map((s) => s.id));
  assert.equal(ids.size, 14);
  for (const s of core.KATALOG_SEEDS) {
    assert.match(s.id, /^[a-z][a-z0-9-]{1,20}$/);
    if (s.installer_art === 'npm') assert.ok(s.paket, s.id);
    assert.equal(s.status === 'ungeprueft' || s.status === 'auslaufend', true, s.id);
  }
  for (const id of ['claude', 'codex']) assert.equal(core.KATALOG_SEEDS.find((s) => s.id === id).treiber_stufe, 'treiber');
  assert.equal(core.KATALOG_SEEDS.find((s) => s.id === 'agy').installer_art, 'keiner');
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
    assert.equal(e1.eingefuegt, 14);
    assert.equal(e2.eingefuegt, 0, 'Seeds ueberschreiben nie');
    const liste = await core.listeKatalog();
    assert.equal(liste.length, 14);
    const gemini = liste.find((z) => z.id === 'gemini');
    assert.equal(gemini.installierbar, true);
    assert.equal(gemini.lizenz_hinweis, null);
    assert.ok(liste.find((z) => z.id === 'copilot').lizenz_hinweis.includes('Proprietaer'));
    assert.equal(liste.find((z) => z.id === 'agy').installierbar, false);
    assert.deepEqual(liste.find((z) => z.id === 'kimi').auth_arten, ['device', 'schluessel']);

    const a = await core.setzeAuswahl('synapse-runtime-cli', 'gemini', { installieren: true, version_wunsch: '0.9.9' }, 'test');
    assert.equal(a.installieren, true);
    assert.equal(a.version_wunsch, '0.9.9');
    assert.equal(a.kanal, 'latest');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'agy', { installieren: true }, 't'), (e) => e.code === 'nicht_installierbar');
    await core.setzeAuswahl('synapse-runtime-cli', 'agy', { installieren: false }, 't');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'gibtsnicht', {}, 't'), (e) => e.code === 'cli_unbekannt');
    await assert.rejects(core.setzeAuswahl('postgres', 'gemini', {}, 't'), (e) => e.code === 'container_ungueltig');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-unbekannt', 'gemini', {}, 't'), (e) => e.code === 'container_unbekannt');
    await assert.rejects(core.setzeAuswahl('synapse-runtime-cli', 'gemini', { version_wunsch: '1.2' }, 't'), (e) => e.code === 'ziel_ungueltig');
    await core.speichereInstallErgebnis('synapse-runtime-cli', 'gemini', { aktion: 'install', ok: true });
    const auswahl = await core.leseAuswahl('synapse-runtime-cli');
    assert.equal(auswahl.length, 2);
    assert.equal(auswahl.find((z) => z.cli_id === 'gemini').zuletzt_ergebnis.ok, true);
    assert.ok(auswahl.find((z) => z.cli_id === 'gemini').zuletzt_am);
  } finally {
    await pool.query('DELETE FROM cli_container_auswahl').catch(() => {});
    await pool.query('DELETE FROM cli_katalog').catch(() => {});
    await pool.end().catch(() => {});
  }
});
