import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api/auth';

/**
 * P22-T109: Regler fuer das Container-Kontingent je Projekt (container_agenten_max 0..100).
 * Echt angeschlossen: GET/PUT /api/projects/:project/agent-profile/container-kontingent (derselbe Core-Dispatcher wie
 * admin container_kontingent). Die Web-UI speichert als interaktive User-Sitzung.
 */
interface Kontingent { container_agenten_max: number; unbegrenzt?: boolean }
interface Stand {
  schalter: { aktiv: boolean; quelle: string };
  darf_setzen?: boolean;
  kontingent: Kontingent;
  belegt: number;
  runtime_daemon: { claude: boolean; codex: boolean };
}

function fehlerText(daten: unknown, status: number): string {
  const e = (daten as { error?: { code?: string } | string } | null)?.error;
  const code = typeof e === 'string' ? e : e?.code;
  if (status === 401) return 'Bitte erneut anmelden, um das Kontingent zu bearbeiten.';
  if (status === 403 || code === 'recht_fehlt' || code === 'nur_user') return 'Nur der angemeldete User darf das Projektkontingent speichern.';
  return (code ?? 'Anfrage fehlgeschlagen') + ' (HTTP ' + status + ')';
}

export function ContainerKontingentPanel({ project }: { project: string }) {
  // Jeder Projektwechsel bekommt einen eigenen Entwurf und eigene Anfrage-Identitäten.
  return <ContainerKontingentProjekt key={project} project={project} />;
}

function ContainerKontingentProjekt({ project }: { project: string }) {
  const basis = '/api/projects/' + encodeURIComponent(project) + '/agent-profile/container-kontingent';
  const [stand, setStand] = useState<Stand | null>(null);
  const [entwurf, setEntwurf] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [laedt, setLaedt] = useState(true);
  const aktiv = useRef(false);
  const anfrage = useRef(0);

  const laden = useCallback(async () => {
    if (!aktiv.current) return;
    const id = ++anfrage.current;
    const gueltig = () => aktiv.current && anfrage.current === id;
    setLaedt(true);
    setError('');
    setNotice('');
    try {
      const r = await apiFetch(basis);
      const d = await r.json().catch(() => null);
      if (!gueltig()) return;
      if (!r.ok || d?.success !== true) throw new Error(fehlerText(d, r.status));
      setStand(d as Stand);
    } catch (reason) {
      if (gueltig()) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (gueltig()) setLaedt(false);
    }
  }, [basis]);

  useEffect(() => {
    aktiv.current = true;
    void laden();
    return () => { aktiv.current = false; anfrage.current += 1; };
  }, [laden]);

  const aktuell = stand?.kontingent.container_agenten_max;
  const unbegrenzt = stand?.kontingent.unbegrenzt === true;
  const anzeige = entwurf ?? (aktuell === undefined || unbegrenzt ? '' : String(aktuell));
  const wert = anzeige.trim() === '' ? NaN : Number(anzeige);
  const gueltigerWert = Number.isInteger(wert) && wert >= 0 && wert <= 100;
  const editierbar = !!stand && stand.darf_setzen !== false && !laedt && !busy;
  const speicherbar = editierbar && gueltigerWert && (unbegrenzt || wert !== aktuell);

  const speichern = async () => {
    if (!aktiv.current || !speicherbar) return;
    const id = ++anfrage.current;
    const gueltig = () => aktiv.current && anfrage.current === id;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await apiFetch(basis, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ container_agenten_max: wert, grund: 'Kontingent in den Projekteinstellungen geändert.' }),
      });
      const d = await r.json().catch(() => null);
      if (!gueltig()) return;
      if (!r.ok || d?.success !== true) throw new Error(fehlerText(d, r.status));
      const gespeichert = d.kontingent?.container_agenten_max;
      if (gespeichert !== wert || d.kontingent.unbegrenzt === true) throw new Error('Der Server hat den eingegebenen Wert nicht bestätigt.');
      setStand(d as Stand);
      setEntwurf(null);
      setNotice('Gespeichert. Höchstens ' + gespeichert + ' Container-Agenten gleichzeitig.');
    } catch (reason) {
      if (gueltig()) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (gueltig()) setBusy(false);
    }
  };

  return <form className="cp-fields" onSubmit={(event) => { event.preventDefault(); void speichern(); }}>
    <div className="cp-setting-field wide">
      <label htmlFor="container-kontingent-wert">
        <b>Maximale Container-Agenten im Projekt {project}</b>
        <small>{stand ? 'Gespeichert: ' + (unbegrenzt ? 'unbegrenzt' : aktuell) + ' · Belegt: ' + stand.belegt : laedt ? 'Wird geladen …' : 'Kontingent nicht verfügbar'}</small>
      </label>
      <input id="container-kontingent-wert" type="number" min={0} max={100} step={1} value={anzeige}
        placeholder={unbegrenzt ? 'Unbegrenzt' : undefined} disabled={!editierbar}
        onChange={(event) => { setEntwurf(event.target.value); setError(''); setNotice(''); }} />
    </div>
    <div className="wide">
      <button type="submit" className="primary" disabled={!speicherbar}>{busy ? 'Speichert …' : 'Kontingent speichern'}</button>{' '}
      <button type="button" disabled={busy || laedt} onClick={() => void laden()}>Neu laden</button>
    </div>
    {error ? <div className="scope-warning wide" role="alert">{error}</div>
      : <div className="wide" role="status">{notice || (stand?.darf_setzen === false
        ? 'Nur der angemeldete User darf das Kontingent ändern.'
        : stand && !stand.schalter.aktiv ? 'Container-Starts sind für dieses Projekt ausgeschaltet.'
          : entwurf !== null && !gueltigerWert ? 'Eine ganze Zahl zwischen 0 und 100 eingeben.' : '')}</div>}
  </form>;
}
