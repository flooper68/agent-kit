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
import {
  Unreachable,
  type PeerInfo,
  type PeerMessage,
  type Peers,
} from './peers.ts';
import { INSTRUCTIONS, shorten } from './prompts.ts';
import type { Threads } from './threads.ts';

// What agents can do with other threads, offered as an MCP server.

const LEVELS: PermissionLevel[] = ['ask', 'edits', 'auto', 'full'];

const WAKES_YOU =
  'You will get a message with its last reply when it stops. End your turn if you have nothing else to do.';

const machine = z
  .string()
  .optional()
  .describe('Another machine, by name. Default: this one');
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
    .describe(
      'Where it works, a path on its machine. Must exist. Default: your folder, or on another machine a new empty one'
    ),
  machine,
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
  machine,
});
const stop = z.object({ thread });

/** The thread that uses a tool, here or on another machine. */
export interface Caller {
  ref: string;
  title: string;
  agent: Thread['agent'];
  model: string | null;
  effort: string | null;
  permission: PermissionLevel;
  parent: string | null;
  /** Null for a thread on another machine: its folder is not here. */
  folder: string | null;
}

export interface PeerCall {
  caller: Caller;
  name: string;
  input: unknown;
  /** Makes sure that a message is delivered once. */
  id?: string;
}

interface Answer {
  text: string;
  /** This thread will report to the caller, or will not any more. */
  reports?: { ref: string; will: boolean };
}

export interface ToolDeps {
  threads: Threads;
  peers: Peers;
  machine: () => Machine;
  refOf: (id: string) => string;
  log: (line: string) => void;
}

export type Tools = ReturnType<typeof createTools>;

export function createTools({ threads, peers, machine, refOf, log }: ToolDeps) {
  const callerOf = (t: Thread): Caller => ({
    ref: refOf(t.id),
    title: t.title,
    agent: t.agent,
    model: t.model,
    effort: t.effort,
    permission: t.permission,
    parent: t.parent && (t.parent.includes('/') ? t.parent : refOf(t.parent)),
    folder: t.folder,
  });
  const senderOf = ({ ref, title }: Caller): Sender => ({
    kind: 'thread',
    ref,
    title,
  });
  const idOf = (ref: string) => ref.slice(ref.indexOf('/') + 1);
  /** A reference without a machine is about this one. */
  const machineOf = (ref: string) =>
    ref.includes('/') ? ref.slice(0, ref.indexOf('/')) : machine().name;
  const isHere = (name: string) =>
    name.toLowerCase() === machine().name.toLowerCase();

  /** Accepts `machine/id`, `id` and the name of a named agent. */
  const find = (reference: string) => {
    const text = reference.trim().replace(/^@/, '');
    const local = isHere(machineOf(text)) ? idOf(text) : text;
    const found =
      threads.find(local) ??
      threads.list().find((t) => t.name?.toLowerCase() === local.toLowerCase());
    if (!found)
      throw new UserError(
        `There is no thread "${reference}" on ${machine().name}. thread_list shows the threads.${
          peers.list().length && !text.includes('/')
            ? ` For one on another machine write "machine/name".`
            : ''
        }`,
        404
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

  const describe = (t: Thread, me: Caller) =>
    [
      refOf(t.id),
      `"${t.title}"`,
      t.name && `named ${t.name}`,
      t.agent,
      t.status === 'needs_you' ? 'waits for a person' : t.status,
      t.queued && `${t.queued} queued`,
      callerOf(t).parent === me.ref && 'started by you',
      refOf(t.id) === me.ref && 'this is you',
    ]
      .filter(Boolean)
      .join(' · ');

  const agentsOn = ({ agents }: Pick<PeerInfo, 'agents'>) =>
    agents
      .filter((a) => !a.problem)
      .map(
        (a) =>
          `${a.kind} (models: ${a.models.map((m) => m.id).join(', ') || 'default'})`
      )
      .join('; ') || 'none';
  const elsewhere = () => {
    const names = peers.list();
    if (!names.length) return '';
    const infos = new Map(peers.infos().map((info) => [info.name, info]));
    return ` Other machines: ${names
      .map((name) => {
        const info = infos.get(name);
        return info
          ? `${name} with ${agentsOn(info)}`
          : `${name}, offline when last tried`;
      })
      .join('. ')}.`;
  };

  const tools = {
    thread_start: {
      about: () =>
        `Starts another agent in its own thread and gives it a task. ${WAKES_YOU} Anything you leave out is the same as yours. Agents here: ${agentsOn(machine())}.${elsewhere()}`,
      schema: start,
      run: async (me: Caller, input: z.infer<typeof start>) => {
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

        const folder =
          (input.folder ?? '') || me.folder
            ? resolve(
                me.folder ?? homedir(),
                (input.folder || me.folder!).replace(/^~(?=\/|$)/, homedir())
              )
            : null;
        if (
          folder &&
          !statSync(folder, { throwIfNoEntry: false })?.isDirectory()
        )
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

        const others = folder ? threads.workingIn(folder, [idOf(me.ref)]) : [];
        const local = isHere(machineOf(me.ref));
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
          senderOf(me),
          local ? idOf(me.ref) : me.ref
        );
        const works = Boolean(input.message?.trim());
        const text = [
          `Started ${refOf(started.id)}${name ? `, named ${name}` : ''}.`,
          permission !== wanted &&
            `Its permission is "${permission}", not "${wanted}".`,
          others.length &&
            `Warning: ${others.map((o) => `"${o.title}" (${refOf(o.id)})`).join(', ')} also ${others.length > 1 ? 'work' : 'works'} in ${folder} right now. If both change files they can overwrite each other.`,
          !folder && `It works in its own new folder, ${started.folder}.`,
          works && WAKES_YOU,
        ]
          .filter(Boolean)
          .join('\n');
        return works
          ? { text, reports: { ref: refOf(started.id), will: true } }
          : { text };
      },
    },

    thread_send: {
      about: () =>
        `Sends a message to a thread. If it is working, the message waits for its next turn. ${WAKES_YOU}${named()}`,
      schema: send,
      run: async (me: Caller, input: z.infer<typeof send>) => {
        const to = find(input.thread);
        const ref = refOf(to.id);
        if (ref === me.ref)
          throw new UserError('You cannot send a message to yourself.');
        const toParent = ref === me.parent;
        const delivery = await threads.send(to.id, { text: input.message }, {
          ...senderOf(me),
          ...(toParent ? { child: true } : {}),
        } as Sender);
        const text = [
          to.archived
            ? `"${to.title}" is archived. It gets the message when a person opens it again.`
            : delivery === 'started'
              ? `"${to.title}" started to work on it.`
              : `"${to.title}" is busy and gets it as its next turn.`,
          to.archived
            ? ''
            : toParent
              ? 'It hears your final reply anyway. You get a message only if it writes to you.'
              : WAKES_YOU,
        ]
          .filter(Boolean)
          .join('\n');
        return toParent || to.archived
          ? { text }
          : { text, reports: { ref, will: true } };
      },
    },

    thread_read: {
      about: () =>
        'Shows a thread’s status and its latest messages. Not for waiting: you get a message when a thread you started or wrote to stops.',
      schema: read,
      run: async (me: Caller, input: z.infer<typeof read>) => {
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
        const text = [
          describe(t, me),
          `Folder: ${t.folder}`,
          t.statusReason && `Reason: ${t.statusReason}`,
          messages.length > shown.length &&
            `Showing the last ${shown.length} of ${messages.length} messages.`,
          ...shown,
        ]
          .filter(Boolean)
          .join('\n\n');
        return { text };
      },
    },

    thread_list: {
      about: () =>
        `Lists the threads on this machine or another one, the latest first.${
          peers.list().length
            ? ` Other machines: ${peers.list().join(', ')}.`
            : ''
        }`,
      schema: list,
      run: async (me: Caller, input: z.infer<typeof list>) => {
        const all = threads
          .list()
          .filter(
            (t) =>
              !t.archived && (!input.children || callerOf(t).parent === me.ref)
          )
          .sort((a, b) => b.updatedAt - a.updatedAt);
        if (!all.length) return { text: 'There are none.' };
        const text = [
          ...all.slice(0, 50).map((t) => describe(t, me)),
          all.length > 50 && `… and ${all.length - 50} older ones.`,
        ]
          .filter(Boolean)
          .join('\n');
        return { text };
      },
    },

    thread_stop: {
      about: () =>
        'Interrupts a thread’s running turn. It keeps its conversation and can be sent new messages. You get no message about a thread you stopped yourself.',
      schema: stop,
      run: async (me: Caller, input: z.infer<typeof stop>) => {
        const t = find(input.thread);
        if (refOf(t.id) === me.ref)
          throw new UserError('To stop yourself, end your turn.');
        return (await threads.stop(t.id, senderOf(me)))
          ? {
              text: `Stopped "${t.title}".`,
              reports: { ref: refOf(t.id), will: false },
            }
          : { text: `"${t.title}" was not working.` };
      },
    },
  };

  /** Runs a tool on this machine. */
  const run = async (
    me: Caller,
    name: string,
    input: unknown
  ): Promise<Answer> => {
    const tool = tools[name as keyof typeof tools];
    return (tool.run as (me: Caller, input: unknown) => Promise<Answer>)(
      me,
      input
    );
  };
  const check = (name: string, input: unknown) => {
    if (!Object.hasOwn(tools, name))
      throw new UserError(`There is no tool ${name}.`);
    const parsed = tools[name as keyof typeof tools].schema.safeParse(
      input ?? {}
    );
    if (!parsed.success) throw new UserError(z.prettifyError(parsed.error));
    return parsed.data as { machine?: string; thread?: string };
  };

  /** The other machine that a call is about. */
  const peerFor = (input: { machine?: string; thread?: string }) => {
    const name = input.thread
      ? machineOf(input.thread.trim().replace(/^@/, ''))
      : input.machine?.trim();
    if (!name || isHere(name)) return null;
    const peer = peers
      .list()
      .find((p) => p.toLowerCase() === name.toLowerCase());
    if (!peer)
      throw new UserError(
        `${machine().name} is not connected with a machine "${name}".${elsewhere()}`
      );
    return peer;
  };

  /** Runs a tool for a thread here, on whichever machine it is about. */
  const call = async (thread: Thread, name: string, given: unknown) => {
    const me = callerOf(thread);
    const input = check(name, given);
    const peer = peerFor(input);
    let answer: Answer;
    if (!peer) answer = await run(me, name, input);
    else {
      const id = peers.newMessageId();
      const ask: PeerCall = { caller: me, name, input, id };
      try {
        answer = await peers.call<Answer>(peer, ask);
      } catch (error) {
        if (!(error instanceof Unreachable) || name !== 'thread_send')
          throw error;
        // The same id: it may have arrived although the answer did not.
        const { message: text } = input as z.infer<typeof send>;
        const to = input.thread!.trim().replace(/^@/, '');
        const toParent = to === me.parent;
        const from = { ...senderOf(me), ...(toParent && { child: true }) };
        peers.post(peer, { id, to: idOf(to), text, from } as PeerMessage);
        return `${error.message} Your message waits here and is delivered when ${peer} is back.${toParent ? '' : ` ${WAKES_YOU}`}`;
      }
      const { reports } = answer;
      if (reports) threads.awaits(thread.id, reports.ref, reports.will);
    }
    return answer.text;
  };

  /** Runs a tool for a thread on another machine. */
  const callFrom = async (peer: string, ask: PeerCall): Promise<Answer> => {
    if (machineOf(String(ask.caller?.ref)) !== peer)
      throw new UserError('A machine can only speak for its own threads.', 403);
    const input = check(ask.name, ask.input);
    if (ask.id && ask.name === 'thread_send' && !peers.isNew(ask.id))
      return { text: 'It was delivered already.' };
    return run({ ...ask.caller, folder: null }, ask.name, input);
  };

  /** A report or a message that waited for this machine. */
  const receive = async (peer: string, { id, to, text, from }: PeerMessage) => {
    if (from.kind === 'person' || machineOf(from.ref) !== peer)
      throw new UserError('A machine can only speak for its own threads.', 403);
    const thread = find(to);
    if (from.kind === 'report' && thread.archived) return;
    if (peers.isNew(id)) await threads.send(thread.id, { text }, from);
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
    const said =
      outcome === 'failed'
        ? child.statusReason
        : shorten(threads.lastReply(child.id));
    const text = said || '(It said nothing.)';
    const { title } = child;
    const from: Sender = {
      kind: 'report',
      ref: refOf(child.id),
      title,
      outcome,
    };
    const peer = machineOf(ref);
    if (!isHere(peer)) {
      if (peers.has(peer))
        peers.post(peer, {
          id: peers.newMessageId(),
          to: idOf(ref),
          text,
          from,
        });
      return;
    }
    const to = threads.find(idOf(ref));
    if (!to || to.archived) return;
    threads
      .send(to.id, { text }, from)
      .catch((error) => log(`report failed: ${message(error)}`));
  };

  /** Tells the sender about a message that can never arrive. */
  const lost = ({ from, to }: PeerMessage, peer: string, reason: string) => {
    log(`a message to ${peer}/${to} was dropped: ${reason}`);
    if (from.kind !== 'thread') return;
    const sender = threads.find(idOf(from.ref));
    if (!sender) return;
    threads
      .send(
        sender.id,
        { text: `Your message was not delivered. ${reason}` },
        {
          kind: 'report',
          ref: `${peer}/${to}`,
          title: to,
          outcome: 'failed',
        }
      )
      .catch((error) => log(`notice failed: ${message(error)}`));
  };

  return { handle, report, callFrom, receive, lost };
}
