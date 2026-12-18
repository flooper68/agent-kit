import { useEffect, useState } from 'react';
import { Signal } from './client.ts';
import { readStored } from './hooks.ts';

const HIDDEN_KEY = 'mcp-apps:hidden';
const KNOWN_KEY = 'mcp-apps:known';

const norm = (server: string) => server.trim().toLowerCase();

const readList = (key: string): string[] => {
  const raw = readStored<unknown>(key, []);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const id = norm(trimmed);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(trimmed);
  }
  return out;
};

let hiddenCache: string[] | null = null;
let knownCache: string[] | null = null;

const loadHidden = () => (hiddenCache ??= readList(HIDDEN_KEY));
const loadKnown = () => (knownCache ??= readList(KNOWN_KEY));

const writeList = (key: string, list: string[]) => {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors.
  }
};

export const mcpAppPrefsChanged = new Signal();

export function hiddenMcpAppServers(): string[] {
  return [...loadHidden()];
}

export function knownMcpAppServers(): string[] {
  return [...loadKnown()];
}

export function isMcpAppHidden(server: string): boolean {
  const id = norm(server);
  if (!id) return false;
  return loadHidden().some((entry) => norm(entry) === id);
}

export function rememberMcpAppServer(server: string): void {
  const trimmed = server.trim();
  const id = norm(trimmed);
  if (!id) return;
  const known = loadKnown();
  if (known.some((entry) => norm(entry) === id)) return;
  knownCache = [...known, trimmed].sort((a, b) => a.localeCompare(b));
  writeList(KNOWN_KEY, knownCache);
  mcpAppPrefsChanged.bump();
}

export function setMcpAppHidden(server: string, hidden: boolean): void {
  const trimmed = server.trim();
  const id = norm(trimmed);
  if (!id) return;
  rememberMcpAppServer(trimmed);
  const current = loadHidden();
  const exists = current.some((entry) => norm(entry) === id);
  if (hidden && !exists) {
    hiddenCache = [...current, trimmed].sort((a, b) => a.localeCompare(b));
    writeList(HIDDEN_KEY, hiddenCache);
    mcpAppPrefsChanged.bump();
  } else if (!hidden && exists) {
    hiddenCache = current.filter((entry) => norm(entry) !== id);
    writeList(HIDDEN_KEY, hiddenCache);
    mcpAppPrefsChanged.bump();
  }
}

/** Reactive hook for reading/toggling whether interactive apps from one MCP server are hidden. */
export function useMcpAppHidden(
  server: string
): [boolean, (hidden: boolean) => void] {
  const [, bump] = useState(0);
  useEffect(() => mcpAppPrefsChanged.subscribe(() => bump((n) => n + 1)), []);
  return [
    isMcpAppHidden(server),
    (hidden: boolean) => setMcpAppHidden(server, hidden),
  ];
}

/** Reactive list of all known & hidden MCP app servers (for Settings). */
export function useMcpAppServers(extra: string[] = []): {
  servers: string[];
  isHidden: (server: string) => boolean;
  setHidden: (server: string, hidden: boolean) => void;
} {
  const [, bump] = useState(0);
  useEffect(() => mcpAppPrefsChanged.subscribe(() => bump((n) => n + 1)), []);
  const byKey = new Map<string, string>();
  for (const name of [...loadKnown(), ...loadHidden(), ...extra]) {
    const trimmed = name.trim();
    const id = norm(trimmed);
    if (!id || id === 'agent-kit' || byKey.has(id)) continue;
    byKey.set(id, trimmed);
  }
  const servers = [...byKey.values()].sort((a, b) => a.localeCompare(b));
  return {
    servers,
    isHidden: isMcpAppHidden,
    setHidden: setMcpAppHidden,
  };
}
