import { expect, it } from 'vitest';
import type { Item, ItemContent } from '@agent-kit/protocol';
import { handover, HANDOVER_MOST, toPrompt } from './prompts.ts';

const item = (order: number, content: ItemContent): Item => ({
  id: `i${order}`,
  threadId: 't',
  order,
  turn: 0,
  state: 'done',
  content,
  createdAt: 0,
  seq: order,
});
const person = (order: number, text: string) =>
  item(order, {
    kind: 'user',
    from: { kind: 'person' },
    text,
    attachments: [],
  });
const options = {
  from: 'claude' as const,
  to: 'codex' as const,
  since: false,
  ref: 'test/t_1',
  nameOf: (agent: string) =>
    ({ claude: 'Claude', codex: 'Codex' })[agent] ?? agent,
  pathOf: () => '/files/plan.png',
};

it('gives messages and replies, not thoughts and commands', () => {
  const { text, count, all } = handover(
    [
      item(1, {
        kind: 'user',
        from: { kind: 'person' },
        text: 'Fix the parser.',
        attachments: [
          { id: 'f', name: 'plan.png', mimeType: 'image/png', size: 1 },
        ],
      }),
      item(2, { kind: 'turn', model: null, outcome: 'interrupted' }),
      item(3, { kind: 'reasoning', text: 'secret thought' }),
      item(4, { kind: 'tool', callId: 'c', name: 'Bash', input: {} }),
      item(5, { kind: 'text', text: 'Looking.' }),
      item(6, { kind: 'text', text: 'helper words', parentCall: 'c' }),
      item(7, {
        kind: 'user',
        from: { kind: 'thread', ref: 'test/t_2', title: 'Reviewer' },
        text: 'Done?',
        attachments: [],
      }),
      item(8, { kind: 'turn', model: null, agent: 'codex' }),
      item(9, { kind: 'error', text: 'It broke.' }),
    ],
    options
  );
  expect({ count, all }).toEqual({ count: 4, all: true });
  expect(text).toContain(
    'The person:\nFix the parser.\n\nAttached files:\n- /files/plan.png'
  );
  expect(text).toContain(
    'Claude, another agent:\nLooking.\n\n(It was stopped.)'
  );
  expect(text).toContain('Thread "Reviewer" (test/t_2):\nDone?');
  expect(text).toContain('Codex, in an earlier session:\nError: It broke.');
  expect(text).toContain('not a request');
  expect(text).not.toMatch(/secret thought|helper words|Bash/);
});

it('keeps the first message and the latest ones that fit', () => {
  const many = Array.from({ length: 30 }, (_, i) =>
    person(i + 1, `${i + 1} ${'x'.repeat(5_000)}`)
  );
  const { text, count, all } = handover(many, options);
  expect(all).toBe(false);
  expect(text.length).toBeLessThan(HANDOVER_MOST + 2_000);
  expect(text).toContain('The person:\n1 x');
  expect(text).toContain('The person:\n30 x');
  expect(text).not.toContain('The person:\n2 x');
  expect(text).toMatch(/\[… \d+ messages left out, thread_read has them …\]/);
  expect(count).toBe(
    1 + 30 - 1 - Number(text.match(/(\d+) messages left/)![1])
  );
  // A very long one is cut in the middle.
  expect(handover([person(1, 'y'.repeat(20_000))], options).text).toContain(
    'characters left out'
  );
  // Only what it missed, without the first message.
  const since = handover(many.slice(-2), { ...options, since: true });
  expect(since.text).toContain('While you were away, Claude worked');
  expect(since.count).toBe(2);
});

it("says which replies are another agent's, in both directions", () => {
  const said = [
    person(1, 'First question'),
    item(2, { kind: 'turn', model: null, agent: 'claude' }),
    item(3, { kind: 'text', text: 'Answer of Claude' }),
    person(4, 'Second question'),
    item(5, { kind: 'turn', model: null, agent: 'codex' }),
    item(6, { kind: 'text', text: 'Answer of Codex' }),
  ];
  const toClaude = handover(said, { ...options, from: 'codex', to: 'claude' });
  expect(toClaude.text).toContain('Codex, another agent:\nAnswer of Codex');
  expect(toClaude.text).toContain(
    'Claude, in an earlier session:\nAnswer of Claude'
  );
  expect(toClaude.text).toContain(
    'You did not write the replies of Codex in it: Codex did. Replies marked as an earlier session come from Claude, in a session that you do not remember.'
  );
  const toCodex = handover(said, { ...options, from: 'claude', to: 'codex' });
  expect(toCodex.text).toContain('Claude, another agent:\nAnswer of Claude');
  expect(toCodex.text).toContain(
    'Codex, in an earlier session:\nAnswer of Codex'
  );
  // Back where it was: only what the other one said.
  const back = handover(said.slice(3), {
    ...options,
    from: 'codex',
    to: 'claude',
    since: true,
  });
  expect(back.text).toContain('Codex, another agent:\nAnswer of Codex');
  expect(back.text).toContain(
    'You did not write the replies of Codex in it: Codex did.'
  );
  expect(back.text).not.toContain('earlier session');
});

it('runs a command that a person scheduled, and none that a tool did', () => {
  const scheduled = (by?: string) =>
    toPrompt(
      {
        kind: 'user',
        from: { kind: 'schedule', id: 's_1', ...(by && { by }) },
        text: '/clear',
        attachments: [],
      },
      false
    );
  expect(scheduled()).toBe('/clear');
  expect(scheduled('Claude Code')).toBe(
    '[Agent Kit] Scheduled message, set by "Claude Code" with thread_schedule.\n\n/clear'
  );
});
