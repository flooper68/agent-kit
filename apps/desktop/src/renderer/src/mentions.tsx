import { useWorld } from './world.ts';

/** A thread the person pointed to. In the draft only `@title` is written. */
export interface Mention {
  title: string;
  ref: string;
}

const WRITTEN = /@([^@\n]{1,80}?) \(([\w.-]+\/t_\w+)\)/g;

/** Splits a draft into its words and its mentions. */
export function inDraft(text: string, mentions: Mention[]) {
  const parts: { text: string; mention: boolean }[] = [];
  let rest = text;
  while (rest) {
    const next = mentions
      .map(({ title }) => ({ at: rest.indexOf(`@${title}`), title }))
      .filter(({ at }) => at >= 0)
      .sort((a, b) => a.at - b.at || b.title.length - a.title.length)[0];
    if (!next) break;
    const end = next.at + next.title.length + 1;
    if (next.at) parts.push({ text: rest.slice(0, next.at), mention: false });
    parts.push({ text: rest.slice(next.at, end), mention: true });
    rest = rest.slice(end);
  }
  if (rest) parts.push({ text: rest, mention: false });
  return parts;
}

/** The text as it is sent: agents need the reference, not only the title. */
export const toSent = (text: string, mentions: Mention[]) =>
  inDraft(text, mentions)
    .map((part) => {
      const found =
        part.mention && mentions.find((m) => `@${m.title}` === part.text);
      return found ? `${part.text} (${found.ref})` : part.text;
    })
    .join('');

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
