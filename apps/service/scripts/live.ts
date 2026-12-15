// One tiny real turn, printing Agent Kit's events. Uses your subscription.
//   node scripts/live.ts claude "Say hi"            in a new scratch folder
// Requests are approved and questions get the first choice. A message that
// starts with "deny" in an approval's input is declined.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { PermissionLevel } from '@agent-kit/protocol';
import { realAdapters } from '../src/adapters/index.ts';
import type { Setup } from '../src/adapters/types.ts';
import { readArgs } from '../src/args.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    permission: { type: 'string', default: 'ask' },
    model: { type: 'string' },
    folder: { type: 'string' },
    attachments: { type: 'string' },
    steer: { type: 'string' },
    stop: { type: 'boolean', default: false },
    after: { type: 'string', default: '3000' },
    wait: { type: 'string', default: '0' },
    probe: { type: 'boolean', default: false },
    args: { type: 'string', default: '' },
    compactAfter: { type: 'string' },
    compactFirst: { type: 'boolean', default: false },
  },
});
const [kind = 'claude', ...messages] = positionals;
const adapter = realAdapters.find((a) => a.kind === kind);
if (!adapter) throw new Error(`There is no adapter for ${kind}.`);

const setup: Setup = {
  path: null,
  home: null,
  args: readArgs(adapter.kind, values.args),
  env: {},
  usage: true,
  compactAfter: Number(values.compactAfter) || null,
  signIn: 'google',
  key: null,
  project: null,
  location: null,
};

if (values.probe) {
  const { commands, ...info } = await adapter.probe(setup);
  console.log(JSON.stringify(info, null, 2), `${commands.length} commands`);
  process.exit();
}

const text = { value: '' };
let ended = () => {};
const session = await adapter.open(
  {
    threadId: 'live',
    folder: values.folder ?? mkdtempSync(join(tmpdir(), 'agent-kit-live-')),
    model: values.model ?? null,
    effort: null,
    fast: false,
    permission: values.permission as PermissionLevel,
    instructions: null,
    sessionId: null,
    tools: null,
    attachments: values.attachments,
  },
  setup,
  (event) => {
    if (event.type === 'reasoning_delta') return;
    if (event.type === 'text_delta') {
      text.value += event.text;
      return;
    }
    if (event.type === 'commands')
      return console.log('commands', event.commands.length);
    console.log(JSON.stringify(event).slice(0, 400));
    if (event.type === 'request') {
      const { content } = event;
      const declined = JSON.stringify(content).includes('DENY');
      void session.answer(
        event.requestId,
        content.kind === 'question'
          ? {
              kind: 'question',
              answers: Object.fromEntries(
                content.questions.map((q) => [
                  q.question,
                  q.options[0]?.label ?? 'yes',
                ])
              ),
            }
          : { kind: 'approval', approved: !declined }
      );
    }
    if (event.type === 'turn_ended') {
      console.log(`streamed ${text.value.length} characters`);
      text.value = '';
      ended();
    }
    if (event.type === 'closed') process.exit(1);
  }
);
for (const [i, message] of messages.entries()) {
  const done = new Promise<void>((resolve) => (ended = resolve));
  console.log(`> ${message}`);
  await session.send(
    {
      text: message,
      images: [],
      compactFirst: values.compactFirst && i === messages.length - 1,
    },
    'turn'
  );
  if (i === 0 && (values.steer || values.stop))
    setTimeout(() => {
      console.log(values.stop ? '> stop' : `> steer: ${values.steer}`);
      if (values.stop) void session.interrupt();
      else void session.send({ text: values.steer!, images: [] }, 'steer');
    }, Number(values.after));
  await done;
}
// Time for an agent that goes on by itself, after work in the background.
await new Promise((resolve) => setTimeout(resolve, Number(values.wait)));
await session.close();
process.exit();
