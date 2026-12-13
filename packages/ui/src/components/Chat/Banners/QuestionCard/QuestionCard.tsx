import { forwardRef, useState } from 'react';
import { cn } from '../../../../lib/utils';
import { Button } from '../../../Button';
import { Input } from '../../../Input';

export interface QuestionCardQuestion {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export interface QuestionCardProps {
  questions: QuestionCardQuestion[];
  /** Answers by question text. Several choices are joined with a comma. */
  onAnswer: (answers: Record<string, string>) => void;
  isLoading?: boolean;
  className?: string;
}

/** Questions from the agent: pick from its choices or write an answer. */
export const QuestionCard = forwardRef<HTMLFormElement, QuestionCardProps>(
  ({ questions, onAnswer, isLoading = false, className }, ref) => {
    const [chosen, setChosen] = useState<Record<string, string[]>>({});
    const [written, setWritten] = useState<Record<string, string>>({});

    const answer = ({ question }: QuestionCardQuestion) =>
      [...(chosen[question] ?? []), written[question]?.trim()]
        .filter(Boolean)
        .join(', ');
    const complete = questions.every((q) => answer(q));

    const toggle = (q: QuestionCardQuestion, label: string) => {
      const now = chosen[q.question] ?? [];
      const others = q.multiSelect ? now.filter((l) => l !== label) : [];
      setChosen({
        ...chosen,
        [q.question]: now.includes(label) ? others : [...others, label],
      });
      if (!q.multiSelect) setWritten({ ...written, [q.question]: '' });
    };

    return (
      <form
        ref={ref}
        aria-label="Question from the agent"
        className={cn(
          'flex flex-col gap-4 p-3 rounded-lg bg-info/10 border border-info/20 text-sm max-h-[60vh] overflow-y-auto',
          className
        )}
        onSubmit={(e) => {
          e.preventDefault();
          if (complete && !isLoading)
            onAnswer(
              Object.fromEntries(questions.map((q) => [q.question, answer(q)]))
            );
        }}
      >
        {questions.map((q) => (
          <fieldset key={q.question} className="flex flex-col gap-2 min-w-0">
            <legend className="font-medium text-foreground mb-2">
              {q.question}
            </legend>
            {q.options.map(({ label, description }) => {
              const selected = chosen[q.question]?.includes(label) ?? false;
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggle(q, label)}
                  className={cn(
                    'rounded-md border px-3 py-2 text-left bg-background transition-colors hover:bg-accent',
                    selected && 'border-primary ring-1 ring-primary'
                  )}
                >
                  <span className="font-medium">{label}</span>
                  {description && (
                    <span className="block text-xs text-muted-foreground">
                      {description}
                    </span>
                  )}
                </button>
              );
            })}
            <Input
              aria-label={`Your own answer to: ${q.question}`}
              placeholder="Or write your own answer"
              value={written[q.question] ?? ''}
              onChange={(e) => {
                setWritten({ ...written, [q.question]: e.target.value });
                if (!q.multiSelect && e.target.value)
                  setChosen({ ...chosen, [q.question]: [] });
              }}
            />
          </fieldset>
        ))}
        <Button
          type="submit"
          variant="primary"
          size="sm"
          className="self-end"
          disabled={!complete}
          isLoading={isLoading}
        >
          Answer
        </Button>
      </form>
    );
  }
);

QuestionCard.displayName = 'QuestionCard';
