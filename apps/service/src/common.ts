import { randomInt } from 'node:crypto';
import type { Item, PermissionLevel } from '@agent-kit/protocol';

/** An error whose text may be shown to the person or agent that caused it. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Adapters do not know the machine's name, and the person may sit elsewhere. */
export const nameMachine = (text: string, machine: string) =>
  text.replace('this machine', () => machine);

export const LEVELS: PermissionLevel[] = ['ask', 'edits', 'auto', 'full'];
export const less = (a: PermissionLevel, b: PermissionLevel) =>
  LEVELS.indexOf(a) < LEVELS.indexOf(b);

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const newId = (prefix: string, length = 8) =>
  `${prefix}_${Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

export const titleFrom = (text: string, most = 60) => {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return 'New thread';
  if (line.length <= most) return line;
  return `${line.slice(0, most).replace(/\s+\S*$/, '')}…`;
};

/** Beyond this the texts of a tool are sent only when they are opened. */
export const SHORT = 2000;

/** A tool call with its long texts cut: most are never opened. */
export const shorten = (item: Item): Item => {
  const { content } = item;
  if (content.kind !== 'tool') return item;
  const long = (text: unknown) =>
    typeof text === 'string' && text.length > SHORT;
  const longAppHtml = long(content.mcpApp?.html);
  if (
    !long(content.output) &&
    !longAppHtml &&
    !Object.values(content.input).some(long)
  )
    return item;
  const cut = <T>(text: T) =>
    long(text) ? ((text as string).slice(0, SHORT) as T) : text;
  const mcpApp =
    content.mcpApp && longAppHtml
      ? { ...content.mcpApp, html: undefined }
      : content.mcpApp;
  return {
    ...item,
    content: {
      ...content,
      input: Object.fromEntries(
        Object.entries(content.input).map(([key, value]) => [key, cut(value)])
      ),
      output: cut(content.output),
      ...(mcpApp && { mcpApp }),
      short: true,
    },
  };
};

/** Fails with `text` when it takes longer than `ms`. */
export const within = <T>(
  promise: Promise<T>,
  ms: number,
  text: string
): Promise<T> => {
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(text)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};
