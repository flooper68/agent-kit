import type {
  Feed,
  HistorySearch,
  Lately,
  Item,
  Member,
  PermissionLevel,
  Project,
  Thread,
} from '@agent-kit/protocol';
import { expect, it } from 'vitest';
import { call, home, items, start, thread, until } from './harness.ts';

// Agents of a project write to each other (0.3 step 4).

const member = (
  id: string,
  name: string,
  permission: PermissionLevel = 'full'
): Member => ({
  id,
  name,
  role: `${name} of the parser.`,
  machine: 'test',
  folder: home,
  agent: 'fake',
  model: null,
  effort: null,
  permission,
});
const put = (members: Member[], updated = 1_000) =>
  call<Project>('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: members[0]!.id,
    members,
    updated,
  });
const topic = (memberId: string, text: string) =>
  call<Thread>('POST', 'threads', {
    agent: 'fake',
    member: memberId,
    message: { text },
  });
const send = (input: object) => `use agent_send ${JSON.stringify(input)}`;
const outputs = async (id: string) =>
  (await items(id)).flatMap(({ content: c }) =>
    c.kind === 'tool' && c.name.endsWith('agent_send')
      ? [`${c.isError ? 'error: ' : ''}${c.output ?? ''}`]
      : []
  );
/** A topic may wait in the queue of its agent before it runs. */
const answered = async (id: string, count = 1) => {
  for (let i = 0; i < 400; i++) {
    // The status first: outputs read before it may miss the last result.
    const done = (await thread(id)).status !== 'working';
    const said = await outputs(id);
    if (done && said.length >= count && said.every((o) => o !== ''))
      return said;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${id} never called agent_send ${count} times.`);
};
const threadsOf = async (memberId: string) =>
  (await call<{ threads: Thread[] }>('GET', 'threads')).threads.filter(
    (t) => t.member === memberId
  );
const firstMessage = (list: Item[]) =>
  list.find((i) => i.content.kind === 'user')!;

it('opens a topic at another agent, and its answer comes back', async () => {
  await put([member('m_lead', 'Lead'), member('m_rev', 'Reviewer')]);
  const asking = await topic(
    'm_lead',
    `${send({ agent: 'reviewer', message: 'Check the lexer.' })}\nSent.`
  );
  await until(asking.id, 'idle');
  const [opened] = await threadsOf('m_rev');
  expect(opened).toMatchObject({ member: 'm_rev', parent: null });
  expect(await outputs(asking.id)).toEqual([
    `Reviewer got it (test/${opened!.id}). Its answer comes into this thread. End your turn when you have nothing else to do here.`,
  ]);
  // It says which agent wrote, beside the title of its topic.
  expect(firstMessage(await items(opened!.id)).content).toMatchObject({
    text: 'Check the lexer.',
    from: { kind: 'thread', agent: 'Lead', ref: `test/${asking.id}` },
  });
  await until(opened!.id, 'idle');

  // The last reply goes into the topic that asked, as a report.
  for (let i = 0; i < 200; i++) {
    const back = (await items(asking.id)).filter(
      (i) => i.content.kind === 'user' && i.content.from.kind === 'report'
    );
    if (back.length) {
      expect(back[0]!.content).toMatchObject({
        text: 'Check the lexer.',
        from: { kind: 'report', agent: 'Reviewer', outcome: 'completed' },
      });

      break;
    }
    if (i === 199) throw new Error('No answer came back.');
    await new Promise((r) => setTimeout(r, 10));
  }
  await until(asking.id, 'idle');
  // The agent reads who answered, and how to write into its topic again.
  const said = (await items(asking.id)).flatMap((i) =>
    i.content.kind === 'text' ? [i.content.text] : []
  );
  expect(said.join('\n')).toContain(
    `Use thread_read to see more, agent_send with agent "Reviewer" and topic "test/${opened!.id}" to write into it again.`
  );

  // The feeds say who wrote to whom.
  const lead = await call<Feed>('GET', 'members/m_lead/feed');
  expect(lead.topics[0]!.entries).toContainEqual(
    expect.objectContaining({
      kind: 'send',
      to: 'Reviewer',
      text: 'Check the lexer.',
    })
  );
  expect(lead.topics[0]!.entries).toContainEqual(
    expect.objectContaining({ kind: 'in', from: 'Reviewer' })
  );
  const reviewer = await call<Feed>('GET', 'members/m_rev/feed');
  expect(reviewer.topics[0]!.entries[0]).toMatchObject({
    kind: 'in',
    from: 'Lead',
    text: 'Check the lexer.',
  });
});

it('writes into a topic it opened, and to no other', async () => {
  await put([
    member('m_lead', 'Lead'),
    member('m_rev', 'Reviewer'),
    member('m_writer', 'Writer'),
  ]);
  // "Project/Name" names an agent of the same project too.
  const asking = await topic(
    'm_lead',
    send({ agent: 'Parser/Reviewer', message: 'First look.' })
  );
  await until(asking.id, 'idle');
  const [opened] = await threadsOf('m_rev');
  await until(opened!.id, 'idle');

  // A later topic of the same agent may write into it.
  const later = await topic(
    'm_lead',
    send({
      agent: 'Reviewer',
      topic: `test/${opened!.id}`,
      message: 'And the parser.',
    })
  );
  expect(await answered(later.id)).toEqual([
    expect.stringMatching(/^Reviewer got it/),
  ]);
  expect(await threadsOf('m_rev')).toHaveLength(1);

  const other = await topic(
    'm_writer',
    send({ agent: 'Reviewer', topic: opened!.id, message: 'Me too.' })
  );
  expect(await answered(other.id)).toEqual([
    `error: Your agent did not open test/${opened!.id}. Write to Reviewer without topic, and a new topic starts.`,
  ]);
  const wrong = await topic(
    'm_writer',
    send({ agent: 'Lead', topic: opened!.id, message: 'Here?' })
  );
  expect(await answered(wrong.id)).toEqual([
    `error: test/${opened!.id} is not a topic of Lead.`,
  ]);
});

it('says who can be written to, and holds a message to an agent that may do more', async () => {
  await put([member('m_lead', 'Lead', 'ask'), member('m_rev', 'Reviewer')]);
  const wrong = await topic(
    'm_lead',
    [
      send({ agent: 'Nobody', message: 'Hello?' }),
      send({ agent: 'Lead', message: 'Hello me.' }),
      send({ agent: 'Reviewer', message: ' ' }),
    ].join('\n')
  );
  expect(await answered(wrong.id, 3)).toEqual([
    'error: Parser has no agent "Nobody". Its agents: Lead, Reviewer.',
    'error: You cannot send a message to yourself.',
    'error: The message is empty.',
  ]);

  const less = await topic(
    'm_lead',
    send({ agent: 'Reviewer', message: 'Delete the old lexer.' })
  );
  expect(await answered(less.id)).toEqual([
    'Reviewer may do more without asking than you, so the person has to let your message through first. You will get a message when it has answered, or when the person removed yours.',
  ]);
  const [opened] = await threadsOf('m_rev');
  const held = firstMessage(await items(opened!.id));
  expect(held).toMatchObject({ state: 'queued', content: { held: true } });
  // It waits for a person, and nothing runs there.
  expect((await thread(opened!.id)).status).toBe('needs_you');
});

it('holds a message to a topic the person let do more than its agent', async () => {
  await put([
    member('m_lead', 'Lead', 'ask'),
    member('m_rev', 'Reviewer', 'ask'),
  ]);
  const asking = await topic(
    'm_lead',
    send({ agent: 'Reviewer', message: 'First look.' })
  );
  expect(await answered(asking.id)).toEqual([
    expect.stringMatching(/^Reviewer got it/),
  ]);
  const [opened] = await threadsOf('m_rev');
  await until(opened!.id, 'idle');
  await call('PATCH', `threads/${opened!.id}`, { permission: 'full' });

  const later = await topic(
    'm_lead',
    send({ agent: 'Reviewer', topic: opened!.id, message: 'Delete it.' })
  );
  expect(await answered(later.id)).toEqual([
    expect.stringMatching(/^Reviewer may do more without asking than you/),
  ]);
  const last = (await items(opened!.id)).filter(
    (i) => i.content.kind === 'user'
  );
  expect(last.at(-1)).toMatchObject({
    state: 'queued',
    content: { text: 'Delete it.', held: true },
  });
});

it('updates open topics and releases held messages when an agent permission changes', async () => {
  await put([member('m_lead', 'Lead', 'ask'), member('m_rev', 'Reviewer')]);
  const leadTopic = await topic(
    'm_lead',
    send({ agent: 'Reviewer', message: 'Check the parser.' })
  );
  expect(await answered(leadTopic.id)).toEqual([
    expect.stringMatching(/^Reviewer may do more without asking than you/),
  ]);
  const [revTopic] = await threadsOf('m_rev');
  expect((await thread(revTopic!.id)).status).toBe('needs_you');

  // Raising Lead's permission updates Lead's existing topic and releases the held message.
  await put(
    [member('m_lead', 'Lead', 'full'), member('m_rev', 'Reviewer')],
    2_000
  );
  await until(revTopic!.id, 'idle');
  expect((await thread(leadTopic.id)).permission).toBe('full');
  expect(
    (await items(revTopic!.id)).some(
      (i) => i.content.kind === 'text' && i.content.text === 'Check the parser.'
    )
  ).toBe(true);

  // Follow-up from Lead's existing topic into Reviewer's existing topic is not held.
  await until(leadTopic.id, 'idle');
  await call('POST', `threads/${leadTopic.id}/messages`, {
    text: send({
      agent: 'Reviewer',
      topic: revTopic!.id,
      message: 'And the lexer.',
    }),
  });
  expect((await answered(leadTopic.id, 2)).at(-1)).toMatch(/^Reviewer got it/);
  await until(revTopic!.id, 'idle');
});

it('lowers open topics and releases held messages when a receiver permission drops', async () => {
  await put([
    member('m_lead', 'Lead', 'ask'),
    member('m_rev', 'Reviewer', 'full'),
  ]);
  const leadTopic = await topic(
    'm_lead',
    send({ agent: 'Reviewer', message: 'First pass.' })
  );
  expect(await answered(leadTopic.id)).toEqual([
    expect.stringMatching(/^Reviewer may do more without asking than you/),
  ]);
  const [revTopic] = await threadsOf('m_rev');
  expect((await thread(revTopic!.id)).status).toBe('needs_you');

  // Lowering Reviewer to ask lowers Reviewer's topic and lets Lead's waiting message through.
  await put(
    [member('m_lead', 'Lead', 'ask'), member('m_rev', 'Reviewer', 'ask')],
    2_000
  );
  await until(revTopic!.id, 'idle');
  expect((await thread(revTopic!.id)).permission).toBe('ask');
  expect(
    (await items(revTopic!.id)).some(
      (i) => i.content.kind === 'text' && i.content.text === 'First pass.'
    )
  ).toBe(true);

  await until(leadTopic.id, 'idle');
  await call('POST', `threads/${leadTopic.id}/messages`, {
    text: send({
      agent: 'Reviewer',
      topic: revTopic!.id,
      message: 'Second pass.',
    }),
  });
  expect((await answered(leadTopic.id, 2)).at(-1)).toMatch(/^Reviewer got it/);
});

it('keeps per-topic overrides, lowers archived topics, and lowers before unpausing', async () => {
  await put([
    member('m_lead', 'Lead', 'full'),
    member('m_rev', 'Reviewer', 'ask'),
  ]);
  const restricted = await topic('m_lead', 'hi');
  await call('PATCH', `threads/${restricted.id}`, { permission: 'ask' });
  const settled = await topic('m_lead', 'old');
  await call('PATCH', `threads/${settled.id}`, { archived: true });

  // Lowering Lead from full -> auto never raises a manually restricted topic,
  // and also lowers settled (archived) topics so reopening cannot regain full.
  await put(
    [member('m_lead', 'Lead', 'auto'), member('m_rev', 'Reviewer', 'ask')],
    2_000
  );
  expect((await thread(restricted.id)).permission).toBe('ask');
  expect((await thread(settled.id)).permission).toBe('auto');

  // Raising Reviewer from ask -> edits never downgrades a topic manually raised to full.
  const elevated = await topic('m_rev', 'hi');
  await call('PATCH', `threads/${elevated.id}`, { permission: 'full' });
  await put(
    [member('m_lead', 'Lead', 'auto'), member('m_rev', 'Reviewer', 'edits')],
    3_000
  );
  expect((await thread(elevated.id)).permission).toBe('full');

  // Releasing a held message while the receiver is paused clears needs_you without starting a turn.
  await put(
    [
      member('m_lead', 'Lead', 'ask'),
      { ...member('m_rev', 'Reviewer', 'full'), paused: true },
    ],
    4_000
  );
  const pausedTopic = await topic(
    'm_lead',
    send({ agent: 'Reviewer', message: 'Wait while paused.' })
  );
  expect(await answered(pausedTopic.id)).toEqual([
    expect.stringMatching(/^Reviewer may do more without asking than you/),
  ]);
  const waitingTopic = (await threadsOf('m_rev')).find(
    (t) => t.id !== elevated.id
  )!;
  expect((await thread(waitingTopic.id)).status).toBe('needs_you');

  await put(
    [
      member('m_lead', 'Lead', 'full'),
      { ...member('m_rev', 'Reviewer', 'full'), paused: true },
    ],
    5_000
  );
  expect((await thread(waitingTopic.id)).status).toBe('idle');
  expect((await thread(waitingTopic.id)).queued).toBe(1);

  // Unpausing and lowering Reviewer in the same PUT lowers the topic BEFORE the queued turn starts.
  await put(
    [
      member('m_lead', 'Lead', 'full'),
      { ...member('m_rev', 'Reviewer', 'ask'), paused: false },
    ],
    6_000
  );
  await until(waitingTopic.id, 'idle');
  expect((await thread(waitingTopic.id)).permission).toBe('ask');
  expect(
    (await items(waitingTopic.id)).some(
      (i) =>
        i.content.kind === 'text' && i.content.text === 'Wait while paused.'
    )
  ).toBe(true);
});

it('is not there for a thread that is no topic of an agent', async () => {
  await put([member('m_lead', 'Lead'), member('m_rev', 'Reviewer')]);
  const plain = await start(send({ agent: 'Reviewer', message: 'Hi.' }));
  await until(plain.id, 'idle');
  expect(await outputs(plain.id)).toEqual([
    'error: Only a topic of an agent of a project writes to the agents of its project. Use thread_start or thread_send.',
  ]);
  expect(await threadsOf('m_rev')).toHaveLength(0);
});

it('pauses an agent: its messages wait, and it starts them when it goes on', async () => {
  await put([member('m_lead', 'Lead'), member('m_rev', 'Reviewer')]);
  // An agent may pause another one.
  const pausing = await topic(
    'm_lead',
    'use agent_update {"agent":"Reviewer","paused":true}'
  );
  await until(pausing.id, 'idle');
  const machine = await call<{ projects: Project[] }>('GET', 'machine');
  const parser = machine.projects.find((p) => p.id === 'p_parser')!;
  expect(parser.members[1]).toMatchObject({ id: 'm_rev', paused: true });

  const asking = await topic(
    'm_lead',
    send({ agent: 'Reviewer', message: 'Check the lexer.' })
  );
  expect(await answered(asking.id)).toEqual([
    expect.stringMatching(
      /^Reviewer got it \(.+\)\. Reviewer is paused: it starts when someone lets it go on\./
    ),
  ]);
  const [opened] = await threadsOf('m_rev');
  await new Promise((r) => setTimeout(r, 100));
  expect(firstMessage(await items(opened!.id))).toMatchObject({
    state: 'queued',
  });
  expect((await thread(opened!.id)).status).not.toBe('working');

  // Send now does not get past the pause, and says why.
  const waiting = firstMessage(await items(opened!.id));
  await expect(
    call('POST', `threads/${opened!.id}/queue/${waiting.id}`)
  ).rejects.toThrow(
    'The agent is paused. Resume it, and this message starts first.'
  );
  // An agent on another machine is paused from there, or by the person.
  await call('PUT', 'projects/p_parser', {
    ...parser,
    members: [...parser.members, member('m_far', 'Far')].map((m) =>
      m.id === 'm_far' ? { ...m, machine: 'far-away' } : m
    ),
    updated: parser.updated + 1,
  });
  const far = await topic(
    'm_lead',
    'use agent_update {"agent":"Far","paused":true}'
  );
  await until(far.id, 'idle');
  expect(
    (await items(far.id)).find((i) => i.content.kind === 'tool')!.content
  ).toMatchObject({
    isError: true,
    output: expect.stringContaining('Far works on far-away.'),
  });

  // The person lets it go on: what waits starts.
  await call('PUT', 'projects/p_parser', {
    ...parser,
    members: parser.members.map(({ paused: _, ...m }) => m),
    updated: parser.updated + 2,
  });
  await until(opened!.id, 'idle');
  expect(firstMessage(await items(opened!.id))).toMatchObject({
    state: 'done',
  });
});

it('pauses all agents of a project', async () => {
  await put([member('m_lead', 'Lead'), member('m_rev', 'Reviewer')]);
  const machine = await call<{ projects: Project[] }>('GET', 'machine');
  const parser = machine.projects.find((p) => p.id === 'p_parser')!;
  await call('PUT', 'projects/p_parser', {
    ...parser,
    paused: true,
    updated: parser.updated + 1,
  });
  const waiting = await topic('m_rev', 'Look at it.');
  await new Promise((r) => setTimeout(r, 100));
  expect(firstMessage(await items(waiting.id))).toMatchObject({
    state: 'queued',
  });

  await call('PUT', 'projects/p_parser', {
    ...parser,
    updated: parser.updated + 2,
  });
  await until(waiting.id, 'idle');
  expect(firstMessage(await items(waiting.id))).toMatchObject({
    state: 'done',
  });
});

it('tells who wrote to whom lately, and what agents changed', async () => {
  await put([member('m_lead', 'Lead'), member('m_rev', 'Reviewer')]);
  const asking = await topic(
    'm_lead',
    `${send({ agent: 'Reviewer', message: 'Check the lexer.' })}\nuse agent_update {"agent":"Reviewer","role":"Reads every change."}`
  );
  await until(asking.id, 'idle');
  const [opened] = await threadsOf('m_rev');
  await until(opened!.id, 'idle');
  await answered(asking.id);
  // The answer has come back and Lead has read it.
  for (let i = 0; i < 200; i++) {
    const back = (await items(asking.id)).some(
      (i) =>
        i.content.kind === 'user' &&
        i.content.from.kind === 'report' &&
        i.state === 'done'
    );
    if (back && (await thread(asking.id)).status === 'idle') break;
    await new Promise((r) => setTimeout(r, 10));
  }

  const lately = await call<Lately>('GET', 'projects/p_parser/lately');
  const rows = lately.entries.map((e) =>
    e.kind === 'message'
      ? `${e.from ?? 'You'} to ${e.to ?? 'You'}: ${e.text.split('\n')[0]}`
      : `${e.by} changed the ${e.what} of ${e.member}`
  );
  expect(rows).toEqual([
    'Reviewer to Lead: Check the lexer.',
    'Lead changed the role of Reviewer',
    'Lead to Reviewer: Check the lexer.',
    expect.stringMatching(/^You to Lead: use agent_send/),
  ]);
  expect(lately.more).toBe(false);
  // Newest first, and older ones with `before`.
  const at = lately.entries.map((e) => e.at);
  expect([...at].sort((a, b) => b - a)).toEqual(at);
  const older = await call<Lately>(
    'GET',
    `projects/p_parser/lately?before=${at[1]}`
  );
  expect(older.entries).toEqual(lately.entries.filter((e) => e.at < at[1]!));
});

it('gives a helper of a topic the project, and no agent', async () => {
  await put([member('m_lead', 'Lead'), member('m_rev', 'Reviewer')]);
  const asking = await topic(
    'm_lead',
    'use thread_start {"message":"Count the lines.","agent":"fake"}'
  );
  await until(asking.id, 'idle');
  const { threads } = await call<{ threads: Thread[] }>('GET', 'threads');
  const helper = threads.find((t) => t.parent === asking.id)!;
  expect(helper).toMatchObject({ project: 'p_parser' });
  expect(helper.member).toBeUndefined();
  // It is no topic of Lead: it does not wait in Lead's queue.
  expect(await threadsOf('m_lead')).toHaveLength(1);
  // An agent finds them by project.
  const listing = await topic('m_rev', 'use thread_list {"project":"Parser"}');
  await until(listing.id, 'idle');
  const said = (await items(listing.id)).find(
    (i) => i.content.kind === 'tool'
  )!.content;
  expect(said).toMatchObject({
    output: expect.stringContaining('a helper of a topic'),
  });
  expect(said.kind === 'tool' && said.output).toContain(
    `test/${helper.id} · "Count the lines."`
  );
});

it('searches the earlier topics of an agent, for the person and for the agent', async () => {
  await put([member('m_lead', 'Lead'), member('m_rev', 'Reviewer')]);
  const earlier = await topic('m_lead', 'The lexer keeps tabs as spaces.');
  await until(earlier.id, 'idle');
  const long = `${'x '.repeat(400)}tabs end. ${'y '.repeat(400)}`;
  const longer = await topic('m_lead', long);
  await until(longer.id, 'idle');
  const reviewer = await topic('m_rev', 'Tabs are fine.');
  await until(reviewer.id, 'idle');
  const plain = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    message: { text: 'tabs here too' },
  });
  await until(plain.id, 'idle');

  // The person: every line of the agent's topics, the newest first.
  const found = await call<HistorySearch>(
    'GET',
    'members/m_lead/search?q=TABS'
  );
  expect(found.hits.map((h) => [h.thread, h.from])).toEqual([
    [longer.id, 'Lead'],
    [longer.id, null],
    [earlier.id, 'Lead'],
    [earlier.id, null],
  ]);
  expect(found.hits[3]).toMatchObject({
    topic: 'The lexer keeps tabs as spaces.',
    text: 'The lexer keeps tabs as spaces.',
  });

  // The agent: not the topic that asks, and each line cut.
  const asking = await topic(
    'm_lead',
    'use history_search {"query":"tabs","limit":3}'
  );
  await until(asking.id, 'idle');
  const said = (await items(asking.id)).flatMap(({ content: c }) =>
    c.kind === 'tool' && c.name.endsWith('history_search') ? [c.output!] : []
  );
  const lines = said[0]!.split('\n');
  expect(lines[0]).toMatch(
    new RegExp(
      `^- \\d{4}-.*, Lead, in ".*" \\(test/${longer.id}\\): …x x .*tabs end\\. y .*…$`
    )
  );
  expect(lines[0]!.length).toBeLessThan(450);
  expect(lines.filter((l) => l.startsWith('- '))).toHaveLength(3);
  expect(said[0]).toContain('There are older lines too');
  expect(said[0]).not.toContain(asking.id);

  // Another agent's topics and ordinary threads are not searched.
  expect(
    (await call<HistorySearch>('GET', 'members/m_rev/search?q=tabs')).hits.map(
      (h) => [h.thread, h.from]
    )
  ).toEqual([
    [reviewer.id, 'Reviewer'],
    [reviewer.id, null],
  ]);
});

it('gives history_search only to a topic of an agent', async () => {
  const plain = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    message: { text: 'use history_search {"query":"tabs"}' },
  });
  await until(plain.id, 'idle');
  const output = (await items(plain.id)).flatMap(({ content: c }) =>
    c.kind === 'tool' ? [`${c.isError ? 'error: ' : ''}${c.output ?? ''}`] : []
  );
  expect(output[0]).toMatch(/^error: /);
});

it('names the agent that changed a role in project_history', async () => {
  await put([member('m_lead', 'Lead'), member('m_rev', 'Reviewer')]);
  const asking = await topic(
    'm_lead',
    'use agent_update {"agent":"Reviewer","role":"Reads the tests first."}\nuse project_history {"project":"Parser"}'
  );
  let said = '';
  for (let i = 0; i < 400 && !said; i++) {
    said =
      (await items(asking.id))
        .flatMap(({ content: c }) =>
          c.kind === 'tool' && c.name.endsWith('project_history')
            ? [c.output ?? '']
            : []
        )
        .join('') ?? '';
    if (!said) await new Promise((r) => setTimeout(r, 10));
  }
  expect(said).toMatch(
    /The role of Reviewer:\n- \d{4}-\d\d-\d\d \d\d:\d\d, by Lead: Reads the tests first\.\n/
  );
});
