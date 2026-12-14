import type { ItemContent } from '@agent-kit/protocol';

// What agents read: how other threads work, and who a message is from.

export const INSTRUCTIONS = `Agent Kit runs you as a thread. You can start other threads, which are separate agents with their own conversation, and exchange messages with them.

- A thread you start knows nothing about your conversation. Put everything it needs into the message.
- When a thread you started or wrote to stops working, you get a message with its last reply, every time. If it still runs something in the background, the message says so and another one follows. So after starting or messaging threads, end your turn if you have nothing else to do. Do not wait, sleep or read a thread in a loop.
- A person points to a thread by writing @ and its title, followed by its reference, such as @Reviewer (my-mac/t_8f3k2a).
- Do not thank a thread or confirm that you got its report. Every message makes it work again. Write only when you need something from it.
- If threads change files at the same time, give each its own folder, for example a Git worktree.
- Settle the threads you started with thread_settle once their work is finished and nobody needs them.`;

/** For programs that are no thread, such as Claude Code in a terminal. */
export const INSTRUCTIONS_OUTSIDE = `Agent Kit runs coding agents as threads, on this computer and on others. You can start threads, write to them and read what they answer. The person sees all of them in the Agent Kit app.

- A thread knows nothing about your conversation. Put everything it needs into the message.
- You are no thread yourself, so nobody can write to you. To get a reply, use thread_read with "wait".
- A thread that waits for a person goes on only after the person has answered in the app. Tell them.
- If threads change files at the same time, give each its own folder, for example a Git worktree.
- Settle the threads you started with thread_settle once their work is finished and nobody needs them.`;

const MAX_REPLY = 8_000;

/** Keeps the start and the end of a very long reply. */
export const shorten = (text: string, max = MAX_REPLY) =>
  text.length <= max
    ? text
    : `${text.slice(0, max / 2)}\n\n[… ${text.length - max} characters left out, thread_read has them …]\n\n${text.slice(-max / 2)}`;

const OUTCOME = {
  completed: 'finished',
  interrupted: 'was stopped',
  failed: 'failed',
};

/** What a thread hears after a restart that interrupted it, or others it works with. */
export const restartText = (
  own: boolean,
  others: { title: string; ref: string }[]
) =>
  [
    own
      ? 'The service restarted and interrupted you. What you did last may be done, half done or not done, and commands that ran then were probably stopped. First check that, for example files, commits and threads that you started. Do nothing twice. Then go on with your task.'
      : 'The service restarted.',
    others.length &&
      `It also interrupted ${others.length > 1 ? 'these threads, which wait' : 'this thread, which waits'} for you:\n${others.map((o) => `- @${o.title} (${o.ref})`).join('\n')}\n\nTo let one go on, write to it with thread_send. It keeps its conversation.`,
  ]
    .filter(Boolean)
    .join('\n\n');

/** After the text, because a command works only at its start. */
export const withFiles = (text: string, paths: string[]) =>
  [
    text,
    paths.length && `Attached files:\n${paths.map((p) => `- ${p}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');

/** The message as the agent gets it. `hears`: the sender gets the final reply by itself. */
export function toPrompt(
  { from, text }: Extract<ItemContent, { kind: 'user' }>,
  hears: boolean
) {
  switch (from.kind) {
    case 'person':
      return text;
    case 'schedule':
      // A command works only at the start of a message.
      return text.startsWith('/')
        ? text
        : `[Agent Kit] Scheduled message. The person who wrote it may not be there now.\n\n${text}`;
    case 'restart':
      return `[Agent Kit] ${text}`;
    case 'outside':
      return `[Agent Kit] Message from "${from.title}", a program outside Agent Kit. It can read your reply, but you cannot write to it.\n\n${text}`;
    case 'thread':
      return [
        `[Agent Kit] Message from thread "${from.title}" (${from.ref}). ${
          hears
            ? 'It gets your final reply by itself, so do not send it one.'
            : 'It does not see your reply. To answer, use thread_send.'
        }`,
        text,
      ].join('\n\n');
    case 'report':
      if (from.removed)
        return `[Agent Kit] A person did not let your message to thread "${from.title}" (${from.ref}) through. That thread never saw it.`;
      return [
        `[Agent Kit] Thread "${from.title}" (${from.ref}) ${
          from.background
            ? `${from.outcome === 'completed' ? 'ended its turn' : OUTCOME[from.outcome]}, but is not finished: it still runs something in the background. You get another message when that is done`
            : OUTCOME[from.outcome]
        }.`,
        from.outcome === 'failed'
          ? `The error: ${text}`
          : `Its last reply:\n${text}`,
        'Use thread_read to see more, thread_send to continue it.',
      ].join('\n\n');
  }
}
