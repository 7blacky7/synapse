import assert from 'node:assert/strict';
import test from 'node:test';
import { LEERE_EINGABE, modellOptionen, pruefeEingabe, spawnKoerper, zusammenfassung } from '../src/components/spezialist-starten-logik.ts';

const opt = { success:true, rechner:['pc-1'], schalter_spezialisten_container:{an:true},
  modelle:[{id:'cli',ort_pc:{bereit:true},ort_container:{bereit:true}}],
  api:{verfuegbar:true,modelle:[{id:'api',name:'api',anbieter:'Test'}]} };
const basis = { ...LEERE_EINGABE, name:'a', fachgebiet:'Tests', aufgabe:'Testauftrag', modell:'cli' };

test('P30-T25: vorhandene Ortswahl übermittelt eine explizite Startart', () => {
  const desktop = { ...basis, ort:'pc' };
  assert.equal(pruefeEingabe(desktop,{ ...opt, rechner:[] }),'Kein freigegebener Rechner für dieses Projekt.');
  assert.throws(() => spawnKoerper(desktop),/Zielrechner fehlt/);
  assert.deepEqual(spawnKoerper(desktop,'pc-1'),{name:'a',model:'cli',expertise:'Tests',task:'Testauftrag',startart:'desktop_cli',hostname:'pc-1'});
  assert.deepEqual(spawnKoerper(basis),{name:'a',model:'cli',expertise:'Tests',task:'Testauftrag',startart:'container_cli'});
  assert.equal(modellOptionen(opt,'container')[0].waehlbar,true);
});
test('P30-T25: bestehende Zusammenfassung zeigt das bestätigte Serverziel und den Fall-Skill', () => {
  const v={stufe:'rueckfrage',bestaetigung_id:'test',agents:[{name:'a',startart:'container_cli',ort:'claude',model:'cli'}],
    fall_skill:'fall-agent-start-startart'};
  assert.ok(zusammenfassung(basis,opt,v).includes('Ort: claude'));
  assert.ok(zusammenfassung(basis,opt,v).includes('Fall-Skill fall-agent-start-startart'));
});

// P29-T30 #48628: Modell- und Bereitschaftsvertrag aus T28, GET specialists/spawn-optionen.
test('Antigravity-Modell aus dem Katalog auswählen und unverändert als Container-Modell senden', () => {
  const frei = 'agy/testmodell-42-high';
  const gesperrt = 'agy/testmodell-42-low';
  const katalogausschnitt = {
    ...opt,
    modelle: [
      { id: frei, name: 'Testmodell (High)', ort_container: { bereit: null }, ort_pc: { bereit: false, grund: 'agy_nur_cli_container' }, rechner: [] },
      { id: gesperrt, name: 'Testmodell (Low)', ort_container: { bereit: false, grund: 'modell_nicht_erlaubt' } },
    ],
  };

  const [high, low] = modellOptionen(katalogausschnitt, 'container');
  assert.equal(high.name, 'Testmodell (High)');
  assert.equal(high.waehlbar, true);
  assert.equal(low.waehlbar, false);
  assert.match(low.hinweis, /modell_nicht_erlaubt/);
  assert.equal(modellOptionen(katalogausschnitt, 'pc')[0].waehlbar, false);

  const entwurf = { ...basis, modell: frei };
  assert.equal(pruefeEingabe(entwurf, katalogausschnitt), null);
  assert.ok(pruefeEingabe({ ...entwurf, modell: gesperrt }, katalogausschnitt));
  assert.deepEqual(spawnKoerper(entwurf), {
    name: 'a', model: frei, expertise: 'Tests', task: 'Testauftrag', startart: 'container_cli',
  });
});
