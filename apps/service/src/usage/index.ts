import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  AgentKind,
  AskUsage,
  UsageHistory,
  UsageReport,
} from '@agent-kit/protocol';
import type { Setup } from '../adapters/types.ts';
import { UserError } from '../common.ts';
import { costOf, openPrices } from './prices.ts';
import { FORMATS, type Job, type Progress } from './scan.ts';
import { openStore, type Store } from './store.ts';

/** Soon after the start, when the programs have been asked. */
const FIRST_MS = 60_000;
/** Claude Code deletes old files, so their totals are kept in time. */
const AGAIN_MS = 6 * 60 * 60_000;
/** A new look this soon finds nothing. */
const FRESH_MS = 5_000;
const MOST_PARTS = 400;

export type ReadHistory = (
  job: Job,
  tell: (progress: Progress) => void
) => { done: Promise<void>; stop: () => void };

/** Where a program keeps its files when the owner did not choose a folder. */
const usualHome = (kind: AgentKind) =>
  ({
    claude: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    codex: process.env.CODEX_HOME || join(homedir(), '.codex'),
    antigravity: join(homedir(), '.gemini'),
    fake: null,
  })[kind];

export type Usage = ReturnType<typeof createUsage>;

/** What the programs used on this machine, also without Agent Kit. */
export function createUsage(deps: {
  home: string;
  kinds: AgentKind[];
  setup: (kind: AgentKind) => Setup;
  homeOf?: (kind: AgentKind) => string;
  read?: ReadHistory;
  /** Where the public list of prices is. Without it there is no new one. */
  priceList?: string;
  log: (line: string) => void;
}) {
  const path = join(deps.home, 'usage.db');
  const pricesPath = join(deps.home, 'prices.json');
  const prices = openPrices(pricesPath);
  const kinds = deps.kinds.filter((kind) => FORMATS[kind]);
  let store: Store | null = null;
  const open = () => (store ??= openStore(path));
  let reading: ReturnType<ReadHistory> | null = null;
  let endedAt = 0;
  const progress = new Map<AgentKind, Progress>();

  /** Looks for something new, unless it does already. */
  const start = () => {
    if (!deps.read || reading || Date.now() - endedAt < FRESH_MS) return;
    const sources = kinds.flatMap((kind) => {
      const { usage, home } = deps.setup(kind);
      const folder = deps.homeOf?.(kind) ?? home ?? usualHome(kind);
      return usage && folder ? [{ kind, home: folder }] : [];
    });
    if (!sources.length) return;
    progress.clear();
    const list = deps.priceList
      ? { path: pricesPath, url: deps.priceList }
      : null;
    const now = deps.read({ store: path, sources, prices: list }, (said) =>
      progress.set(said.kind, said)
    );
    reading = now;
    now.done
      .catch((error: Error) => {
        if (reading === now) deps.log(`usage: not read, ${error.message}`);
      })
      .finally(() => {
        if (reading !== now) return;
        reading = null;
        endedAt = Date.now();
      });
  };
  const timers = deps.read
    ? [setTimeout(start, FIRST_MS), setInterval(start, AGAIN_MS)]
    : [];
  for (const timer of timers) timer.unref();

  const report = (ask: AskUsage): UsageReport => {
    const { edges } = ask;
    if (
      !Array.isArray(edges) ||
      edges.length < 2 ||
      edges.length > MOST_PARTS ||
      edges.some((e, i) => !Number.isFinite(e) || (i > 0 && e <= edges[i - 1]!))
    )
      throw new UserError('The times must be in order.');
    if (ask.read) start();
    const data = open();
    const [from, to] = [edges[0]!, edges.at(-1)!];
    const on = kinds.filter((kind) => deps.setup(kind).usage);
    const known = kinds.map((kind) => ({ kind, ...data.history(kind) }));
    const histories = known.map((h): UsageHistory => {
      if (!on.includes(h.kind))
        return {
          kind: h.kind,
          off: true,
          sessions: 0,
          from: null,
          reading: null,
          problem: null,
        };
      const now = progress.get(h.kind);
      return {
        kind: h.kind,
        off: false,
        sessions: data.sessions(h.kind, from, to),
        from: h.from,
        reading: h.complete
          ? null
          : {
              done: now?.done ?? 0,
              total: now?.total ?? 0,
              since: now?.since ?? null,
            },
        problem:
          h.problem === null
            ? null
            : { since: h.problem, never: h.from === null },
      };
    });
    const { at: pricesFrom, models } = prices();
    const rows = data.rows(
      on,
      ask,
      pricesFrom === null ? undefined : (total) => costOf(models, total)
    );
    // A program that never writes to the cache does not say that it does not.
    const writes = new Set(
      rows.filter((r) => r.written > 0).map((r) => r.kind)
    );
    const times = known.flatMap((h) =>
      on.includes(h.kind) && h.readAt !== null ? h.readAt : []
    );
    return {
      busy: reading !== null,
      readAt: times.length ? Math.min(...times) : null,
      histories,
      pricesFrom,
      rows: rows.map((row) => ({
        ...row,
        written:
          row.kind === 'claude' || writes.has(row.kind) ? row.written : null,
      })),
    };
  };

  return {
    report,
    close() {
      for (const timer of timers) clearTimeout(timer);
      reading?.stop();
      reading = null;
      store?.close();
      store = null;
    },
  };
}
