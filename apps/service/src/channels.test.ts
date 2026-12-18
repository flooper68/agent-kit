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

  // Reacting to another project's message must be refused.
  const deniedReact = await mcpCall('channel_react', {
    message_id: otherMsg.id,
    emoji: '👀',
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
