import { describe, expect, it } from 'vitest';
import type { Item, ItemContent, Outcome, Task } from '@agent-kit/protocol';
import {
  besides,
  currentPlan,
  newFrom,
  newIndex,
  toLines,
  toRows,
} from './messages.ts';
import { readable, stepKinds } from './tools.ts';

let count = 0;
const item = (content: ItemContent, state: Item['state'] = 'done'): Item => ({
  id: `i${++count}`,
  threadId: 't',
  order: count,
  turn: 1,
  state,
  content,
  createdAt: count * 1000,
  seq: count,
});
const user = (text: string, state?: Item['state'], steered?: boolean) =>
  item(
    {
      kind: 'user',
      from: { kind: 'person' },
      text,
      attachments: [],
      ...(steered && { steered }),
    },
    state
  );
const turn = (
  model: string | null = null,
  outcome: Outcome | null = 'completed'
) =>
  item(
    { kind: 'turn', model, ...(outcome && { outcome, endedAt: 99_000 }) },
    outcome ? 'done' : 'open'
  );
const text = (words: string, parentCall?: string) =>
  item({ kind: 'text', text: words, parentCall });
const tool = (
  callId: string,
  name = 'Bash',
  state?: Item['state'],
  parentCall?: string
) =>
  item(
    { kind: 'tool', callId, name, input: { command: 'ls' }, parentCall },
    state
  );
const kinds = (items: Item[], within?: string) =>
  toRows(items, within).map((r) => r.kind);

describe('besides', () => {
  const helper = (callId: string, state?: Item['state'], endedAt?: number) =>
    item(
      {
        kind: 'tool',
        callId,
        name: 'Agent',
        input: { description: `Helper ${callId}` },
        ...(endedAt && { endedAt }),
      },
      state
    );
  const said = (items: Item[], tasks?: Task[]) =>
    besides(items, tasks).map((b) => `${b.title}: ${b.state}`);

  it('keeps what still runs over later turns, the oldest first', () => {
    const first = [turn(), tool('c'), helper('a', 'open'), helper('b')];
    const tasks: Task[] = [
      { id: '1', kind: 'command', title: 'Test', startedAt: 1, callId: 'c' },
      { id: '2', kind: 'helper', title: 'Helper a', startedAt: 2, callId: 'a' },
    ];
    expect(said(first, tasks)).toEqual([
      'Test: runs',
      'Helper a: runs',
      'Helper b: finished',
    ]);
    const later = [...first, turn(), turn(null, null), helper('d', 'open')];
    expect(said(later, tasks)).toEqual([
      'Test: runs',
      'Helper a: runs',
      'Helper d: runs',
    ]);
    expect(besides(later, tasks)[0]).toMatchObject({
      command: 'ls',
      earlier: true,
    });
  });

  it('says how a helper of an earlier turn ended, until the next one', () => {
    const before = [turn(), helper('a', 'done', 9e9), helper('b', 'cancelled')];
    const now = [...before, turn()];
    expect(said(now)).toEqual(['Helper a: finished']);
    const next = item({ kind: 'turn', model: null }, 'open');
    expect(said([...now, { ...next, createdAt: 1e10 }])).toEqual([]);
  });
});

describe('toRows', () => {
  it('shows a turn from its message to the copy button', () => {
    const rows = toRows([
      user('hello'),
      turn(),
      text('first'),
      tool('a'),
      text('last'),
      user('later', 'queued'),
    ]);
    expect(rows.map((r) => r.kind)).toEqual([
      'user',
      'turn',
      'text',
      'tool',
      'text',
    ]);
    expect(rows.at(-1)).toMatchObject({
      kind: 'text',
      item: { content: { text: 'last' } },
      at: 99_000,
    });
  });

  it('stamps the turn end time on the final reply once, also when more messages stand in it', () => {
    const rows = toRows([
      user('one'),
      turn(),
      text('a'),
      user('two'),
      text('b'),
      user('three'),
    ]);
    expect(rows.map((r) => r.kind)).toEqual([
      'user',
      'turn',
      'text',
      'user',
      'text',
      'user',
    ]);
    expect(rows[2]).toMatchObject({ kind: 'text', at: 99_000 });
    expect(rows[4]).not.toHaveProperty('at');
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  it('has no turn-end timestamp while the turn runs, also after a steered message', () => {
    const rows = toRows([
      user('x'),
      turn(null, null),
      text('a'),
      user('left', undefined, true),
      text('b'),
    ]);
    expect(rows.map((r) => r.kind)).toEqual([
      'user',
      'turn',
      'text',
      'user',
      'text',
    ]);
    expect(rows[2]).not.toHaveProperty('at');
    expect(rows[4]).not.toHaveProperty('at');
  });

  it('says when the model changed, but not for the first turn', () => {
    expect(kinds([user('x'), turn('small'), user('y'), turn('large')])).toEqual(
      ['user', 'turn', 'model', 'user', 'turn']
    );
  });

  it('shows a call that others belong to as a helper, and what it did', () => {
    const items = [
      tool('a', 'Any', 'open'),
      tool('b', 'Read', 'done', 'a'),
      text('found', 'a'),
    ];
    expect(toRows(items)).toMatchObject([
      { kind: 'helper', last: { content: { text: 'found' } } },
    ]);
    expect(kinds(items, 'a')).toEqual(['tool', 'text']);
  });

  it('puts an answer to its call and keeps open requests out', () => {
    const approval = (callId: string | undefined, state: Item['state']) =>
      item(
        { kind: 'approval', title: 'Run', tool: 'Bash', input: {}, callId },
        state
      );
    const rows = toRows([
      tool('a'),
      approval('a', 'done'),
      approval('gone', 'cancelled'),
      approval(undefined, 'open'),
      item({ kind: 'question', questions: [] }, 'open'),
    ]);
    expect(rows).toMatchObject([
      { kind: 'tool', approval: { content: { callId: 'a' } } },
      { kind: 'approval' },
    ]);
  });

  it('shows a question to the person as its own row, answered by their next message', () => {
    const go = user('go');
    const started = turn();
    const ask = item({
      kind: 'tool',
      callId: 'a1',
      name: 'mcp__agent-kit__ask_owner',
      input: { text: 'Merge it?', answers: ['Yes', 'No'] },
    });
    const before = [go, started, ask, tool('b1'), text('Asked.')];
    const rows = toRows(before);
    expect(rows.map((r) => r.kind)).toEqual([
      'user',
      'turn',
      'ask',
      'tool',
      'text',
    ]);
    expect(rows.find((r) => r.kind === 'ask')).not.toHaveProperty('answeredAt');
    const compact = user('/compact');
    expect(
      toRows([...before, compact]).find((r) => r.kind === 'ask')
    ).not.toHaveProperty('answeredAt');
    const answer = user('Yes');
    const after = toRows([...before, compact, answer, turn()]);
    expect(after.find((r) => r.kind === 'ask')).toMatchObject({
      answeredAt: answer.createdAt,
    });
  });

  it('measures thinking until the next thing happens', () => {
    const thinking = item({ kind: 'reasoning', text: 'hm' });
    const next = text('so');
    expect(toRows([thinking, next])[0]).toMatchObject({
      kind: 'thinking',
      endedAt: next.createdAt,
    });
    expect(toRows([{ ...thinking, state: 'open' }])[0]).toMatchObject({
      endedAt: null,
    });
  });
});

describe('currentPlan', () => {
  const plan = (...states: string[]) =>
    item({
      kind: 'tool',
      callId: `p${count}`,
      name: 'TodoWrite',
      input: { todos: states.map((status) => ({ content: 'Step', status })) },
    });

  it('is the last one of the latest turn', () => {
    const items = [
      turn(null, null),
      plan('in_progress', 'pending'),
      plan('completed', 'in_progress'),
    ];
    expect(currentPlan(items)).toMatchObject({ done: 1, running: true });
    expect(currentPlan([...items, turn(null, null)])).toBeNull();
  });

  it('stays after the turn only while something is open', () => {
    expect(currentPlan([turn(), plan('completed', 'pending')])).toMatchObject({
      done: 1,
      running: false,
    });
    expect(currentPlan([turn(), plan('completed')])).toBeNull();
    expect(currentPlan([turn(null, null), plan('completed')])).not.toBeNull();
    expect(currentPlan([turn(), plan()])).toBeNull();
  });
});

describe('a plan that changes step by step', () => {
  const call = (
    name: string,
    input: Record<string, unknown>,
    output: string,
    parentCall?: string
  ) =>
    item({
      kind: 'tool',
      callId: `s${count}`,
      name,
      input,
      output,
      isError: false,
      parentCall,
    });
  const create = (id: number, subject: string, parentCall?: string) =>
    call(
      'TaskCreate',
      { subject, description: subject },
      `Task #${id} created successfully: ${subject}`,
      parentCall
    );
  const update = (id: number, change: Record<string, string>) =>
    call(
      'TaskUpdate',
      { taskId: String(id), ...change },
      `Updated task #${id} ${Object.keys(change).join(', ')}`
    );
  const steps = (items: Item[]) =>
    currentPlan(items)?.steps.map((s) => `${s.text} ${s.status}`) ?? null;

  it('follows new, changed, renamed and deleted steps', () => {
    expect(
      steps([
        turn(null, null),
        create(1, 'Read'),
        create(2, 'Write'),
        create(3, 'Extra'),
        update(1, { status: 'completed' }),
        update(2, { status: 'in_progress', subject: 'Write it' }),
        update(3, { status: 'deleted' }),
        call(
          'TaskUpdate',
          { taskId: '3', status: 'completed' },
          'Task not found'
        ),
      ])
    ).toEqual(['Read completed', 'Write it in_progress']);
  });

  it('goes on in later turns, until all of it is done', () => {
    const first = [turn(), create(1, 'Read'), create(2, 'Write')];
    const second = [turn(null, null), update(1, { status: 'completed' })];
    expect(steps([...first, ...second])).toEqual([
      'Read completed',
      'Write pending',
    ]);
    expect(steps([...first, turn(null, null)])).toBeNull();
    const done = [...first, ...second, update(2, { status: 'completed' })];
    expect(steps([...done, turn(null, null), create(3, 'Test')])).toEqual([
      'Test pending',
    ]);
    // Something that was done is opened again.
    expect(
      steps([...done, turn(null, null), update(1, { status: 'in_progress' })])
    ).toEqual(['Read in_progress']);
  });

  it('starts again when the numbers do, after the conversation was cleared', () => {
    expect(
      steps([
        turn(),
        create(1, 'Old'),
        create(2, 'Older'),
        turn(null, null),
        create(1, 'New'),
      ])
    ).toEqual(['New pending']);
  });

  it('counts what a helper changed, but no other tool', () => {
    expect(
      steps([
        turn(null, null),
        create(1, 'Mine'),
        create(2, 'Of the helper', 'a'),
        call('TaskStop', { task_id: '1' }, 'Updated'),
        call('Task', { description: 'Look around' }, 'Task #3 created'),
      ])
    ).toEqual(['Mine pending', 'Of the helper pending']);
  });

  it('is one line in the conversation when the calls come together', () => {
    const read = () => call('TaskList', {}, '#1 [pending] Read');
    const rows = toRows([
      turn(),
      create(1, 'Read'),
      create(2, 'Write'),
      read(),
      tool('b'),
      read(),
      tool('c'),
      read(),
      update(1, { status: 'completed' }),
    ]);
    expect(
      rows.map((r) => (r.kind === 'tool' ? r.item.content.name : r.kind))
    ).toEqual(['turn', 'TaskCreate', 'Bash', 'TaskList', 'Bash', 'TaskUpdate']);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });
});

describe('toLines', () => {
  const think = (words: string) => item({ kind: 'reasoning', text: words });
  const lines = (items: Item[]) =>
    toLines(toRows(items)).map((r) =>
      r.kind === 'steps' ? `steps:${r.rows.length}` : r.kind
    );

  it('folds neighbouring steps into one line, and leaves one alone', () => {
    expect(
      lines([
        user('go'),
        turn(),
        think('hm'),
        tool('a'),
        tool('b', 'Read'),
        text('So.'),
        tool('c'),
        text('Done.'),
      ])
    ).toEqual(['user', 'turn', 'steps:3', 'text', 'tool', 'text']);
  });

  it('keeps the key of its first step while it grows', () => {
    const start = [user('go'), turn(null, null)];
    const first = tool('a', 'Bash');
    const second = tool('b');
    const before = toLines(toRows([...start, first, second]));
    const after = toLines(
      toRows([...start, first, second, tool('c', 'Bash', 'open')])
    );
    const key = (rows: typeof before) =>
      rows.find((r) => r.kind === 'steps')!.key;
    expect(key(after)).toBe(key(before));
    expect(key(after)).toBe(first.id);
    // Live while its turn runs and nothing stands after it.
    expect(after.at(-1)).toMatchObject({ kind: 'steps', live: true });
  });

  it('ends a line at a message, also a steered one', () => {
    expect(
      lines([
        user('go'),
        turn(null, null),
        tool('a'),
        tool('b'),
        user('also this', undefined, true),
        tool('c'),
        tool('d'),
      ])
    ).toEqual(['user', 'turn', 'steps:2', 'user', 'steps:2']);
  });
});

describe('stepKinds', () => {
  it('names at most three kinds, most first, thoughts last', () => {
    expect(
      stepKinds(['Bash', 'Bash', 'Read', 'Edit', 'Grep', 'WebFetch'], 2)
    ).toEqual(['2 commands', '1 edit', '1 file read']);
    expect(stepKinds(['Write', 'mcp__jira__get_issue'], 1)).toEqual([
      '1 edit',
      '1 call',
      '1 thought',
    ]);
  });
});

describe('readable', () => {
  it('gives whole JSON lines and indents, and leaves the rest', () => {
    expect(readable('{"a":[1,2]}')).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
    expect(readable('{"a":')).toBe('{"a":');
    expect(readable('{"a":1}', true)).toBe('{"a":1}');
    expect(readable('plain')).toBe('plain');
  });
});

describe('newFrom', () => {
  const thread = () => {
    const one = user('one');
    const first = text('first answer');
    const two = user('two');
    const started = turn();
    const second = text('second answer');
    return {
      rows: toLines(toRows([one, turn(), first, two, started, second])),
      one,
      first,
      two,
      second,
    };
  };

  it('stands above what came after the person read, not their own message', () => {
    const { rows, first, two, second } = thread();
    expect(newFrom(rows, first.createdAt)).toBe(second.id);
    expect(newFrom(rows, two.createdAt - 1)).toBe(second.id);
  });

  it('is nowhere when nothing came since', () => {
    const { rows, second } = thread();
    expect(newFrom(rows, second.createdAt + 1)).toBeNull();
  });

  it("without a time, stands after the person's last message", () => {
    const { rows, second } = thread();
    expect(newFrom(rows, null)).toBe(second.id);
    expect(newFrom(toRows([text('only the agent')]), null)).toBeNull();
  });
});

describe('newIndex', () => {
  const entries = [
    { kind: 'in' as const, from: null, text: 'first', at: 1_000 },
    { kind: 'out' as const, text: 'one', at: 2_000 },
    { kind: 'work' as const, ms: 10, steps: 1 },
    { kind: 'in' as const, from: null, text: 'second', at: 3_000 },
    { kind: 'out' as const, text: 'two', at: 4_000 },
  ];
  it("stands before what came after, not before the person's own message", () => {
    expect(newIndex(entries, 1_500)).toBe(1);
    expect(newIndex(entries, 2_500)).toBe(4);
    expect(newIndex(entries, 5_000)).toBe(-1);
  });
  it("without a time, after the person's last message", () => {
    expect(newIndex(entries, null)).toBe(4);
    expect(newIndex(entries.slice(1, 3), null)).toBe(-1);
  });
});

describe('viewed images', () => {
  const readImage = (
    filePath: string,
    snapId?: string,
    extra: Partial<Item> & { isError?: boolean } = {}
  ) =>
    item(
      {
        kind: 'tool',
        callId: `img${count}`,
        name: 'Read',
        input: { file_path: filePath },
        isError: extra.isError ?? false,
        ...(snapId
          ? {
              images: [
                {
                  id: snapId,
                  name: filePath.split('/').at(-1) ?? 'image.png',
                  mimeType: 'image/png',
                  size: 120,
                },
              ],
            }
          : {}),
      },
      extra.state ?? 'done'
    );

  it('merges consecutive viewed images, dedupes identical ones, keeps distinct snapshots, and stays unfolded', () => {
    const bashBefore = item({
      kind: 'tool',
      callId: 'b1',
      name: 'Bash',
      input: { command: 'ls' },
      isError: false,
    });
    const a1 = readImage('shot-a.png', 'f1');
    const a1Dup = readImage('shot-a.png', 'f1');
    const a2 = readImage('shot-a.png', 'f2');
    const b = readImage('shot-b.webp');
    const bashAfter = item({
      kind: 'tool',
      callId: 'b2',
      name: 'Bash',
      input: { command: 'pwd' },
      isError: false,
    });
    const rows = toLines(toRows([bashBefore, a1, a1Dup, a2, b, bashAfter]));
    expect(rows.map((r) => r.kind)).toEqual(['tool', 'images', 'tool']);
    const strip = rows[1]!;
    expect(strip.kind).toBe('images');
    if (strip.kind === 'images') {
      expect(strip.key).toBe(a1.id);
      expect(strip.items.map((it) => it.id)).toEqual([a1.id, a2.id, b.id]);
    }
  });

  it('leaves failed, open, or declined image reads as regular tool rows', () => {
    const failed = readImage('missing.png', undefined, { isError: true });
    const open = readImage('loading.png', undefined, { state: 'open' });
    const declinedTool = readImage('secret.png');
    const declinedApproval = item({
      kind: 'approval',
      title: 'Read',
      tool: 'Read',
      input: { file_path: 'secret.png' },
      callId:
        declinedTool.content.kind === 'tool' ? declinedTool.content.callId : '',
      answer: { kind: 'approval', approved: false },
    });
    const rows = toRows([failed, open, declinedTool, declinedApproval]);
    expect(rows.map((r) => r.kind)).toEqual(['tool', 'tool', 'tool']);
  });

  it('tracks deduped aliases for Find and includes images rows in newFrom()', () => {
    const first = readImage('dup.png', 'f1');
    const second = readImage('dup.png', 'f1');
    const rows = toRows([first, second]);
    expect(rows).toHaveLength(1);
    const strip = rows[0]!;
    expect(strip.kind).toBe('images');
    if (strip.kind === 'images') {
      expect(strip.aliasOf).toEqual({ [second.id]: first.id });
    }
    expect(newFrom(rows, first.createdAt - 1)).toBe(first.id);
    expect(newFrom(rows, first.createdAt + 1)).toBeNull();
  });
});
