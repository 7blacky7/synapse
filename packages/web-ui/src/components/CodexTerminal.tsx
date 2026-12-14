import { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  closeTerminalSession,
  createTerminalSession,
  resizeTerminalSession,
  sendTerminalInput,
  streamTerminalSession,
  type AgentRuntimeName,
  type TerminalSessionHandle,
} from '../api/agent-runtime';
import { planeWiederverbindung, sitzungFehlt } from './terminal-wiederverbinden';
// P29-T15: Terminal je CLI im gemeinsamen Container (agy laeuft ueber das Terminal der claude-Runtime, Transport siehe cli-terminal-logik).
import type { ContainerTerminal, LoginId, TerminalCli } from './cli-terminal-logik';
import '../codex-runtime.css';

const terminalMeta: Record<TerminalCli, {
  label: string;
  homeLabel: string;
  initialOutput: string;
  loginCommand: string;
  loginHint: string;
}> = {
  codex: {
    label: 'Codex CLI',
    homeLabel: 'Codex-HOME',
    initialOutput: 'Echtes Codex PTY-Terminal · Ausgabe über SSE\nVerbindung wird automatisch aufgebaut.\n',
    loginCommand: 'codex login --device-auth',
    loginHint: 'Den angezeigten Browser-/Gerätefluss abschließen. Das HOME-Verzeichnis überlebt einen Container-Recreate.',
  },
  claude: {
    label: 'Claude Code',
    homeLabel: 'Claude-HOME',
    initialOutput: 'Echtes Claude-Code PTY-Terminal · Ausgabe über SSE\nVerbindung wird automatisch aufgebaut.\n',
    loginCommand: 'claude auth login',
    loginHint: 'Den interaktiven Account-/OAuth-Login abschließen. Das HOME-Verzeichnis überlebt einen Container-Recreate.',
  },
  agy: {
    label: 'Antigravity',
    homeLabel: 'Antigravity-Konto (HOME)',
    initialOutput: 'Echtes Antigravity PTY-Terminal im gemeinsamen CLI-Container · Ausgabe über SSE\nVerbindung wird automatisch aufgebaut.\n',
    loginCommand: 'agy login',
    loginHint: 'Den angezeigten Anmeldefluss abschließen; danach zeigt die Zeile Antigravity den Anmeldestatus (agy login --status). Das HOME-Verzeichnis überlebt einen Container-Recreate.',
  },
};

type TerminalState = 'closed' | 'connecting' | 'connected' | 'offline' | 'error';

function writeLine(terminal: Terminal | null, value: string) {
  terminal?.writeln(value.replace(/\n/g, '\r\n'));
}

export function AgentRuntimeTerminal({ runtime = 'codex', cli, container }: { runtime?: AgentRuntimeName; cli?: TerminalCli; container?: ContainerTerminal }) {
  // cli waehlt Titel und Login-Kommando (z. B. agy); runtime ist der Transport (Runtime-Terminal im selben Container).
  const basisMeta = terminalMeta[cli ?? runtime];
  // Gemeinsamer Container: neutrale Beschriftung (Titel 'Terminal · <Container>'), Login-Kommando je CLI aus einer Auswahl (User 14.12.).
  const meta = container ? { ...basisMeta, label: container.titel, homeLabel: 'HOME',
    initialOutput: 'Echtes PTY-Terminal im Container · Ausgabe über SSE\nVerbindung wird automatisch aufgebaut.\n',
    loginHint: 'Den Login der gewählten CLI abschließen. Das HOME-Verzeichnis überlebt einen Container-Recreate.' } : basisMeta;
  const [loginWahl, setLoginWahl] = useState<LoginId>(container?.auswahl ?? cli ?? runtime);
  useEffect(() => { if (container?.auswahl) setLoginWahl(container.auswahl); }, [container?.auswahl]);
  const loginBefehl = container ? (container.logins.find((l) => l.id === loginWahl)?.befehl ?? meta.loginCommand) : meta.loginCommand;
  const [sessionId, setSessionId] = useState('');
  const [state, setState] = useState<TerminalState>('closed');
  const [fullscreen, setFullscreen] = useState(false);
  const terminalHostRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const sessionRef = useRef<TerminalSessionHandle | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const connectInFlightRef = useRef(false);
  const inputQueueRef = useRef<Promise<void>>(Promise.resolve());
  const resizeTimerRef = useRef<number | null>(null);
  // P30-T12: Eingaben gehen nur an eine verbundene Sitzung; Streamabbruch -> automatische Wiederverbindung statt Fehlerstapel.
  const verbundenRef = useRef(false);
  const verbundenSeitRef = useRef<number | null>(null);
  const versuchRef = useRef(0);
  const neuTimerRef = useRef<number | null>(null);
  const neuVerbindenRef = useRef<((grund: string) => void) | null>(null);
  const connectRef = useRef<(() => Promise<void>) | null>(null);

  const sendRawInput = useCallback((data: string) => {
    const active = sessionRef.current;
    // Vor dem Verbindungsaufbau (z. B. Terminal-Antworten von xterm) nichts an eine alte oder noch fehlende Sitzungs-ID senden.
    if (!active || !data || !verbundenRef.current) return;
    inputQueueRef.current = inputQueueRef.current
      .catch(() => undefined)
      .then(() => sendTerminalInput(active, data))
      .catch((error) => {
        if (sessionRef.current !== active) return; // Sitzung inzwischen ersetzt
        const text = error instanceof Error ? error.message : String(error);
        if (sitzungFehlt(text)) { verbundenRef.current = false; neuVerbindenRef.current?.('Sitzung beim Server nicht mehr vorhanden'); return; }
        writeLine(terminalRef.current, '\r\n[eingabefehler] ' + text);
      });
  }, []);

  const fitAndResize = useCallback(() => {
    const terminal = terminalRef.current;
    const fitAddon = fitAddonRef.current;
    if (!terminal || !fitAddon) return;
    try {
      fitAddon.fit();
    } catch {
      return;
    }
    const active = sessionRef.current;
    if (!active) return;
    if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current);
    resizeTimerRef.current = window.setTimeout(() => {
      void resizeTerminalSession(active, terminal.cols, terminal.rows).catch(() => undefined);
    }, 80);
  }, []);

  useEffect(() => {
    const host = terminalHostRef.current;
    if (!host) return;

    const styles = getComputedStyle(document.documentElement);
    const accent = styles.getPropertyValue('--accent').trim() || '#ff6a00';
    const success = styles.getPropertyValue('--success').trim() || '#50c997';
    const terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      convertEol: false,
      fontFamily: '"IBM Plex Mono", "SFMono-Regular", Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.35,
      scrollback: 5000,
      theme: {
        background: '#0a0c0e',
        foreground: '#d7dadc',
        cursor: accent,
        cursorAccent: '#0a0c0e',
        selectionBackground: accent + '45',
        black: '#0a0c0e',
        red: '#ef7777',
        green: success,
        yellow: '#ffb020',
        blue: '#74a7ff',
        magenta: '#c78cff',
        cyan: '#55c7d8',
        white: '#d7dadc',
        brightBlack: '#747b82',
        brightWhite: '#ffffff',
      },
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(host);
    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    terminal.write(meta.initialOutput.replace(/\n/g, '\r\n'));
    const dataSubscription = terminal.onData(sendRawInput);
    const observer = new ResizeObserver(() => fitAndResize());
    observer.observe(host);
    requestAnimationFrame(() => {
      fitAndResize();
      terminal.focus();
    });

    return () => {
      observer.disconnect();
      dataSubscription.dispose();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
      if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current);
    };
  }, []);

  const disconnect = useCallback(async () => {
    verbundenRef.current = false;
    if (neuTimerRef.current !== null) { window.clearTimeout(neuTimerRef.current); neuTimerRef.current = null; }
    abortRef.current?.abort();
    abortRef.current = null;
    const active = sessionRef.current;
    sessionRef.current = null;
    setSessionId('');
    setState('closed');
    if (active) await closeTerminalSession(active).catch(() => undefined);
  }, []);

  const connect = useCallback(async () => {
    if (connectInFlightRef.current) return;
    connectInFlightRef.current = true;
    await disconnect();
    setState('connecting');
    writeLine(terminalRef.current, '\r\n[verbinden] Echte PTY-Session wird geöffnet …');
    try {
      const terminal = terminalRef.current;
      const nextSession = await createTerminalSession(runtime, {
        cols: terminal?.cols || 120,
        rows: terminal?.rows || 34,
        command: '/bin/bash',
      });
      const controller = new AbortController();
      sessionRef.current = nextSession;
      abortRef.current = controller;
      setSessionId(nextSession.sessionId);
      void streamTerminalSession(nextSession, {
        onConnected: () => {
          if (sessionRef.current !== nextSession) return;
          verbundenRef.current = true;
          verbundenSeitRef.current = Date.now();
          setState('connected');
          writeLine(terminalRef.current, '[verbunden] Persistentes ' + meta.homeLabel + ' ist eingebunden.');
          terminalRef.current?.focus();
          fitAndResize();
        },
        onOutput: (data) => { if (sessionRef.current === nextSession) terminalRef.current?.write(data); },
        onExit: () => {
          if (sessionRef.current !== nextSession) return;
          verbundenRef.current = false;
          setState('offline');
          writeLine(terminalRef.current, '\r\n[beendet] Terminalprozess wurde geschlossen.');
        },
        onError: (message) => {
          if (sessionRef.current !== nextSession) return;
          verbundenRef.current = false;
          neuVerbindenRef.current?.(message);
        },
      }, controller.signal).catch((error) => {
        if (controller.signal.aborted || sessionRef.current !== nextSession) return;
        verbundenRef.current = false;
        neuVerbindenRef.current?.('Stream: ' + (error instanceof Error ? error.message : String(error)));
      });
    } catch (error) {
      setState('error');
      writeLine(terminalRef.current, '[fehler] ' + (error instanceof Error ? error.message : String(error)));
    } finally {
      connectInFlightRef.current = false;
    }
  }, [disconnect, fitAndResize, meta.homeLabel, runtime]);

  const neuVerbinden = useCallback((grund: string) => {
    if (neuTimerRef.current !== null || connectInFlightRef.current) return;
    const plan = planeWiederverbindung({ versuche: versuchRef.current, verbundenSeit: verbundenSeitRef.current, jetzt: Date.now() });
    if (plan.aktion === 'aufgeben') {
      versuchRef.current = plan.versuche;
      setState('error');
      writeLine(terminalRef.current, '\r\n[fehler] ' + grund + ' – automatische Wiederverbindung gescheitert, bitte „Erneut verbinden“.');
      return;
    }
    versuchRef.current = plan.versuch;
    setState('connecting');
    writeLine(terminalRef.current, '\r\n[verbindung unterbrochen] ' + grund + ' – verbinde neu (' + plan.versuch + '/2) …');
    neuTimerRef.current = window.setTimeout(() => { neuTimerRef.current = null; void connectRef.current?.(); }, plan.wartenMs);
  }, []);
  neuVerbindenRef.current = neuVerbinden;
  connectRef.current = connect;

  useEffect(() => {
    terminalRef.current?.reset();
    terminalRef.current?.write(meta.initialOutput.replace(/\n/g, '\r\n'));
    void connect();
    return () => {
      void disconnect();
    };
  }, [runtime, cli, container?.titel]);

  useEffect(() => {
    requestAnimationFrame(() => {
      fitAndResize();
      terminalRef.current?.focus();
    });
  }, [fullscreen, fitAndResize]);

  const pasteClipboard = async () => {
    terminalRef.current?.focus();
    try {
      const value = await navigator.clipboard.readText();
      if (value) sendRawInput(value);
    } catch {
      writeLine(terminalRef.current, '\r\n[zwischenablage] Browserzugriff blockiert – Terminal anklicken und Strg+V drücken.');
    }
  };

  const startLogin = () => {
    terminalRef.current?.focus();
    if (state === 'connected') sendRawInput(loginBefehl + '\r');
  };

  return <section className={'codex-terminal' + (fullscreen ? ' fullscreen' : '')}>
    <header>
      <div><i className={state} /><span><strong title={container?.name}>{meta.label}</strong><small>{state === 'connected' ? 'PTY verbunden · direkte Tastatureingabe' : state}</small></span></div>
      <nav>
        <button type="button" onClick={() => { terminalRef.current?.clear(); terminalRef.current?.focus(); }}>Clear</button>
        <button type="button" disabled={state === 'connecting'} onClick={() => void connect()}>{state === 'connecting' ? 'Verbindet …' : sessionId ? 'Reconnect' : 'Erneut verbinden'}</button>
        <button type="button" onClick={() => setFullscreen((value) => !value)}>{fullscreen ? 'Fenster' : 'Vollbild'}</button>
        <button type="button" onClick={() => void disconnect()}>×</button>
      </nav>
    </header>
    <div className="codex-terminal-guide">
      <span>Interaktiver Login</span>
      {container && <select aria-label="CLI für den Login" value={loginWahl} onChange={(e) => setLoginWahl(e.target.value as LoginId)}>{container.logins.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select>}
      <b>{loginBefehl}</b>
      <small>{meta.loginHint}</small>
      <button type="button" disabled={state !== 'connected'} onClick={startLogin}>Login starten</button>
    </div>
    <div className="codex-terminal-screen" ref={terminalHostRef} onMouseDown={() => terminalRef.current?.focus()} />
    <footer className="codex-terminal-inputbar">
      <span>Terminal anklicken · Pfeiltasten, Enter, Tab und Strg-Kombinationen werden direkt übertragen</span>
      <button type="button" disabled={state !== 'connected'} onClick={() => void pasteClipboard()}>Einfügen</button>
    </footer>
  </section>;
}

export function CodexTerminal() {
  return <AgentRuntimeTerminal runtime="codex" />;
}
