import { useWorld } from './world.ts';

/** A thread the person pointed to. In the draft only `@title` is written. */
export interface Mention {
  title: string;
  ref: string;
  /** Where its "@" stands. Two threads may have the same title. */
  at: number;
}

/** The end of a mention as it is sent: the address of its thread. */
const REF = / \(([\w.-]+\/t_\w+)\)/g;
const LONGEST = 80;

/** A title as it can stand in a message, on one line. */
export const mentionTitle = (title: string) =>
  title.replace(/\s+/g, ' ').trim().slice(0, LONGEST).trim() || 'thread';

/** The title of a thread by its address, when this app knows it. */
export type TitleOf = (ref: string) => string | undefined;

type Part = { text: string } | { title: string; ref: string };

/**
 * A sent text in its words and its mentions. A mention is `@title (address)`.
 * A title may hold an "@" itself: the thread's own title says where it begins.
 * Without it, the last "@" before the address does.
 */
export function splitSent(sent: string, titleOf?: TitleOf): Part[] {
  const parts: Part[] = [];
  let done = 0;
  for (const match of sent.matchAll(REF)) {
    const ref = match[1]!;
    const before = sent.slice(done, match.index);
    const known = titleOf?.(ref);
    const title =
      known && before.endsWith(`@${mentionTitle(known)}`)
        ? mentionTitle(known)
        : before.slice(before.lastIndexOf('@') + 1);
    const at = before.length - title.length - 1;
    if (
      before[at] !== '@' ||
      !title ||
      title.length > LONGEST ||
      title.includes('\n')
    )
      continue;
    if (at > 0) parts.push({ text: before.slice(0, at) });
    parts.push({ title, ref });
    done = match.index + match[0].length;
  }
  if (done < sent.length) parts.push({ text: sent.slice(done) });
  return parts;
}

export const endOf = ({ at, title }: Mention) => at + title.length + 1;

/**
 * The mentions after the text was changed, each still at its own words. One
 * that was changed itself is only text from then on. `caret` is where the
 * change ended.
 */
export function moved(
  mentions: Mention[],
  before: string,
  after: string,
  caret: number
) {
  let tail = after.length - caret;
  // Not typed there, such as with "undo": what is the same at the end.
  if (!before.endsWith(after.slice(caret))) {
    tail = 0;
    const most = Math.min(before.length, after.length);
    while (tail < most && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  }
  const most = Math.min(before.length, after.length) - tail;
  let head = 0;
  while (head < most && before[head] === after[head]) head++;
  return mentions.flatMap((m) =>
    endOf(m) <= head
      ? m
      : m.at >= before.length - tail
        ? { ...m, at: m.at + after.length - before.length }
        : []
  );
}

const isMentionWord = (ch: string | undefined) =>
  Boolean(ch && /[\p{L}\p{N}_-]/u.test(ch));
const isMentionBeforeBlocked = (ch: string | undefined) =>
  Boolean(ch && /[\p{L}\p{N}_\-/:]/u.test(ch));

/** Splits a draft into its words, thread mentions, and matched `@Agent` mentions. */
export function inDraft(
  text: string,
  mentions: Mention[],
  agentNames: readonly string[] = []
) {
  type Span = {
    start: number;
    end: number;
    mention?: Mention;
    agent?: boolean;
  };
  const spans: Span[] = [];
  for (const mention of [...mentions].sort((a, b) => a.at - b.at)) {
    const { at, title } = mention;
    if (!text.startsWith(`@${title}`, at)) continue;
    spans.push({ start: at, end: endOf(mention), mention });
  }
  if (agentNames.length && text.includes('@')) {
    const sorted = [...agentNames]
      .filter((n) => n.trim().length > 0)
      .sort((a, b) => b.length - a.length);
    // Mask fenced and inline code spans so `@Agent` inside code is not highlighted as a live mention.
    const masked = text
      .replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length))
      .replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
    const lower = masked.toLowerCase();
    for (let i = 0; i < lower.length; i++) {
      if (lower[i] !== '@') continue;
      if (i > 0 && isMentionBeforeBlocked(lower[i - 1])) continue;
      if (spans.some((s) => i >= s.start && i < s.end)) continue;
      for (const name of sorted) {
        const needle = name.toLowerCase();
        if (!lower.startsWith(needle, i + 1)) continue;
        const end = i + 1 + name.length;
        if (isMentionWord(lower[end])) continue;
        if (spans.some((s) => s.start < end && s.end > i)) continue;
        spans.push({ start: i, end, agent: true });
        i = end - 1;
        break;
      }
    }
  }
  spans.sort((a, b) => a.start - b.start);
  const parts: { text: string; mention?: Mention; agent?: boolean }[] = [];
  let done = 0;
  for (const span of spans) {
    if (span.start < done) continue;
    if (span.start > done) parts.push({ text: text.slice(done, span.start) });
    parts.push({
      text: text.slice(span.start, span.end),
      ...(span.mention ? { mention: span.mention } : {}),
      ...(span.agent ? { agent: true } : {}),
    });
    done = span.end;
  }
  if (done < text.length) parts.push({ text: text.slice(done) });
  return parts;
}

/** The text as it is sent: agents need the reference, not only the title. */
export const toSent = (text: string, mentions: Mention[]) =>
  inDraft(text, mentions)
    .map(({ text, mention }) => (mention ? `${text} (${mention.ref})` : text))
    .join('');

/** The opposite, to write a sent text again. */
export function fromSent(sent: string, titleOf?: TitleOf) {
  const mentions: Mention[] = [];
  let text = '';
  for (const part of splitSent(sent, titleOf)) {
    if ('ref' in part)
      mentions.push({ title: part.title, ref: part.ref, at: text.length });
    text += 'ref' in part ? `@${part.title}` : part.text;
  }
  return { text, mentions };
}

function Chip({ title, reference }: { title: string; reference: string }) {
  const { all, open } = useWorld();
  const entry = all.find(
    (e) => `${e.client.machine?.name}/${e.thread.id}` === reference
  );
  return (
    <button
      type="button"
      className="chip"
      disabled={!entry}
      onClick={() => entry && open(entry.key)}
    >
      @{title}
    </button>
  );
}

/** A sent message, with its mentions as links to the threads. */
export function withMentions(text: string, titleOf?: TitleOf) {
  return splitSent(text, titleOf).map((part, i) =>
    'ref' in part ? (
      <Chip key={i} title={part.title} reference={part.ref} />
    ) : (
      part.text
    )
  );
}
