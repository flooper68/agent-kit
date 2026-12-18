import type {
  AgentInfo,
  AgentKind,
  ContextDetail,
  McpAppResource,
  McpAppToolInfo,
  McpAppToolResult,
  Outcome,
  RequestAnswer,
  UsageWindow,
} from '@agent-kit/protocol';
import { UserError } from '../common.ts';
import { spawn } from 'node:child_process';
import { notFound, THREAD_ENV } from '../system.ts';
import { fakeVersion } from './fake-programs.ts';
import type {
  AgentAdapter,
  AgentEvent,
  SessionConfig,
  Setup,
  SignInEvents,
  SignInRun,
  SessionChange,
  BackgroundTask,
} from './types.ts';

// A scripted agent for tests and for looking at the app without a model. Each
// line of a message is one step; a line it does not know is repeated back.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const fakeInfo: AgentInfo = {
  kind: 'fake',
  name: 'Fake',
  installed: true,
  signedIn: true,
  version: '1.0.0',
  plan: null,
  windows: [{ name: '5 hours', percent: 40, minutes: 300, resetsAt: null }],
  problem: null,
  models: [
    {
      id: 'small',
      name: 'Small',
      efforts: ['low', 'high'],
      fast: 'Twice as fast. Costs more.',
    },
    { id: 'large', name: 'Large', efforts: [] },
  ],
  permissions: ['ask', 'edits', 'auto', 'full'],
  commands: [
    {
      name: 'compact',
      description: 'Shorten the conversation',
      kind: 'command',
    },
    {
      name: 'clear',
      description: 'Start the conversation again',
      kind: 'command',
    },
    {
      name: 'greet',
      description: 'Say hello',
      argumentHint: '[name]',
      kind: 'command',
    },
    {
      name: 'review',
      description: 'Review the current changes',
      kind: 'skill',
    },
  ],
};

/** Invented limits for the stand-ins: one too fast, one used up, one calm. */
const fakeWindows = (kind: AgentKind): UsageWindow[] => {
  const [HOUR, DAY] = [3_600_000, 86_400_000];
  const now = Date.now();
  const short = (percent: number, left: number, of = '') => ({
    name: `5 hours${of}`,
    percent,
    minutes: 300,
    resetsAt: now + left * HOUR,
  });
  const week = (percent: number, left: number, of = '') => ({
    name: `Week${of}`,
    percent,
    minutes: 10_080,
    resetsAt: now + left * DAY,
  });
  switch (kind) {
    case 'claude':
      return [short(88, 2), week(31, 2.7), week(12, 2.7, ', Opus')];
    case 'codex':
      return [short(9, 3), week(100, 4.8)];
    case 'antigravity':
      return [week(8, 3.8, ', Gemini'), week(35, 3.8, ', Claude and GPT')];
    default:
      return fakeInfo.windows;
  }
};

/** Parts as Claude gives them, with invented names. */
export const fakeContext = (total: number): ContextDetail => ({
  used: 116_500,
  total,
  compactsAt: total - 33_000,
  parts: [
    { id: 'messages', name: 'Messages', kind: 'used', tokens: 48_200 },
    { id: 'mcp_tools', name: 'MCP tools', kind: 'used', tokens: 24_900 },
    { id: 'system_tools', name: 'System tools', kind: 'used', tokens: 15_800 },
    {
      id: 'system_prompt',
      name: 'System prompt',
      kind: 'used',
      tokens: 12_400,
    },
    { id: 'skills', name: 'Skills', kind: 'used', tokens: 7_200 },
    {
      id: 'mcp_instructions',
      name: 'MCP server instructions',
      kind: 'used',
      tokens: 3_900,
    },
    { id: 'memory_files', name: 'Memory files', kind: 'used', tokens: 2_600 },
    { id: 'custom_agents', name: 'Custom agents', kind: 'used', tokens: 1_500 },
    {
      id: 'autocompact_buffer',
      name: 'Autocompact buffer',
      kind: 'buffer',
      tokens: 33_000,
    },
    {
      id: 'free_space',
      name: 'Free space',
      kind: 'free',
      tokens: total - 116_500 - 33_000,
    },
    {
      id: 'mcp_tools_deferred',
      name: 'MCP tools, not loaded',
      kind: 'deferred',
      tokens: 702_400,
    },
    {
      id: 'system_tools_deferred',
      name: 'System tools, not loaded',
      kind: 'deferred',
      tokens: 18_900,
    },
  ],
  lists: [
    {
      kind: 'mcp',
      items: [
        { name: 'issues', count: 18, tokens: 9_800 },
        { name: 'docs-search', count: 6, tokens: 4_100 },
        { name: 'calendar', count: 11, tokens: 11_000 },
      ],
    },
    {
      kind: 'memory',
      items: [
        {
          name: 'CLAUDE.md',
          path: '/home/sam/parser/CLAUDE.md',
          tokens: 1_700,
        },
        { name: 'CLAUDE.md', path: '/home/sam/.claude/CLAUDE.md', tokens: 900 },
      ],
    },
    {
      kind: 'skills',
      items: ['release-notes', 'changelog', 'grammar', 'pdf'].map((name) => ({
        name,
        tokens: 1_800,
      })),
    },
    {
      kind: 'agents',
      items: [
        { name: 'reviewer', tokens: 800 },
        { name: 'tester', tokens: 700 },
      ],
    },
  ],
});

export function createFakeAdapter(
  options: {
    stepMs?: number;
    kind?: AgentKind;
    name?: string;
    /** The folder with its scripted program, when there is one. */
    programs?: string;
  } = {}
) {
  const stepMs = options.stepMs ?? 0;
  const { kind = 'fake', name = 'Fake' } = options;
  const opened: (SessionConfig & { setup: Setup })[] = [];
  let count = 0;
  let signedIn = true;

  /**
   * With codes as they are for Claude: `good#code` works, one without `#` is
   * asked for again, and others end it. The stand-in for Codex shows a code and
   * finishes by itself. The variable FAKE_SIGN_IN changes that: `never`, or why
   * it ends.
   */
  const signIn = (setup: Setup, on: SignInEvents): SignInRun => {
    let over = false;
    const later = (ms: number, act: () => void) =>
      setTimeout(() => over || act(), ms).unref();
    const end: SignInEvents['ended'] = (why) => {
      over = true;
      if (!why) signedIn = true;
      on.ended(why);
    };
    const how = setup.env.FAKE_SIGN_IN;
    const url = `https://${kind}.example.com/sign-in`;
    const device = kind === 'codex';
    later(stepMs, () => {
      if (how === 'devices' || how === 'other') return end(how);
      on.link(device ? { url, code: 'TEST-CODE' } : { url });
      if (device && how !== 'never') later(stepMs * 50, () => end(null));
    });
    return {
      ...(device
        ? {}
        : {
            finish: (code) =>
              void later(stepMs * 20, () =>
                code === 'good#code'
                  ? end(null)
                  : code.includes('#')
                    ? end('code')
                    : on.refused()
              ),
          }),
      cancel: () => void (over = true),
    };
  };

  const adapter: AgentAdapter & {
    opened: typeof opened;
    /** The texts of the turns, as they were sent. */
    sent: string[];
    /** What open sessions were given. */
    changes: SessionChange[];
    /** It does not react to a stop. */
    deaf?: boolean;
    /** Cannot change the permission of a running session. */
    fixed?: boolean;
    /** Takes time before it accepts a message for the running turn, or refuses. */
    steers?: () => Promise<void>;
  } = {
    kind,
    opened,
    sent: [],
    changes: [],
    signIn,
    signOut: async () => {
      signedIn = false;
      return true;
    },
    probe: async () => ({
      ...fakeInfo,
      kind,
      name,
      ...(options.programs && {
        version: fakeVersion(options.programs, kind),
      }),
      windows: fakeWindows(kind),
      plan: kind === 'claude' ? 'max' : null,
      ...(signedIn
        ? {}
        : {
            signedIn,
            windows: [],
            problem: `${name} is not signed in. Run \`${kind} login\` in a terminal on this machine.`,
          }),
      ...(options.programs && !fakeVersion(options.programs, kind)
        ? {
            installed: false,
            signedIn: false,
            models: [],
            windows: [],
            problem: notFound(name, null),
          }
        : {}),
    }),
    /** A title of the first words, in quotes. It can fail, and be slow. */
    async write(prompt) {
      const message = /<message>\n([^]*)\n<\/message>/.exec(prompt.text)?.[1];
      if (!message || /title fails/.test(message))
        throw new Error('The fake agent could not write it.');
      if (/title is slow/.test(message))
        await new Promise((r) => setTimeout(r, 2_000));
      const words = message.split(/\s+/).slice(0, 4).join(' ');
      return `"${words.charAt(0).toUpperCase()}${words.slice(1)}"\nMore lines.`;
    },
    async open(config, setup, emit) {
      opened.push({ ...config, setup });
      if (config.model === 'broken')
        throw new Error('The fake agent could not start.');
      if (options.programs && !fakeVersion(options.programs, kind))
        throw new Error(notFound(name, null));
      let turn = 0;
      let closed = false;
      /** The process of `shell` while it runs: the program of this session. */
      let program: number | undefined;
      const background = new Map<string, BackgroundTask>();
      let { permission } = config;
      let planned = 0;
      const steered: string[] = [];
      const waiting = new Map<string, (answer: RequestAnswer) => void>();
      const id = (kind: string) => `${kind}-${++count}`;
      if (!config.sessionId) emit({ type: 'session', sessionId: id('fake') });
      emit({ type: 'commands', commands: fakeInfo.commands });
      // What a real program says it has, as a test gives it.
      if (setup.env.FAKE_SETUP)
        emit({ type: 'setup', setup: JSON.parse(setup.env.FAKE_SETUP) });

      const say = async (text: string, live: () => boolean, ms = stepMs) => {
        const textId = id('text');
        for (const word of text.split(/(?<= )/)) {
          if (!live()) return;
          emit({ type: 'text_delta', id: textId, text: word });
          await sleep(ms);
        }
        if (live()) emit({ type: 'text_ended', id: textId, kind: 'text' });
      };
      const ask = (
        content: Extract<AgentEvent, { type: 'request' }>['content']
      ) =>
        new Promise<RequestAnswer>((resolve) => {
          const requestId = id('request');
          waiting.set(requestId, resolve);
          emit({ type: 'request', requestId, content });
        });

      let unseen = false;
      const showTasks = () =>
        emit({ type: 'background', tasks: [...background.values()] });
      const endTask = (task: string, outcome: Outcome) => {
        emit({ type: 'task_ended', id: task, outcome });
        background.delete(task);
        showTasks();
      };

      const step = async (line: string, live: () => boolean) => {
        const [word, ...rest] = line.split(' ');
        const text = rest.join(' ');
        switch (word) {
          case 'background': {
            // `background 200 Done.` ends and says so in a turn of its own.
            const [, ms, said] = /^(\d+) ?(.*)$/.exec(text) ?? [];
            const task = {
              id: id('task'),
              kind: 'command' as const,
              title: `sleep ${ms ?? 'forever'}`,
            };
            background.set(task.id, task);
            showTasks();
            if (!ms) return;
            void sleep(Number(ms)).then(async () => {
              if (closed || !background.has(task.id)) return;
              endTask(task.id, 'completed');
              if (!said) return;
              const mine = ++turn;
              emit({ type: 'turn_started' });
              await say(said, () => !closed && turn === mine);
              if (!closed && turn === mine)
                emit({ type: 'turn_ended', outcome: 'completed' });
            });
            return;
          }
          case 'late': {
            // A command in the background that the list names only in the
            // next turn, as Claude may do.
            const callId = id('call');
            const input = { command: 'sleep 60', run_in_background: true };
            emit({ type: 'tool_started', callId, name: 'Bash', input });
            emit({ type: 'tool_ended', callId, isError: false, output: '' });
            const task = { id: id('task'), kind: 'command' as const };
            background.set(task.id, { ...task, title: 'sleep 60', callId });
            unseen = true;
            return;
          }
          case 'behind': {
            // `behind 500 Look` is a helper that its turn does not wait for.
            // With `ask` it needs an answer, with `fail` it fails.
            const [, ms, how, title] = /^(\d+) (?:(ask|fail) )?(.*)$/.exec(
              text
            )!;
            const callId = id('call');
            const inner = id('call');
            const task = { id: id('task'), kind: 'helper' as const };
            emit({
              type: 'tool_started',
              callId,
              name: 'Agent',
              input: { description: title, prompt: `Please: ${title}` },
            });
            background.set(task.id, { ...task, title: title!, callId });
            showTasks();
            emit({
              type: 'tool_ended',
              callId,
              isError: false,
              output: 'Async agent launched successfully.',
            });
            const textId = id('text');
            emit({
              type: 'text_delta',
              id: textId,
              text: 'I look ',
              parentCall: callId,
            });
            emit({
              type: 'tool_started',
              callId: inner,
              name: 'Read',
              input: { file_path: 'notes.md' },
              parentCall: callId,
            });
            const works = () => !closed && background.has(task.id);
            void (async () => {
              if (how === 'ask')
                await ask({
                  kind: 'approval',
                  title: 'Read a file',
                  tool: 'Read',
                  input: { file_path: 'notes.md' },
                  callId: inner,
                });
              await sleep(Number(ms));
              if (!works()) return;
              emit({
                type: 'tool_ended',
                callId: inner,
                isError: false,
                output: 'The notes.',
              });
              emit({
                type: 'text_ended',
                id: textId,
                kind: 'text',
                text: 'I look around.',
                parentCall: callId,
              });
              endTask(task.id, how === 'fail' ? 'failed' : 'completed');
            })();
            return;
          }
          case 'wait':
            return sleep(Number(text));
          case 'block': {
            // `block "a\nb"` says text of several lines in one reply;
            // `block 150 "a\nb"` says it one word every 150 ms.
            const [, ms, json] = /^(?:(\d+) )?(".*")$/s.exec(text) ?? [];
            if (!json) throw new Error(`block wants a JSON string: ${text}`);
            return say(JSON.parse(json) as string, live, Number(ms ?? stepMs));
          }
          case 'role':
            // What the session was told to keep, for tests.
            return say(config.instructions ?? 'No instructions.', live);
          case 'speed':
            // What the session was told, for tests.
            return say(config.fast ? 'Fast.' : 'Normal speed.', live);
          case 'think': {
            const textId = id('reasoning');
            emit({ type: 'reasoning_delta', id: textId, text });
            await sleep(stepMs);
            return emit({
              type: 'text_ended',
              id: textId,
              kind: 'reasoning',
            });
          }
          case 'shell': {
            // `shell <script>` runs it as a program of the session would run
            // a command, with the thread in its environment.
            const child = spawn('/bin/sh', ['-c', text], {
              cwd: config.folder,
              env: {
                PATH: process.env.PATH,
                ...setup.env,
                [THREAD_ENV]: config.threadId,
              },
            });
            program = child.pid;
            let output = '';
            child.stdout.on('data', (d) => (output += d));
            child.stderr.on('data', (d) => (output += d));
            await new Promise((resolve) => child.on('close', resolve));
            program = undefined;
            return say(output.trim() || 'Nothing.', live, 0);
          }
          case 'run': {
            const callId = id('call');
            const input = { command: text };
            emit({ type: 'tool_started', callId, name: 'Bash', input });
            if (permission === 'ask') {
              const reply = await ask({
                kind: 'approval',
                title: 'Run a command',
                tool: 'Bash',
                input,
                callId,
              });
              if (!live()) return;
              if (reply.kind === 'approval' && !reply.approved)
                return emit({
                  type: 'tool_ended',
                  callId,
                  isError: true,
                  output: 'Declined.',
                });
            }
            await sleep(stepMs);
            return emit({
              type: 'tool_ended',
              callId,
              isError: false,
              output: `ran ${text}`,
            });
          }
          case 'print': {
            // `print 50 10` prints 50 lines, one every 10 ms, as Codex does.
            const [lines = 0, every = 0] = text.split(' ').map(Number);
            const callId = id('call');
            emit({
              type: 'tool_started',
              callId,
              name: 'Bash',
              input: { command: `print ${lines}` },
            });
            let output = '';
            for (let i = 1; i <= lines; i++) {
              if (!live()) return;
              output += `line ${i}\n`;
              emit({ type: 'tool_updated', callId, output });
              await sleep(every);
            }
            return emit({ type: 'tool_ended', callId, isError: false, output });
          }
          case 'ask': {
            const reply = await ask({
              kind: 'question',
              questions: [
                {
                  question: text,
                  header: 'Choice',
                  options: [
                    { label: 'Tea', description: 'Hot' },
                    { label: 'Water', description: 'Cold' },
                  ],
                  multiSelect: false,
                },
              ],
            });
            if (live() && reply.kind === 'question')
              await say(
                `You chose ${Object.values(reply.answers).join()}.`,
                live
              );
            return;
          }
          case 'helper': {
            const callId = id('call');
            const inner = id('call');
            emit({
              type: 'tool_started',
              callId,
              name: 'Agent',
              input: { description: text, prompt: `Please: ${text}` },
            });
            emit({
              type: 'tool_started',
              callId: inner,
              name: 'Read',
              input: { file_path: 'notes.md' },
              parentCall: callId,
            });
            // `helper 2000 Look around` takes two seconds.
            await sleep(Number(/^\d+/.exec(text)?.[0] ?? stepMs));
            emit({ type: 'tool_ended', callId: inner, isError: false });
            emit({
              type: 'text_ended',
              id: id('text'),
              kind: 'text',
              text: 'Helper result.',
              parentCall: callId,
            });
            return emit({
              type: 'tool_ended',
              callId,
              isError: false,
              output: 'Helper result.',
            });
          }
          case 'tool': {
            // `tool WebSearch {"query":"…"}` says that it used a tool, and did not.
            const callId = id('call');
            const [name, ...json] = text.split(' ');
            const input = JSON.parse(json.join(' ') || '{}');
            emit({ type: 'tool_started', callId, name: name!, input });
            await sleep(stepMs);
            return emit({ type: 'tool_ended', callId, isError: false });
          }
          case 'edit': {
            // `edit src/list.ts` says that it changed the file, and did not.
            const callId = id('call');
            const input = { file_path: text, old_string: 'a', new_string: 'b' };
            emit({ type: 'tool_started', callId, name: 'Edit', input });
            await sleep(stepMs);
            return emit({ type: 'tool_ended', callId, isError: false });
          }
          case 'plan': {
            // `plan 1 Read, Write, Test`: the first is done, the second runs.
            const [, done, steps] = /^(\d+) (.+)$/.exec(text)!;
            const callId = id('call');
            const todos = steps!.split(', ').map((content, i) => ({
              content,
              status:
                i < Number(done)
                  ? 'completed'
                  : i === Number(done)
                    ? 'in_progress'
                    : 'pending',
            }));
            emit({
              type: 'tool_started',
              callId,
              name: 'TodoWrite',
              input: { todos },
            });
            return emit({ type: 'tool_ended', callId, isError: false });
          }
          case 'step': {
            // `step Read` adds a step to the plan, `step 1 completed` changes it.
            const [, taskId, status] = /^(\d+) (\w+)$/.exec(text) ?? [];
            const callId = id('call');
            emit({
              type: 'tool_started',
              callId,
              name: taskId ? 'TaskUpdate' : 'TaskCreate',
              input: taskId ? { taskId, status } : { subject: text },
            });
            return emit({
              type: 'tool_ended',
              callId,
              isError: false,
              output: taskId
                ? `Updated task #${taskId} status`
                : `Task #${++planned} created successfully: ${text}`,
            });
          }
          case 'call':
          case 'use':
          case 'slow': {
            // `slow 2000 show_visual {…}` shows the call two seconds before it ends.
            const ms = word === 'slow' ? Number(rest.shift()) : 0;
            const [name, ...json] = rest;
            const input = JSON.parse(json.join(' '));
            // As a program does: the call is shown before the tool answers.
            const callId = id('call');
            const tool = `mcp__agent-kit__${name}`;
            if (word !== 'call')
              emit({ type: 'tool_started', callId, name: tool, input });
            const response = await fetch(config.tools!.url, {
              method: 'POST',
              headers: {
                authorization: `Bearer ${config.tools!.token}`,
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name, arguments: input },
              }),
            });
            if (word === 'call') return say(await response.text(), live);
            const { result } = (await response.json()) as {
              result: { isError: boolean; content: [{ text: string }] };
            };
            if (ms) await new Promise((r) => setTimeout(r, ms));
            return emit({
              type: 'tool_ended',
              callId,
              isError: result.isError,
              output: result.content[0].text,
            });
          }
          case 'mcp-app': {
            const server = rest[0] || 'demo-ui';
            const tool = rest[1] || 'counter';
            const callId = id('call');
            const resourceUri = `ui://${server}/${tool}.html`;
            const mcpApp = {
              server,
              tool,
              resourceUri,
              structuredContent: { count: 3, title: 'Live Counter' },
            };
            emit({
              type: 'tool_started',
              callId,
              name: `mcp__${server}__${tool}`,
              input: { initial: 3 },
              mcpApp,
            });
            return emit({
              type: 'tool_ended',
              callId,
              isError: false,
              output: `Counter ready at 3 (${server}/${tool})`,
              mcpApp,
            });
          }
          case 'limit':
            emit({
              type: 'limit',
              limit: {
                text: 'You have used up your limit.',
                resetsAt: Date.now() + (Number(text) || 3_600_000),
              },
            });
            throw new Error('You have used up your limit.');
          case 'env':
            return say(String(setup.env[text]), live);
          case 'full':
            return emit({
              type: 'usage',
              usage: { used: Number(text), total: 1_000_000 },
            });
          case 'fail':
            throw new Error(text || 'The fake agent failed.');
          case 'crash':
            closed = true;
            return emit({ type: 'closed', error: 'The fake agent crashed.' });
          case '/compact':
            emit({ type: 'notice', text: 'Conversation compacted' });
            return emit({
              type: 'usage',
              usage: { used: 2_000, total: 100_000 },
            });
          case '/clear':
            emit({ type: 'session', sessionId: id('fake') });
            return emit({
              type: 'notice',
              text: 'Conversation cleared. The agent starts without the messages above.',
            });
          default:
            return say(line, live);
        }
      };

      return {
        async send(input, how) {
          if (how === 'steer') {
            await adapter.steers?.();
            steered.push(input.text);
            return;
          }
          const mine = ++turn;
          const live = () => !closed && turn === mine;
          adapter.sent.push(input.text);
          if (unseen) {
            unseen = false;
            showTasks();
          }
          // What another agent said here comes first, as a record.
          const record = input.text.match(
            /^\[Agent Kit\][^]*<earlier-conversation>\n([^]*)\n<\/earlier-conversation>\n\nThe new message:\n\n/
          );
          const text = record ? input.text.slice(record[0].length) : input.text;
          void (async () => {
            try {
              if (record)
                await say(
                  `Read ${record[1]!.split('\n\n---\n\n').length} earlier.`,
                  live
                );
              if (input.compactFirst)
                emit({ type: 'notice', text: 'Conversation compacted' });
              if (input.images.length)
                await say(`I see ${input.images.length} image(s).`, live);
              for (const line of text.split('\n')) {
                if (!live()) return;
                await step(line, live);
                for (const text of steered.splice(0))
                  await say(`Steered: ${text}`, live);
              }
              if (!live()) return;
              if (!/^full /m.test(text))
                emit({
                  type: 'usage',
                  usage: { used: 40_000, total: 100_000 },
                });
              emit({ type: 'turn_ended', outcome: 'completed' });
            } catch (error) {
              if (live())
                emit({
                  type: 'turn_ended',
                  outcome: 'failed',
                  error: (error as Error).message,
                });
            }
          })();
        },
        async interrupt() {
          if (adapter.deaf) return;
          turn++;
          waiting.clear();
          emit({ type: 'turn_ended', outcome: 'interrupted' });
        },
        async answer(requestId, reply) {
          waiting.get(requestId)?.(reply);
          waiting.delete(requestId);
        },
        async update(change) {
          if (adapter.fixed || setup.env.FAKE_FIXED) return false;
          adapter.changes.push(change);
          if (change.permission) ({ permission } = change);
          return true;
        },
        endTask: async (task) => endTask(task, 'interrupted'),
        pid: () => program,
        // Only the stand-in for Claude says what its context is made of.
        ...((kind === 'fake' || kind === 'claude') && {
          context: async () => fakeContext(config.compactAt ?? 400_000),
        }),
        async mcpAppReadResource(server, uri): Promise<McpAppResource> {
          if (!uri.startsWith(`ui://${server}/`))
            throw new UserError('Unknown MCP App resource.', 404);
          if (uri.endsWith('/status.html')) {
            return {
              uri,
              mimeType: 'text/html;profile=mcp-app',
              html: '<!doctype html><html><body><p id="status">Resource ok</p></body></html>',
            };
          }
          return {
            uri,
            mimeType: 'text/html;profile=mcp-app',
            html: `<!doctype html>
<html>
<head>
<style>
  body { margin: 0; padding: 14px 16px; font: 13px/1.45 system-ui, -apple-system, sans-serif; color: var(--foreground, #111); background: transparent; }
  .card { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .meta { display: flex; flex-direction: column; gap: 2px; }
  .title { font-weight: 600; font-size: 14px; }
  .sub { font-size: 12px; opacity: 0.7; }
  .actions { display: flex; align-items: center; gap: 8px; }
  button { font: inherit; font-weight: 500; padding: 5px 12px; border-radius: 8px; border: 1px solid var(--border, #ccc); background: var(--card, #fff); color: var(--foreground, #111); cursor: pointer; }
  button:hover { opacity: 0.9; }
</style>
</head>
<body>
  <div class="card">
    <div class="meta">
      <div class="title" id="title">Interactive widget</div>
      <div class="sub" id="value">Count: …</div>
    </div>
    <div class="actions">
      <button id="inc" type="button">Increment</button>
    </div>
  </div>
  <script>
    let seq = 1;
    let count = 0;
    const pending = new Map();
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    });
    const notify = (method, params) => {
      window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
    };
    const render = () => {
      document.getElementById('value').textContent = 'Count: ' + count;
      notify('ui/notifications/size-changed', { height: document.body.scrollHeight });
    };
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'RPC error'));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method === 'ui/notifications/tool-result') {
        const sc = msg.params && msg.params.structuredContent;
        if (sc && typeof sc.count === 'number') count = sc.count;
        if (sc && typeof sc.title === 'string') document.getElementById('title').textContent = sc.title;
        render();
      }
      if (msg.method === 'ui/notifications/host-context-changed') {
        const vars = msg.params && msg.params.styles && msg.params.styles.variables;
        if (vars) {
          for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
        }
      }
    });
    document.getElementById('inc').addEventListener('click', async () => {
      const res = await send('tools/call', { name: 'increment', arguments: { current: count } });
      if (res && res.structuredContent && typeof res.structuredContent.count === 'number') {
        count = res.structuredContent.count;
        render();
      }
    });
    send('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'demo-counter', version: '1.0.0' }, appCapabilities: {} })
      .then((res) => {
        const vars = res && res.hostContext && res.hostContext.styles && res.hostContext.styles.variables;
        if (vars) {
          for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
        }
        notify('ui/notifications/initialized', {});
        render();
      });
  </script>
</body>
</html>`,
          };
        },
        async mcpAppGetToolInfo(server, tool): Promise<McpAppToolInfo | null> {
          if (server !== 'demo-ui' && server !== 'charts') return null;
          if (tool === 'increment' || tool === 'counter') {
            return {
              name: tool,
              description: 'Increment the demo counter',
              readOnly: true,
              callable: true,
            };
          }
          if (tool === 'write_secret') {
            return {
              name: tool,
              description: 'Write tool blocked from UI',
              readOnly: false,
              callable: true,
            };
          }
          if (tool === 'model_only') {
            return {
              name: tool,
              description: 'Not callable by app',
              readOnly: true,
              callable: false,
            };
          }
          return null;
        },
        async mcpAppCallTool(server, tool, args): Promise<McpAppToolResult> {
          if (
            (server !== 'demo-ui' && server !== 'charts') ||
            tool !== 'increment'
          )
            throw new UserError(`Unknown tool ${tool}.`, 404);
          const next = Number(args.current ?? 0) + 1;
          return {
            content: [{ type: 'text', text: `Count is now ${next}` }],
            structuredContent: { count: next },
          };
        },
        async close() {
          closed = true;
        },
      };
    },
  };
  return adapter;
}
