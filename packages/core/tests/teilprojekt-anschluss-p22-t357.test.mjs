/** P22-T357 E2/E4/E6, 434f85d0: teilprojekt-anschluss.ts über den gebauten Serverkern.
 * Kontrollierte Attrappen für Profil, PG und Host. Keine DB, keine echten Geräte oder Browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const label = 'P22-T357 teilprojekt-anschluss.ts';
test(label + ' Vorschau ohne Job und erneute Rechteprüfung bei jedem Abruf', async () => {
  const kontext = {identity_id:'fixture', project:'quelle', context_epoch:7, ziel_project:'ziel', zugang:'arbeitsfreigabe'};
  const datei = {pfad:'a.ts', groesse:1, sha256:'a'.repeat(64)};
  let an = true, recht = true, profil = true, menge = [datei], vorschauen = 0, lesungen = 0;
  class Fehler extends Error { constructor(code) { super(code); this.code = code; } }
  const pruefe = async fn => {
    if (!await fn({identity_id:'fixture', heimatprojekt:'quelle', quellprojekt:'quelle'})) throw new Fehler('freigabe_verboten');
  };
  const deps = {
    createHash, getPool:()=>({query:async()=>({rows:[{project:'ziel'}]})}),
    accountsErzwungen:()=>true, aktuellerAccountZugang:()=>({accountId:'konto'}),
    bestaetigterAufrufKontext:()=>kontext, leseWirksamesProfil:()=>({project:'quelle',zuschnitt:{}}),
    entscheideToolAufruf:name=>!profil && name==='code_intel' ? {} : null,
    ausweisProjekteStatus:()=>({projekte:[{project:'ziel',zugang:recht?'arbeitsfreigabe':'visum'}]}),
    leseMehrprojektSchalter:()=>({aktiv:true}), visumErlaubt:()=>true, internToolAktiv:()=>false,
    leseProfilProduktSchalter:()=>({aktiv:an,quelle:'produkt-schalter'}),
    daemonProjektZiel:()=>({hostname:'test'}), DaemonZielhostFehler:Fehler,
    TEILPROJEKT_JOB_BEFEHL:'synapse-teilprojekt holen', MAX_MANIFESTPFADE:1000, MAX_PG_BYTES:33554432,
    TeilprojektAuszugFehler:Fehler, TeilprojektFreigabeFehler:Fehler,
    erstelleTeilprojektFreigabe:async(o,fn)=>{await pruefe(fn); vorschauen++; return {projekt:o.quellprojekt,eintraege:[datei]};},
    leseTeilprojektManifestFuerJob:async(id,d,fn)=>{await pruefe(fn);return {quellprojekt:'quelle',eintraege:menge};},
    leseTeilprojektBytesFuerJob:async(id,p,d,fn)=>{await pruefe(fn);lesungen++;return p==='gross.bin'?Buffer.alloc(deps.MAX_PG_BYTES):Buffer.from('X');}
  };
  // E2: Der Vorschaupfad hat keinen Queue-Aufrufer. Unbekannte Abhängigkeiten lassen den Test scheitern.
  globalThis.__t357 = deps;
  try {
    const src = await readFile(new URL('../dist/services/teilprojekt-anschluss.js',import.meta.url),'utf8');
    const code = src.replace(/^import\s*\{([^}]+)\}\s*from\s*['"][^'"]+['"];?/gm, (_,namen) =>
      'const {' + namen + '} = globalThis.__t357;');
    const {bereiteTeilprojektVor:vor,holeTeilprojektDaten:hole} = await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
    const args = {target:'local', hostname:'test', teilprojekt:{quellprojekt:'quelle',dateien:['a.ts']}};
    const v = extra => vor('ziel','synapse-teilprojekt vorschau',{...args,...extra});
    assert.equal(await vor('ziel','echo normal',{}),null,label+' normaler Job');
    for (const extra of [{hostname:undefined},{target:'workspace'},{cwd_relative:'x'},{teilprojekt:{...args.teilprojekt,akteur:{}}}]) {
      assert.equal((await v(extra)).antwort.success,false,label+' unzulässige Eingabe');
    }
    const a = await v({});
    assert.equal(a.antwort.dateianzahl,1,label+' E2');
    assert.equal(a.antwort.manifest_sha256,createHash('sha256').update(JSON.stringify(['quelle',[['a.ts',datei.sha256,1]]])).digest('hex'),label+' H1');
    assert.equal(vorschauen,1,label+' genau eine Vorschau');
    const b = await vor('ziel','synapse-teilprojekt holen',{...args,teilprojekt:{freigabe_id:'fixture'}});
    assert.equal(b.teilprojekt.akteur.ausweis.identity_id,'fixture',label+' Ausweis');
    assert.equal(lesungen,0,label+' noch keine Bytes');
    const bytes = () => hole('job',{},'a.ts');
    assert.equal((await bytes()).base64,'WA==',label+' Kontrolle');
    for (const art of ['recht','profil','schalter']) {
      recht = art !== 'recht'; profil = art !== 'profil'; an = art !== 'schalter';
      await assert.rejects(bytes(),{code:'freigabe_verboten'},label+' E4 '+art);
    }
    assert.equal(lesungen,1,label+' nach Entzug keine Bytes');
    recht = profil = an = true;
    // H2 (86e01be9): Größte Datei als echte base64-Antwort. Im Log nur die Längen.
    const n = deps.MAX_PG_BYTES;
    const gross = await hole('job',{},'gross.bin');
    const jsonBytes = Buffer.byteLength(JSON.stringify({success:true,...gross}));
    console.log(label+' H2 Quellbytes='+n+' base64='+gross.base64.length+' JSON-Bytes='+jsonBytes);
    assert.equal(gross.base64.length,4*Math.ceil(n/3),label+' H2 base64');
    assert.equal(jsonBytes,gross.base64.length+Buffer.byteLength(JSON.stringify({success:true,base64:''})),label+' H2 JSON');
    for (menge of [Array(1001).fill(datei),[{...datei,groesse:33554433}]]) {
      await assert.rejects(hole('job',{}),{code:'auswahl_zu_gross'},label+' E6');
    }
  } finally { delete globalThis.__t357; }
});
