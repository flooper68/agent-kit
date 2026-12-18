import type { Command, WorkspaceEntry } from '@agent-kit/protocol';
import { endOf, type Mention } from './mentions.tsx';

export type ComposerTrigger =
  | {
      kind: 'command' | 'skill';
      /** Index of the `/` character in `text`. */
      rangeStart: number;
      /** Index of the caret in `text`. */
      rangeEnd: number;
      /** Text after `/` up to the caret (lowercased for matching). */
      query: string;
    }
  | {
      kind: 'mention';
      /** Index of the `@` character in `text`. */
      rangeStart: number;
      /** Index of the caret in `text`. */
      rangeEnd: number;
      /** Text after `@` up to the caret (raw case preserved for file search). */
      query: string;
    };

/** Commands that only make sense at the start of a prompt when `kind` is unknown. */
const PROMPT_ONLY_COMMANDS = new Set([
  'clear',
  'compact',
  'help',
  'model',
  'status',
  'usage',
  'cost',
  'context',
  'memory',
  'mcp',
  'exit',
  'new',
  'reset',
  'resume',
  'login',
  'logout',
  'permissions',
  'config',
]);

/**
 * Finds the active slash command, mid-message skill, or `@` mention trigger
 * immediately before `caret`, or `null` if none applies.
 */
export function detectComposerTrigger(
  text: string,
  caret: number,
  mentions: Mention[] = []
): ComposerTrigger | null {
  const clamped = Math.max(0, Math.min(caret, text.length));
  // Suppress while inside or at the end of an existing thread mention.
  if (mentions.some((m) => clamped > m.at && clamped <= endOf(m))) return null;
  // Suppress when the caret sits in the middle of a non-whitespace token.
  if (clamped < text.length && !/\s/.test(text[clamped]!)) return null;
  const before = text.slice(0, clamped);

  // 1. Prompt-start slash command (e.g. `/compact`, `/rev` at index 0).
  const startSlash = /^\/([^\s/]{0,64})$/.exec(before);
  if (startSlash) {
    return {
      kind: 'command',
      rangeStart: 0,
      rangeEnd: clamped,
      query: startSlash[1]!.toLowerCase(),
    };
  }

  // 2. Mid-message `/skill` trigger after whitespace (never inside URLs/paths).
  const midSlash = /(^|\s)\/([^\s/]{0,40})$/.exec(before);
  if (midSlash && midSlash[1]!.length > 0) {
    const slashAt = midSlash.index + midSlash[1]!.length;
    return {
      kind: 'skill',
      rangeStart: slashAt,
      rangeEnd: clamped,
      query: midSlash[2]!.toLowerCase(),
    };
  }

  // 3. `@` mention trigger at start of text or after whitespace.
  const atMatch = /(^|\s)@([^\s@]{0,200})$/.exec(before);
  if (atMatch) {
    const atIndex = atMatch.index + atMatch[1]!.length;
    return {
      kind: 'mention',
      rangeStart: atIndex,
      rangeEnd: clamped,
      query: atMatch[2]!,
    };
  }

  return null;
}

export interface DismissedTrigger {
  kind: ComposerTrigger['kind'];
  rangeStart: number;
  query: string;
}

export const isTriggerDismissed = (
  trigger: ComposerTrigger | null,
  dismissed: DismissedTrigger | null
) =>
  Boolean(
    trigger &&
      dismissed &&
      trigger.kind === dismissed.kind &&
      trigger.rangeStart === dismissed.rangeStart &&
      trigger.query === dismissed.query
  );

const isBoundary = (text: string, index: number) => {
  if (index === 0) return true;
  const prev = text[index - 1]!;
  return (
    prev === '/' ||
    prev === '-' ||
    prev === '_' ||
    prev === ':' ||
    prev === '.' ||
    prev === ' '
  );
};

/**
 * Ranked match score: exact > prefix > word/segment boundary > substring >
 * ordered fuzzy subsequence. Returns -1 when `query` does not match.
 */
export function scoreMatch(candidate: string, rawQuery: string): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return 0;
  const text = candidate.toLowerCase();
  if (text === query) return 1_000;
  if (text.startsWith(query)) return 800;
  const idx = text.indexOf(query);
  if (idx >= 0) {
    return (isBoundary(text, idx) ? 620 : 420) - Math.min(idx, 60);
  }
  let qi = 0;
  let score = 0;
  let run = 0;
  for (let i = 0; i < text.length && qi < query.length; i++) {
    if (text[i] === query[qi]) {
      score += 10 + run * 6 + (isBoundary(text, i) ? 15 : 0);
      run++;
      qi++;
    } else {
      run = 0;
    }
  }
  return qi === query.length ? 100 + Math.min(score, 260) : -1;
}

/**
 * Filters and ranks slash commands/skills for the composer popover.
 * In `skill` (mid-message) mode, session-control commands are excluded.
 */
export function rankCommands(
  commands: Command[],
  query: string,
  mode: 'command' | 'skill'
): Command[] {
  const pool =
    mode === 'command'
      ? commands
      : commands.filter((c) =>
          c.kind !== undefined
            ? c.kind === 'skill'
            : !PROMPT_ONLY_COMMANDS.has(c.name.toLowerCase())
        );
  const q = query.trim().toLowerCase();
  if (!q) return pool;
  return pool
    .map((command, index) => {
      const nameScore = scoreMatch(command.name, q);
      const descScore =
        nameScore >= 0
          ? -1
          : command.description.toLowerCase().includes(q)
            ? 50
            : -1;
      const score = Math.max(nameScore, descScore);
      return { command, score, index };
    })
    .filter((entry) => entry.score >= 0)
    .sort((a, b) =>
      b.score !== a.score ? b.score - a.score : a.index - b.index
    )
    .map((entry) => entry.command);
}

/** Formats a relative workspace path for insertion into a message as `@path`. */
export function formatWorkspaceMention(entry: WorkspaceEntry): string {
  const suffix = entry.kind === 'folder' ? '/' : '';
  const path = `${entry.path}${suffix}`;
  return /[\s"]/.test(path) ? `@"${path.replace(/"/g, '\\"')}"` : `@${path}`;
}

/** Splits a workspace path into its parent directory and leaf name for display. */
export function splitWorkspacePath(path: string): {
  dir: string;
  name: string;
} {
  const slash = path.lastIndexOf('/');
  return slash < 0
    ? { dir: '', name: path }
    : { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}
