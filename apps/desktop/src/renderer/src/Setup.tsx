import { useState } from 'react';
import { Check, CircleAlert, Monitor } from 'lucide-react';
import { Dialog } from '@agent-kit/ui';
import type { Client } from './client.ts';
import { AddMachine } from './Machines.tsx';
import { Output } from './Service.tsx';
import { Button, Spin } from './ui.tsx';
import { computer } from './computer.ts';

const STEPS = [
  'Copy the service and start it at every login',
  'Wait for it to answer',
];

/** Shown until the background service on this computer has been set up. */
export function Setup({
  clients,
  onDone,
}: {
  clients: Client[];
  onDone: () => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [step, setStep] = useState<number | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const failed = output !== null;
  const install = async () => {
    setOutput(null);
    setStep(0);
    const result = await window.desktop.installService();
    if (result.ok) {
      setStep(1);
      return onDone();
    }
    setStep(null);
    setOutput(result.output);
  };
  const Icon = failed ? CircleAlert : Monitor;
  const [title, about] = failed
    ? [
        'The service did not start',
        `The output below says why. Nothing else on this ${computer()} was changed.`,
      ]
    : step !== null
      ? [`Setting up this ${computer()}`, 'This takes a few seconds.']
      : [
          `Set up this ${computer()}`,
          'Agents run in a background service, so they keep working when this window is closed. The service starts by itself when you log in.',
        ];
  return (
    <div className="flex flex-1 items-center justify-center px-4 pb-12">
      <div className="flex w-full max-w-[440px] flex-col gap-4">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-muted">
          <Icon
            size={22}
            strokeWidth={1.75}
            className={failed ? 'text-destructive-text' : undefined}
          />
        </span>
        <div className="flex flex-col gap-1.5">
          <h1 className="text-xl font-semibold tracking-[-0.01em]">{title}</h1>
          <p className="text-sm leading-[22px] text-muted-foreground">
            {about}
          </p>
        </div>
        {step !== null && (
          <ol className="card px-3.5 py-1" role="status">
            {STEPS.map((text, i) => (
              <li
                key={text}
                className={`flex h-9 items-center gap-2 border-t first:border-t-0 ${i > step ? 'text-muted-foreground' : ''}`}
              >
                <span className="w-[15px]">
                  {i < step ? (
                    <Check size={15} strokeWidth={2} />
                  ) : (
                    i === step && <Spin size={15} />
                  )}
                </span>
                {text}
              </li>
            ))}
          </ol>
        )}
        {failed && (
          <div role="alert">
            <Output text={output} />
          </div>
        )}
        <div className="flex gap-2">
          <Button disabled={step !== null} onClick={() => void install()}>
            {step !== null && <Spin />}
            {failed
              ? 'Try again'
              : step !== null
                ? 'Installing'
                : 'Install the service'}
          </Button>
          {step === null && (
            <Button kind="second" onClick={() => setAdding(true)}>
              Connect to another machine
            </Button>
          )}
        </div>
      </div>
      {adding && (
        <Dialog open onOpenChange={setAdding}>
          <Dialog.Content size="sm" aria-describedby={undefined}>
            <Dialog.Title className="text-[15px] font-semibold">
              Connect to another machine
            </Dialog.Title>
            <AddMachine
              dialog
              clients={clients}
              onAdded={onDone}
              onTyped={() => {}}
              onClose={() => setAdding(false)}
            />
          </Dialog.Content>
        </Dialog>
      )}
    </div>
  );
}
