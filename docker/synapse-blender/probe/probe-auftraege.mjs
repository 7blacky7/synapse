// Probe-Hilfsskript (nur Messung, Stufe 0): schreibt je Operation einen Auftrag auftrag-<op>.json und legt aus-<op>/ an. Nur im angegebenen Ordner.
// Aufruf: node docker/synapse-blender/probe/probe-auftraege.mjs <ordner>
import fs from 'node:fs';
import path from 'node:path';

const ordner = process.argv[2];
if (!ordner) throw new Error('Ordner fehlt');
const basis = { kamera: null, frame: null, breite: 960, hoehe: 540, samples: 16, engine: 'cycles_cpu', format: null, nur_auswahl: false, endung: '.blend' };
const auftraege = {
  info: { operation: 'info' },
  vorschau: { operation: 'vorschau', breite: 960, hoehe: 540, samples: 16 },
  vorschau_klein: { operation: 'vorschau', breite: 480, hoehe: 270, samples: 16 },
  vorschau_32: { operation: 'vorschau', breite: 960, hoehe: 540, samples: 32 },
  export: { operation: 'export', format: 'glb' },
};
for (const [name, a] of Object.entries(auftraege)) {
  const aus = path.join(ordner, 'aus-' + name);
  fs.mkdirSync(aus, { recursive: true });
  fs.writeFileSync(path.join(ordner, 'auftrag-' + name + '.json'), JSON.stringify({ ...basis, ...a, eingabe: path.join(ordner, 'probe.blend'), ausgabe: aus }));
}
console.log('Auftraege geschrieben:', Object.keys(auftraege).join(', '));
