import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { z } from 'zod';
import type {
  AgentInfo,
  Machine,
  Outcome,
  PermissionLevel,
  Sender,
  Thread,
} from '@agent-kit/protocol';
import { message, UserError } from './common.ts';
import { INSTRUCTIONS, shorten } from './prompts.ts';
import type { Threads } from './threads.ts';

// What agents can do with other threads, offered as an MCP server.

const LEVELS: PermissionLevel[] = ['ask', 'edits', 'auto', 'full'];

const WAKES_YOU =
  'You will get a message with its last reply when it stops. End your turn if you have nothing else to do.';

const start = z.object({
  message: z
    .string()
    .optional()
    .describe(
      'The task. The new thread knows nothing else, so include all it needs. Optional for a named agent.'
    ),
  title: z.string().optional().describe('A short title people will see'),
  agent: z.enum(['claude', 'codex', 'antigravity', 'fake']).optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  folder: z
    .string()
    .optional()
    .describe('Where it works. Must exist. Default: your folder'),
  permission: z
    .enum(['ask', 'edits', 'auto', 'full'])
    .optional()
    .describe(
      'What it may do without asking: "ask" read, "edits" also edit files, "auto" also run what looks safe, "full" everything. When it has to ask, it waits for a person, who may be away. Default, and the most you can give: the same as you. Leave it out unless a person wants less'
    ),
  name: z
    .string()
    .optional()
    .describe(
      'Only for a named agent: one that is kept, and that people and all threads can come back to by this name. Leave it out for a helper with one task and use title'
    ),
  instructions: z
    .string()
    .optional()
    .describe('Standing instructions, added to its system prompt'),
});
const thread = z
  .string()
  .describe('A reference such as "my-mac/t_8f3k2a", or a named agent’s name');
const send = z.object({ thread, message: z.string() });
const read = z.object({
  thread,
  messages: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('How many of the latest messages. Default 10'),
});
const list = z.object({
  children: z.boolean().optional().describe('Only threads you started'),
});
const stop = z.object({ thread });

export interface ToolDeps {
  threads: Threads;
  machine: () => Machine;
  refOf: (id: string) => string;
  log: (line: string) => void;
}

export type Tools = ReturnType<typeof createTools>;

export function createTools({ threads, machine, refOf, log }: ToolDeps) {
  const senderOf = (id: string): Sender => ({
    kind: 'thread',
    ref: refOf(id),
    title: threads.get(id).title,
  });

  /** Accepts `machine/id`, `id` and the name of a named agent. */
  const find = (reference: string) => {
    const text = reference.trim().replace(/^@/, '');
    const own = `${machine().name}/`;
    const local = text.startsWith(own) ? text.slice(own.length) : text;
    const found =
      threads.find(local) ??
      threads.list().find((t) => t.name?.toLowerCase() === local.toLowerCase());
    if (!found)
      throw new UserError(
        `There is no thread "${reference}". thread_list shows the threads.`
      );
    return found;
  };

  const checkModel = (agent: AgentInfo, model: string, effort?: string) => {
    const known = agent.models.find((m) => m.id === model);
    if (!known && agent.models.length)
      throw new UserError(
        `${agent.name} has no model "${model}". It has: ${agent.models.map((m) => m.id).join(', ')}.`
      );
    if (effort && known && !known.efforts.includes(effort))
      throw new UserError(
        known.efforts.length
          ? `${model} has no effort "${effort}". It has: ${known.efforts.join(', ')}.`
          : `${model} has no effort setting.`
      );
  };

  const named = () => {
    const names = threads.list().flatMap((t) => t.name ?? []);
    return names.length
      ? ` Named agents you can send to: ${names.join(', ')}.`
      : '';
  };

  const describe = (t: Thread, self: string) =>
    [
      refOf(t.id),
      `"${t.title}"`,
      t.name && `named ${t.name}`,
      t.agent,
      t.status === 'needs_you' ? 'waits for a person' : t.status,
      t.queued && `${t.queued} queued`,
      t.parent === self && 'started by you',
      t.id === self && 'this is you',
    ]
      .filter(Boolean)
      .join(' · ');

  const tools = {
    thread_start: {
      about: () =>
        `Starts another agent in its own thread and gives it a task. ${WAKES_YOU} Anything you leave out is the same as yours. Agents here: ${machine()
          .agents.filter((a) => !a.problem)
          .map(
            (a) =>
              `${a.kind} (models: ${a.models.map((m) => m.id).join(', ') || 'default'})`
          )
          .join('; ')}.`,
      schema: start,
      run: async (me: Thread, input: z.infer<typeof start>) => {
        const name = input.name?.trim() || null;
        if (!input.message?.trim() && !name)
          throw new UserError('The message is empty.');
        const kind = input.agent ?? me.agent;
        const agent = machine().agents.find((a) => a.kind === kind);
        if (!agent || agent.problem)
          throw new UserError(
            agent?.problem ?? `${kind} is not available on this machine.`
          );
        const sameModel =
          kind === me.agent && (!input.model || input.model === me.model);
        const model = input.model ?? (sameModel ? me.model : null);
        const effort = input.effort ?? (sameModel ? me.effort : null);
        if (input.model || input.effort)
          checkModel(agent, model ?? 'default', input.effort);

        const folder = resolve(
          me.folder,
          (input.folder || me.folder).replace(/^~(?=\/|$)/, homedir())
        );
        if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
          throw new UserError(`There is no folder ${folder} on this machine.`);

        const wanted = input.permission ?? me.permission;
        const cap = Math.min(
          LEVELS.indexOf(wanted),
          LEVELS.indexOf(me.permission)
        );
        const permission =
          LEVELS.slice(0, cap + 1)
            .reverse()
            .find((level) => agent.permissions.includes(level)) ??
          agent.permissions[0] ??
          'ask';
        if (LEVELS.indexOf(permission) > cap)
          throw new UserError(
            `${agent.name} cannot work with as few permissions as you have.`
          );

        const others = threads.workingIn(folder, [me.id]);
        const started = await threads.start(
          {
            agent: kind,
            model,
            effort,
            permission,
            folder,
            title: input.title,
            name,
            instructions: input.instructions,
            message: input.message?.trim()
              ? { text: input.message }
              : undefined,
          },
          senderOf(me.id),
          me.id
        );
        return [
          `Started ${refOf(started.id)}${name ? `, named ${name}` : ''}.`,
          permission !== wanted &&
            `Its permission is "${permission}", not "${wanted}".`,
          others.length &&
            `Warning: ${others.map((o) => `"${o.title}" (${refOf(o.id)})`).join(', ')} also ${others.length > 1 ? 'work' : 'works'} in ${folder} right now. If both change files they can overwrite each other.`,
          input.message?.trim() && WAKES_YOU,
        ]
          .filter(Boolean)
          .join('\n');
      },
    },

    thread_send: {
      about: () =>
        `Sends a message to a thread. If it is working, the message waits for its next turn. ${WAKES_YOU}${named()}`,
      schema: send,
      run: async (me: Thread, input: z.infer<typeof send>) => {
        const to = find(input.thread);
        if (to.id === me.id)
          throw new UserError('You cannot send a message to yourself.');
        const delivery = await threads.send(
          to.id,
          { text: input.message },
          senderOf(me.id)
        );
        return [
          to.archived
            ? `"${to.title}" is archived. It gets the message when a person opens it again.`
            : delivery === 'started'
              ? `"${to.title}" started to work on it.`
              : `"${to.title}" is busy and gets it as its next turn.`,
          to.archived
            ? ''
            : to.id === me.parent
              ? 'It hears your final reply anyway. You get a message only if it writes to you.'
              : WAKES_YOU,
        ]
          .filter(Boolean)
          .join('\n');
      },
    },

    thread_read: {
      about: () =>
        'Shows a thread’s status and its latest messages. Not for waiting: you get a message when a thread you started or wrote to stops.',
      schema: read,
      run: async (me: Thread, input: z.infer<typeof read>) => {
        const t = find(input.thread);
        const messages = threads.items(t.id).flatMap(({ content, state }) => {
          const waits = state === 'queued' ? ', still queued' : '';
          switch (content.kind) {
            case 'user': {
              const from =
                content.from.kind === 'person'
                  ? 'A person'
                  : `"${content.from.title}" (${content.from.ref})`;
              return `${from}${waits}:\n${shorten(content.text)}`;
            }
            case 'text':
              return content.parentCall
                ? []
                : `The agent:\n${shorten(content.text)}`;
            case 'error':
              return `Error:\n${content.text}`;
            case 'approval':
            case 'question':
              return state === 'open'
                ? 'It asked a person something and waits for the answer.'
                : [];
            default:
              return [];
          }
        });
        const shown = messages.slice(-(input.messages ?? 10));
        return [
          describe(t, me.id),
          `Folder: ${t.folder}`,
          t.statusReason && `Reason: ${t.statusReason}`,
          messages.length > shown.length &&
            `Showing the last ${shown.length} of ${messages.length} messages.`,
          ...shown,
        ]
          .filter(Boolean)
          .join('\n\n');
      },
    },

    thread_list: {
      about: () => 'Lists the threads on this machine, the latest first.',
      schema: list,
      run: async (me: Thread, input: z.infer<typeof list>) => {
        const all = threads
          .list()
          .filter((t) => !t.archived && (!input.children || t.parent === me.id))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        if (!all.length) return 'There are none.';
        return [
          ...all.slice(0, 50).map((t) => describe(t, me.id)),
          all.length > 50 && `… and ${all.length - 50} older ones.`,
        ]
          .filter(Boolean)
          .join('\n');
      },
    },

    thread_stop: {
      about: () =>
        'Interrupts a thread’s running turn. It keeps its conversation and can be sent new messages. You get no message about a thread you stopped yourself.',
      schema: stop,
      run: async (me: Thread, input: z.infer<typeof stop>) => {
        const t = find(input.thread);
        if (t.id === me.id)
          throw new UserError('To stop yourself, end your turn.');
        return (await threads.stop(t.id, senderOf(me.id)))
          ? `Stopped "${t.title}".`
          : `"${t.title}" was not working.`;
      },
    },
  };

  const call = async (me: Thread, name: string, input: unknown) => {
    if (!Object.hasOwn(tools, name))
      throw new UserError(`There is no tool ${name}.`);
    const tool = tools[name as keyof typeof tools];
    const parsed = tool.schema.safeParse(input ?? {});
    if (!parsed.success) throw new UserError(z.prettifyError(parsed.error));
    return (
      tool.run as (me: Thread, input: typeof parsed.data) => Promise<string>
    )(me, parsed.data);
  };

  /** Answers one MCP message. Null when it needs no answer. */
  const handle = async (
    threadId: string,
    request: { id?: unknown; method?: unknown; params?: unknown }
  ) => {
    if (request.id === undefined) return null;
    const params = (request.params ?? {}) as Record<string, unknown>;
    const reply = (body: object) => ({
      jsonrpc: '2.0',
      id: request.id,
      ...body,
    });
    switch (request.method) {
      case 'initialize':
        return reply({
          result: {
            protocolVersion: params.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'agent-kit', version: machine().version },
            instructions: INSTRUCTIONS,
          },
        });
      case 'ping':
        return reply({ result: {} });
      case 'tools/list':
        return reply({
          result: {
            tools: Object.entries(tools).map(([name, tool]) => ({
              name,
              description: tool.about(),
              inputSchema: z.toJSONSchema(tool.schema),
            })),
          },
        });
      case 'tools/call': {
        const result = (text: string, isError = false) =>
          reply({ result: { content: [{ type: 'text', text }], isError } });
        try {
          const me = threads.get(threadId);
          return result(await call(me, String(params.name), params.arguments));
        } catch (error) {
          if (!(error instanceof UserError))
            log(`tool ${String(params.name)} failed: ${message(error)}`);
          return result(message(error), true);
        }
      }
      default:
        return reply({
          error: { code: -32601, message: 'Agent Kit does not know this.' },
        });
    }
  };

  /** The one event: a thread stopped, so the thread it worked for gets a message. */
  const report = (child: Thread, outcome: Outcome, ref: string) => {
    const to = threads.find(ref.slice(ref.indexOf('/') + 1));
    if (!to || to.archived) return;
    const text =
      outcome === 'failed'
        ? child.statusReason
        : shorten(threads.lastReply(child.id));
    threads
      .send(
        to.id,
        { text: text || '(It said nothing.)' },
        { kind: 'report', ref: refOf(child.id), title: child.title, outcome }
      )
      .catch((error) => log(`report failed: ${message(error)}`));
  };

  return { handle, report };
}
