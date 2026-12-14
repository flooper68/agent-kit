import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createClaudeMapper, toWindows } from './claude-map.ts';
import type { AgentEvent } from './types.ts';

// Recorded with Claude Code 2.1.346. See scripts/fixture.ts.
type Raw = Parameters<ReturnType<typeof createClaudeMapper>['map']>[0];

const replay = (name: string) => {
  const lines = readFileSync(
    new URL(`../../fixtures/claude/${name}.jsonl`, import.meta.url),
    'utf8'
  );
  const mapper = createClaudeMapper();
  mapper.begin();
  return lines
    .trim()
    .split('\n')
    .flatMap((line) => mapper.map(JSON.parse(line) as Raw));
};
const brief = (events: AgentEvent[]) =>
  events
    .filter((e) => !e.type.endsWith('_delta'))
    .map((e) =>
      e.type === 'text_ended'
        ? `${e.parentCall ? 'helper ' : ''}${e.kind}`
        : e.type === 'tool_started'
          ? `${e.parentCall ? 'helper ' : ''}start ${e.name}`
          : e.type === 'tool_ended'
            ? `end${e.isError ? ' error' : ''}`
            : e.type === 'turn_ended'
              ? e.outcome
              : e.type === 'notice'
                ? e.text
                : e.type
    );
const of = <T extends AgentEvent['type']>(events: AgentEvent[], type: T) =>
  events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);

describe('Claude messages', () => {
  it('maps tool calls, one allowed and one declined', () => {
    const events = replay('tools');
    expect(brief(events)).toEqual([
      'session',
      'start Bash',
      'end',
      'reasoning',
      'start Bash',
      'end error',
      'text',
      'completed',
    ]);
    expect(of(events, 'tool_started')[0]!.input).toMatchObject({
      command: 'touch allowed.txt',
    });
    expect(of(events, 'tool_ended')[1]!.output).toBe(
      'The user declined this action.'
    );
  });

  // The app follows the plan from these inputs and answers.
  it('passes on each change of the plan with its number', () => {
    const events = replay('plan');
    expect(
      of(events, 'tool_started').map(({ name, input }) => ({ name, ...input }))
    ).toMatchObject([
      { name: 'TaskCreate', subject: 'Alpha' },
      { name: 'TaskCreate', subject: 'Beta' },
      { name: 'TaskUpdate', taskId: '1', status: 'in_progress' },
      { name: 'TaskUpdate', taskId: '2', subject: 'Gamma' },
      { name: 'TaskUpdate', taskId: '99', status: 'completed' },
    ]);
    expect(of(events, 'tool_ended').map((e) => e.output)).toEqual([
      'Task #1 created successfully: Alpha',
      'Task #2 created successfully: Beta',
      'Updated task #1 status',
      'Updated task #2 subject',
      'Task not found',
    ]);
  });

  it('gives streamed pieces and the finished text the same id', () => {
    const events = replay('tools');
    const [ended] = of(events, 'text_ended').filter((e) => e.kind === 'text');
    const pieces = of(events, 'text_delta').filter((e) => e.id === ended!.id);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.map((e) => e.text).join('')).toBe(ended!.text);
  });

  it('marks what a helper agent did with the call that started it', () => {
    const events = replay('helper');
    expect(brief(events)).toEqual([
      'session',
      'reasoning',
      'start Agent',
      'helper start Bash',
      'end',
      'helper reasoning',
      'helper text',
      'end',
      'reasoning',
      'text',
      'completed',
    ]);
    const [agent, bash] = of(events, 'tool_started');
    expect(bash!.parentCall).toBe(agent!.callId);
  });

  it('ends a stopped turn as interrupted and runs the next one', () => {
    expect(brief(replay('interrupt'))).toEqual([
      'session',
      'start Bash',
      'end error',
      'interrupted',
      'turn_started',
      'reasoning',
      'text',
      'completed',
    ]);
  });

  it('keeps the turn open while a steered message is unread', () => {
    const events = replay('latesteer');
    expect(brief(events)).toEqual(['session', 'text']);
  });

  it('reports compacting, clearing and the new session', () => {
    const events = replay('compact');
    expect(of(events, 'notice').map((e) => e.text)).toEqual([
      'Conversation compacted (52k → 21k tokens)',
      'Conversation cleared. The agent starts without the messages above.',
    ]);
    const ids = of(events, 'session').map((e) => e.sessionId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(of(events, 'turn_ended')).toHaveLength(6);
    // Messages the compaction kept are sent again, and shown once.
    const texts = of(events, 'text_ended').map((e) => e.text);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it('keeps questions as ordinary tool calls', () =>
    expect(brief(replay('question'))).toEqual([
      'session',
      'start AskUserQuestion',
      'end',
      'text',
      'completed',
    ]));

  // No limit was hit while recording, so these follow the SDK's types.
  it('reports a reached limit and the failed turn', () => {
    const mapper = createClaudeMapper();
    mapper.begin();
    const limit = {
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: 1_800_000_000,
      },
    };
    expect(mapper.map(limit as Raw)).toEqual([
      {
        type: 'limit',
        limit: {
          text: 'Claude’s 5-hour limit is reached.',
          resetsAt: 1_800_000_000_000,
        },
      },
    ]);
    const result = {
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'You have hit your limit',
    };
    expect(mapper.map(result as Raw)).toEqual([
      {
        type: 'turn_ended',
        outcome: 'failed',
        error: 'You have hit your limit',
      },
    ]);
  });
});

it('shows the windows that Claude Code reports', () => {
  expect(
    toWindows({
      five_hour: null,
      seven_day: { utilization: 41, resets_at: '2026-12-20T10:00:00Z' },
      model_scoped: [
        { display_name: 'Opus', utilization: 12, resets_at: null },
      ],
    })
  ).toEqual([
    {
      name: 'Week',
      percent: 41,
      minutes: 10_080,
      resetsAt: Date.UTC(2026, 11, 20, 10),
    },
    { name: 'Week, Opus', percent: 12, minutes: 10_080, resetsAt: null },
  ]);
  expect(toWindows(null)).toEqual([]);
});
