import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { Action } from './actions.ts';
import { useAttempt } from './hooks.ts';
import { Button, Dialog } from './ui.tsx';
import { agentName, count } from './words.ts';
import { useWorld, type Entry } from './world.ts';

/**
 * Restarting the agent of a thread: its program ends, and the next message
 * starts it again with the same conversation. It asks first when that stops
 * something.
 */
export function useRestart(entry: Entry) {
  const { client, thread } = entry;
  const { all } = useWorld();
  const attempt = useAttempt();
  const [asking, setAsking] = useState(false);
  const name = agentName(thread.agent);
  const stops =
    thread.startedAt !== null ||
    thread.status === 'needs_you' ||
    Boolean(thread.background);
  // One Codex serves all its threads on a machine.
  const others =
    thread.agent === 'codex'
      ? all.filter(
          (e) =>
            e.client === client &&
            e.key !== entry.key &&
            e.thread.agent === 'codex' &&
            e.thread.startedAt !== null
        ).length
      : 0;

  const restart = () =>
    void attempt(
      client
        .call('POST', `threads/${thread.id}/restart`)
        .catch((error: Error & { status?: number }) => {
          if (error.status === 404)
            error.message = `Update Agent Kit on ${client.name} to restart an agent.`;
          throw error;
        })
    );

  const action: Action = {
    id: 'restart',
    icon: RotateCcw,
    label: stops ? 'Restart agent…' : 'Restart agent',
    disabled: client.state !== 'online',
    ends: true,
    run: () => (stops ? setAsking(true) : restart()),
  };

  const question = asking && (
    <Dialog
      title={`Restart ${name}?`}
      onClose={() => setAsking(false)}
      buttons={
        <>
          <Button kind="second" autoFocus onClick={() => setAsking(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              setAsking(false);
              restart();
            }}
          >
            Restart
          </Button>
        </>
      }
    >
      <p>It stops what it does now. The conversation stays.</p>
      {others > 0 && (
        <p className="mt-2 text-muted-foreground">
          If {name} does not answer, its other {count(others, 'working thread')}{' '}
          {others === 1 ? 'stops' : 'stop'} too.
        </p>
      )}
    </Dialog>
  );

  return { action, question, restart };
}
