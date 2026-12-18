import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  Terminal as TerminalInfo,
  TerminalClientMessage,
  TerminalServerMessage,
} from '@agent-kit/protocol';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  Columns2,
  Eraser,
  Plus,
  RotateCcw,
  SquareTerminal,
  X,
} from 'lucide-react';
import { cn } from '@agent-kit/ui';
import type { Client } from './client.ts';
import { useSignal, useStored } from './hooks.ts';
import { acceleratorOf, keysOf, matchesAccelerator } from './keys.ts';
import { IconButton } from './ui.tsx';
import { threadFolder } from './words.ts';

export const TERMINAL_TOGGLE = 'agent-kit:toggle-terminal';

const HEIGHT = { least: 140, usual: 260, most: 600 };

const terminalTheme = (dark: boolean) =>
  dark
    ? {
        background: '#131316',
        foreground: '#e5e5ea',
        cursor: '#e5e5ea',
        cursorAccent: '#131316',
        selectionBackground: 'rgba(120, 160, 255, 0.28)',
        black: '#1f1f24',
        red: '#f87171',
        green: '#4ade80',
        yellow: '#facc15',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e5e5ea',
        brightBlack: '#6b7280',
        brightRed: '#fca5a5',
        brightGreen: '#86efac',
        brightYellow: '#fde047',
        brightBlue: '#93c5fd',
        brightMagenta: '#d8b4fe',
        brightCyan: '#67e8f9',
        brightWhite: '#ffffff',
      }
    : {
        background: '#fafaf9',
        foreground: '#1c1917',
        cursor: '#1c1917',
        cursorAccent: '#fafaf9',
        selectionBackground: 'rgba(59, 130, 246, 0.2)',
        black: '#1c1917',
        red: '#dc2626',
        green: '#16a34a',
        yellow: '#ca8a04',
        blue: '#2563eb',
        magenta: '#9333ea',
        cyan: '#0891b2',
        white: '#e7e5e4',
        brightBlack: '#78716c',
        brightRed: '#ef4444',
        brightGreen: '#22c55e',
        brightYellow: '#eab308',
        brightBlue: '#3b82f6',
        brightMagenta: '#a855f7',
        brightCyan: '#06b6d4',
        brightWhite: '#ffffff',
      };

const isDark = () => document.documentElement.classList.contains('dark');
const nonMac = () => window.desktop.platform !== 'darwin';

/** One live xterm.js pane attached to a service terminal over WebSocket. */
function TerminalPane({
  client,
  terminal,
  focused,
  clearSeq,
  onExit,
  onRestart,
  onFocus,
}: {
  client: Client;
  terminal: TerminalInfo;
  focused: boolean;
  clearSeq: number;
  onExit: (id: string, code: number | null) => void;
  onRestart: (id: string) => void;
  onFocus: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const runningRef = useRef(terminal.running);
  runningRef.current = terminal.running;
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  const [conn, setConn] = useState<'connecting' | 'open' | 'reconnecting'>(
    'connecting'
  );

  useEffect(() => {
    if (clearSeq > 0) termRef.current?.clear();
  }, [clearSeq]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const xterm = new XTerm({
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.3,
      cursorBlink: true,
      scrollback: 5000,
      theme: terminalTheme(isDark()),
    });
    const fit = new FitAddon();
    xterm.loadAddon(fit);
    xterm.open(host);
    termRef.current = xterm;

    // On Linux/Windows, suppress Electron menu accelerators while xterm has focus
    // so Ctrl+C, Ctrl+W, Ctrl+R, Ctrl+L, Ctrl+K, etc. reach the shell.
    const textarea = xterm.textarea;
    const onTermFocus = () => {
      if (nonMac()) window.desktop.recordKeys(true);
    };
    const onTermBlur = () => {
      if (nonMac()) window.desktop.recordKeys(false);
    };
    textarea?.addEventListener('focus', onTermFocus);
    textarea?.addEventListener('blur', onTermBlur);

    // Let the configured terminal toggle shortcut (default Cmd/Ctrl+J) toggle
    // the drawer even while xterm has focus and menu shortcuts are suppressed.
    xterm.attachCustomKeyEventHandler((event) => {
      if (
        event.type === 'keydown' &&
        matchesAccelerator(event, acceleratorOf('toggle-terminal'), !nonMac())
      ) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent(TERMINAL_TOGGLE));
        return false;
      }
      return true;
    });

    let ws: WebSocket | null = null;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = 500;
    let sawOpen = false;

    const sendMsg = (msg: TerminalClientMessage) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };

    const syncSize = () => {
      if (!host.clientWidth || !host.clientHeight) return;
      try {
        fit.fit();
        sendMsg({ type: 'resize', cols: xterm.cols, rows: xterm.rows });
      } catch {
        // Ignore fit errors during teardown.
      }
    };

    const connect = () => {
      if (disposed) return;
      setConn(sawOpen ? 'reconnecting' : 'connecting');
      const socket = client.openTerminalSocket(terminal.id);
      ws = socket;
      socket.onopen = () => {
        if (disposed || ws !== socket) return;
        const reconnected = sawOpen;
        sawOpen = true;
        retryMs = 500;
        setConn('open');
        // Clear before replay on reconnect so scrollback is not duplicated.
        if (reconnected) xterm.reset();
        syncSize();
        if (focusedRef.current) xterm.focus();
      };
      socket.onmessage = ({ data }) => {
        if (disposed || ws !== socket) return;
        try {
          const msg = JSON.parse(String(data)) as TerminalServerMessage;
          if (msg.type === 'output') xterm.write(msg.data);
          else if (msg.type === 'exit') {
            runningRef.current = false;
            onExitRef.current(terminal.id, msg.code);
          }
        } catch {
          // Ignore malformed server frame.
        }
      };
      socket.onerror = () => {
        socket.close();
      };
      socket.onclose = () => {
        if (disposed || ws !== socket) return;
        ws = null;
        if (!runningRef.current) return;
        setConn('reconnecting');
        retryTimer = setTimeout(() => {
          retryTimer = null;
          retryMs = Math.min(retryMs * 2, 5_000);
          connect();
        }, retryMs);
      };
    };

    connect();

    const inputDisp = xterm.onData((data) => sendMsg({ type: 'input', data }));

    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(syncSize);
    });
    ro.observe(host);

    const mo = new MutationObserver(() => {
      xterm.options.theme = terminalTheme(isDark());
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });

    requestAnimationFrame(syncSize);

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      textarea?.removeEventListener('focus', onTermFocus);
      textarea?.removeEventListener('blur', onTermBlur);
      if (nonMac()) window.desktop.recordKeys(false);
      inputDisp.dispose();
      ws?.close();
      xterm.dispose();
      termRef.current = null;
    };
  }, [client, terminal.id]);

  useEffect(() => {
    if (focused) termRef.current?.focus();
  }, [focused]);

  return (
    <div
      className="terminal-pane relative flex min-h-0 min-w-0 flex-1 flex-col"
      data-terminal-id={terminal.id}
      onMouseDown={onFocus}
    >
      <div className="terminal-pad flex min-h-0 flex-1 flex-col">
        <div ref={hostRef} className="terminal-host min-h-0 flex-1" />
      </div>
      {terminal.running && conn === 'reconnecting' && (
        <div className="border-t border-border/60 bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
          Reconnecting to {client.name}…
        </div>
      )}
      {!terminal.running && (
        <div className="flex items-center justify-between border-t border-border/60 bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
          <span>
            Shell exited
            {terminal.exitCode !== null ? ` (${terminal.exitCode})` : ''}.
          </span>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-foreground hover:bg-accent"
            onClick={() => onRestart(terminal.id)}
          >
            <RotateCcw size={12} strokeWidth={1.75} />
            Restart
          </button>
        </div>
      )}
    </div>
  );
}

/** Button in thread / agent headers that toggles the terminal drawer. */
export function TerminalButton({
  open,
  onClick,
  disabled,
}: {
  open: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <IconButton
      icon={SquareTerminal}
      label={`${open ? 'Hide' : 'Show'} terminal`}
      keys={keysOf('toggle-terminal')}
      aria-expanded={open}
      data-state={open ? 'open' : undefined}
      disabled={disabled}
      onClick={onClick}
    />
  );
}

/**
 * T3 Code-style resizable bottom terminal drawer. Runs real PTY shells on the
 * thread's or agent's machine (local or remote) with multiple tabs and split view.
 */
export function TerminalDrawer({
  client,
  threadId,
  folder,
  open,
  onClose,
}: {
  client: Client;
  threadId?: string;
  folder: string;
  open: boolean;
  onClose: () => void;
}) {
  useSignal(client.changed);
  const clientState = client.state;
  const [height, setHeight] = useStored('terminal-drawer-height', HEIGHT.usual);
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [splitId, setSplitId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [clearSeq, setClearSeq] = useState<Record<string, number>>({});
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const creatingRef = useRef(false);

  const clampHeight = (h: number) =>
    Math.max(
      HEIGHT.least,
      Math.min(
        Math.min(HEIGHT.most, Math.round(window.innerHeight * 0.65)),
        Math.round(h)
      )
    );

  const openNew = useCallback(
    async (intoSplit = false) => {
      if (creatingRef.current || client.state !== 'online') return null;
      creatingRef.current = true;
      setActionError(null);
      try {
        const created = await client.call<TerminalInfo>(
          'POST',
          'terminals',
          threadId ? { thread: threadId } : { folder }
        );
        setFatalError(null);
        setTerminals((prev) => [...prev, created]);
        if (intoSplit) {
          setSplitId(created.id);
          setFocusedId(created.id);
        } else {
          setActiveId(created.id);
          setFocusedId(created.id);
        }
        return created;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Could not open a terminal.';
        setActionError(msg);
        return null;
      } finally {
        creatingRef.current = false;
      }
    },
    [client, threadId, folder]
  );

  // Load existing terminals for this thread/folder whenever the drawer opens or reconnects.
  useEffect(() => {
    if (!open) return;
    if (clientState !== 'online') {
      setFatalError(`${client.name} is offline.`);
      return;
    }
    let gone = false;
    setFatalError(null);
    setActionError(null);
    setUnsupported(false);
    const query = threadId
      ? `terminals?thread=${encodeURIComponent(threadId)}`
      : `terminals?folder=${encodeURIComponent(folder)}`;
    void client
      .call<{ terminals: TerminalInfo[] }>('GET', query)
      .then((res) => {
        if (gone) return;
        const list = res.terminals;
        setTerminals(list);
        setLoaded(true);
        if (list.length) {
          setActiveId((cur) =>
            cur && list.some((t) => t.id === cur) ? cur : list[0]!.id
          );
          setFocusedId((cur) =>
            cur && list.some((t) => t.id === cur) ? cur : list[0]!.id
          );
          setSplitId((cur) =>
            cur && list.some((t) => t.id === cur) ? cur : null
          );
        } else {
          void openNew(false);
        }
      })
      .catch((err) => {
        if (gone) return;
        const status = (err as { status?: number }).status;
        if (status === 404) {
          setUnsupported(true);
          setFatalError(
            `Update Agent Kit on ${client.name} to use the integrated terminal.`
          );
        } else {
          setFatalError(
            err instanceof Error ? err.message : 'Could not load terminals.'
          );
        }
      });
    return () => {
      gone = true;
    };
  }, [open, client, clientState, threadId, folder, openNew]);

  const closeTab = async (id: string) => {
    await client.call('DELETE', `terminals/${id}`).catch(() => {});
    const next = terminals.filter((t) => t.id !== id);
    setTerminals(next);
    setActionError(null);
    if (!next.length) {
      setActiveId(null);
      setSplitId(null);
      setFocusedId(null);
      onClose();
      return;
    }
    if (activeId === id) {
      const replacement =
        (splitId && splitId !== id ? splitId : next[0]!.id) ?? null;
      setActiveId(replacement);
      if (splitId === replacement) setSplitId(null);
      setFocusedId(replacement);
    } else if (splitId === id) {
      setSplitId(null);
      setFocusedId(activeId);
    }
  };

  const clearActive = async () => {
    const id = focusedId ?? activeId;
    if (!id) return;
    await client.call('POST', `terminals/${id}/clear`).catch(() => {});
    setClearSeq((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
  };

  const toggleSplit = async () => {
    if (splitId) {
      setSplitId(null);
      setFocusedId(activeId);
      return;
    }
    const other = terminals.find((t) => t.id !== activeId);
    if (other) {
      setSplitId(other.id);
      setFocusedId(other.id);
      return;
    }
    await openNew(true);
  };

  const handleExit = useCallback((id: string, code: number | null) => {
    setTerminals((prev) =>
      prev.map((t) =>
        t.id === id ? { ...t, running: false, exitCode: code } : t
      )
    );
  }, []);

  const handleRestart = async (id: string) => {
    const wasSplit = splitId === id;
    await client.call('DELETE', `terminals/${id}`).catch(() => {});
    setTerminals((prev) => prev.filter((t) => t.id !== id));
    await openNew(wasSplit);
  };

  if (!open) return null;

  const shownHeight = clampHeight(height);
  const primary = terminals.find((t) => t.id === activeId) ?? terminals[0];
  const secondary =
    splitId && splitId !== primary?.id
      ? terminals.find((t) => t.id === splitId)
      : undefined;
  const canCreate = clientState === 'online' && !unsupported;

  return (
    <section
      ref={drawerRef}
      aria-label="Terminal"
      className="terminal-drawer flex shrink-0 flex-col border-t border-border bg-background"
      style={{ height: shownHeight }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal"
        aria-valuenow={shownHeight}
        aria-valuemin={HEIGHT.least}
        aria-valuemax={HEIGHT.most}
        tabIndex={0}
        className="terminal-edge"
        onDoubleClick={() => setHeight(HEIGHT.usual)}
        onKeyDown={(e) => {
          const by = e.key === 'ArrowUp' ? 20 : e.key === 'ArrowDown' ? -20 : 0;
          if (!by) return;
          e.preventDefault();
          setHeight(clampHeight(shownHeight + by));
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          const box = drawerRef.current;
          if (box && e.currentTarget.hasPointerCapture(e.pointerId))
            setHeight(
              clampHeight(box.getBoundingClientRect().bottom - e.clientY)
            );
        }}
      />
      <div className="terminal-bar flex h-9 shrink-0 items-center gap-1 border-b border-border/70 px-2">
        <div
          role="tablist"
          aria-label="Terminals"
          className="flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          {terminals.map((t) => {
            const isSelected = t.id === primary?.id || t.id === secondary?.id;
            const selectTab = () => {
              if (secondary && t.id === secondary.id) {
                setFocusedId(t.id);
              } else {
                setActiveId(t.id);
                setFocusedId(t.id);
              }
            };
            return (
              <div
                key={t.id}
                role="tab"
                aria-selected={isSelected}
                tabIndex={0}
                className={cn(
                  'group flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition-colors',
                  isSelected
                    ? 'bg-accent text-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                )}
                onClick={selectTab}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectTab();
                  }
                }}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    t.running ? 'bg-emerald-500' : 'bg-muted-foreground/50'
                  )}
                />
                <span className="max-w-[140px] truncate">{t.title}</span>
                <button
                  type="button"
                  aria-label={`Close ${t.title}`}
                  className="ml-0.5 rounded p-0.5 text-muted-foreground hover:bg-background/70 hover:text-foreground"
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeTab(t.id);
                  }}
                >
                  <X size={11} strokeWidth={1.75} />
                </button>
              </div>
            );
          })}
        </div>
        <IconButton
          icon={Plus}
          size={14}
          label="New terminal"
          className="h-7 w-7 shrink-0"
          disabled={!canCreate}
          onClick={() => void openNew(false)}
        />
        <span className="ml-auto hidden truncate px-2 text-[11px] text-muted-foreground sm:inline">
          {client.name} · {threadFolder({ folder, ownFolder: false })}
        </span>
        <IconButton
          icon={Columns2}
          size={14}
          label={secondary ? 'Close split terminal' : 'Split terminal'}
          data-state={secondary ? 'open' : undefined}
          className="h-7 w-7 shrink-0"
          disabled={!canCreate}
          onClick={() => void toggleSplit()}
        />
        <IconButton
          icon={Eraser}
          size={14}
          label="Clear terminal"
          className="h-7 w-7 shrink-0"
          disabled={!primary}
          onClick={() => void clearActive()}
        />
        <IconButton
          icon={X}
          size={14}
          label="Hide terminal"
          keys={keysOf('toggle-terminal')}
          className="h-7 w-7 shrink-0"
          onClick={onClose}
        />
      </div>
      {actionError && (
        <div
          role="alert"
          className="flex items-center justify-between border-b border-border/70 bg-destructive/10 px-3 py-1 text-xs text-destructive-text"
        >
          <span className="truncate">{actionError}</span>
          <button
            type="button"
            aria-label="Dismiss terminal error"
            className="ml-2 rounded p-0.5 hover:bg-background/50"
            onClick={() => setActionError(null)}
          >
            <X size={12} strokeWidth={1.75} />
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {fatalError && !primary ? (
          <div className="flex flex-1 items-center justify-center px-4 text-xs text-muted-foreground">
            {fatalError}
          </div>
        ) : primary ? (
          <>
            <TerminalPane
              key={primary.id}
              client={client}
              terminal={primary}
              focused={focusedId === primary.id}
              clearSeq={clearSeq[primary.id] ?? 0}
              onExit={handleExit}
              onRestart={(id) => void handleRestart(id)}
              onFocus={() => setFocusedId(primary.id)}
            />
            {secondary && (
              <div className="flex min-h-0 min-w-0 flex-1 border-l border-border">
                <TerminalPane
                  key={secondary.id}
                  client={client}
                  terminal={secondary}
                  focused={focusedId === secondary.id}
                  clearSeq={clearSeq[secondary.id] ?? 0}
                  onExit={handleExit}
                  onRestart={(id) => void handleRestart(id)}
                  onFocus={() => setFocusedId(secondary.id)}
                />
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
            {loaded ? 'No terminal open.' : 'Opening terminal…'}
          </div>
        )}
      </div>
    </section>
  );
}
