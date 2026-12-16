import { useState, type CSSProperties, type ReactNode } from 'react';
import type { Thread } from '@agent-kit/protocol';
import { Clock, SquareTerminal } from 'lucide-react';
import { Spin } from './ui.tsx';
import { ago, brief, count, dayAndTime, soon } from './words.ts';
import { resumeOf, type Entry } from './world.ts';

// How a thread is doing, in the list and wherever one thread names another.

/** A long reason is read in the thread. */
const LONG = 80;
const about = (state: string, reason: string | null) => {
  const text = reason?.replace(/[?.]$/, '');
  return !text
    ? state
    : `${state}: ${text.length > LONG ? `${text.slice(0, LONG).trimEnd()}…` : text}`;
};

/** What its dot says, and which one. There is one at most, the strongest. */
export function dotOf(thread: Thread) {
  const { status, statusReason, unread } = thread;
  if (status === 'needs_you')
    return { kind: 'needs', text: about('Needs you', statusReason) } as const;
  // An agent asked you, after its turn: the thread is idle, but waits.
  if (thread.ask?.wanted)
    return {
      kind: 'needs',
      text: about('Waits for you', thread.ask.text),
    } as const;
  if (status === 'failed' && !resumeOf(thread))
    return { kind: 'failed', text: about('Failed', statusReason) } as const;
  return unread && status === 'idle'
    ? ({ kind: 'unread', text: 'Not read' } as const)
    : null;
}

/** Not read, and not settled: what the person has not seen yet. */
export const isUnread = (thread: Thread) => thread.unread && !thread.archived;

/**
 * The strongest mark of many threads, as one dot with words: needs you, then
 * failed, then not read. Settled ones do not count.
 */
export function strongestOf(threads: Thread[]) {
  const live = threads.filter((t) => !t.archived);
  const having = (kind: 'needs' | 'failed') =>
    live.filter((t) => dotOf(t)?.kind === kind).length;
  const needs = having('needs');
  if (needs)
    return {
      kind: 'needs',
      text: `${needs} ${needs === 1 ? 'needs' : 'need'} you`,
    } as const;
  const failed = having('failed');
  if (failed) return { kind: 'failed', text: `${failed} failed` } as const;
  const unread = live.filter(isUnread).length;
  return unread
    ? ({ kind: 'unread', text: `${unread} not read` } as const)
    : null;
}

/** How long one ring takes, in `styles.css` too. */
const RING_MS = 2400;

/** Amber needs you, red with a hole failed, blue is not read. */
export function Dot({
  kind,
  text,
  again,
}: {
  kind: 'needs' | 'failed' | 'unread';
  /** Without it the words stand beside it. */
  text?: string;
  /** The same one a second time, above the buttons of a row. */
  again?: boolean;
}) {
  // All rings on the screen grow together.
  const [phase] = useState(() => `${-(performance.now() % RING_MS)}ms`);
  return (
    <i
      role={text && 'img'}
      aria-label={text}
      aria-hidden={!text || again}
      data-tip={text}
      data-kind={kind}
      className="dot"
      style={{ '--phase': phase } as CSSProperties}
    />
  );
}

/** The time, and one mark with it. */
export function When({
  thread,
  now,
  unread = false,
}: {
  thread: Thread;
  now: number;
  /** Something else is not read: without a stronger mark, its dot shows. */
  unread?: boolean;
}) {
  const { status, startedAt, updatedAt, background } = thread;
  const resume = resumeOf(thread);
  const dot =
    dotOf(thread) ??
    (unread ? ({ kind: 'unread', text: 'Not read' } as const) : null);
  const [text, mark, time]: [string | undefined, ReactNode, string] = resume
    ? [
        `Continues ${dayAndTime(resume.next).replace(/^today /, '')}`,
        <Clock key="clock" size={13} strokeWidth={2} />,
        soon(resume.next, now),
      ]
    : status === 'working'
      ? [
          `Works for ${brief(now - (startedAt ?? updatedAt))}`,
          <Spin key="spin" size={14} />,
          brief(now - (startedAt ?? updatedAt)),
        ]
      : status === 'idle' && background
        ? [
            'Runs something in the background',
            <SquareTerminal key="behind" size={14} strokeWidth={2} />,
            brief(now - updatedAt),
          ]
        : [undefined, null, ago(updatedAt, now)];
  return (
    <span data-state={status} className="when">
      <span className="when-time" data-tip={text}>
        {mark}
        {text && <span className="sr-only">{text}</span>}
        <span aria-hidden={status === 'working' || Boolean(resume)}>
          {time}
        </span>
      </span>
      {dot && <Dot {...dot} />}
    </span>
  );
}

/** What goes on in folded threads: the strongest mark, and it in words. */
export function marksOf(below: Entry[]) {
  const having = (fits: (thread: Thread) => boolean) =>
    below.filter((e) => fits(e.thread)).length;
  const needs = having((t) => dotOf(t)?.kind === 'needs');
  if (needs)
    return {
      mark: <Dot kind="needs" />,
      text: `${needs} ${needs === 1 ? 'needs' : 'need'} you`,
    };
  const failed = having((t) => dotOf(t)?.kind === 'failed');
  if (failed) return { mark: <Dot kind="failed" />, text: `${failed} failed` };
  const working = having((t) => t.status === 'working');
  if (working)
    return {
      mark: <Spin size={13} />,
      text: `${working} ${working === 1 ? 'works' : 'work'}`,
    };
  const behind = having((t) => Boolean(t.background));
  return behind
    ? {
        mark: <SquareTerminal size={13} strokeWidth={2} />,
        text: `${behind} ${behind === 1 ? 'runs' : 'run'} something in the background`,
      }
    : null;
}

export const childrenText = (children: number, below: string | undefined) =>
  [count(children, 'child thread'), below].filter(Boolean).join(', ');
