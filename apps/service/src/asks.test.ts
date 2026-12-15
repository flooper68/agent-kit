import type { Feed, Member, Project, Thread } from '@agent-kit/protocol';
import { expect, it } from 'vitest';
import {
  boot,
  call,
  home,
  items,
  say,
  service,
  start,
  thread,
  until,
} from './harness.ts';

// An agent of a project writes to the person and goes on with other work
// (0.3 step 3).

const builder: Member = {
  id: 'm_builder',
  name: 'Builder',
  role: 'Builds the parser.',
  machine: 'test',
  folder: '',
  agent: 'fake',
  model: null,
  effort: null,
  permission: 'full',
};
const put = () =>
  call<Project>('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [{ ...builder, folder: home }],
    updated: 1_000,
  });
const topic = (text: string) =>
  call<Thread>('POST', 'threads', {
    agent: 'fake',
    member: 'm_builder',
    message: { text },
  });
const ask = (input: object) => `use ask_owner ${JSON.stringify(input)}`;
const outputs = async (id: string) =>
  (await items(id)).flatMap(({ content: c }) =>
    c.kind === 'tool' && c.name.endsWith('ask_owner') ? [c.output ?? ''] : []
  );

it('lets an agent ask the person and go on with its next topic', async () => {
  await put();
  const a = await topic(
    `${ask({ text: 'Merge the parser?', answers: ['Yes', 'Not yet'] })}\nAsked.`
  );
  const b = await topic('b done');
  await until(a.id, 'idle');
  expect(await outputs(a.id)).toEqual([
    'The person will read it. The answer comes into this thread. End your turn when you have nothing else to do here.',
  ]);
  // It waits for the person, and is no running turn.
  const asked = (await items(a.id)).find(
    (i) => i.content.kind === 'tool' && i.content.name.endsWith('ask_owner')
  )!;
  expect(await thread(a.id)).toMatchObject({
    status: 'idle',
    unread: true,
    ask: {
      item: asked.id,
      text: 'Merge the parser?',
      answers: ['Yes', 'Not yet'],
      wanted: true,
    },
  });
  await until(b.id, 'idle');

  // A second message replaces the first.
  await say(a.id, ask({ text: 'Or merge it tomorrow?' }));
  await until(a.id, 'idle');
  expect((await thread(a.id)).ask).toMatchObject({
    text: 'Or merge it tomorrow?',
    wanted: true,
  });
  expect((await thread(a.id)).ask?.answers).toBeUndefined();

  // It stays over a restart.
  await service.close();
  await boot();
  expect((await thread(a.id)).ask?.text).toBe('Or merge it tomorrow?');

  // A command for the program is no answer.
  await say(a.id, '/compact');
  await until(a.id, 'idle');
  expect((await thread(a.id)).ask?.text).toBe('Or merge it tomorrow?');
  const feed = async () =>
    (await call<Feed>('GET', 'members/m_builder/feed')).topics.find(
      (t) => t.thread.id === a.id
    )!.entries;
  expect(
    (await feed()).flatMap((e) => (e.kind === 'ask' ? [e.open ?? false] : []))
  ).toEqual([false, true]);

  // The person's answer clears it and starts the topic.
  await say(a.id, 'Yes');
  expect((await thread(a.id)).ask).toBeNull();
  await until(a.id, 'idle');

  const entries = await feed();
  expect(entries.some((e) => e.kind === 'ask' && e.open)).toBe(false);
  expect(
    entries.flatMap((e) =>
      e.kind === 'ask'
        ? [`ask ${e.wanted}: ${e.text}`]
        : e.kind === 'in'
          ? [`in ${e.from}: ${e.text}`]
          : []
    )
  ).toEqual([
    expect.stringMatching(/^in null: use ask_owner/),
    'ask true: Merge the parser?',
    expect.stringMatching(/^in null: use ask_owner/),
    'ask true: Or merge it tomorrow?',
    'in null: Yes',
  ]);
});

it('lets an agent only tell, and the person read or settle it', async () => {
  await put();
  const a = await topic(ask({ text: 'The parser is merged.', wanted: false }));
  await until(a.id, 'idle');
  expect(await outputs(a.id)).toEqual([
    'The person will read it. End your turn when you have nothing else to do here.',
  ]);
  expect((await thread(a.id)).ask).toMatchObject({ wanted: false });
  expect(await call<Thread>('DELETE', `threads/${a.id}/ask`)).toMatchObject({
    ask: null,
  });

  await say(a.id, ask({ text: 'Merge the lexer too?' }));
  await until(a.id, 'idle');
  expect((await thread(a.id)).ask?.text).toBe('Merge the lexer too?');
  await call('PATCH', `threads/${a.id}`, { archived: true });
  expect((await thread(a.id)).ask).toBeNull();
});

it('refuses five answers, and is only for an agent of a project', async () => {
  await put();
  const a = await topic(
    ask({ text: 'Which?', answers: ['1', '2', '3', '4', '5'] })
  );
  await until(a.id, 'idle');
  expect((await outputs(a.id))[0]).toMatch(/answers/);
  expect((await thread(a.id)).ask).toBeUndefined();

  const plain = await until(
    (await start(ask({ text: 'Merge it?' }))).id,
    'idle'
  );
  expect((await outputs(plain.id))[0]).toMatch(
    /Only a thread of an agent of a project/
  );
  expect((await thread(plain.id)).ask).toBeUndefined();
});
