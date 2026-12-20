/**
 * Neuer Inhalt des Dialogs „Container hinzufuegen“ (Produkt-Schalter anbindungen_container_ansicht, Standard AUS; AUS = alte Ansicht
 * mit AgentRuntimeControl je CLI). Muster wie der API-Dialog (.ad2-*): Startzustand = nur Name und Status je Container, ein Klick
 * oeffnet dessen Details (Akkordeon, immer nur EIN Container offen, Esc oder erneuter Klick schliesst). Ein gemeinsamer Container ist
 * EINE Karte mit seinen CLIs; genau eine Aktionsleiste. Daten und Aktionen: vorhandene Runtime-Routen (api/agent-runtime.ts).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  assignMainAgentRuntime, configureAgentRuntime, controlAgentRuntime, getAgentRuntimeStatus,
  type AgentRuntimeName, type AgentRuntimeStatus,
} from '../../api/agent-runtime';
import { starteNeu, ladeCliContainerZustand } from '../../api/anbindungen';
import { AgentRuntimeTerminal } from '../../components/CodexTerminal';
import { runtimeTerminalBlockReason } from '../../components/runtime-feedback';
import {
  CLI_KONTO, CLI_NAME, ZUSTAND_TEXT, aktionen, cliMeta, cliStatusText, containerZustand, gruppiereContainer, hauptAktiv,
  offeneInstallation, zuweisungAktiv, zustandTon, zustandsblock, type ContainerGruppe,
} from './container-dialog-logik';
// P29-T12: immer eine Zeile fuer den gemeinsamen CLI-Container (synapse-runtime-cli) mit Zustand, genau einer Hauptaktion und Debug-Zeile.
import { CliContainerZeile } from './CliContainerZeile';
// P29-T17: Kontingent je CLI unter der CLI-Zeile (nur gemeinsamer Container, Schalter cli_kontingent_anzeige).
import { KontingentZeile } from './KontingentZeile';
import { CLI_CONTAINER_NAME, agyZeile, stumm, type CliLadeStand } from './cli-container-logik';
// P29-T15: Login-Terminal je CLI (Claude Code, Codex CLI, Antigravity) im Container; Titel und Login-Kommando je CLI, agy ueber das claude-Runtime-Terminal.
import { LOGIN_AUSWAHL, TERMINAL_TRANSPORT, agyAnsicht, ersteOffeneAnmeldung, geprueftText, loginKnopf, terminalGehoert, terminalTitel, type TerminalCli } from '../../components/cli-terminal-logik';
import './api-dialog.css';
import './container-dialog.css';

const RUNTIMES: AgentRuntimeName[] = ['claude', 'codex'];
const CLI_LEER: CliLadeStand = { antwort: null, fehler: null, laedt: false };
const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function ContainerDialog({ onGeaendert, project }: { onGeaendert?: () => void; project?: string }) {
  const [staende, setStaende] = useState<Array<AgentRuntimeStatus | null>>([null, null]);
  const [pfade, setPfade] = useState<Record<string, string>>({});
  const [arbeitet, setArbeitet] = useState('');
  const [fehler, setFehler] = useState('');
  const [meldung, setMeldung] = useState('');
  const [terminal, setTerminal] = useState<TerminalCli | null>(null);
  /** Akkordeon: Name des offenen Containers (immer nur einer). */
  const [offen, setOffen] = useState<string | null>(null);
  /** P29-T12: Zustand des gemeinsamen CLI-Containers (Server liest, nichts wird abgeleitet). */
  const [cliStand, setCliStand] = useState<CliLadeStand & { project?: string; manuellFehlgeschlagen?: boolean }>(CLI_LEER);
  const anfrage = useRef<{ project?: string; neu: boolean } | null>(null);
  const cli = cliStand.project === project ? cliStand : CLI_LEER;
  const ladeCli = useCallback(async (neu = false) => {
    const laufend = anfrage.current;
    if (laufend && laufend.project === project && (!neu || laufend.neu)) return;
    const abruf = { project, neu };
    anfrage.current = abruf;
    setCliStand(v => {
      const bisher = v.project === project ? v : CLI_LEER;
      return { ...bisher, project, laedt: neu || !bisher.antwort, manuellFehlgeschlagen: false };
    });
    const r = await ladeCliContainerZustand(project ?? '', neu);
    // Ein überholter Hintergrundabruf darf den Stand eines manuellen Abrufs nicht überschreiben.
    if (anfrage.current !== abruf) return;
    anfrage.current = null;
    setCliStand(v => ({
      project, antwort: r.antwort ?? (r.fehler && !stumm(r.fehler) && v.project === project ? v.antwort : null),
      fehler: r.fehler, laedt: false, manuellFehlgeschlagen: neu && !!r.fehler && !stumm(r.fehler),
    }));
  }, [project]);
  useEffect(() => {
    void ladeCli();
    const t = window.setInterval(() => void ladeCli(), 15000);
    return () => { window.clearInterval(t); anfrage.current = null; };
  }, [ladeCli]);

  const laden = useCallback(async () => {
    const neu = await Promise.all(RUNTIMES.map((r) => getAgentRuntimeStatus(r).catch((e) => { setFehler(text(e)); return null; })));
    setStaende(neu);
  }, []);
  useEffect(() => {
    void laden();
    const t = window.setInterval(() => void laden(), 4000);
    return () => window.clearInterval(t);
  }, [laden]);

  /** P29-T15: Anmeldestatus von Antigravity nur fuer den gemeinsamen Container (Server liest `agy login --status`). */
  const agyFuer = (g: ContainerGruppe) => g.name === CLI_CONTAINER_NAME ? cli.antwort?.agy_anmeldung : undefined;
  const gruppen = gruppiereContainer(staende);
  const pfadVon = (g: ContainerGruppe) => pfade[g.name] ?? g.rootPath;

  const tue = async (label: string, fn: () => Promise<unknown>) => {
    setArbeitet(label); setFehler(''); setMeldung('');
    try { await fn(); setMeldung(label + ' abgeschlossen.'); await laden(); await ladeCli(); onGeaendert?.(); }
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
    else if (a.haupt === 'anmelden') setTerminal(ersteOffeneAnmeldung(g, agyFuer(g)));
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

  /** P29-T12: Anlegen des gemeinsamen CLI-Containers. Das Image wird VOR dem Anlegen am Zielhost erneut geprueft (kein Pull, kein Build). */
  const cliPfad = pfade[CLI_CONTAINER_NAME] ?? staende.find((s) => s?.rootPath)?.rootPath ?? '';
  const cliAnlegen = () => tue('Einrichtung', async () => {
    const frisch = await ladeCliContainerZustand(project ?? '');
    if (frisch.antwort?.image.zustand !== 'vorhanden' || !frisch.antwort.aktionen.anlegen) throw new Error('Das Image ist am Zielhost nicht bestätigt vorhanden. Bitte erneut prüfen.');
    const bild = frisch.antwort.image.name;
    if (!cliPfad.trim()) throw new Error('Bitte einen persistenten Speicherort angeben.');
    for (const s of staende) {
      if (!s) continue;
      await configureAgentRuntime(s.runtime, { rootPath: cliPfad.trim(), ...(bild ? { image: bild } : s.image ? { image: s.image } : {}) });
      await controlAgentRuntime(s.runtime, 'setup');
    }
  });
  const cliStarten = () => {
    const s = staende.find((x) => x);
    if (s) void tue('Start', () => controlAgentRuntime(s.runtime, 'start'));
  };

  const terminalStatus = staende.find((s) => s?.runtime === (terminal ? TERMINAL_TRANSPORT[terminal] : null)) ?? null;
  const terminalGrund = terminal ? runtimeTerminalBlockReason(terminalStatus, arbeitet) : null;

  return <div className="ad2 cd2">
    {!gruppen.length && <p className="ad2-klein" role="status">Stand wird geladen …</p>}
    {!gruppen.some((g) => g.name === CLI_CONTAINER_NAME) && <CliContainerZeile stand={cli} offen={offen === CLI_CONTAINER_NAME} onToggle={() => setOffen(offen === CLI_CONTAINER_NAME ? null : CLI_CONTAINER_NAME)}
      pfad={cliPfad} onPfad={(v) => setPfade((p) => ({ ...p, [CLI_CONTAINER_NAME]: v }))} arbeitet={!!arbeitet} onAnlegen={() => void cliAnlegen()} onStarten={cliStarten} onErneut={() => void ladeCli(true)} />}
    {gruppen.map((g) => {
      const z = containerZustand(g);
      const ton = zustandTon(z);
      const block = zustandsblock(g);
      const a = aktionen(g, !!arbeitet);
      const auf = offen === g.name;
      return <section key={g.name} className={'ad2-anbieter' + (auf ? ' auf' : '')} data-container={g.name} data-zustand={z}
        onKeyDown={(e) => { if (e.key === 'Escape' && auf) { e.stopPropagation(); setOffen(null); } }}>
        <button type="button" className="ad2-kopf" aria-expanded={auf} aria-controls={'cd2-' + g.name} onClick={() => setOffen(auf ? null : g.name)}>
          <span className="ad2-kuerzel" aria-hidden="true">CLI</span>
          <span className="ad2-name"><strong>{g.name}</strong><small>{g.clis.map((s) => CLI_NAME[s.runtime]).join(' · ')}</small></span>
          <span className={'ad2-punkt ' + (ton === 'ok' ? 'ok' : ton === 'leer' ? '' : 'warn')}>{ZUSTAND_TEXT[z]}</span>
          <span className="ad2-pfeil" aria-hidden="true" />
        </button>
        <div className="ad2-klappe" id={'cd2-' + g.name}><div className="ad2-klappe-innen">
          {auf && <div className="ad2-inhalt">
            <div className={'cd-block ' + block.ton} role="status"><b>{block.titel}</b><span>{block.text}</span></div>
            {z === 'nicht_angelegt'
              ? <div className="cd2-feld"><label htmlFor={'cd2-pfad-' + g.name}>Persistenter Speicherort</label>
                <div className="ad2-eingabe"><input id={'cd2-pfad-' + g.name} value={pfadVon(g)} onChange={(e) => setPfade((p) => ({ ...p, [g.name]: e.target.value }))} /></div></div>
              : <p className="ad2-klein">Speicherort <code>{g.rootPath || '–'}</code> · Image <code>{g.image || '–'}</code></p>}
            <div className="cd2-clis">
              {g.clis.map((s) => {
                const st = cliStatusText(s);
                // P29-T15: Knopf und Hervorhebung der Anmeldung kommen aus loginKnopf (cli-terminal-logik).
                return <div key={s.runtime} className="ad2-reihe cd2-cli">
                  <span><b>{CLI_NAME[s.runtime]}</b><br /><small>{CLI_KONTO[s.runtime]} · {cliMeta(s)}{s.assignedToMain ? ' · Main-Agent' : ''} · <span className={'cd-anm ' + st.ton}>{st.text}</span></small>{g.name === CLI_CONTAINER_NAME && (s.runtime === 'claude' || s.runtime === 'codex') && <KontingentZeile k={cli.antwort?.kontingent} runtime={s.runtime} debug={s.runtime === 'codex'} />}</span>
                  <span className="ad2-knoepfe">
                    {g.name === CLI_CONTAINER_NAME && (s.runtime === 'claude' || s.runtime === 'codex') && cli.antwort?.kontingent?.status === 'aktiv' && <button type="button" className="ad2-zweit" data-aktualisieren={s.runtime} disabled={!!arbeitet || cli.laedt} aria-label={'Kontingent für ' + CLI_NAME[s.runtime] + ' aktualisieren'} title="Liest die Kontingente im gemeinsamen CLI-Container erneut." onClick={() => void ladeCli(true)}>{cli.laedt ? 'Prüft …' : 'Aktualisieren'}</button>}
                    {(() => {
                      const lk = loginKnopf(s.installed, s.authentication.status, z);
                      return lk.sichtbar && <button type="button" className={lk.primaer ? 'ad2-primaer' : 'ad2-zweit'} disabled={!!arbeitet || !lk.aktiv || !!runtimeTerminalBlockReason(s, '')} title={lk.hinweis ?? undefined} onClick={() => setTerminal(s.runtime)}>{lk.text}</button>;
                    })()}
                    <button type="button" className="ad2-zweit" disabled={!zuweisungAktiv(s, !!arbeitet)} onClick={() => void zuweisen(s)}>{s.assignedToMain ? 'Zuweisung lösen' : 'Dem Main-Agenten zuweisen'}</button>
                  </span>
                </div>;
              })}
            </div>
            {g.name === CLI_CONTAINER_NAME && cli.antwort && (() => {
              const ag = agyAnsicht(cli.antwort.agy_anmeldung, z, cli.antwort.schalter.an);
              return <div className="ad2-reihe cd2-cli">
                <span><b>Antigravity</b><br /><small>Antigravity-Konto{cli.antwort.agy.bereit === false ? ' · ' + agyZeile(cli.antwort.agy) : ''} · <span className={'cd-anm ' + ag.ton}>{ag.text}</span>{geprueftText(cli.antwort.agy_anmeldung_geprueft_am) ? ' · ' + geprueftText(cli.antwort.agy_anmeldung_geprueft_am) : ''}</small><KontingentZeile k={cli.antwort.kontingent} runtime="agy" /></span>
                <span className="ad2-knoepfe">
                  <button type="button" className="ad2-zweit" disabled={!!arbeitet || cli.laedt} onClick={() => void ladeCli(true)}>{cli.laedt ? 'Prüft …' : 'Erneut prüfen'}</button>
                  {ag.knopf && <button type="button" className={ag.primaer ? 'ad2-primaer' : 'ad2-zweit'} disabled={!!arbeitet || !ag.aktiv || !!runtimeTerminalBlockReason(staende.find((s) => s?.runtime === 'claude') ?? null, '')} title={ag.hinweis ?? undefined} onClick={() => setTerminal('agy')}>{ag.knopf}</button>}
                </span>
              </div>;
            })()}
            <div className="ad2-reihe cd2-leiste">
              <span className="ad2-knoepfe">
                {a.haupt && <button type="button" className="ad2-primaer" disabled={!hauptAktiv(g, !!arbeitet, !!pfadVon(g).trim())} onClick={() => haupt(g)}>{arbeitet ? 'Läuft …' : a.hauptText}</button>}
                {a.haupt !== 'anmelden' && <button type="button" className="ad2-zweit" disabled={!a.terminal} onClick={() => setTerminal(ersteOffeneAnmeldung(g, agyFuer(g)))}>Login-Terminal</button>}
              </span>
              <span className="ad2-knoepfe">
                <button type="button" className="ad2-zweit" disabled={!a.neustart} onClick={() => neustart(g)}>Neu starten</button>
                <button type="button" className="ad2-zweit" disabled={!a.stoppen} onClick={() => stoppen(g)}>Stoppen</button>
              </span>
            </div>
            {terminal && terminalGehoert(g, terminal) && <div className="cd2-terminal">
              <div className="ad2-reihe"><b title={g.name}>{terminalTitel(g, terminal)}</b><button type="button" className="ad2-link" onClick={() => { setTerminal(null); void ladeCli(true); }}>Schließen</button></div>
              {terminalGrund ? <p className="ad2-rueck fehler">{terminalGrund}</p> : <AgentRuntimeTerminal runtime={TERMINAL_TRANSPORT[terminal]} cli={terminal}
                container={g.name === CLI_CONTAINER_NAME ? { titel: terminalTitel(g, terminal), logins: LOGIN_AUSWAHL, auswahl: terminal, name: g.name } : undefined} />}
            </div>}
          </div>}
        </div></div>
      </section>;
    })}
    {cliStand.project === project && cliStand.manuellFehlgeschlagen && gruppen.some(g => g.name === CLI_CONTAINER_NAME) &&
      <p className="ad2-rueck fehler" role="alert">Kontingent konnte nicht aktualisiert werden. Bitte erneut versuchen.</p>}
    {(fehler || meldung) && <p className={'ad2-rueck ' + (fehler ? 'fehler' : 'ok')} role={fehler ? 'alert' : 'status'}>{fehler || meldung}</p>}
  </div>;
}
