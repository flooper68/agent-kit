import { useWorld } from './world.ts';

/** A thread the person pointed to. In the draft only `@title` is written. */
export interface Mention {
  title: string;
  ref: string;
  /** Where its "@" stands. Two threads may have the same title. */
  at: number;
}

const WRITTEN = /@([^@\n]{1,80}?) \(([\w.-]+\/t_\w+)\)/g;

/** A title as it can stand in a message: `WRITTEN` finds it again. */
export const mentionTitle = (title: string) =>
  title
    // An "@" in it would begin another mention: this one looks the same.
    .replace(/@/g, '\uff20')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim() || 'thread';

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

/** Splits a draft into its words and its mentions. */
export function inDraft(text: string, mentions: Mention[]) {
  const parts: { text: string; mention?: Mention }[] = [];
  let done = 0;
  for (const mention of [...mentions].sort((a, b) => a.at - b.at)) {
    const { at, title } = mention;
    if (at < done || !text.startsWith(`@${title}`, at)) continue;
    if (at > done) parts.push({ text: text.slice(done, at) });
    done = endOf(mention);
    parts.push({ text: text.slice(at, done), mention });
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
export function fromSent(sent: string) {
  const mentions: Mention[] = [];
  let text = '';
  sent.split(WRITTEN).forEach((part, i) => {
    if (i % 3 === 1) mentions.push({ title: part, ref: '', at: text.length });
    if (i % 3 === 2) mentions.at(-1)!.ref = part;
    else text += i % 3 ? `@${part}` : part;
  });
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
export function withMentions(text: string) {
  const parts = text.split(WRITTEN);
  return parts.map((part, i) =>
    i % 3 === 0 ? (
      part
    ) : i % 3 === 1 ? (
      <Chip key={i} title={part} reference={parts[i + 1]!} />
    ) : null
  );
}
