/**
 * Neuer Inhalt des Dialogs „Container hinzufuegen“ (Produkt-Schalter anbindungen_container_ansicht, Standard AUS; AUS = alte Ansicht
 * mit AgentRuntimeControl je CLI). Ein gemeinsamer Container erscheint als EINE Karte mit seinen CLIs, genau eine Aktionsleiste je
 * Container, ein Zustandsblock. Daten und Aktionen: die vorhandenen Runtime-Routen (api/agent-runtime.ts), keine neue API.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  assignMainAgentRuntime, configureAgentRuntime, controlAgentRuntime, getAgentRuntimeStatus,
  type AgentRuntimeName, type AgentRuntimeStatus,
} from '../../api/agent-runtime';
import { starteNeu } from '../../api/anbindungen';
import { AgentRuntimeTerminal } from '../../components/CodexTerminal';
import { runtimeTerminalBlockReason } from '../../components/runtime-feedback';
import {
  CLI_KONTO, CLI_NAME, ZUSTAND_TEXT, aktionen, cliMeta, cliStatusText, containerZustand, gruppiereContainer, hauptAktiv,
  offeneAnmeldung, offeneInstallation, zuweisungAktiv, zustandTon, zustandsblock, type ContainerGruppe,
} from './container-dialog-logik';
import './container-dialog.css';

const RUNTIMES: AgentRuntimeName[] = ['claude', 'codex'];
const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function ContainerDialog({ onGeaendert }: { onGeaendert?: () => void }) {
  const [staende, setStaende] = useState<Array<AgentRuntimeStatus | null>>([null, null]);
  const [pfade, setPfade] = useState<Record<string, string>>({});
  const [arbeitet, setArbeitet] = useState('');
  const [fehler, setFehler] = useState('');
  const [meldung, setMeldung] = useState('');
  const [terminal, setTerminal] = useState<AgentRuntimeName | null>(null);

  const laden = useCallback(async () => {
    const neu = await Promise.all(RUNTIMES.map((r) => getAgentRuntimeStatus(r).catch((e) => { setFehler(text(e)); return null; })));
    setStaende(neu);
  }, []);
  useEffect(() => {
    void laden();
    const t = window.setInterval(() => void laden(), 4000);
    return () => window.clearInterval(t);
  }, [laden]);

  const gruppen = gruppiereContainer(staende);
  const pfadVon = (g: ContainerGruppe) => pfade[g.name] ?? g.rootPath;

  const tue = async (label: string, fn: () => Promise<unknown>) => {
    setArbeitet(label); setFehler(''); setMeldung('');
    try { await fn(); setMeldung(label + ' abgeschlossen.'); await laden(); onGeaendert?.(); }
    catch (e) { setFehler(text(e)); }
    finally { setArbeitet(''); }
  };

  const richteEin = (g: ContainerGruppe, liste: AgentRuntimeStatus[], label: string) => tue(label, async () => {
    for (const s of liste) {
      await configureAgentRuntime(s.runtime, { rootPath: pfadVon(g).trim(), ...(s.image ? { image: s.image } : {}) });
      await controlAgentRuntime(s.runtime, 'setup');
    }
  });

  const haupt = (g: ContainerGruppe) => {
    const a = aktionen(g);
    if (a.haupt === 'einrichten') void richteEin(g, g.clis, 'Einrichtung');
    else if (a.haupt === 'installieren') void richteEin(g, offeneInstallation(g), 'Installation');
    else if (a.haupt === 'starten') void tue('Start', () => controlAgentRuntime(g.clis[0].runtime, 'start'));
    else if (a.haupt === 'anmelden') setTerminal((offeneAnmeldung(g)[0] ?? g.clis[0]).runtime);
  };
  const stoppen = (g: ContainerGruppe) => {
    if (!window.confirm(g.name + ' stoppen? Alle CLIs in diesem Container sind dann nicht erreichbar.')) return;
    void tue('Stopp', () => controlAgentRuntime(g.clis[0].runtime, 'stop'));
  };
  const neustart = (g: ContainerGruppe) => {
    if (!window.confirm(g.name + ' neu starten? Laufende Sitzungen in diesem Container werden unterbrochen.')) return;
    void tue('Neustart', () => starteNeu(g.clis[0].runtime));
  };
  const zuweisen = (s: AgentRuntimeStatus) => tue(s.assignedToMain ? 'Zuweisung gelöst' : 'Zuweisung an den Main-Agenten', async () => {
    const r = await assignMainAgentRuntime(s.assignedToMain ? null : s.runtime);
    if (!r.status && !s.assignedToMain) throw new Error('Die API hat keinen Runtime-Status geliefert.');
  });

  const terminalStatus = staende.find((s) => s?.runtime === terminal) ?? null;
  const terminalGrund = terminal ? runtimeTerminalBlockReason(terminalStatus, arbeitet) : null;

  return <div className="cd-wurzel">
    <p className="cd-erklaerung">Alle CLIs eines Containers teilen sich Speicherort und Image. Richte den Container einmal ein und melde dich dann je CLI im Login-Terminal an.</p>
    {!gruppen.length && <p className="cd-meldung" role="status">Stand wird geladen …</p>}
    {gruppen.map((g) => {
      const z = containerZustand(g);
      const ton = zustandTon(z);
      const block = zustandsblock(g);
      const a = aktionen(g, !!arbeitet);
      return <article key={g.name} className="cd-karte" data-container={g.name} data-zustand={z}>
        <header className="cd-kopf">
          <i className={'cd-punkt ' + ton} aria-hidden="true" />
          <span><strong>{g.name}</strong><small>CLI-Container · {g.clis.length > 1 ? 'gemeinsam für ' + g.clis.length + ' CLIs' : 'eine CLI'}</small></span>
          <span className={'cd-marke ' + ton}>{ZUSTAND_TEXT[z]}</span>
        </header>
        <div className={'cd-block ' + block.ton} role="status"><b>{block.titel}</b><span>{block.text}</span></div>
        {z === 'nicht_angelegt'
          ? <div className="cd-feld"><label htmlFor={'cd-pfad-' + g.name}>Persistenter Speicherort</label>
            <input id={'cd-pfad-' + g.name} value={pfadVon(g)} onChange={(e) => setPfade((p) => ({ ...p, [g.name]: e.target.value }))} /></div>
          : <div className="cd-pfad">Speicherort <b>{g.rootPath || '–'}</b> · Image <b>{g.image || '–'}</b></div>}
        <div className="cd-clis">
          {g.clis.map((s) => {
            const st = cliStatusText(s);
            const anmelden = s.installed && s.authentication.status !== 'authenticated';
            return <div key={s.runtime} className={'cd-cli' + (s.installed ? '' : ' aus')}>
              <div><h3>{CLI_NAME[s.runtime]}</h3><small>{CLI_KONTO[s.runtime]} · {cliMeta(s)}{s.assignedToMain ? ' · Main-Agent' : ''}</small></div>
              <div className="cd-rechts">
                <span className={'cd-anm ' + st.ton}>{st.text}</span>
                {anmelden && z !== 'nicht_angelegt' && <button type="button" className={'primary-action'} disabled={!!arbeitet || !!runtimeTerminalBlockReason(s, '')} onClick={() => setTerminal(s.runtime)}>Anmelden</button>}
                <button type="button" className="secondary-action" disabled={!zuweisungAktiv(s, !!arbeitet)} onClick={() => void zuweisen(s)}>{s.assignedToMain ? 'Zuweisung lösen' : 'Dem Main-Agenten zuweisen'}</button>
              </div>
            </div>;
          })}
        </div>
        <div className="cd-leiste">
          {a.haupt && <button type="button" className="primary-action" disabled={!hauptAktiv(g, !!arbeitet, !!pfadVon(g).trim())} onClick={() => haupt(g)}>{arbeitet ? 'Läuft …' : a.hauptText}</button>}
          {a.haupt !== 'anmelden' && <button type="button" className="secondary-action" disabled={!a.terminal} onClick={() => setTerminal((offeneAnmeldung(g)[0] ?? g.clis.find((s) => s.installed) ?? g.clis[0]).runtime)}>Login-Terminal</button>}
          <div className="cd-rest">
            <button type="button" className="secondary-action" disabled={!a.neustart} onClick={() => neustart(g)}>Neu starten</button>
            <button type="button" className="secondary-action" disabled={!a.stoppen} onClick={() => stoppen(g)}>Stoppen</button>
          </div>
        </div>
        {terminal && g.clis.some((s) => s.runtime === terminal) && <div className="cd-terminal">
          <header><span>Login-Terminal · {CLI_NAME[terminal]}</span><button type="button" className="secondary-action" onClick={() => setTerminal(null)}>Schließen</button></header>
          {terminalGrund ? <p className="cd-meldung">{terminalGrund}</p> : <AgentRuntimeTerminal runtime={terminal} />}
        </div>}
      </article>;
    })}
    {(fehler || meldung) && <p className={'cd-meldung' + (fehler ? ' fehler' : '')} role={fehler ? 'alert' : 'status'}>{fehler || meldung}</p>}
  </div>;
}
