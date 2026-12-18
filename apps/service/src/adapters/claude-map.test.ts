import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  contextOf,
  createClaudeMapper,
  instructionFiles,
  toCommands,
  toSetup,
  toWindows,
} from './claude-map.ts';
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
    .filter((e) => !e.type.endsWith('_delta') && e.type !== 'setup')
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
  it('keeps names and states of what a session has, nothing else', () =>
    expect(
      toSetup({
        mcp_servers: [
          { name: 'issues', status: 'connected' },
          { name: 'calendar', status: 'needs-auth' },
          { name: 'browser', status: 'failed' },
          { name: 'old', status: 'disabled' },
        ],
        skills: ['release-notes'],
        plugins: [{ name: 'review-kit' }],
        memory_paths: ['/home/someone/parser/CLAUDE.md'],
      })
    ).toEqual({
      servers: [
        { name: 'issues', state: 'ready' },
        { name: 'calendar', state: 'sign-in' },
        { name: 'browser', state: 'failed' },
      ],
      skills: ['release-notes'],
      plugins: ['review-kit'],
      files: ['/home/someone/parser/CLAUDE.md'],
    }));

  it('tags built-in commands vs skills in toCommands and deduplicates', () => {
    expect(
      toCommands(
        [
          {
            name: 'compact',
            description: 'Compact context (bundled)',
            builtin: true,
          },
          { name: 'compact', description: 'Duplicate ignored', builtin: true },
          {
            name: 'plugin-audit',
            description: 'Audit from plugin',
            builtin: false,
          },
          { name: 'deploy', description: 'Deploy app (project)' },
          { name: 'release-notes', description: 'Write notes' },
        ],
        ['release-notes', 'extra-skill']
      )
    ).toEqual([
      { name: 'compact', description: 'Compact context', kind: 'command' },
      { name: 'plugin-audit', description: 'Audit from plugin', kind: 'skill' },
      { name: 'deploy', description: 'Deploy app', kind: 'skill' },
      { name: 'release-notes', description: 'Write notes', kind: 'skill' },
      { name: 'extra-skill', description: 'Skill', kind: 'skill' },
    ]);

    // Seeding init commands re-emits skill tags once system:init reports skills.
    const mapper = createClaudeMapper();
    mapper.begin();
    const seeded = mapper.seedCommands([
      { name: 'compact', description: 'Compact', builtin: true },
      { name: 'triage', description: 'Triage bugs' },
    ]);
    expect(seeded.find((c) => c.name === 'triage')?.kind).toBe('command');
    const initEvents = mapper.map({
      type: 'system',
      subtype: 'init',
      session_id: 's_1',
      skills: ['triage'],
    } as unknown as Raw);
    const updated = of(initEvents, 'commands')[0]?.commands;
    expect(updated?.find((c) => c.name === 'triage')?.kind).toBe('skill');
  });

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
      'task_ended',
      'end',
      'reasoning',
      'text',
      'completed',
    ]);
    const [agent, bash] = of(events, 'tool_started');
    expect(bash!.parentCall).toBe(agent!.callId);
  });

  it('says what runs in the background, over several turns', () => {
    const events = replay('background');
    const told = brief(events).filter((e) =>
      /^(background|task_ended|completed|turn_started|start Agent)$/.test(e)
    );
    const lists = of(events, 'background').map((e) => e.tasks);
    const command = {
      kind: 'command',
      title: 'Sleep 50 seconds then write done.txt',
    };
    const helper = { kind: 'helper', title: 'Slow helper' };
    const first = lists.findIndex((tasks) => tasks[1]?.callId);
    expect(lists[first]).toMatchObject([command, helper]);
    expect(lists.slice(first + 1)).toMatchObject([[command], []]);
    const agent = of(events, 'tool_started').find((e) => e.name === 'Agent')!;
    expect(lists[first]![1]!.callId).toBe(agent.callId);
    // It ended after the turn that began it, and after the next one.
    const ids = lists[first]!.map((task) => task.id);
    const ends = of(events, 'task_ended').filter((e) => ids.includes(e.id));
    expect(ends).toEqual([
      { type: 'task_ended', id: ids[1], outcome: 'completed' },
      { type: 'task_ended', id: ids[0], outcome: 'completed' },
    ]);
    expect(told.filter((e) => e === 'completed')).toHaveLength(4);
    // What it writes while no turn runs stays one text.
    const said = events.filter(
      (e) => 'parentCall' in e && e.parentCall && e.type.startsWith('text_')
    );
    expect(new Set(said.map((e) => 'id' in e && e.id)).size).toBe(1);
  });

  it('keeps a helper one entry while it waits for a command of its own', () => {
    // Recorded with Claude Code 2.1.346: the helper runs `sleep 30` in the
    // background, ends its own turn to wait, and goes on when it is over.
    const events = replay('helperwaits');
    const lists = of(events, 'background').map((e) =>
      e.tasks.map((t) => `${t.kind} ${t.title}`)
    );
    const helper = 'helper Sleep 30 seconds helper';
    // Never its command in place of it, and gone only at its end.
    expect(lists.filter((l) => l.some((t) => t.startsWith('command')))).toEqual(
      []
    );
    expect(lists.at(-1)).toEqual([]);
    expect(
      lists.slice(0, -1).every((l) => l.join() === helper || !l.length)
    ).toBe(true);
    const agent = of(events, 'tool_started').find((e) => e.name === 'Agent')!;
    expect(of(events, 'background').at(-2)!.tasks[0]!.callId).toBe(
      agent.callId
    );
    // It ends once, at its real end, after its last words.
    const ends = of(events, 'task_ended');
    expect(ends).toHaveLength(1);
    const end = events.indexOf(ends[0]!);
    const last = events.findLastIndex(
      (e) => e.type === 'text_ended' && e.parentCall
    );
    expect(end).toBeGreaterThan(last);
    // Its words and steps stay its own.
    const own = events.filter(
      (e) =>
        (e.type === 'text_ended' || e.type === 'tool_started') && !e.parentCall
    );
    expect(
      own.map((e) =>
        'text' in e ? e.text : e.type === 'tool_started' && e.name
      )
    ).not.toContain('helper done');
  });

  it('ends a stopped turn as interrupted and runs the next one', () => {
    expect(brief(replay('interrupt'))).toEqual([
      'session',
      'start Bash',
      'task_ended',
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

it('names the instruction files Claude Code loads for a folder, as far as they exist', () => {
  const there = new Set([
    '/etc/claude-code/CLAUDE.md',
    '/CLAUDE.md',
    '/home/someone/.claude/CLAUDE.md',
    '/home/someone/.claude/rules/tone.md',
    '/home/someone/CLAUDE.md',
    '/home/someone/parser/.claude/CLAUDE.md',
    '/home/someone/parser/.claude/rules/tests.md',
    '/home/someone/parser/CLAUDE.local.md',
    '/home/someone/.claude/projects/parser/memory/MEMORY.md',
  ]);
  const rules: Record<string, string[]> = {
    '/home/someone/.claude/rules': ['tone.md'],
    '/home/someone/parser/.claude/rules': ['tests.md'],
  };
  expect(
    instructionFiles(
      '/home/someone/parser',
      '/home/someone/.claude',
      [
        '/home/someone/.claude/projects/parser/memory/',
        '/home/someone/.claude/projects/other/memory/',
      ],
      {
        exists: (path) => there.has(path),
        list: (dir) => rules[dir] ?? [],
        platform: 'linux',
      }
    )
  ).toEqual([
    '/etc/claude-code/CLAUDE.md',
    '/home/someone/.claude/CLAUDE.md',
    '/home/someone/.claude/rules/tone.md',
    '/home/someone/CLAUDE.md',
    '/home/someone/parser/.claude/CLAUDE.md',
    '/home/someone/parser/.claude/rules/tests.md',
    '/home/someone/parser/CLAUDE.local.md',
    '/home/someone/.claude/projects/parser/memory/MEMORY.md',
  ]);
});

describe('what the context is made of', () => {
  const use = {
    totalTokens: 39_500,
    maxTokens: 200_000,
    rawMaxTokens: 200_000,
    percentage: 20,
    isAutoCompactEnabled: true,
    autoCompactThreshold: 167_000,
    categories: [
      { id: 'system_prompt', name: 'System prompt', kind: 'used', tokens: 140 },
      { id: 'mcp_tools', name: 'MCP tools', kind: 'used', tokens: 9_400 },
      { id: 'memory_files', name: 'Memory files', kind: 'used', tokens: 0 },
      {
        id: 'mcp_tools_deferred',
        name: 'MCP tools (deferred)',
        kind: 'deferred',
        tokens: 275_000,
      },
      { id: 'free_space', name: 'Free space', kind: 'free', tokens: 127_500 },
      { name: 'Something new', kind: 'used', tokens: 10 },
    ],
    mcpTools: [
      { name: 'mcp__issues__find', serverName: 'issues', tokens: 300 },
      { name: 'mcp__issues__add', serverName: 'issues', tokens: 200 },
      {
        name: 'mcp__calendar__day',
        serverName: 'calendar',
        tokens: 900,
        isLoaded: false,
      },
    ],
    memoryFiles: [
      { path: '/home/sam/parser/CLAUDE.md', type: 'Project', tokens: 700 },
    ],
    agents: [],
    skills: {
      totalSkills: 1,
      includedSkills: 1,
      tokens: 90,
      skillFrontmatter: [
        { name: 'grammar', source: 'userSettings', tokens: 90 },
      ],
    },
  } as unknown as Parameters<typeof contextOf>[0];

  it('names the parts, leaves out the empty ones, and counts tools by server', () => {
    expect(contextOf(use)).toEqual({
      used: 39_500,
      total: 200_000,
      compactsAt: 167_000,
      parts: [
        {
          id: 'system_prompt',
          name: 'System prompt',
          kind: 'used',
          tokens: 140,
        },
        { id: 'mcp_tools', name: 'MCP tools', kind: 'used', tokens: 9_400 },
        {
          id: 'mcp_tools_deferred',
          name: 'MCP tools, not loaded',
          kind: 'deferred',
          tokens: 275_000,
        },
        { id: 'free_space', name: 'Free space', kind: 'free', tokens: 127_500 },
        {
          id: 'Something new',
          name: 'Something new',
          kind: 'used',
          tokens: 10,
        },
      ],
      lists: [
        { kind: 'mcp', items: [{ name: 'issues', count: 2, tokens: 500 }] },
        {
          kind: 'memory',
          items: [
            {
              name: 'CLAUDE.md',
              path: '/home/sam/parser/CLAUDE.md',
              tokens: 700,
            },
          ],
        },
        { kind: 'skills', items: [{ name: 'grammar', tokens: 90 }] },
      ],
    });
  });

  it('says no point when it does not compact', () => {
    expect(
      contextOf({ ...use, isAutoCompactEnabled: false }).compactsAt
    ).toBeUndefined();
  });
});
