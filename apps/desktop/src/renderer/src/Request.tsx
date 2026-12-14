import { useState } from 'react';
import type {
  Item,
  ItemContent,
  Question,
  RequestAnswer,
} from '@agent-kit/protocol';
import { Check, CircleHelp } from 'lucide-react';
import { requestTitle, toolDetails } from './tools.ts';
import { Button, Input } from './ui.tsx';

type Content<K> = Extract<ItemContent, { kind: K }>;
type Answer = (answer: RequestAnswer) => void;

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
  onAnswer,
}: {
  content: Content<'approval'>;
  folder: string;
  note?: string;
  busy: boolean;
  onAnswer: Answer;
}) {
  const title = requestTitle(content, folder);
  const details = toolDetails(content.tool, content.input, folder);
  const answer = (approved: boolean) =>
    onAnswer({ kind: 'approval', approved });
  return (
    <section className="request" aria-label={title}>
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
        <Button kind="second" disabled={busy} onClick={() => answer(false)}>
          Decline
        </Button>
        <Button disabled={busy} onClick={() => answer(true)}>
          Approve
        </Button>
      </div>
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
  content: { questions },
  note,
  busy,
  onAnswer,
}: {
  content: Content<'question'>;
  note?: string;
  busy: boolean;
  onAnswer: Answer;
}) {
  const [at, setAt] = useState(0);
  const [replies, setReplies] = useState<Reply[]>(
    questions.map(() => ({ chosen: [], own: '' }))
  );
  const question = questions[at]!;
  const reply = replies[at]!;
  const change = (part: Partial<Reply>) =>
    setReplies(replies.map((r, i) => (i === at ? { ...r, ...part } : r)));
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
  const ready = Boolean(toText(reply, question)) && !busy;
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
          className="flex max-h-[260px] flex-col gap-1.5 overflow-y-auto"
        >
          {question.options.map(({ label, description }) => {
            const on =
              reply.chosen.includes(label) &&
              (question.multiSelect || !reply.own.trim());
            return (
              <button
                key={label}
                type="button"
                role={question.multiSelect ? 'checkbox' : 'radio'}
                aria-checked={on}
                disabled={busy}
                className="option shrink-0"
                onClick={() => choose(label)}
              >
                <span className="mark">
                  {question.multiSelect && on && (
                    <Check size={12} strokeWidth={3} />
                  )}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{label}</span>
                  {description && (
                    <span className="text-xs text-muted-foreground">
                      {description}
                    </span>
                  )}
                </span>
              </button>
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
        <Button type="submit" disabled={!ready}>
          {last ? 'Answer' : 'Next'}
        </Button>
      </div>
    </form>
  );
}

/** What the agent waits for, on top of the composer. */
export function Request({
  item: { content },
  folder,
  note,
  onAnswer,
}: {
  item: Item;
  folder: string;
  /** `1 of 2` when several wait. */
  note?: string;
  onAnswer: (answer: RequestAnswer) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const common = {
    folder,
    note,
    busy,
    onAnswer: (answer: RequestAnswer) => {
      setBusy(true);
      void onAnswer(answer).finally(() => setBusy(false));
    },
  };
  if (content.kind === 'approval')
    return <Approval content={content} {...common} />;
  if (content.kind === 'question')
    return <Questions content={content} {...common} />;
  return null;
}
