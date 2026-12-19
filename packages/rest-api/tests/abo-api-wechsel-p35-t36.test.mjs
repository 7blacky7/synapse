import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aboApiWechselSchritt } from '../dist/services/api-agent-auswahl.js';

test('P35-T36 (#48059/#48061): nur persistiertes Abo-Limit mit Projektfreigabe wechselt auf API', () => {
  const jetzt = Date.UTC(2026, 11, 19, 12);
  const punkt = { jetzt, freigegeben: true, modell: 'api-haiku', wahl: null };
  assert.equal(aboApiWechselSchritt({ ...punkt, resetMs: jetzt + 5 * 3600000 }), 'api');
  assert.equal(aboApiWechselSchritt({ ...punkt, resetMs: null }), 'warten', 'Kontextlimit erzeugt keinen Abo-Reset');
  assert.equal(aboApiWechselSchritt({ ...punkt, resetMs: jetzt + 1, modell: null }), 'warten');
  assert.equal(aboApiWechselSchritt({ ...punkt, resetMs: jetzt + 1, freigegeben: false }), 'warten');
  assert.equal(aboApiWechselSchritt({ ...punkt, resetMs: jetzt, wahl: 'abo-limit-api-wechsel' }), 'cli');
  assert.equal(aboApiWechselSchritt({ ...punkt, resetMs: jetzt, wahl: 'user' }), 'warten');
});
