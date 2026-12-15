import { useEffect, useState, type RefObject } from 'react';
import {
  fold,
  type HistoryHit,
  type HistorySearch,
  type Member,
} from '@agent-kit/protocol';
import { Search as Glass, X } from 'lucide-react';
import type { Client } from './client.ts';
import { Marked } from './Search.tsx';
import { IconButton } from './ui.tsx';
import { clock, dayAndTime } from './words.ts';

// A search over the topics of one agent, in place of its feed (0.3 step 5).

/** Wait so long after the last key before asking. */
const PAUSE = 200;

export interface HitGroup {
  thread: string;
  topic: string;
  hits: HistoryHit[];
}

/** The lines by topic, the topic with the newest line first. */
export function groupHits(hits: HistoryHit[]): HitGroup[] {
  const groups = new Map<string, HitGroup>();
  for (const hit of [...hits].sort((a, b) => b.at - a.at)) {
    const group = groups.get(hit.thread) ?? {
      thread: hit.thread,
      topic: hit.topic,
      hits: [],
    };
    group.hits.push(hit);
    groups.set(hit.thread, group);
  }
  return [...groups.values()];
}

/** The field above the feed. Esc empties it, and the feed comes back. */
export function SearchField({
  member,
  words,
  onWords,
  inputRef,
}: {
  member: Member;
  words: string;
  onWords: (words: string) => void;
  inputRef?: RefObject<HTMLInputElement>;
}) {
  return (
    <div className="agent-search">
      <Glass size={14} strokeWidth={1.75} className="text-muted-foreground" />
      <input
        ref={inputRef}
        type="search"
        aria-label={`Search the topics of ${member.name}`}
        placeholder={`Search the topics of ${member.name}`}
        value={words}
        onChange={(e) => onWords(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && words) {
            e.preventDefault();
            e.stopPropagation();
            onWords('');
          }
        }}
      />
      {words && (
        <IconButton
          icon={X}
          size={13}
          label="Clear the search"
          tip="Back to the feed"
          className="h-5 w-5"
          onClick={() => onWords('')}
        />
      )}
    </div>
  );
}

/** The lines that have the words, grouped by topic. */
export function SearchHits({
  client,
  member,
  words,
  now,
  onOpen,
  onBack,
}: {
  client: Client;
  member: Member;
  words: string;
  now: number;
  onOpen: (thread: string, item: string) => void;
  /** Esc on a line: the feed again. */
  onBack: () => void;
}) {
  const [found, setFound] = useState<{
    words: string;
    answer: HistorySearch;
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const wanted = words.trim();
  useEffect(() => {
    if (!wanted) return;
    // An answer to words that were changed since comes too late.
    let live = true;
    const timer = setTimeout(() => {
      client
        .call<HistorySearch>(
          'GET',
          `members/${member.id}/search?q=${encodeURIComponent(wanted)}`
        )
        .then((answer) => {
          if (!live) return;
          setFound({ words: wanted, answer });
          setProblem(null);
        })
        .catch((e: Error & { status?: number }) => {
          if (!live) return;
          setProblem(
            e.status === 404
              ? `Agent Kit on ${client.name} must be updated to search the topics of ${member.name}.`
              : e.message
          );
        });
    }, PAUSE);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, member.id, member.name, wanted]);

  if (problem)
    return (
      <p role="alert" className="text-destructive-text">
        {problem}
      </p>
    );
  if (!found) return <p className="text-muted-foreground">Searching…</p>;
  const searching = found.words !== wanted;
  const marked = fold(found.words);
  const groups = groupHits(found.answer.hits);
  return (
    <section
      aria-label="Found"
      aria-busy={searching}
      className={`flex flex-col gap-3 ${searching ? 'opacity-60' : ''}`}
    >
      {!groups.length && (
        <p className="pt-8 text-center text-muted-foreground">
          No topic of {member.name} has “{found.words}”.
        </p>
      )}
      {groups.map((group) => (
        <section
          key={group.thread}
          aria-label={group.topic}
          className="card topic"
        >
          <header className="topic-head">
            <b className="truncate font-medium">{group.topic}</b>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {dayAndTime(group.hits[0]!.at, now)}
            </span>
          </header>
          <ul className="flex flex-col">
            {group.hits.map((hit) => (
              <li key={hit.item}>
                <button
                  type="button"
                  className="found-line"
                  onClick={() => onOpen(hit.thread, hit.item)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    e.preventDefault();
                    e.stopPropagation();
                    onBack();
                  }}
                >
                  <span className="text-xs text-muted-foreground">
                    {hit.from ?? 'You'} · {clock(hit.at)}
                  </span>
                  <span className="block">
                    <Marked text={hit.text} words={marked} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-xs text-muted-foreground">
        {found.answer.more && 'Only the newest lines are shown. '}
        {member.name} has the same search as a tool. Older topics are not put
        into its threads.
      </p>
    </section>
  );
}
