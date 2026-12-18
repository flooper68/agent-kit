import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { SshHost } from '../shared.ts';

const MAX_INCLUDE_DEPTH = 4;
const MAX_INCLUDE_FILES = 64;
const MAX_CONFIG_BYTES = 256 * 1024;

export interface ParsedSshTarget {
  /** Safe `[user@]host` destination argument passed after `--` to `ssh`. */
  destination: string;
  /** Optional explicit SSH port parsed from `:port` suffix. */
  port?: number;
  /** Normalized display/storage form. */
  canonical: string;
}

const SAFE_PART = /^[A-Za-z0-9._+-]+$/;
const SAFE_HOST = /^[A-Za-z0-9._-]+$/;
const SAFE_IPV6 = /^[0-9A-Fa-f:]+(?:%[A-Za-z0-9._-]+)?$/;

const parsePort = (raw: string): number | undefined => {
  if (!/^\d{1,5}$/.test(raw)) return undefined;
  const port = Number(raw);
  return port >= 1 && port <= 65535 ? port : undefined;
};

/** Expands leading `~/` against the user's home directory. */
const expandHome = (value: string, home: string) =>
  value === '~'
    ? home
    : value.startsWith('~/')
      ? join(home, value.slice(2))
      : value;

/** Strips an unquoted `#` comment from a line of `~/.ssh/config`. */
const stripComment = (line: string): string => {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') quoted = !quoted;
    else if (ch === '#' && !quoted) return line.slice(0, i);
  }
  return line;
};

/** Splits an SSH config line into keyword and remaining arguments. */
const parseDirective = (raw: string): [string, string] | null => {
  const line = stripComment(raw).trim();
  if (!line) return null;
  const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.+)$/.exec(line);
  if (!match) return null;
  return [match[1]!.toLowerCase(), match[2]!.trim()];
};

/** Splits whitespace-separated tokens, respecting double quotes. */
const splitTokens = (value: string): string[] => {
  const tokens: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && /\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
};

const unquote = (value: string) =>
  value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : value;

/** Matches a simple filename glob supporting `*` and `?`. */
const matchesGlob = (name: string, pattern: string): boolean => {
  const collapsed = pattern.replace(/\*+/g, '*');
  const escaped = collapsed.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(
    `^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`
  );
  return regex.test(name);
};

/** Resolves an OpenSSH `Include` pattern relative to `~/.ssh`. */
const resolveIncludes = (
  pattern: string,
  sshDir: string,
  home: string
): string[] => {
  const expanded = expandHome(pattern, home);
  const full = isAbsolute(expanded) ? expanded : resolve(sshDir, expanded);
  if (!/[*?]/.test(full)) return [full];
  const parent = dirname(full);
  const base = basename(full);
  if (/[*?]/.test(parent)) return [];
  try {
    return readdirSync(parent)
      .filter((name) => !name.startsWith('.') && matchesGlob(name, base))
      .sort()
      .map((name) => join(parent, name));
  } catch {
    return [];
  }
};

/** Shared OpenSSH config line parser used by both text and file-based readers. */
const applyConfigLines = (
  text: string,
  merged: Map<string, SshHost>,
  onInclude?: (patterns: string[]) => void
) => {
  let active: SshHost[] = [];
  for (const line of text.split(/\r?\n/)) {
    const directive = parseDirective(line);
    if (!directive) continue;
    const [key, rawValue] = directive;

    if (key === 'include') {
      onInclude?.(splitTokens(rawValue));
      continue;
    }
    if (key === 'host') {
      active = [];
      for (const pattern of splitTokens(rawValue)) {
        if (
          !pattern ||
          /[*?!]/.test(pattern) ||
          pattern.startsWith('-') ||
          !SAFE_HOST.test(pattern)
        ) {
          continue;
        }
        let host = merged.get(pattern);
        if (!host) {
          host = { alias: pattern };
          merged.set(pattern, host);
        }
        active.push(host);
      }
      continue;
    }
    if (key === 'match') {
      active = [];
      continue;
    }
    if (!active.length) continue;

    const value = unquote(rawValue);
    if (key === 'hostname' && value) {
      for (const h of active) h.hostName ??= value;
    } else if (key === 'user' && value) {
      for (const h of active) h.user ??= value;
    } else if (key === 'port') {
      const port = parsePort(value);
      if (port !== undefined) {
        for (const h of active) h.port ??= port;
      }
    }
  }
};

/** Parses OpenSSH config text (without following disk includes). */
export function parseSshConfigText(text: string): SshHost[] {
  const merged = new Map<string, SshHost>();
  applyConfigLines(text, merged);
  return [...merged.values()];
}

/**
 * Reads `~/.ssh/config` (and safe `Include` files) to offer host aliases in
 * Settings -> Machines -> Add a machine (SSH). Never throws on missing/unreadable files.
 */
export function readSshConfigHosts(
  configPath?: string,
  home = homedir()
): SshHost[] {
  const entry =
    configPath ||
    (process.env.AGENT_KIT_APP_DATA && process.env.AGENT_KIT_SSH_CONFIG) ||
    join(home, '.ssh', 'config');
  const sshDir = dirname(entry);
  const visited = new Set<string>();
  const merged = new Map<string, SshHost>();

  const load = (filePath: string, depth: number) => {
    if (depth > MAX_INCLUDE_DEPTH || visited.size >= MAX_INCLUDE_FILES) return;
    let real: string;
    try {
      real = realpathSync(filePath);
    } catch {
      return;
    }
    if (visited.has(real)) return;
    let info;
    try {
      info = statSync(real);
    } catch {
      return;
    }
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) return;
    visited.add(real);

    let text: string;
    try {
      text = readFileSync(real, 'utf8');
    } catch {
      return;
    }

    applyConfigLines(text, merged, (patterns) => {
      for (const pattern of patterns) {
        for (const target of resolveIncludes(pattern, sshDir, home)) {
          load(target, depth + 1);
        }
      }
    });
  };

  load(entry, 0);
  return [...merged.values()];
}

/**
 * Validates and parses an SSH target entered by the user:
 * - `~/.ssh/config` host alias (`dev-vps`)
 * - `user@host` or `user@host:2222`
 * - `host:2222` or `[::1]:2222` or `user@[::1]:2222`
 * Rejects leading dashes, whitespace, control characters, and invalid ports.
 */
export function parseSshTarget(raw: string): ParsedSshTarget | null {
  const trimmed = raw.trim().replace(/^ssh:\/\//i, '');
  if (!trimmed || /\s/.test(trimmed) || trimmed.startsWith('-')) return null;

  let user: string | undefined;
  let rest = trimmed;
  const at = rest.indexOf('@');
  if (at >= 0) {
    user = rest.slice(0, at);
    rest = rest.slice(at + 1);
    if (!user || !SAFE_PART.test(user) || user.startsWith('-')) return null;
  }
  if (!rest || rest.includes('@')) return null;

  let host: string;
  let port: number | undefined;

  if (rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close < 2) return null;
    host = rest.slice(1, close);
    if (!SAFE_IPV6.test(host)) return null;
    const after = rest.slice(close + 1);
    if (after) {
      if (!after.startsWith(':')) return null;
      const p = parsePort(after.slice(1));
      if (p === undefined) return null;
      port = p;
    }
  } else {
    const colon = rest.lastIndexOf(':');
    if (colon >= 0) {
      host = rest.slice(0, colon);
      const p = parsePort(rest.slice(colon + 1));
      if (p === undefined) return null;
      port = p;
    } else {
      host = rest;
    }
    if (!host || !SAFE_HOST.test(host) || host.startsWith('-')) return null;
  }

  const destination = user ? `${user}@${host}` : host;
  const displayHost = host.includes(':') ? `[${host}]` : host;
  const canonical = `${user ? `${user}@` : ''}${displayHost}${port ? `:${port}` : ''}`;
  return { destination, ...(port !== undefined && { port }), canonical };
}
