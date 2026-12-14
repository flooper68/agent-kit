import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Incoming } from '../rpc.ts';
import type { AgentEvent } from '../types.ts';
import {
  createAntigravityMapper,
  toFormContent,
  toModels,
  toQuestions,
  toTool,
  toWindows,
  type Form,
  type Update,
} from './map.ts';

// Recorded with agy 1.5.30. See scripts/fixture.ts.
const replay = (name: string) => {
  const { map, endText } = createAntigravityMapper();
  const events = readFileSync(
    new URL(`../../../fixtures/antigravity/${name}.jsonl`, import.meta.url),
    'utf8'
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Incoming)
    .filter((m) => m.method === 'session/update')
    .flatMap((m) => map(m.params.update as Update));
  return [...events, ...endText()];
};
const of = <T extends AgentEvent['type']>(events: AgentEvent[], type: T) =>
  events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);

describe('Antigravity updates', () => {
  it('maps files and commands, a declined one too', () => {
    const events = replay('ask');
    expect(of(events, 'tool_started').map((e) => e.name)).toEqual([
      'Write',
      'Bash',
      'Edit',
      'Bash',
    ]);
    expect(of(events, 'tool_started')[2]!.input).toEqual({
      file_path: '/tmp/work',
      old_string: 'one',
      new_string: 'two',
    });
    const ended = of(events, 'tool_ended');
    expect(ended.map((e) => e.isError)).toEqual([false, false, false, true]);
    expect(ended[1]!.output).toBe('2\n');
    expect(of(events, 'usage').at(-1)!.usage.total).toBe(1_048_576);
  });

  it('shows several changes of one call as a difference', () => {
    const edit = of(replay('edits'), 'tool_started').find(
      (e) => e.name === 'Edit'
    )!;
    expect(edit.input.diff).toBe('-a\n+x\n\n-c\n+z');
  });

  it('gives its plan the form of Claude', () => {
    const plans = of(replay('plan'), 'tool_started').filter(
      (e) => e.name === 'TodoWrite'
    );
    expect(plans).toHaveLength(4);
    expect(plans[1]!.input).toEqual({
      todos: [
        { content: 'Write one.txt with one', status: 'completed' },
        { content: 'Write two.txt with two', status: 'in_progress' },
        { content: 'Say done', status: 'pending' },
      ],
    });
  });

  it('ends a stopped command once it has started, and every text', () => {
    const events = replay('stop');
    const started = of(events, 'tool_started');
    expect(started).toHaveLength(1);
    expect(of(events, 'tool_ended').every((e) => e.isError)).toBe(true);
    const streamed = new Set(
      [...of(events, 'text_delta'), ...of(events, 'reasoning_delta')].map(
        (e) => e.id
      )
    );
    expect(new Set(of(events, 'text_ended').map((e) => e.id))).toEqual(
      streamed
    );
  });

  it('keeps text before and after a tool call apart, without empty lines first', () => {
    const { map, endText } = createAntigravityMapper();
    const chunk = (text: string): Update => ({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'step-1',
      content: { type: 'text', text },
    });
    const events = [
      ...map(chunk('\n\nOne')),
      ...map(chunk('\ntwo')),
      ...map({
        sessionUpdate: 'tool_call',
        toolCallId: 'c',
        name: 'run_command',
        rawInput: { CommandLine: 'ls' },
      }),
      ...map(chunk('\n')),
      ...map(chunk('Three')),
      ...endText(),
    ];
    expect(of(events, 'text_delta').map((e) => [e.id, e.text])).toEqual([
      ['text-step-1-1', 'One'],
      ['text-step-1-1', '\ntwo'],
      ['text-step-1-2', 'Three'],
    ]);
    expect(of(events, 'text_ended')).toHaveLength(2);
  });

  it('names the tools of other servers like the other agents do', () => {
    expect(
      toTool({
        toolCallId: 'c',
        name: 'call_mcp_tool',
        rawInput: {
          ServerName: 'agent-kit',
          ToolName: 'thread_send',
          Arguments: { thread: 'Reviewer' },
        },
      })
    ).toEqual({
      name: 'mcp__agent-kit__thread_send',
      input: { thread: 'Reviewer' },
      server: 'agent-kit',
    });
  });
});

describe('Antigravity questions', () => {
  const choices = (...titles: string[]) =>
    titles.map((title, i) => ({ const: String(i + 1), title }));
  const form: Form = {
    properties: {
      q1: {
        type: 'array',
        title: 'Which fruits?',
        items: { anyOf: choices('apple', 'pear', 'plum') },
      },
      q1_other: { type: 'string', title: 'Other' },
      q2: {
        type: 'string',
        title: 'Which colour?',
        oneOf: choices('red', 'blue'),
      },
      q2_other: { type: 'string', title: 'Other' },
    },
  };

  it('become questions, and the answers become the form', () => {
    expect(toQuestions(form)).toEqual([
      {
        question: 'Which fruits?',
        header: '',
        options: [{ label: 'apple' }, { label: 'pear' }, { label: 'plum' }],
        multiSelect: true,
      },
      {
        question: 'Which colour?',
        header: '',
        options: [{ label: 'red' }, { label: 'blue' }],
        multiSelect: false,
      },
    ]);
    expect(
      toFormContent(form, {
        'Which fruits?': 'apple, plum, a ripe fig',
        'Which colour?': 'blue',
      })
    ).toEqual({ q1: ['1', '3'], q1_other: 'a ripe fig', q2: '2' });
    expect(toFormContent(form, { 'Which colour?': 'a dark red' })).toEqual({
      q2_other: 'a dark red',
    });
  });
});

it('reads the models and their efforts from `agy models`', () => {
  const output = [
    'Fetching available models...',
    'gemini-4-high\tGemini 4 (High)',
    'gemini-4-low\tGemini 4 (Low)',
    'gemini-flash\tGemini Flash',
  ].join('\n');
  expect(toModels(output)).toEqual([
    { id: 'gemini-4', name: 'Gemini 4', efforts: ['low', 'high'] },
    { id: 'gemini-flash', name: 'Gemini Flash', efforts: [] },
  ]);
  expect(toModels('Error: Please sign in.')).toEqual([]);
});

it('turns what is left into what is used', () => {
  const groups = [
    {
      name: 'Gemini Models',
      buckets: [
        {
          window: 'weekly',
          remaining_fraction: 0.62,
          reset_time: '2026-12-20T10:00:00Z',
        },
      ],
    },
  ];
  expect(toWindows(JSON.stringify({ command: { data: { groups } } }))).toEqual([
    {
      name: 'Week, Gemini',
      percent: 38,
      minutes: 10_080,
      resetsAt: Date.UTC(2026, 11, 20, 10),
    },
  ]);
  expect(toWindows('not signed in')).toEqual([]);
  expect(toWindows('null')).toEqual([]);
});
