/**
 * P29-T2 (Koordinator 44464, Live 11.12.2026): Anthropic lehnt oneOf/anyOf/allOf auf OBERSTER Ebene eines Werkzeug-input_schema ab
 * (HTTP 400 "input_schema does not support oneOf, allOf, or anyOf"). Nur der Anthropic-Weg nutzt diese Bereinigung; verschachtelte
 * Kombinatoren in einzelnen Feldern bleiben unveraendert. Die Werkzeuge selbst pruefen ihre Argumente weiter serverseitig.
 * allOf: Felder und Pflichtfelder zusammengefuehrt. oneOf/anyOf: Felder zusammengefuehrt, Pflicht nur, was jede Variante verlangt;
 * die Varianten stehen als Satz in der Beschreibung.
 */
type Schema = Record<string, unknown>;
const objekt = (v: unknown): v is Schema => !!v && typeof v === 'object' && !Array.isArray(v);
const texte = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Debug: seit Prozessstart bereinigte Werkzeugschemas (zustand() der Lauf-Verwaltung). */
export const anthropicSchemaStand = { bereinigt: 0, werkzeuge: [] as string[] };

export function anthropicSchema(roh: unknown): Schema {
  const s: Schema = objekt(roh) ? roh : {};
  const { allOf, oneOf, anyOf, ...rest } = s;
  if (allOf === undefined && oneOf === undefined && anyOf === undefined) return s.type === 'object' ? s : { ...s, type: 'object' };
  const felder: Schema = { ...(objekt(rest.properties) ? rest.properties : {}) };
  const pflicht = new Set(texte(rest.required));
  const hinweise: string[] = [];
  for (const [art, liste] of [['allOf', allOf], ['oneOf', oneOf], ['anyOf', anyOf]] as const) {
    if (!Array.isArray(liste)) continue;
    const zweige = liste.filter(objekt).map(anthropicSchema);
    for (const zweig of zweige) {
      for (const [name, wert] of Object.entries(objekt(zweig.properties) ? zweig.properties : {})) {
        felder[name] = felder[name] === undefined || JSON.stringify(felder[name]) === JSON.stringify(wert) ? wert : { anyOf: [felder[name], wert] };
      }
    }
    const je = zweige.map(z => texte(z.required));
    if (art === 'allOf') {
      for (const f of je.flat()) pflicht.add(f);
    } else if (je.length) {
      for (const f of je[0].filter(f => je.every(r => r.includes(f)))) pflicht.add(f);
      const varianten = je.filter(r => r.length).map(r => '(' + r.join(', ') + ')');
      if (varianten.length) hinweise.push((art === 'oneOf' ? 'Genau eine' : 'Mindestens eine') + ' Kombination ist noetig: ' + varianten.join(' oder ') + '.');
    }
  }
  const beschreibung = [typeof rest.description === 'string' ? rest.description : '', ...hinweise].filter(Boolean).join(' ');
  return {
    ...rest, type: 'object', properties: felder,
    ...(pflicht.size ? { required: [...pflicht] } : {}),
    ...(beschreibung ? { description: beschreibung } : {}),
  };
}

/** Werkzeugliste fuer Anthropic; Eintraege ohne input_schema (Server-Werkzeuge) bleiben unberuehrt. */
export function anthropicWerkzeuge<T>(werkzeuge: T): T {
  if (!Array.isArray(werkzeuge)) return werkzeuge;
  return werkzeuge.map((w: unknown) => {
    if (!objekt(w) || !objekt(w.input_schema)) return w;
    const schema = anthropicSchema(w.input_schema);
    if (schema === w.input_schema) return w;
    anthropicSchemaStand.bereinigt += 1;
    const name = String(w.name ?? '?');
    if (!anthropicSchemaStand.werkzeuge.includes(name)) anthropicSchemaStand.werkzeuge.push(name);
    return { ...w, input_schema: schema };
  }) as T;
}
