import type { Model, Question, UsageWindow } from '@agent-kit/protocol';
import type { AgentEvent } from '../types.ts';

// From the Agent Client Protocol's session updates, as Antigravity sends them,
// to the events every agent shares.

type Json = Record<string, unknown>;

/** A tool call. Updates repeat it, sometimes without its input. */
export interface ToolCall {
  toolCallId: string;
  /** Antigravity's own addition: the protocol has only a title and a kind. */
  name?: string;
  title?: string;
  status?: 'pending' | 'in_progress' | 'completed' | 'failed';
  rawInput?: Json;
  rawOutput?: unknown;
  content?: {
    type: string;
    path?: string;
    content?: { type: string; text?: string };
  }[];
}

export type Update =
  | {
      sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk';
      messageId?: string;
      content: { type: string; text?: string };
    }
  | ({ sessionUpdate: 'tool_call' | 'tool_call_update' } & ToolCall)
  | { sessionUpdate: 'usage_update'; used: number; size: number }
  | {
      sessionUpdate: 'available_commands_update';
      availableCommands: {
        name: string;
        description: string;
        input?: { hint?: string } | null;
      }[];
    }
  | { sessionUpdate: 'other' };

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** The tool with the name and input that the app knows from Claude. */
export const toTool = (
  call: ToolCall
): { name: string; input: Json; server?: string } => {
  const raw = call.rawInput ?? {};
  switch (call.name) {
    case 'run_command':
      return { name: 'Bash', input: { command: raw.CommandLine } };
    case 'read_file':
      return { name: 'Read', input: { file_path: raw.Path } };
    case 'write_file':
      return {
        name: 'Write',
        input: { file_path: raw.Path, content: raw.Content },
      };
    case 'edit_file': {
      const edits = (Array.isArray(raw.Edits) ? raw.Edits : [raw]) as Json[];
      const input: Json = { file_path: raw.Path };
      if (edits.length === 1)
        Object.assign(input, {
          old_string: text(edits[0]!.Target),
          new_string: text(edits[0]!.Replacement),
        });
      else
        input.diff = edits
          .map((e) =>
            [
              ...text(e.Target)
                .split('\n')
                .map((line) => `-${line}`),
              ...text(e.Replacement)
                .split('\n')
                .map((line) => `+${line}`),
            ].join('\n')
          )
          .join('\n\n');
      return { name: 'Edit', input };
    }
    case 'search_web':
      return { name: 'WebSearch', input: raw };
    case 'invoke_subagent':
      return {
        name: 'Agent',
        input: { description: raw.Role, prompt: raw.Prompt },
      };
    case 'update_steps':
      return {
        name: 'TodoWrite',
        input: {
          todos: ((raw.steps ?? []) as Json[]).map(({ title, status }) => ({
            content: title,
            status: status === 'done' ? 'completed' : status,
          })),
        },
      };
    case 'call_mcp_tool':
      return {
        name: `mcp__${text(raw.ServerName)}__${text(raw.ToolName)}`,
        input: (raw.Arguments ?? {}) as Json,
        server: text(raw.ServerName),
      };
    default:
      return { name: call.name ?? call.title ?? 'Tool', input: raw };
  }
};

const outputOf = ({ rawOutput, content }: ToolCall) => {
  const said =
    text(rawOutput) ||
    text((rawOutput as Json | undefined)?.output) ||
    (content ?? []).map((part) => part.content?.text ?? '').join('\n');
  return said
    .replaceAll('\r\n', '\n')
    .replace(/^(Duration: .*\n)?Command exited with code 0\.\n\n/, '')
    .replace(/^Command output:\n/m, '');
};

/** Turns one session's updates into events. Keeps what is needed to pair them. */
export function createAntigravityMapper() {
  const calls = new Set<string>();
  let open: { id: string; kind: 'text' | 'reasoning' } | null = null;
  let count = 0;

  /** The protocol never says that a text is complete. */
  const endText = (): AgentEvent[] => {
    if (!open) return [];
    const { id, kind } = open;
    open = null;
    return [{ type: 'text_ended', id, kind }];
  };

  const onText = (
    kind: 'text' | 'reasoning',
    messageId: string,
    piece: string
  ): AgentEvent[] => {
    const prefix = `${kind}-${messageId}-`;
    const events: AgentEvent[] = open?.id.startsWith(prefix) ? [] : endText();
    const said = open ? piece : piece.trimStart();
    if (!said) return events;
    open ??= { id: `${prefix}${++count}`, kind };
    events.push({
      type: kind === 'text' ? 'text_delta' : 'reasoning_delta',
      id: open.id,
      text: said,
    });
    return events;
  };

  const onTool = (call: ToolCall): AgentEvent[] => {
    // The person sees the question itself.
    if (call.name === 'ask_question') return [];
    const callId = call.toolCallId;
    const events = endText();
    if (!calls.has(callId)) {
      // A stopped call is reported as failed twice.
      if (!call.rawInput) return events;
      calls.add(callId);
      const { name, input } = toTool(call);
      events.push({ type: 'tool_started', callId, name, input });
    }
    if (call.status === 'completed' || call.status === 'failed')
      events.push({
        type: 'tool_ended',
        callId,
        output: outputOf(call),
        isError: call.status === 'failed',
      });
    return events;
  };

  const map = (update: Update): AgentEvent[] => {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        return onText(
          update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'reasoning',
          update.messageId ?? '',
          update.content.text ?? ''
        );
      case 'tool_call':
      case 'tool_call_update':
        return onTool(update);
      case 'usage_update':
        return update.used
          ? [
              {
                type: 'usage',
                usage: { used: update.used, total: update.size },
              },
            ]
          : [];
      case 'available_commands_update':
        return [
          {
            type: 'commands',
            commands: update.availableCommands.map((c) => ({
              name: c.name,
              description: c.description,
              ...(c.input?.hint ? { argumentHint: c.input.hint } : {}),
            })),
          },
        ];
      default:
        return [];
    }
  };
  return { map, endText };
}

// --- questions

interface Choice {
  const: string;
  title: string;
}
interface Field {
  type: string;
  title?: string;
  oneOf?: Choice[];
  items?: { anyOf?: Choice[] };
}
export type Form = { properties?: Record<string, Field> };

/** A form has a field per question, `q1`, and one for another answer, `q1_other`. */
const fieldsOf = (form: Form) =>
  Object.entries(form.properties ?? {}).filter(
    ([key]) => !key.endsWith('_other')
  );
const choicesOf = (field: Field) => field.oneOf ?? field.items?.anyOf ?? [];

export const toQuestions = (form: Form): Question[] =>
  fieldsOf(form).map(([key, field]) => ({
    question: field.title ?? key,
    header: '',
    options: choicesOf(field).map(({ title }) => ({ label: title })),
    multiSelect: field.type === 'array',
  }));

/** Answers are the chosen labels, `apple, pear`, or the person's own words. */
export const toFormContent = (form: Form, answers: Record<string, string>) => {
  const content: Record<string, string | string[]> = {};
  for (const [key, field] of fieldsOf(form)) {
    const answer = answers[field.title ?? key];
    if (!answer) continue;
    const choices = choicesOf(field);
    const pick = (label: string) =>
      choices.find((c) => c.title === label)?.const;
    if (field.type !== 'array') {
      const picked = pick(answer);
      content[picked ? key : `${key}_other`] = picked ?? answer;
      continue;
    }
    const whole = pick(answer);
    const parts = whole ? [answer] : answer.split(', ');
    const own = parts.filter((part) => !pick(part)).join(', ');
    content[key] = parts.flatMap((part) => pick(part) ?? []);
    if (own) content[`${key}_other`] = own;
  }
  return content;
};

// --- models

const EFFORT = /-(minimal|low|medium|high|xhigh|max)$/;
const ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

interface Usage {
  command?: {
    data?: {
      groups?: {
        name: string;
        buckets?: {
          window: string;
          remaining_fraction?: number;
          reset_time?: string;
        }[];
      }[];
    };
  };
}

/** `agy usage --json` tells what is left, for each group of models. */
export const toWindows = (output: string): UsageWindow[] => {
  let usage: Usage | null;
  try {
    usage = JSON.parse(output) as Usage | null;
  } catch {
    return [];
  }
  return (usage?.command?.data?.groups ?? []).flatMap(({ name, buckets }) =>
    (buckets ?? []).map((b) => ({
      name: `${b.window === 'weekly' ? 'Week' : b.window}, ${`${name}`.replace(/ models$/i, '')}`,
      // The output leaves out a zero.
      percent: Math.round((1 - (b.remaining_fraction ?? 0)) * 100),
      ...(b.window === 'weekly' && { minutes: 10_080 }),
      resetsAt: b.reset_time ? Date.parse(b.reset_time) : null,
    }))
  );
};

/** `agy models` prints one line per model and effort: `id-high<tab>Name (High)`. */
export const toModels = (output: string): Model[] => {
  const models = new Map<string, Model>();
  for (const line of output.split('\n')) {
    const [id, name] = line.split('\t');
    if (!id || !name) continue;
    const effort = EFFORT.exec(id)?.[1];
    const base = id.replace(EFFORT, '');
    const model = models.get(base) ?? {
      id: base,
      name: effort ? name.trim().replace(/ \([^)]*\)$/, '') : name.trim(),
      efforts: [],
    };
    if (effort) model.efforts.push(effort);
    models.set(base, model);
  }
  for (const model of models.values())
    model.efforts.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  return [...models.values()];
};
