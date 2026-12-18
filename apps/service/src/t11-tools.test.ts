import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type {
  ChannelHistory,
  ChannelMessage,
  ChannelTopicRead,
  ChannelTopicSummary,
  Project,
  ProjectActivity,
  ProjectSearchResult,
  Thread,
} from '@agent-kit/protocol';
import { boot, call, home, raw, service } from './harness.ts';

const setupProject = async () => {
  const work = join(home, 't11-work');
  mkdirSync(work, { recursive: true });
  const project: Project = {
    id: 'p_t11',
    name: 'Atlas',
    description: 'Initial instructions for Atlas.',
    head: 'm_lead',
    members: [
      {
        id: 'm_lead',
        name: 'Lead',
        role: 'Head of staff.',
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
        role: 'Builds features.',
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
        description: 'Open channel.',
        createdAt: 1_000,
      },
      {
        id: 'c_private',
        name: 'private',
        description: 'Lead only.',
        members: ['m_lead'],
        createdAt: 1_100,
      },
    ],
    updated: 1_000,
  };
  await call('PUT', `projects/${project.id}`, project);
  return { project, work };
};

const mcpCall = async (
  threadId: string,
  name: string,
  args: Record<string, unknown> = {}
) => {
  const res = (await service.tools.handleThread(threadId, {
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as unknown as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  return {
    isError: Boolean(res.result.isError),
    text: res.result.content[0]?.text ?? '',
  };
};

const mcpList = async (threadId: string) => {
  const res = (await service.tools.handleThread(threadId, {
    id: 1,
    method: 'tools/list',
  })) as unknown as { result: { tools: { name: string }[] } };
  return res.result.tools.map((t) => t.name);
};

const outsideCall = async (
  name: string,
  args: Record<string, unknown> = {},
  folder = home
) => {
  const res = (await service.tools.handleOutside(
    {
      client: 'test-cli',
      folder,
      request: {
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      },
    },
    { kind: 'person' }
  )) as unknown as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  return {
    isError: Boolean(res.result.isError),
    text: res.result.content[0]?.text ?? '',
  };
};

it('exposes unified search, topic_read, channel_history, topic_list, and activity_list with channel-membership isolation', async () => {
  await boot();
  const { project } = await setupProject();

  // Start Lead (head) and Builder (non-head) threads.
  const leadThread = await call<Thread>('POST', 'threads', {
    member: 'm_lead',
    channel: 'c_general',
    message: { text: 'say alpha-thread-hit' },
  });
  const builderThread = await call<Thread>('POST', 'threads', {
    member: 'm_builder',
    channel: 'c_general',
    message: { text: 'say ready' },
  });
  await vi.waitFor(() => {
    expect(service.threads.get(leadThread.id).status).toBe('idle');
    expect(service.threads.get(builderThread.id).status).toBe('idle');
  });

  // Seed messages in #general and #private, plus notes.
  const { message: root } = await call<{ message: ChannelMessage }>(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      text: 'Kickoff aurora roadmap',
      wake: false,
    }
  );
  const { message: reply } = await call<{ message: ChannelMessage }>(
    'POST',
    'channels/c_general/messages',
    {
      projectId: project.id,
      replyTo: root.id,
      text: 'Second aurora milestone',
      wake: false,
    }
  );
  await call('POST', `channel-messages/${root.id}/reactions`, {
    emoji: '👍',
    by: 'm_lead',
    byName: 'Lead',
    on: true,
  });
  const { message: secretMsg } = await call<{ message: ChannelMessage }>(
    'POST',
    'channels/c_private/messages',
    {
      projectId: project.id,
      text: 'Classified aurora budget',
      wake: false,
    }
  );
  await call('POST', `projects/${project.id}/notes`, {
    text: 'Aurora ships in Q4.',
  });

  // 1. Unified search (HTTP + MCP): Builder sees #general + note + thread, NEVER #private.
  const httpSearch = await call<ProjectSearchResult>(
    'GET',
    `projects/${project.id}/search?q=aurora`
  );
  expect(httpSearch.hits.map((h) => h.kind)).toEqual(
    expect.arrayContaining(['message', 'note'])
  );
  expect(httpSearch.hits.some((h) => h.id === secretMsg.id)).toBe(true);

  const builderSearch = await mcpCall(builderThread.id, 'search', {
    query: 'aurora',
  });
  expect(builderSearch.isError).toBe(false);
  expect(builderSearch.text).toContain('Kickoff aurora roadmap');
  expect(builderSearch.text).toContain('Aurora ships in Q4.');
  expect(builderSearch.text).not.toContain('Classified aurora budget');

  // Builder requesting #private explicitly is refused with 403.
  const deniedSearch = await mcpCall(builderThread.id, 'search', {
    query: 'aurora',
    channel: 'private',
  });
  expect(deniedSearch.isError).toBe(true);
  expect(deniedSearch.text).toContain('not a member');

  // 2. topic_read (auto-resolves from reply ID too) + denies private channel to Builder.
  const httpTopic = await call<ChannelTopicRead>(
    'GET',
    `channels/c_general/topics/${root.id}`
  );
  expect(httpTopic.root.id).toBe(root.id);
  expect(httpTopic.replies.map((r) => r.id)).toEqual([reply.id]);

  const readViaReply = await mcpCall(builderThread.id, 'topic_read', {
    topic_id: reply.id,
  });
  expect(readViaReply.isError).toBe(false);
  expect(readViaReply.text).toContain('Kickoff aurora roadmap');
  expect(readViaReply.text).toContain('Second aurora milestone');
  expect(readViaReply.text).toContain('reactions: 👍');

  const deniedTopic = await mcpCall(builderThread.id, 'topic_read', {
    topic_id: secretMsg.id,
  });
  expect(deniedTopic.isError).toBe(true);
  expect(deniedTopic.text).toContain('not a member');

  // 3. channel_history & topic_list
  const httpHistory = await call<ChannelHistory>(
    'GET',
    'channels/c_general/history?limit=10'
  );
  expect(
    httpHistory.items.some(
      (i) => i.message.id === root.id && i.replyCount === 1
    )
  ).toBe(true);
  const histTool = await mcpCall(builderThread.id, 'channel_history', {
    channel: 'general',
  });
  expect(histTool.isError).toBe(false);
  expect(histTool.text).toContain('Kickoff aurora roadmap');
  expect(histTool.text).toContain('(1 reply)');

  const httpTopics = await call<{ topics: ChannelTopicSummary[] }>(
    'GET',
    `projects/${project.id}/topics`
  );
  expect(httpTopics.topics.map((t) => t.id)).toEqual(
    expect.arrayContaining([root.id, secretMsg.id])
  );
  const builderTopics = await mcpCall(builderThread.id, 'topic_list');
  expect(builderTopics.isError).toBe(false);
  expect(builderTopics.text).toContain(root.id);
  expect(builderTopics.text).not.toContain(secretMsg.id);

  // 4. activity_list (HTTP + MCP) with kind filters and private-channel isolation
  const httpActivity = await call<ProjectActivity>(
    'GET',
    `projects/${project.id}/activity?kind=all`
  );
  expect(httpActivity.entries.map((e) => e.kind)).toEqual(
    expect.arrayContaining(['message', 'work', 'note'])
  );
  const builderAct = await mcpCall(builderThread.id, 'activity_list', {
    kind: 'messages',
  });
  expect(builderAct.isError).toBe(false);
  expect(builderAct.text).toContain('Kickoff aurora roadmap');
  expect(builderAct.text).not.toContain('Classified aurora budget');

  // Thread hit search works too.
  const threadSearch = await mcpCall(builderThread.id, 'search', {
    query: 'alpha-thread-hit',
  });
  expect(threadSearch.isError).toBe(false);
  expect(threadSearch.text).toContain('[thread ');

  // Non-numeric HTTP query parameters return 400 (never 500 SQLite NaN error).
  const badLimit = await raw(
    `projects/${project.id}/search?q=aurora&limit=abc`
  );
  expect(badLimit.status).toBe(400);
  const badBefore = await raw(`channels/c_general/history?before=nope`);
  expect(badBefore.status).toBe(400);

  const notesOnly = await mcpCall(builderThread.id, 'activity_list', {
    kind: 'notes',
  });
  expect(notesOnly.isError).toBe(false);
  expect(notesOnly.text).toContain('Aurora ships in Q4.');
  expect(notesOnly.text).not.toContain('Kickoff aurora roadmap');
});

it('enforces head-of-staff boundaries on channels and instructions, and supports message_post with files and message_react', async () => {
  await boot();
  const { project, work } = await setupProject();
  const inFolderFile = join(work, 'spec.txt');
  writeFileSync(inFolderFile, 'Architecture notes\n');
  const outsideFile = join(home, 'outside-secret.txt');
  writeFileSync(outsideFile, 'Outside content\n');

  const leadThread = await call<Thread>('POST', 'threads', {
    member: 'm_lead',
    channel: 'c_general',
    message: { text: 'say ready' },
  });
  const builderThread = await call<Thread>('POST', 'threads', {
    member: 'm_builder',
    channel: 'c_general',
    message: { text: 'say ready' },
  });
  await vi.waitFor(() => {
    expect(service.threads.get(leadThread.id).status).toBe('idle');
    expect(service.threads.get(builderThread.id).status).toBe('idle');
  });

  // Tool visibility: head gets channel_create/update/remove & instructions_write; non-head does not.
  const leadTools = await mcpList(leadThread.id);
  const builderTools = await mcpList(builderThread.id);
  for (const name of [
    'channel_create',
    'channel_update',
    'channel_remove',
    'instructions_write',
  ]) {
    expect(leadTools).toContain(name);
    expect(builderTools).not.toContain(name);
  }
  expect(builderTools).toContain('instructions_read');
  expect(builderTools).toContain('message_post');
  expect(builderTools).toContain('message_react');

  // Non-head is refused on channel management, instructions_write, and project_update.
  expect(
    (await mcpCall(builderThread.id, 'channel_create', { name: 'ops' })).isError
  ).toBe(true);
  expect(
    (
      await mcpCall(builderThread.id, 'channel_update', {
        channel: 'general',
        description: 'Nope',
      })
    ).isError
  ).toBe(true);
  expect(
    (
      await mcpCall(builderThread.id, 'channel_remove', {
        channel: 'general',
      })
    ).isError
  ).toBe(true);
  expect(
    (
      await mcpCall(builderThread.id, 'instructions_write', {
        text: 'Hacked instructions.',
      })
    ).isError
  ).toBe(true);
  expect(
    (
      await mcpCall(builderThread.id, 'project_update', {
        project: 'Atlas',
        description: 'Bypass attempt',
        notes_budget: 0,
      })
    ).isError
  ).toBe(true);

  // Head can update instructions -> recorded in Activity (changes).
  const written = await mcpCall(leadThread.id, 'instructions_write', {
    text: 'Ship clean code and keep notes short.',
  });
  expect(written.isError).toBe(false);
  const readInstr = await mcpCall(builderThread.id, 'instructions_read');
  expect(readInstr.text).toContain('Ship clean code and keep notes short.');
  expect(readInstr.text).toContain('tokens');

  const changesAct = await call<ProjectActivity>(
    'GET',
    `projects/${project.id}/activity?kind=changes`
  );
  expect(
    changesAct.entries.some(
      (e) => e.kind === 'change' && e.what === 'instructions' && e.by === 'Lead'
    )
  ).toBe(true);

  // Head can create, update, and remove a channel.
  const created = await mcpCall(leadThread.id, 'channel_create', {
    name: 'design',
    description: 'UI & flows',
    members: ['Lead', 'Builder'],
  });
  expect(created.isError).toBe(false);
  expect(created.text).toContain('#design');

  const updated = await mcpCall(leadThread.id, 'channel_update', {
    channel: 'design',
    description: 'Updated UI & flows',
    archived: true,
  });
  expect(updated.isError).toBe(false);
  expect(updated.text).toContain('[archived]');

  const removed = await mcpCall(leadThread.id, 'channel_remove', {
    channel: 'design',
  });
  expect(removed.isError).toBe(false);
  expect(removed.text).toContain('Removed channel #design');

  // message_post with in-folder file succeeds; outside-folder, symlink escape, and missing files are properly refused!
  const deniedFile = await mcpCall(builderThread.id, 'message_post', {
    channel: 'general',
    message: 'Trying outside file',
    files: [outsideFile],
  });
  expect(deniedFile.isError).toBe(true);
  expect(deniedFile.text).toContain('outside your working folder');

  const escapeLink = join(work, 'escape-link.txt');
  symlinkSync(outsideFile, escapeLink);
  const deniedSymlink = await mcpCall(builderThread.id, 'message_post', {
    channel: 'general',
    message: 'Trying symlink escape',
    files: ['escape-link.txt'],
  });
  expect(deniedSymlink.isError).toBe(true);
  expect(deniedSymlink.text).toContain('outside your working folder');

  const missingFile = await mcpCall(builderThread.id, 'message_post', {
    channel: 'general',
    message: 'Missing file',
    files: ['does-not-exist.txt'],
  });
  expect(missingFile.isError).toBe(true);
  expect(missingFile.text).toContain('could not be read');

  const postedWithFile = await mcpCall(builderThread.id, 'message_post', {
    channel: 'general',
    message: 'Attached spec for review',
    files: ['spec.txt'],
  });
  expect(postedWithFile.isError).toBe(false);
  expect(postedWithFile.text).toContain('1 file');
  const postedMsg = service.db
    .channelMessages('c_general')
    .find((m) => m.text === 'Attached spec for review')!;
  expect(postedMsg.attachments).toHaveLength(1);
  expect(postedMsg.attachments![0]!.name).toBe('spec.txt');
  const fileId = postedMsg.attachments![0]!.id;
  // Attachment is downloadable via /api/v1/files/:id.
  const fileRes = await raw(`files/${fileId}`);
  expect(fileRes.status).toBe(200);
  expect(await fileRes.text()).toBe('Architecture notes\n');

  // Removing a channel releases its stored attachments cleanly.
  const tempCh = await mcpCall(leadThread.id, 'channel_create', {
    name: 'temp-files',
  });
  expect(tempCh.isError).toBe(false);
  await mcpCall(leadThread.id, 'message_post', {
    channel: 'temp-files',
    message: 'Temp attachment',
    files: ['spec.txt'],
  });
  const tempAttId = service.db
    .projectChannelMessages(project.id)
    .find((m) => m.text === 'Temp attachment')!.attachments![0]!.id;
  expect((await raw(`files/${tempAttId}`)).status).toBe(200);
  await mcpCall(leadThread.id, 'channel_remove', { channel: 'temp-files' });
  await vi.waitFor(async () => {
    expect((await raw(`files/${tempAttId}`)).status).toBe(404);
  });

  // message_react: agents restricted to 👍 / ✅, outside owner unrestricted (🎉 allowed).
  expect(
    (
      await mcpCall(builderThread.id, 'message_react', {
        message_id: postedMsg.id,
        emoji: '🎉',
      })
    ).isError
  ).toBe(true);
  expect(
    (
      await mcpCall(builderThread.id, 'message_react', {
        message_id: postedMsg.id,
        emoji: '👍',
      })
    ).isError
  ).toBe(false);
  const ownerReact = await outsideCall('message_react', {
    message_id: postedMsg.id,
    emoji: '🎉',
  });
  expect(ownerReact.isError).toBe(false);

  // Outside caller can update project notes_budget via project_update.
  const budgetUpdate = await outsideCall('project_update', {
    project: 'Atlas',
    notes_budget: 2400,
  });
  expect(budgetUpdate.isError).toBe(false);
  const machine = await call<{ projects?: Project[] }>('GET', 'machine');
  expect(machine.projects?.find((p) => p.id === project.id)?.notesBudget).toBe(
    2400
  );
});
