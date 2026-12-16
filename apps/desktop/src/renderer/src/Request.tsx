import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefCallback,
  type SyntheticEvent,
} from 'react';
import type {
  Item,
  ItemContent,
  Question,
  RequestAnswer,
} from '@agent-kit/protocol';
import { CircleHelp } from 'lucide-react';
import { answerKey, useStored } from './hooks.ts';
import { heldBy, type Message } from './messages.ts';
import { requestTitle, toolDetails } from './tools.ts';
import { Button, Input, Option } from './ui.tsx';

type Content<K> = Extract<ItemContent, { kind: K }>;
type Answer = (answer: RequestAnswer) => void;

/** So long a new card takes nothing: it may be meant for the one before. */
export const EARLY_MS = 500;

/** What had the focus is gone, and nobody chose another place. */
export const nothingFocused = () => document.activeElement === document.body;

/** What both cards have in common. */
interface Card {
  ref: RefCallback<HTMLElement>;
  tabIndex: number;
  onClickCapture: (e: MouseEvent) => void;
  onMouseDownCapture: (e: MouseEvent<HTMLElement>) => void;
  onKeyDownCapture: (e: KeyboardEvent) => void;
  onKeyUpCapture: (e: KeyboardEvent) => void;
}

function useCard(focus: boolean) {
  const [early, setEarly] = useState(true);
  const [atFirst] = useState(focus);
  useEffect(() => {
    const timer = setTimeout(() => setEarly(false), EARLY_MS);
    return () => clearTimeout(timer);
  }, []);
  /** The press of the mouse began while the card was new. */
  const pressed = useRef(false);
  const drop = (e: SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const [ref] = useState<RefCallback<HTMLElement>>(
    () => (card: HTMLElement | null) =>
      atFirst && nothingFocused() && card?.focus()
  );
  const card: Card = {
    ref,
    tabIndex: -1,
    onClickCapture: (e) => {
      // A click of the mouse belongs to the press it ends. A click from a key
      // has no press.
      const pressedEarly = e.detail > 0 && pressed.current;
      pressed.current = false;
      if (early || pressedEarly) drop(e);
    },
    // A press moves the focus before its click is dropped, and an Enter later
    // would press the button it landed on. The card keeps it, except in a
    // field to write in, where a key answers nothing.
    onMouseDownCapture: (e) => {
      pressed.current = early;
      if (!early || (e.target as Element).closest('input, textarea')) return;
      drop(e);
      e.currentTarget.focus({ preventScroll: true });
    },
    onKeyDownCapture: (e) => {
      // Enter that is held would press one button after the other.
      const held = e.repeat && (e.key === 'Enter' || e.key === ' ');
      if (held || (early && e.key !== 'Tab')) drop(e);
    },
    onKeyUpCapture: (e) => early && drop(e),
  };
  return { card, early };
}

const Title = ({ text, note }: { text: string; note?: string }) => (
  <div className="flex items-center gap-2">
    <CircleHelp size={16} strokeWidth={1.75} className="text-warning-text" />
    <h3 className="min-w-0 flex-1 break-words text-sm font-medium leading-5">
      {text}
    </h3>
    {note && (
      <span className="shrink-0 text-xs text-muted-foreground">{note}</span>
    )}
  </div>
);

function Approval({
  content,
  folder,
  note,
  busy,
  off,
  early,
  card,
  onAnswer,
}: {
  content: Content<'approval'>;
  folder: string;
  note?: string;
  busy: boolean;
  off: boolean;
  early: boolean;
  card: Card;
  onAnswer: Answer;
}) {
  const title = requestTitle(content, folder);
  const details = toolDetails(content.tool, content.input, folder);
  const answer = (approved: boolean) =>
    onAnswer({ kind: 'approval', approved });
  return (
    <section {...card} className="request" aria-label={title}>
      <Title text={title} note={note} />
      {details.length === 1 ? (
        <pre className="command">{details[0]!.text}</pre>
      ) : (
        details.length > 0 && (
          <div className="command flex flex-col gap-2">
            {details.map(({ title, text }, i) => (
              <div key={title} className={i ? 'border-t pt-2' : undefined}>
                <p className="mb-0.5 text-xs text-muted-foreground">{title}</p>
                <pre>{text}</pre>
              </div>
            ))}
          </div>
        )
      )}
      {content.reason && (
        <p className="text-muted-foreground">{content.reason}</p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          kind="second"
          disabled={busy || off}
          aria-disabled={early}
          onClick={() => answer(false)}
        >
          Decline
        </Button>
        <Button
          disabled={busy || off}
          aria-disabled={early}
          onClick={() => answer(true)}
        >
          Approve
        </Button>
      </div>
    </section>
  );
}

/** A message of a thread that may do less, when nothing runs here. */
export function LetThrough({
  item,
  note,
  focus,
  off,
  closed,
  older,
  onAnswer,
}: {
  item: Message;
  note?: string;
  focus: boolean;
  off: boolean;
  /** The provider is off: it cannot be sent. */
  closed: boolean;
  /** The machine runs a service that cannot do it: its name. */
  older?: string;
  onAnswer: (send: boolean) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const { card, early } = useCard(focus);
  const { name, why } = heldBy(item);
  const title = `Let a message from ${name} through?`;
  const answer = (send: boolean) => {
    setBusy(true);
    void onAnswer(send).then(() => setBusy(false));
  };
  return (
    <section {...card} className="request" aria-label={title}>
      <Title text={title} note={note} />
      <p className="command shrink-0 whitespace-pre-wrap break-words text-sm leading-[22px]">
        {item.content.text}
      </p>
      <p className="text-muted-foreground">{why}</p>
      {older ? (
        <p>Update Agent Kit on {older} to let it through or remove it.</p>
      ) : (
        <div className="flex justify-end gap-2">
          <Button
            kind="second"
            disabled={busy || off}
            aria-disabled={early}
            onClick={() => answer(false)}
          >
            Remove
          </Button>
          <Button
            disabled={busy || off || closed}
            aria-disabled={early}
            onClick={() => answer(true)}
          >
            Send now
          </Button>
        </div>
      )}
    </section>
  );
}

interface Reply {
  chosen: string[];
  own: string;
}
const toText = ({ chosen, own }: Reply, { multiSelect }: Question) =>
  own.trim()
    ? [...(multiSelect ? chosen : []), own.trim()].join(', ')
    : chosen.join(', ');

/** One question after the other, with the choices and a field for own words. */
function Questions({
  id,
  content: { questions },
  note,
  busy,
  off,
  early,
  card,
  onAnswer,
}: {
  id: string;
  content: Content<'question'>;
  note?: string;
  busy: boolean;
  off: boolean;
  early: boolean;
  card: Card;
  onAnswer: Answer;
}) {
  // Kept like a draft, until it is sent.
  const [draft, setDraft] = useStored<{ at: number; replies: Reply[] } | null>(
    answerKey(id),
    null
  );
  const { at, replies } = draft ?? {
    at: 0,
    replies: questions.map((): Reply => ({ chosen: [], own: '' })),
  };
  const setAt = (at: number) => setDraft({ at, replies });
  const question = questions[at]!;
  const reply = replies[at]!;
  const change = (part: Partial<Reply>) =>
    setDraft({
      at,
      replies: replies.map((r, i) => (i === at ? { ...r, ...part } : r)),
    });
  const choose = (label: string) => {
    const on = reply.chosen.includes(label);
    if (!question.multiSelect) return change({ chosen: [label], own: '' });
    change({
      chosen: on
        ? reply.chosen.filter((c) => c !== label)
        : [...reply.chosen, label],
    });
  };
  const last = at === questions.length - 1;
  const ready = Boolean(toText(reply, question)) && !busy && !(last && off);
  const next = () => {
    if (!ready) return;
    if (!last) return setAt(at + 1);
    onAnswer({
      kind: 'question',
      answers: Object.fromEntries(
        questions.map((q, i) => [q.question, toText(replies[i]!, q)])
      ),
    });
  };
  const about = [
    questions.length > 1 && `Question ${at + 1} of ${questions.length}`,
    question.multiSelect && 'choose any',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <form
      {...card}
      className="request"
      aria-label={question.question}
      onSubmit={(e) => {
        e.preventDefault();
        next();
      }}
    >
      <Title text={question.question} note={note} />
      {about && <p className="-mt-2 text-xs text-muted-foreground">{about}</p>}
      {question.options.length > 0 && (
        <div
          role={question.multiSelect ? 'group' : 'radiogroup'}
          aria-label={question.question}
          className="flex max-h-[260px] min-h-20 flex-col gap-1.5 overflow-y-auto"
        >
          {question.options.map(({ label, description }) => {
            const on =
              reply.chosen.includes(label) &&
              (question.multiSelect || !reply.own.trim());
            return (
              <Option
                key={label}
                role={question.multiSelect ? 'checkbox' : 'radio'}
                on={on}
                about={description}
                disabled={busy}
                aria-disabled={early}
                className="shrink-0"
                onClick={() => choose(label)}
              >
                {label}
              </Option>
            );
          })}
        </div>
      )}
      <Input
        key={at}
        aria-label="Your own answer"
        placeholder={
          question.options.length ? 'Or write your own answer' : 'Your answer'
        }
        value={reply.own}
        disabled={busy}
        onChange={(e) => change({ own: e.target.value })}
      />
      <div className="flex justify-end gap-2">
        {at > 0 && (
          <Button kind="second" onClick={() => setAt(at - 1)}>
            Back
          </Button>
        )}
        <Button type="submit" disabled={!ready} aria-disabled={early}>
          {last ? 'Answer' : 'Next'}
        </Button>
      </div>
    </form>
  );
}

/** What the agent waits for, on top of the composer. */
export function Request({
  item: { id, content },
  folder,
  note,
  focus,
  off,
  onAnswer,
}: {
  item: Item;
  folder: string;
  /** `1 of 2` when several wait. */
  note?: string;
  /** The one before had the focus. It goes to the card, never to a button. */
  focus: boolean;
  /** The machine is away. What was written stays. */
  off: boolean;
  onAnswer: (answer: RequestAnswer) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const common = {
    off,
    ...useCard(focus),
    folder,
    note,
    busy,
    onAnswer: (answer: RequestAnswer) => {
      setBusy(true);
      void onAnswer(answer).then((done) => {
        setBusy(false);
        if (done) localStorage.removeItem(answerKey(id));
      });
    },
  };
  if (content.kind === 'approval')
    return <Approval content={content} {...common} />;
  if (content.kind === 'question')
    return <Questions id={id} content={content} {...common} />;
  return null;
}
