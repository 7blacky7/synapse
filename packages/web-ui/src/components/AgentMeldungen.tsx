/**
 * P30-T9: Meldungen zu Ablehnung und Stillstand im Agentenfenster (Leiste) und in der Agentenliste (Marke). Schalter anbindungen_waechter;
 * AUS oder fehlendes Recht = nichts sichtbar. Alle Stellen teilen EINEN Abruf (30 s). DEBUG: data-meldungen (Anzahl), data-meldung-art.
 */
import { useEffect, useState } from 'react';
import { erledigeMeldung, ladeMeldungen } from '../api/agent-meldungen';
import { artText, fuerIdentitaet, markenText, type AgentMeldung } from './agent-meldungen-logik';
import './agent-meldungen.css';

const TAKT_MS = 30_000;
let liste: AgentMeldung[] = [];
let geladenAm = 0;
let laeuft: Promise<void> | null = null;
const hoerer = new Set<(l: AgentMeldung[]) => void>();

async function lade(erzwingen = false): Promise<void> {
  if (!erzwingen && Date.now() - geladenAm < TAKT_MS) return;
  if (laeuft) return laeuft;
  laeuft = ladeMeldungen()
    .then((s) => { liste = s.schalter.aktiv ? s.meldungen : []; })
    .catch(() => { liste = []; })
    .finally(() => { geladenAm = Date.now(); laeuft = null; hoerer.forEach((h) => h(liste)); });
  return laeuft;
}

function useMeldungen(): AgentMeldung[] {
  const [stand, setStand] = useState<AgentMeldung[]>(liste);
  useEffect(() => {
    hoerer.add(setStand);
    void lade();
    const t = window.setInterval(() => void lade(), TAKT_MS);
    return () => { hoerer.delete(setStand); window.clearInterval(t); };
  }, []);
  return stand;
}

/** Kleine Marke neben dem Agentennamen; nichts, solange es keine offene Meldung gibt. */
export function MeldungsMarke({ identityId }: { identityId: string | null | undefined }) {
  const meine = fuerIdentitaet(useMeldungen(), identityId);
  if (!meine.length) return null;
  return <span className="agent-meldung-marke" data-meldungen={meine.length} data-meldung-art={meine[0].art}
    title={meine.map((m) => artText(m.art) + ': ' + m.grund).join('\n')}>{markenText(meine)}</span>;
}

/** Leiste im Agentenfenster: je offene Meldung eine Zeile mit „erledigt“. */
export function MeldungsLeiste({ identityId }: { identityId: string | null | undefined }) {
  const meine = fuerIdentitaet(useMeldungen(), identityId);
  if (!meine.length) return null;
  return (
    <div className="agent-meldungen" role="status" data-meldungen={meine.length}>
      {meine.map((m) => (
        <div className={'agent-meldung ' + m.art} key={m.id} data-meldung-art={m.art}>
          <b>{artText(m.art)}</b>
          <span>{m.task_id ? m.task_id + (m.task_blockiert ? ' blockiert · ' : ' · ') : ''}{m.grund}{m.anfrage ? ' – ' + m.anfrage.slice(0, 120) : ''}</span>
          <button type="button" onClick={() => void erledigeMeldung(m.id).catch(() => undefined).finally(() => lade(true))}>erledigt</button>
        </div>
      ))}
    </div>
  );
}
