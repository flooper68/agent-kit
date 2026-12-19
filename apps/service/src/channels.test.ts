import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type {
  ChannelMessage,
  Item,
  Project,
  Thread,
} from '@agent-kit/protocol';
import {
  mentionedMembers,
  mergeChannelMessage,
  mergeReactions,
} from './channels.ts';
import { boot, call, home, raw, service } from './harness.ts';

const setupProject = async (overrides?: Partial<Project>) => {
  const work = join(home, 'channel-work');
  mkdirSync(work, { recursive: true });
  const project: Project = {
    id: 'p_chat',
    name: 'Chat Project',
    description: 'Shared channel test project.',
    head: 'm_lead',
    members: [
      {
        id: 'm_lead',
        name: 'Lead',
        role: 'Coordinates design.',
        machine: 'test',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'auto',
      },
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Implements changes.',
        machine: 'test',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'auto',
      },
    ],
    channels: [
      {
        id: 'c_general',
        name: 'general',
        description: 'Main room.',
        createdAt: 1_000,
      },
      {
        id: 'c_design',
        name: 'design',
        description: 'Design only.',
        members: ['m_lead'],
        createdAt: 1_100,
      },
    ],
    updated: 1_000,
    ...overrides,
  };
  await call('PUT', `projects/${project.id}`, project);
  return project;
};

it('merges LWW reactions and channel messages immutably and finds @mentions safely', () => {
  const merged = mergeReactions(
    [{ emoji: '👍', by: 'person', byName: 'You', on: true, at: 100 }],
    [
      { emoji: '👍', by: 'person', byName: 'You', on: false, at: 200 },
      { emoji: '👀', by: 'm_lead', byName: 'Lead', on: true, at: 150 },
    ]
  );
  expect(merged).toEqual([
    { emoji: '👀', by: 'm_lead', byName: 'Lead', on: true, at: 150 },
    { emoji: '👍', by: 'person', byName: 'You', on: false, at: 200 },
  ]);

  const base: ChannelMessage = {
    id: 'cm_1',
    projectId: 'p_chat',
    channelId: 'c_general',
    author: { kind: 'person' },
    text: 'Original text',
    createdAt: 100,
    updatedAt: 100,
  };
  // Body text stays immutable even if an incoming copy has a higher updatedAt.
  const first = mergeChannelMessage(base, {
    ...base,
    text: 'Mutated text',
    updatedAt: 200,
    reactions: [{ emoji: '🔥', by: 'person', on: true, at: 120 }],
  });
  expect(first.changed).toBe(true);
  expect(first.message.text).toBe('Original text');
  const second = mergeChannelMessage(first.message, first.message);
  expect(second.changed).toBe(false);

  const members = [
    { id: 'm_1', name: 'Lead' },
    { id: 'm_2', name: 'Leader' },
  ] as Project['members'];
  expect(
    mentionedMembers(
      'Ping @Leader, ignore `@Lead` in code and a@lead.com, then @Lead!',
      members
    ).map((m) => m.id)
  ).toEqual(['m_2', 'm_1']);
});

it('posts channel messages, validates replyTo channel, toggles reactions, syncs idempotently, and cleans up removed channels', async () => {
  await boot();
  const project = await setupProject();

  const { message: root } = (await call('POST', 'channels/c_general/messages', {
    projectId: project.id,
    text: 'Kickoff note',
    wake: false,
  })) as { message: ChannelMessage; woken: string[] };
  expect(root.channelId).toBe('c_general');
  expect(root.replyTo).toBeUndefined();
  expect(root.updatedAt).toBe(root.createdAt);

  const { message: reply1 } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      text: 'First reply',
      replyTo: root.id,
      wake: false,
    }
  )) as { message: ChannelMessage };
  expect(reply1.replyTo).toBe(root.id);

  // Replying to a reply flattens onto the thread root, Slack-style.
  const { message: reply2 } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      text: 'Nested reply',
      replyTo: reply1.id,
      wake: false,
    }
  )) as { message: ChannelMessage };
  expect(reply2.replyTo).toBe(root.id);

  // Cross-channel replyTo is rejected with 400.
  const cross = await raw('channels/c_design/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      projectId: project.id,
      text: 'Cross-channel reply',
      replyTo: root.id,
      wake: false,
    }),
  });
  expect(cross.status).toBe(400);

  // Toggle reaction on and off.
  const reacted = (await call('POST', `channel-messages/${root.id}/reactions`, {
    emoji: '👍',
  })) as ChannelMessage;
  expect(reacted.reactions).toMatchObject([
    { emoji: '👍', by: 'person', byName: 'You', on: true },
  ]);
  const unreacted = (await call(
    'POST',
    `channel-messages/${root.id}/reactions`,
    { emoji: '👍' }
  )) as ChannelMessage;
  expect(unreacted.reactions).toMatchObject([
    { emoji: '👍', by: 'person', on: false },
  ]);

  // Sync remote message + newer reaction merges cleanly and is idempotent on repeat.
  const synced = (await call('POST', 'channels/c_general/sync', {
    messages: [
      {
        id: 'cm_remote1',
        projectId: project.id,
        channelId: 'c_general',
        author: { kind: 'member', id: 'm_builder', name: 'Builder' },
        text: 'From another machine',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        reactions: [
          {
            emoji: '✅',
            by: 'm_builder',
            byName: 'Builder',
            on: true,
            at: Date.now(),
          },
        ],
      },
    ],
  })) as { applied: number; messages: ChannelMessage[] };
  expect(synced.applied).toBe(1);
  expect(synced.messages.some((m) => m.id === 'cm_remote1')).toBe(true);

  const again = (await call('POST', 'channels/c_general/sync', {
    messages: synced.messages,
  })) as { applied: number };
  expect(again.applied).toBe(0);

  // Removing a channel via PUT projects/:id deletes its channel messages.
  await call('POST', 'channels/c_design/messages', {
    projectId: project.id,
    text: 'Design note',
    wake: false,
  });
  expect(service.db.channelMessages('c_design')).toHaveLength(1);
  await call('PUT', `projects/${project.id}`, {
    ...project,
    channels: project.channels!.filter((c) => c.id !== 'c_design'),
    updated: project.updated + 1,
  });
  expect(service.db.channelMessages('c_design')).toEqual([]);

  // Deleting the project deletes remaining channel messages.
  await call('PUT', `projects/${project.id}`, {
    ...project,
    head: null,
    members: [],
    updated: project.updated + 2,
  });
  await call('DELETE', `projects/${project.id}`);
  const afterDelete = (await call('GET', 'channels/c_general/messages')) as {
    messages: ChannelMessage[];
  };
  expect(afterDelete.messages).toEqual([]);
});

it('wakes @mentioned agents, deduplicates wakes, avoids unsolicited reports, and caps maxTurnsAlone', async () => {
  await boot();
  const project = await setupProject();
  await call('PATCH', 'machine', { maxTurnsAlone: 1 });

  // Duplicate post with the same id wakes Lead only once.
  const first = (await call('POST', 'channels/c_general/messages', {
    id: 'cm_dedup_1',
    projectId: project.id,
    text: 'Hey @Lead please hand off to @Builder for the tokenizer check.',
    targets: ['m_lead'],
    localOnly: true,
  })) as { message: ChannelMessage; woken: string[] };
  expect(first.woken).toContain('m_lead');

  const dup = (await call('POST', 'channels/c_general/messages', {
    id: 'cm_dedup_1',
    projectId: project.id,
    text: 'Hey @Lead please hand off to @Builder for the tokenizer check.',
    targets: ['m_lead'],
    localOnly: true,
  })) as { message: ChannelMessage; woken: string[] };
  expect(dup.woken).toEqual([]);

  await vi.waitFor(
    async () => {
      const { messages } = (await call(
        'GET',
        'channels/c_general/messages'
      )) as { messages: ChannelMessage[] };
      const authors = messages.map((m) =>
        m.author.kind === 'person' ? 'person' : m.author.id
      );
      expect(authors).toContain('person');
      expect(authors).toContain('m_lead');
      expect(authors).toContain('m_builder');
    },
    { timeout: 10_000 }
  );

  // Neither Lead nor Builder should receive an unsolicited `report` message from channel wakes.
  const allThreads = service.threads.list();
  for (const t of allThreads) {
    const items = service.db.items(t.id);
    const reports = items.filter(
      (i: Item) => i.content.kind === 'user' && i.content.from.kind === 'report'
    );
    expect(reports).toEqual([]);
  }

  const info = (await call('GET', 'machine')) as { channelChat?: boolean };
  expect(info.channelChat).toBe(true);
});

it('holds channel wakes when a lower-permission agent mentions a higher-permission agent', async () => {
  await boot();
  const work = join(home, 'channel-perm');
  mkdirSync(work, { recursive: true });
  const project = await setupProject({
    head: 'm_low',
    members: [
      {
        id: 'm_low',
        name: 'Low',
        role: 'Read-only helper.',
        machine: 'test',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'ask',
      },
      {
        id: 'm_high',
        name: 'High',
        role: 'Full-access deployer.',
        machine: 'test',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
      },
    ],
  });

  await call('POST', 'channels/c_general/messages', {
    projectId: project.id,
    text: '@High please deploy the release.',
    author: { kind: 'member', id: 'm_low', name: 'Low' },
    wake: true,
  });

  await vi.waitFor(() => {
    const highThread = service.threads
      .list()
      .find((t: Thread) => t.member === 'm_high');
    expect(highThread).toBeDefined();
    expect(highThread!.status).toBe('needs_you');
    const queued = service.db.itemsIn(highThread!.id, 'queued');
    expect(
      queued.some((i: Item) => i.content.kind === 'user' && i.content.held)
    ).toBe(true);
  });
});

it('enforces channel access and project boundaries in channel_post and channel_react MCP tools', async () => {
  await boot();
  const work = join(home, 'channel-mcp');
  mkdirSync(work, { recursive: true });
  await setupProject();
  // Create a second project with its own channel message to test cross-project reaction isolation.
  const other: Project = {
    id: 'p_other',
    name: 'Other Project',
    description: 'Separate project.',
    head: null,
    members: [],
    channels: [{ id: 'c_other', name: 'other', createdAt: 2_000 }],
    updated: 2_000,
  };
  await call('PUT', `projects/${other.id}`, other);
  const { message: otherMsg } = (await call(
    'POST',
    'channels/c_other/messages',
    { projectId: other.id, text: 'Secret note', wake: false }
  )) as { message: ChannelMessage };

  // Start a Builder thread in #general so Builder has a live MCP session token.
  const builderThread = (await call('POST', 'threads', {
    member: 'm_builder',
    channel: 'c_general',
    message: { text: 'say ok' },
  })) as Thread;
  await vi.waitFor(() => {
    expect(service.threads.get(builderThread.id).status).toBe('idle');
  });

  const mcpCall = async (name: string, args: Record<string, unknown>) =>
    service.tools.handleThread(builderThread.id, {
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }) as Promise<{
      result?: { isError?: boolean; content: { text: string }[] };
    }>;

  // Builder can post to #general and react to its message.
  const posted = await mcpCall('channel_post', {
    channel: 'general',
    message: 'Builder status update',
  });
  expect(posted.result?.isError).toBeFalsy();
  const generalMsgs = service.db.channelMessages('c_general');
  const myMsg = generalMsgs.find((m) => m.text === 'Builder status update');
  expect(myMsg).toBeDefined();

  const reacted = await mcpCall('channel_react', {
    message_id: myMsg!.id,
    emoji: '✅',
  });
  expect(reacted.result?.isError).toBeFalsy();

  // Builder is NOT in #design -> channel_post must be refused.
  const deniedPost = await mcpCall('channel_post', {
    channel: 'design',
    message: 'Sneaking into design',
  });
  expect(deniedPost.result?.isError).toBe(true);
  expect(deniedPost.result?.content[0]?.text).toContain('not a member');

  // Agents may only react with 👍 or ✅ (other emojis are rejected).
  const deniedEmoji = await mcpCall('channel_react', {
    message_id: myMsg!.id,
    emoji: '👀',
  });
  expect(deniedEmoji.result?.isError).toBe(true);
  expect(deniedEmoji.result?.content[0]?.text).toContain('👍 or ✅');

  // Reacting to another project's message must be refused.
  const deniedReact = await mcpCall('channel_react', {
    message_id: otherMsg.id,
    emoji: '✅',
  });
  expect(deniedReact.result?.isError).toBe(true);
  expect(deniedReact.result?.content[0]?.text).toContain('own project');
});

it('truncates oversized agent replies cleanly on turn completion without breaking the thread', async () => {
  await boot();
  const project = await setupProject();
  const thread = (await call('POST', 'threads', {
    member: 'm_lead',
    channel: 'c_general',
    message: { text: 'say ok' },
  })) as Thread;
  await vi.waitFor(() => {
    expect(service.threads.get(thread.id).status).toBe('idle');
  });

  const huge = 'x'.repeat(45_000);
  service.channels.onAgentTurnCompleted(
    service.threads.get(thread.id),
    99,
    huge
  );
  const msgs = service.db.channelMessages('c_general');
  const truncated = msgs.find((m) => m.text.includes('truncated'));
  expect(truncated).toBeDefined();
  expect(truncated!.text.length).toBeLessThanOrEqual(40_000);
  expect(project.id).toBe('p_chat');
});

it('rejects spoofed peer channel relays in postFromPeer', async () => {
  await boot();
  const project = await setupProject();

  // Spoofed `person` author from a peer must be rejected.
  expect(() =>
    service.channels.postFromPeer('remote-box', 'c_general', {
      projectId: project.id,
      text: 'Spoofed person',
      author: { kind: 'person' },
    })
  ).toThrow(/authored by a member/);

  // Spoofed member belonging to `test` (not `remote-box`) must be rejected.
  expect(() =>
    service.channels.postFromPeer('remote-box', 'c_general', {
      projectId: project.id,
      text: 'Spoofed Lead',
      author: { kind: 'member', id: 'm_lead', name: 'Lead' },
    })
  ).toThrow(/not authorized/);
});

it('creates one session per agent and topic, delivers unseen-only follow-ups, records seenBy, and clears 👀 on completion', async () => {
  await boot();
  const project = await setupProject();

  // Topic 1: top-level message mentioning @Lead starts a dedicated session keyed by root1.id.
  const { message: root1 } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      text: 'Topic one alpha: @Lead please check the parser.',
      localOnly: true,
    }
  )) as { message: ChannelMessage };

  await vi.waitFor(() => {
    const msgs = service.db.channelMessages('c_general');
    expect(
      msgs.some((m) => m.replyTo === root1.id && m.author.kind === 'member')
    ).toBe(true);
  });

  const topic1Threads = service.threads
    .list()
    .filter(
      (t: Thread) => t.member === 'm_lead' && t.channelReplyTo === root1.id
    );
  expect(topic1Threads).toHaveLength(1);
  const t1 = topic1Threads[0]!;

  // After turn completes cleanly, root1 has seenBy Lead and transient 👀 is cleared (no lingering ✅).
  const root1After = service.db.channelMessage(root1.id)!;
  expect(root1After.seenBy?.map((s) => s.id)).toContain('m_lead');
  expect(
    root1After.reactions?.find((r) => r.emoji === '👀' && r.by === 'm_lead')?.on
  ).toBe(false);
  expect(
    root1After.reactions?.find((r) => r.emoji === '✅' && r.by === 'm_lead')?.on
  ).toBeFalsy();

  // Follow-up reply inside Topic 1 reuses t1 and delivers ONLY the unseen message, NOT root1 again.
  const { message: followUp } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      replyTo: root1.id,
      text: 'Follow-up beta for @Lead only.',
      localOnly: true,
    }
  )) as { message: ChannelMessage };

  await vi.waitFor(() => {
    const followAfter = service.db.channelMessage(followUp.id);
    expect(followAfter?.seenBy?.map((s) => s.id)).toContain('m_lead');
    expect(
      followAfter?.reactions?.find((r) => r.emoji === '👀' && r.by === 'm_lead')
        ?.on
    ).toBe(false);
  });

  // Still only one thread for Lead on topic 1, and its second user prompt only sent followUp.
  const t1UserItems = service.db
    .items(t1.id)
    .filter((i: Item) => i.content.kind === 'user');
  expect(t1UserItems).toHaveLength(2);
  const secondPrompt =
    t1UserItems[1]!.content.kind === 'user' ? t1UserItems[1]!.content.text : '';
  expect(secondPrompt).toContain('Follow-up beta for @Lead only.');
  expect(secondPrompt).not.toContain('Topic one alpha');

  // Topic 2: a second top-level message in #general creates a brand-new session for @Lead.
  const { message: root2 } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      text: 'Topic two gamma: @Lead start a fresh review.',
      localOnly: true,
    }
  )) as { message: ChannelMessage };

  await vi.waitFor(() => {
    const t2 = service.threads
      .list()
      .find(
        (t: Thread) => t.member === 'm_lead' && t.channelReplyTo === root2.id
      );
    expect(t2).toBeDefined();
    expect(t2!.id).not.toBe(t1.id);
  });

  // Syncing seenBy receipts merges earliest timestamp idempotently.
  const synced = (await call('POST', 'channels/c_general/sync', {
    messages: [
      {
        ...root1After,
        seenBy: [
          { id: 'm_builder', name: 'Builder', at: 500 },
          { id: 'm_lead', name: 'Lead', at: 10 },
        ],
      },
    ],
  })) as { applied: number };
  expect(synced.applied).toBe(1);
  const mergedRoot = service.db.channelMessage(root1.id)!;
  expect(mergedRoot.seenBy).toEqual([
    { id: 'm_lead', name: 'Lead', at: 10 },
    { id: 'm_builder', name: 'Builder', at: 500 },
  ]);
});

it('shows neither seenBy nor 👀 while a channel wake is held for permission approval, then marks seenBy and clears 👀 once approved', async () => {
  await boot();
  const work = join(home, 'channel-held-seen');
  mkdirSync(work, { recursive: true });
  const project = await setupProject({
    head: 'm_low',
    members: [
      {
        id: 'm_low',
        name: 'Low',
        role: 'Read-only.',
        machine: 'test',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'ask',
      },
      {
        id: 'm_high',
        name: 'High',
        role: 'Full access.',
        machine: 'test',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
      },
    ],
  });

  const { message: msg } = (await call('POST', 'channels/c_general/messages', {
    projectId: project.id,
    text: '@High deploy now.',
    author: { kind: 'member', id: 'm_low', name: 'Low' },
    wake: true,
    localOnly: true,
  })) as { message: ChannelMessage };

  let highThread!: Thread;
  let heldItemId!: string;
  await vi.waitFor(() => {
    const found = service.threads
      .list()
      .find((t: Thread) => t.member === 'm_high');
    expect(found).toBeDefined();
    highThread = found!;
    const queued = service.db.itemsIn(highThread.id, 'queued');
    expect(queued).toHaveLength(1);
    heldItemId = queued[0]!.id;
  });

  // Before approval: nothing shows on the message (no seenBy, no reaction).
  const before = service.db.channelMessage(msg.id)!;
  expect(before.seenBy).toBeUndefined();
  expect(before.reactions).toBeUndefined();

  // Approve the held message -> High receives it, marks seenBy, and clears 👀 on completion.
  await call('POST', `threads/${highThread.id}/queue/${heldItemId}`);
  await vi.waitFor(() => {
    const after = service.db.channelMessage(msg.id)!;
    expect(after.seenBy?.map((s) => s.id)).toContain('m_high');
    expect(
      after.reactions?.find((r) => r.emoji === '👀' && r.by === 'm_high')?.on
    ).toBe(false);
  });
});

it('does not falsely mark seenBy on direct thread messages, clears 👀 on failure/stop, and preserves root when a held wake precedes a direct mention', async () => {
  await boot();
  const work = join(home, 'channel-edge');
  mkdirSync(work, { recursive: true });
  const project = await setupProject({
    head: 'm_low',
    members: [
      {
        id: 'm_low',
        name: 'Low',
        role: 'Read-only.',
        machine: 'test',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'ask',
      },
      {
        id: 'm_high',
        name: 'High',
        role: 'Full access.',
        machine: 'test',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
      },
    ],
  });

  // 1. Held wake by Low on root1, followed by a person mentioning @High in reply1 BEFORE approval:
  // High must still receive root1 + first-wake framing, NOT drop root1 via inFlight.
  const { message: root1 } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      text: 'Root context alpha for @High.',
      author: { kind: 'member', id: 'm_low', name: 'Low' },
      wake: true,
      localOnly: true,
    }
  )) as { message: ChannelMessage };

  await vi.waitFor(() => {
    const found = service.threads
      .list()
      .find((t: Thread) => t.member === 'm_high');
    expect(found).toBeDefined();
  });

  const { message: reply1 } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      replyTo: root1.id,
      text: 'Person follow-up beta for @High.',
      localOnly: true,
    }
  )) as { message: ChannelMessage };

  await vi.waitFor(() => {
    const after = service.db.channelMessage(reply1.id)!;
    expect(after.seenBy?.map((s) => s.id)).toContain('m_high');
    expect(
      after.reactions?.find((r) => r.emoji === '👀' && r.by === 'm_high')?.on
    ).toBe(false);
  });

  const highThread = service.threads
    .list()
    .find(
      (t: Thread) => t.member === 'm_high' && t.channelReplyTo === root1.id
    )!;
  const ranUserItem = service.db
    .items(highThread.id)
    .find((i: Item) => i.content.kind === 'user' && i.state === 'done');
  const ranText =
    ranUserItem && ranUserItem.content.kind === 'user'
      ? ranUserItem.content.text
      : '';
  expect(ranText).toContain('Root context alpha');
  expect(ranText).toContain('Person follow-up beta');

  // 2. Direct message to the thread (not a channel wake) must NOT falsely mark unseen channel replies as seenBy.
  const { message: unmentioned } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      replyTo: root1.id,
      text: 'Side chatter without mention.',
      wake: false,
    }
  )) as { message: ChannelMessage };

  const beforeDirectTurns = service.db
    .items(highThread.id)
    .filter(
      (i: Item) => i.content.kind === 'turn' && i.state === 'done'
    ).length;
  await call('POST', `threads/${highThread.id}/messages`, {
    text: 'Direct check-in',
  });
  await vi.waitFor(() => {
    const doneTurns = service.db
      .items(highThread.id)
      .filter((i: Item) => i.content.kind === 'turn' && i.state === 'done');
    expect(doneTurns.length).toBeGreaterThan(beforeDirectTurns);
  });
  expect(service.db.channelMessage(unmentioned.id)!.seenBy).toBeUndefined();
  expect(service.db.channelMessage(unmentioned.id)!.reactions).toBeUndefined();

  // Unqueuing the remaining held item cleans up pending delivery state cleanly.
  const remainingHeld = service.db.itemsIn(highThread.id, 'queued');
  expect(remainingHeld).toHaveLength(1);
  await call(
    'DELETE',
    `threads/${highThread.id}/queue/${remainingHeld[0]!.id}`
  );
  expect(service.threads.get(highThread.id).status).toBe('idle');

  // 3. Failed channel wake clears 👀 and leaves no lingering ✅.
  const { message: failMsg } = (await call(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      text: '@High\nfail',
      localOnly: true,
    }
  )) as { message: ChannelMessage };

  await vi.waitFor(() => {
    const t = service.threads
      .list()
      .find(
        (x: Thread) => x.member === 'm_high' && x.channelReplyTo === failMsg.id
      );
    expect(t?.status).toBe('failed');
  });
  const failAfter = service.db.channelMessage(failMsg.id)!;
  expect(failAfter.seenBy?.map((s) => s.id)).toContain('m_high');
  expect(
    failAfter.reactions?.find((r) => r.emoji === '👀' && r.by === 'm_high')?.on
  ).toBe(false);
  expect(
    failAfter.reactions?.find((r) => r.emoji === '✅' && r.by === 'm_high')?.on
  ).toBeFalsy();
});

it('allows empty-text channel messages only when attachments are present (post and sync)', async () => {
  await boot();
  const project = await setupProject();

  // Empty text with no attachments is rejected on post.
  const emptyPost = await raw('channels/c_general/messages', {
    method: 'POST',
    body: JSON.stringify({
      projectId: project.id,
      text: '   ',
      wake: false,
    }),
  });
  expect(emptyPost.status).toBe(400);

  // Upload a real file and post an attachment-only message.
  const uploaded = await raw('files', {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'x-file-name': 'note.txt' },
    body: 'hello attachment',
  });
  expect(uploaded.status).toBe(200);
  const stored = (await uploaded.json()) as { id: string };
  const { message } = (await call('POST', 'channels/c_general/messages', {
    projectId: project.id,
    text: '',
    attachments: [stored.id],
    wake: false,
  })) as { message: ChannelMessage };
  expect(message.text).toBe('');
  expect(message.attachments).toHaveLength(1);
  expect(message.attachments![0]!.id).toBe(stored.id);

  // Empty text with no attachments is rejected on sync.
  const emptySync = await raw('channels/c_general/sync', {
    method: 'POST',
    body: JSON.stringify({
      messages: [
        {
          id: 'cm_empty_sync',
          channelId: 'c_general',
          projectId: project.id,
          author: { kind: 'person' },
          text: '',
          createdAt: 5_000,
          updatedAt: 5_000,
        },
      ],
    }),
  });
  expect(emptySync.status).toBe(400);

  // Empty text with attachment metadata is accepted on sync.
  const synced = (await call('POST', 'channels/c_general/sync', {
    messages: [
      {
        id: 'cm_att_sync',
        channelId: 'c_general',
        projectId: project.id,
        author: { kind: 'person' },
        text: '',
        attachments: [
          {
            id: stored.id,
            name: 'note.txt',
            mimeType: 'text/plain',
            size: 16,
          },
        ],
        createdAt: 5_100,
        updatedAt: 5_100,
      },
    ],
  })) as { messages: ChannelMessage[] };
  expect(synced.messages).toHaveLength(2);
  const syncedMsg = synced.messages.find((m) => m.id === 'cm_att_sync');
  expect(syncedMsg?.attachments?.[0]?.name).toBe('note.txt');
});
