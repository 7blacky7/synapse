import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const load = (...parts) => import(pathToFileURL(join(repo, ...parts)).href);
// P22-T13 Paket D: additive Profilverwaltungs-Aktionen/-Parameter (agent-profil-admin.ts) sind ebenfalls neu; die Golden-Hashes bleiben unveraendert.
const w1bAktionen = ['profil_schalter_status', 'profil_schalter_setzen', 'profil_uebersicht', 'schattenprofil_liste', 'schattenprofil_korrigieren', 'schattenprofil_bestaetigen', 'schattenprofil_ablehnen',
  'typ_liste', 'typ_anlegen', 'typ_aendern', 'typ_revision_lesen', 'profil_aendern', 'profil_historie', 'profil_rollback', 'persona_liste', 'persona_versionen', 'persona_anlegen', 'persona_neue_version',
  'persona_zuweisen', 'persona_entfernen', 'token_abrufen', 'web_ui_koordinator_token', 'task_bindung_lesen', 'task_bindung_festlegen', 'task_bindung_aendern', 'task_bindung_entblocken',
  // P22-T33 (T1, User-Praezedenz 227150da: admin-Aktionen sichtbar ok): additive W12-Aktionen; die Golden-Hashes der alten Schemas bleiben unveraendert.
  'agent_vorbereiten', 'token_loeschen',
  // P22-T36 (W2-P1): additive Hauptagent-Aktionen.
  'hauptagent_status', 'hauptagent_auftrag', 'hauptagent_auftraege', 'hauptagent_auftrag_abbrechen',
  // P22-T45: additive Ausweis-Fristen.
  'ausweis_fristen',
  // P22-T44: additive Aktionen Ausweis fuer mehrere Projekte.
  'ausweis_visa', 'arbeitsfreigabe_erteilen', 'arbeitsfreigabe_entziehen',
  // P22-T68: additive Aktionen der Web-UI-Ausweisverwaltung.
  'profil_lesen', 'identitaet_deaktivieren', 'identitaet_reaktivieren',
  // P22-T7: additive Hauptagent-Heartbeat- und Verbrauchsaktionen.
  'hauptagent_heartbeat', 'agent_verbrauch',
  // P22-T8: additive Aktionen des kostenpflichtigen API-Agenten.
  'api_status', 'api_schalter', 'api_budget', 'api_einstellungen', 'api_kosten',
  // P22-T179: additive Aktion API-Freigabe je Arbeitsagent/Koordinator.
  'api_freigabe',
  // P22-T183: additive Aktion API-Laeufe im API-Prozess (Stand, Steuerung, Einstellwerte, Preisabgleich).
  'api_lauf',
  // P22-T58: additive Aktion der Runtime-Ueberwachung.
  'runtime_ueberwachung',
  // P22-T139 (Nachtrag, Basis 194b92de war ohne sie rot): P22-T93 Netzwerk, P21 Hex, P18-T86 Reverse, P22-T80 Aufraeumen,
  // P22-T82 Container-Kontingent, P22-T87 Anmeldungen, P22-T107 Koordinator-Heartbeat. Golden-Hashes bleiben unveraendert.
  'agentennetzwerk', 'hex_einstellungen', 'reverse_einstellungen', 'agenten_aufraeumen', 'container_kontingent', 'anmeldungen', 'koordinator_heartbeat',
  // P22-T173: additive Aktion Identitaet umbenennen.
  'identitaet_umbenennen',
  // P22-T191 (Nachtrag t215/P22-T199, Sonde: mit diesem Eintrag stimmen stdio/REST-Golden exakt): additive Aktion Artefakt-Einstellungen.
  'artefakt_einstellungen',
  // P22-T243 (t224 #3): additive Aktion Grenzen der Shell-Ausgabe.
  'shell_ausgabe_einstellungen',
  // P10-T90: additive Aktion Zwangs-Pins.
  'zwangs_pins',
  // P22-T341: additive Aktion Einstellwerte des Embedding-Auftragswegs.
  'embedding_auftrag_einstellungen'];
const w1bParameter = ['profil_funktion', 'ziel_identity_id', 'schattenprofil_id', 'zustand', 'erwartete_revision', 'ziel_revision', 'korrektur', 'profil_patch', 'typ_id', 'typ_schluessel', 'typ_inhalt',
  'typ_revision', 'profil_scope', 'persona_name', 'persona_inhalt', 'persona_vorlage_id', 'persona_version', 'user_auftrag', 'user_zustimmung', 'anlass', 'bindung_task_id', 'bindung_art', 'bindung_identity_ids',
  // P22-T33 (T1, 227150da): additive W12-Parameter (agent_vorbereiten).
  'agent_name', 'rolle', 'startart',
  // P22-T36 (W2-P1): additive Hauptagent-Parameter.
  'auftrag_art', 'auftrag_id', 'gewuenscht', 'hands_off', 'idempotenz_schluessel',
  // P22-T45: additive Ausweis-Fristen-Parameter.
  'schatten_stunden', 'erstnutzung_minuten', 'visum_minuten', 'arbeitsfreigabe_stunden',
  // P22-T50: additiver Fristwert (eigene offene Plaene in chat(anmelden)).
  'anmeldung_plaene_minuten', 'frist_namen',
  // P6-T49: additiver Fristwert (Ablauf offener files-Plaene).
  'files_plan_stunden', 'files_plan_ablauf_aktiv',
  // P23-T1: additive Einstellwerte der Skill-Sinnpruefung (jev_optionen).
  'skill_rerank_tor', 'skill_rerank_max',
  // P23-T4: additive Einstellwerte (Budget/Timeout der Skill-Sinnpruefung).
  'skill_rerank_budget_tokens', 'skill_rerank_timeout_ms',
  // P23-T3: additiver Fristwert (beendete Shell-Jobs in shell_activity).
  'shell_hinweis_minuten',
  // P22-T199: additiver Fristwert (Aktivitaetsfenster Co-Edit Ready-Gate).
  'coedit_aktiv_sekunden',
  // P22-T7: additive Parameter (Heartbeat-Takt, Verbrauchsmonat).
  'intervall_ms', 'monat',
  // P22-T8: additive Parameter des API-Agenten (Budget, Modelle, Einstellwerte).
  'api_zeitraum', 'erlaubte_modelle', 'api_einstellungen', 'einstellung_namen',
  // P22-T179: additiver Parameter (api_freigabe: Heartbeat des API-Agenten).
  'api_heartbeat',
  // P22-T183: additiver Parameter (api_lauf einstellungen).
  'api_lauf_werte',
  // P22-T58: additive Parameter der Runtime-Ueberwachung.
  'ueberwachung_modus', 'ueberwachung_werte', 'ueberwachung_namen',
  // P22-T139 (Nachtrag): Parameter der oben nachgetragenen Aktionen (P22-T93, P21, P18-T86, P22-T80, P22-T82, P22-T87).
  'netzwerk_modus', 'netzwerk_werte', 'hex_werte', 'hex_namen', 'reverse_id', 'reverse_ebene', 'reverse_werte', 'reverse_namen',
  'aufraeumen_modus', 'aufraeumen_tage', 'aufraeumen_art', 'aufraeumen_ids', 'aufraeumen_bestaetigung', 'aufraeumen_lauf_id', 'mit_entfernten', 'aufraeumen_alle',
  'kontingent_modus', 'container_agenten_max',
  'anmeldung_agent', 'anmeldung_seit', 'anmeldung_limit', 'anmeldung_nur_letzte', 'anmeldung_weg', 'anmeldung_debug',
  // P22-T173: additiver Parameter (identitaet_umbenennen).
  'neuer_name',
  // P22-T191 (Nachtrag t215/P22-T199): additiver Parameter der Aktion artefakt_einstellungen.
  'artefakt_werte',
  // P22-T227/T233: neuer Parameter der Log-Strom-Altersschwelle; Altvertrag bleibt unveraendert.
  'log_strom_veraltet_tage',
  // P22-T243 (t224 #3): additive Parameter der Aktion shell_ausgabe_einstellungen.
  'shell_ausgabe_werte', 'shell_ausgabe_namen',
  // P10-T90: additive Parameter der Aktion zwangs_pins.
  'pin_stamm', 'pin_memory', 'pin_kurzfassung',
  // P22-T341: additiver Parameter der Aktion embedding_auftrag_einstellungen.
  'embedding_auftrag_werte'];
// P23-T1: additive Werte in bestehenden Enums (Jev-Funktion skill_rerank in jev_schalten.funktion).
// P23-T6: additiver Enumwert skill_rerank_probe (Jev-Funktion der Diagnose intern skill_probe).
const neueEnumWerte = { funktion: new Set(['skill_rerank', 'skill_rerank_probe']) };
const neu = new Set(['kontextprofil_liste', 'kontextprofil_setzen', 'kontextprofil_entfernen', ...w1bAktionen]);
const neueParameter = new Set(['ziel', 'kontext_budget', 'stufe', 'hinweise_aus', 'hinweise_nur', ...w1bParameter]);
const alteSchemaProjektion = (tool) => {
  const properties = Object.fromEntries(Object.entries(tool.inputSchema.properties)
    .filter(([key]) => !neueParameter.has(key))
    // P22-T341 (claude-linde 26.11.2026): seit P23-T10 (Plan 31640, 01.11.2026, admin schlank) hat action bewusst KEIN enum mehr
    // (freier Name, Server-Pruefung); die Projektion filtert das enum nur noch, wenn es eines gibt.
    .map(([key, value]) => [key, key === 'action' && Array.isArray(value.enum)
      ? { ...value, enum: value.enum.filter((action) => !neu.has(action)) }
      : neueEnumWerte[key] && Array.isArray(value.enum)
        ? { ...value, enum: value.enum.filter((wert) => !neueEnumWerte[key].has(wert)) }
        : value]));
  return {
    description: tool.description,
    inputSchema: {
      ...tool.inputSchema,
      properties,
    },
  };
};
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const { adminTool } = await load('packages', 'mcp-server', 'dist', 'tools', 'consolidated', 'admin.js');
const { MCP_TOOLS } = await load('packages', 'rest-api', 'dist', 'routes', 'mcp.js');
const { TOOL_GUIDES } = await load('packages', 'core', 'dist', 'guide', 'content.js');
const restAdmin = MCP_TOOLS.find((tool) => tool.name === 'admin');
assert.ok(restAdmin, 'REST admin tool exists');
assert.ok(TOOL_GUIDES.admin, 'admin guide exists');

const beobachtet = {
  stdio: hash(alteSchemaProjektion(adminTool.definition)),
  rest: hash(alteSchemaProjektion(restAdmin)),
  guide: hash({ ...TOOL_GUIDES.admin, actions: Object.fromEntries(
    Object.entries(TOOL_GUIDES.admin.actions).filter(([action]) => !neu.has(action)),
  ) }),
};
// P22-T11 (t107): der persoenliche token-Parameter ist auf beiden Transporten gewollt und live;
// der REST-Hash spiegelt deshalb den Stand seit P22-T11 wider.
const golden = {
  // P22-T341 (claude-linde 26.11.2026): stdio und rest bewusst auf den Ist-Stand gesetzt. Ursache ist P23-T10 (Plan 31640, 01.11.2026,
  // admin schlank: action ohne enum, ohneGrosseEnums, Katalogsuche-Parameter) plus P22-T345 (katalog/verlauf); seitdem war dieser
  // Test rot (TypeError an action.enum). guide bleibt byte-stabil. Vorher: stdio 6fc6f4a0..., rest 519c4e20....
  stdio: 'c78a93ca50cd2625d94bb619c091677cf3270abfc52f17406836180a7f8c9b8d',
  // P22-T33 (T1, 227150da): bewusst aktualisiert; einzige Abweichung gegenueber ff9286f6...: token.description nennt 'bei JEDEM Aufruf mitgeben' (Ausweis je Aufruf, W12); stdio und guide bleiben byte-stabil.
  // P22-T55 (20.10.2026): bewusst aktualisiert; einzige Abweichung gegenueber 49baf297...: token.description (Ausweis allein bestimmt Identitaet/Projekt/Rolle, agent_id/role weglassen), per Gegenrechnung geprueft.
  rest: 'b6320201283435ff5a79318ae87bb02e522362bb7204cfce52bc9e7e8feb762d',
  guide: '5f9399e44a5e8ec223b676ad4274a3e0abffb3508ac4e47fa659e5932de19108',
};
if (JSON.stringify(beobachtet) !== JSON.stringify(golden)) console.log('P7-T42 beobachtet: ' + JSON.stringify(beobachtet));
assert.deepEqual(beobachtet, golden, 'Bestehende Admin-Schemas und Guide-Actions müssen byte-stabil bleiben');
const {
  KONTEXTPROFIL_ADMIN_ACTIONS,
  KONTEXTPROFIL_ADMIN_PARAMETER,
  fuehreKontextprofilAdminAus,
  mitUserHerkunft,
} = await load('packages', 'core', 'dist', 'index.js');
const actions = ['kontextprofil_liste', 'kontextprofil_setzen', 'kontextprofil_entfernen'];
assert.deepEqual(KONTEXTPROFIL_ADMIN_ACTIONS, actions);
for (const tool of [adminTool.definition, restAdmin]) {
  // P23-T10: ohne enum gilt die Server-Pruefung (Aktion muss im Dispatcher bekannt sein, siehe Aufrufe unten).
  const aktionEnum = tool.inputSchema.properties.action.enum;
  if (Array.isArray(aktionEnum)) assert.deepEqual(actions.every((action) => aktionEnum.includes(action)), true);
  else assert.equal(tool.inputSchema.properties.action.type, 'string');
  for (const [name, schema] of Object.entries(KONTEXTPROFIL_ADMIN_PARAMETER)) {
    assert.deepEqual(tool.inputSchema.properties[name], schema, name + ' muss aus der gemeinsamen Core-Definition kommen');
  }
}
const argumente = {
  ziel: 'luna-*',
  kontext_budget: 25000,
  stufe: 'kompakt',
  hinweise_aus: ['shell_activity'],
  hinweise_nur: ['open_plans'],
  grund: 'Test',
};
for (const action of actions) {
  const verweigert = fuehreKontextprofilAdminAus(action, { ...argumente, agent_id: 'luna-2' }, 'luna-2');
  assert.equal(verweigert.status, 'forbidden');
  assert.equal(verweigert.success, false);
  const userOhneNachweis = fuehreKontextprofilAdminAus(action, { ...argumente, agent_id: 'user' }, 'user');
  assert.equal(userOhneNachweis.status, 'forbidden');
  const erlaubt = fuehreKontextprofilAdminAus(action, { ...argumente, agent_id: 'koordinator' }, 'koordinator');
  assert.equal(erlaubt.status, 'coming_soon');
  assert.equal(erlaubt.success, false);
  assert.deepEqual(erlaubt.parameter, argumente);
  const stdio = await adminTool.handler({ action, ...argumente, agent_id: 'koordinator' });
  assert.deepEqual(stdio, erlaubt, 'stdio benutzt den gemeinsamen read-only Dispatcher');
}
const echterUser = await mitUserHerkunft('web-ui-chat', async () =>
  fuehreKontextprofilAdminAus('kontextprofil_setzen', { ...argumente, agent_id: 'user' }, 'user'));
assert.equal(echterUser.status, 'coming_soon', 'nur belegte User-Herkunft darf den Stub verwenden');
console.log('P7-T42 admin Bestands-Golden unverändert; Schema, Rollen und Stub geprüft');
process.exit(0);
