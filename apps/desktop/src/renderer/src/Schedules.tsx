import { useState } from 'react';
import type { NewSchedule, Schedule, When } from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import { Clock, Trash2 } from 'lucide-react';
import { useAttempt } from './hooks.ts';
import {
  Button,
  Dialog,
  Field,
  IconButton,
  Input,
  MenuItem,
  Pick,
  Spin,
  TextArea,
} from './ui.tsx';
import { capital, dayAndTime, DAYS, whenText } from './words.ts';
import type { Entry } from './world.ts';

const KINDS: Record<When['kind'], string> = {
  once: 'Once',
  days: 'On days',
  every: 'Again and again',
};
/** As `datetime-local` wants it, on this computer's clock. */
const local = (time: number) =>
  new Date(time - new Date(time).getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
const nextHour = () => new Date().setMinutes(60, 0, 0);

const Line = ({
  schedule: { text, when, next, resume, by },
  onRemove,
}: {
  schedule: Schedule;
  onRemove: () => void;
}) => (
  <li className="flex items-center gap-2.5 border-t py-2 pl-3 pr-1.5 first:border-t-0">
    <Clock size={15} strokeWidth={1.75} className="text-muted-foreground" />
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate">
        {resume ? 'Continue after the limit' : text}
      </span>
      <span className="truncate text-xs text-muted-foreground">
        {when.kind === 'once'
          ? capital(dayAndTime(next))
          : `${whenText(when)} · next ${dayAndTime(next)}`}
        {by && ` · set by ${by}`}
      </span>
    </span>
    <IconButton
      icon={Trash2}
      label={`Remove “${text}”`}
      size={15}
      onClick={onRemove}
    />
  </li>
);

/** The messages that a thread gets at set times, and a new one, or only one. */
export function Schedules({
  entry: { client, thread },
  change,
  onClose,
}: {
  entry: Entry;
  /** Only this one, to change or remove it. */
  change?: Schedule;
  onClose: () => void;
}) {
  const attempt = useAttempt();
  const path = `threads/${thread.id}/schedules`;
  const old = change?.when;
  const minutes = old?.kind === 'every' ? old.minutes : 60;
  const [text, setText] = useState(change?.text ?? '');
  const [kind, setKind] = useState<When['kind']>(old?.kind ?? 'once');
  const [at, setAt] = useState(() =>
    local(old?.kind === 'once' ? old.at : nextHour())
  );
  const [days, setDays] = useState(
    old?.kind === 'days' ? old.days : [1, 2, 3, 4, 5]
  );
  const [time, setTime] = useState(old?.kind === 'days' ? old.time : '08:30');
  const [every, setEvery] = useState(
    String(minutes % 60 ? minutes : minutes / 60)
  );
  const [unit, setUnit] = useState<'minutes' | 'hours'>(
    minutes % 60 ? 'minutes' : 'hours'
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const when = (): When => {
    if (kind === 'once') return { kind, at: new Date(at).getTime() };
    if (kind === 'days') return { kind, days, time };
    return { kind, minutes: Number(every) * (unit === 'hours' ? 60 : 1) };
  };
  const remove = (id: string) =>
    attempt(client.call('DELETE', `${path}/${id}`));
  const add = () => {
    setBusy(true);
    setProblem(null);
    const body: NewSchedule = { text, when: when() };
    client
      .call('POST', path, body)
      .then(
        async () => {
          if (!change) return setText('');
          await remove(change.id);
          onClose();
        },
        (error) => setProblem((error as Error).message)
      )
      .finally(() => setBusy(false));
  };

  return (
    <Dialog
      wide
      title={change ? 'Change scheduled message' : 'Scheduled messages'}
      about={`“${thread.title}” gets them at their time, also while this app is closed.`}
      onClose={onClose}
      onSubmit={add}
      buttons={
        <>
          {change && (
            <Button
              kind="quiet"
              className="mr-auto"
              onClick={() =>
                void remove(change.id).then((done) => done && onClose())
              }
            >
              Remove
            </Button>
          )}
          <Button kind="second" onClick={onClose}>
            {change ? 'Cancel' : 'Close'}
          </Button>
          <Button type="submit" disabled={!text.trim() || busy}>
            {busy && <Spin />}
            {change ? 'Save' : 'Schedule'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {!change && thread.schedules.length > 0 && (
          <ul
            aria-label="Scheduled"
            className="card max-h-[168px] overflow-y-auto"
          >
            {thread.schedules.map((schedule) => (
              <Line
                key={schedule.id}
                schedule={schedule}
                onRemove={() => void remove(schedule.id)}
              />
            ))}
          </ul>
        )}
        <Field label={change ? 'Message' : 'New message'}>
          <TextArea
            autoFocus
            rows={3}
            value={text}
            placeholder="Check the open pull requests"
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        <div className="flex flex-col gap-1.5" role="group" aria-label="When">
          <span className="font-medium">When</span>
          <div className="flex min-h-[34px] flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenu.Trigger asChild>
                <Pick aria-label="How often" className="-ml-2">
                  <b>{KINDS[kind]}</b>
                </Pick>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="start" className="min-w-[168px]">
                {(Object.keys(KINDS) as When['kind'][]).map((each) => (
                  <MenuItem
                    key={each}
                    chosen={each === kind}
                    onSelect={() => setKind(each)}
                  >
                    {KINDS[each]}
                  </MenuItem>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu>
            {kind === 'once' && (
              <Input
                type="datetime-local"
                aria-label="Date and time"
                className="w-auto"
                value={at}
                onChange={(e) => setAt(e.target.value)}
              />
            )}
            {kind === 'days' && (
              <>
                <div className="flex gap-0.5">
                  {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                    <button
                      key={day}
                      type="button"
                      aria-label={DAYS[day]}
                      aria-pressed={days.includes(day)}
                      className="day"
                      onClick={() =>
                        setDays(
                          days.includes(day)
                            ? days.filter((d) => d !== day)
                            : [...days, day]
                        )
                      }
                    >
                      {DAYS[day]!.slice(0, 2)}
                    </button>
                  ))}
                </div>
                <Input
                  type="time"
                  aria-label="Time"
                  className="w-auto"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </>
            )}
            {kind === 'every' && (
              <>
                <span className="text-muted-foreground">every</span>
                <Input
                  type="number"
                  min={1}
                  step={1}
                  aria-label="Number"
                  className="w-[64px] text-right"
                  value={every}
                  onChange={(e) => setEvery(e.target.value)}
                />
                <div className="flex gap-0.5">
                  {(['minutes', 'hours'] as const).map((each) => (
                    <button
                      key={each}
                      type="button"
                      aria-pressed={each === unit}
                      data-on={each === unit || undefined}
                      className="pick"
                      onClick={() => setUnit(each)}
                    >
                      {each}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          {problem ? (
            <span role="alert" className="text-xs text-destructive-text">
              {problem}
            </span>
          ) : (
            kind === 'days' &&
            !client.local && (
              <span className="text-xs text-muted-foreground">
                The time is on the clock of {client.name}.
              </span>
            )
          )}
        </div>
      </div>
    </Dialog>
  );
}
