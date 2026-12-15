import { describe, expect, it } from 'vitest';
import { call, home, items, start, thread, until } from './harness.ts';

interface Answer {
  result: {
    content: { text: string }[];
    isError: boolean;
    tools: { name: string; description: string; inputSchema: object }[];
    _meta?: { 'agent-kit': { ref: string; working: boolean } };
  };
}
const ask = async (method: string, params: object = {}, folder = home) =>
  (
    await call<{ answer: Answer }>('POST', 'outside', {
      client: 'Claude "Code"',
      folder,
      request: { id: 1, method, params },
    })
  ).answer.result;
const use = (name: string, args: object, folder?: string) =>
  ask('tools/call', { name, arguments: args }, folder);
const idOf = (ref: string) => ref.split('/')[1]!;

describe('a program outside Agent Kit', () => {
  it('starts a thread and waits for its reply', async () => {
    const started = await use('thread_start', {
      message: 'wait 200\nsay done',
    });
    const { ref, working } = started._meta!['agent-kit'];
    expect(working).toBe(true);
    expect(started.content[0]!.text).toContain('thread_read');
    const t = await thread(idOf(ref));
    expect(t).toMatchObject({
      parent: null,
      permission: 'ask',
      folder: home,
      agent: 'fake',
    });

    const now = await use('thread_read', { thread: ref });
    expect(now._meta!['agent-kit'].working).toBe(true);
    const read = await use('thread_read', { thread: ref, wait: 10 });
    expect(read._meta!['agent-kit'].working).toBe(false);
    expect(read.content[0]!.text).toContain('done');
  });

  it('is shown as the sender and gets no report', async () => {
    const { id } = await until((await start('say one')).id, 'idle');
    await use('thread_send', { thread: id, message: 'say two' });
    await until(id, 'idle');
    const from = (await items(id)).flatMap(({ content: c }) =>
      c.kind === 'user' ? c.from : []
    );
    expect(from).toEqual([
      { kind: 'person' },
      { kind: 'outside', title: 'Claude Code' },
    ]);
  });

  it('gives each thread its own folder when it has none', async () => {
    const { _meta } = await use('thread_start', { message: 'say x' }, '/');
    const t = await thread(idOf(_meta!['agent-kit'].ref));
    expect(t.ownFolder).toBe(true);
  });

  it('can give more permission, but only when it says so', async () => {
    const { _meta } = await use('thread_start', {
      message: 'say x',
      permission: 'full',
    });
    const t = await thread(idOf(_meta!['agent-kit'].ref));
    expect(t.permission).toBe('full');
  });

  it('alone can wait', async () => {
    const { tools } = await ask('tools/list');
    const read = tools.find((t) => t.name === 'thread_read')!;
    expect(JSON.stringify(read.inputSchema)).toContain('wait');
    expect(JSON.stringify(tools)).not.toContain('You will get a message');
    expect(tools.map((t) => t.name)).not.toContain('app_shortcut');
    expect(tools.map((t) => t.name)).not.toContain('show_visual');
  });

  it('settles what it started, and nothing of others', async () => {
    const { _meta } = await use('thread_start', {
      title: 'Mine',
      message: 'say x',
      permission: 'full',
    });
    const mine = idOf(_meta!['agent-kit'].ref);
    const { id } = await until((await start('say one')).id, 'idle');
    // To write to a thread does not make it one's own.
    await use('thread_send', { thread: id, message: 'say two' });
    await until(id, 'idle');
    const other = await use('thread_settle', { thread: id });
    expect(other.content[0]!.text).toContain('not yours to settle');
    await until(mine, 'idle');
    const answer = await call<{ answer: Answer }>('POST', 'outside', {
      client: 'Another program',
      folder: home,
      request: {
        id: 1,
        method: 'tools/call',
        params: { name: 'thread_settle', arguments: { thread: mine } },
      },
    });
    expect(answer.answer.result.isError).toBe(true);
    const renamed = await use('thread_update', {
      thread: mine,
      title: 'Mine, renamed',
    });
    expect(renamed.content[0]!.text).toBe('Renamed "Mine" to "Mine, renamed".');
    const other2 = await use('thread_update', { thread: id, title: 'No' });
    expect(other2.content[0]!.text).toContain('not yours to change');
    const done = await use('thread_settle', { thread: mine });
    expect(done.content[0]!.text).toBe('Settled "Mine, renamed".');
    expect((await thread(mine)).archived).toBe(true);
  });

  it('learns what went wrong', async () => {
    const answer = await use('thread_read', { thread: 'nobody' });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain('There is no thread');
  });
});

describe('a command inside a thread', () => {
  const as = async (thread: string, name: string, args: object) =>
    (
      await call<{ answer: Answer }>('POST', 'outside', {
        client: 'A terminal',
        thread,
        folder: '/',
        request: {
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        },
      })
    ).answer.result;

  it('acts as that thread, with its limits', async () => {
    const { id } = await start('hi', { permission: 'edits' });
    await until(id, 'idle');
    const { content } = await as(id, 'thread_start', {
      message: 'say x',
      permission: 'full',
    });
    expect(content[0]!.text).toContain('You will get a message');
    const ref = /test\/(t_\w+)/.exec(content[0]!.text)![1]!;
    expect(await thread(ref)).toMatchObject({
      parent: id,
      permission: 'edits',
      folder: home,
    });
    const self = await as(id, 'thread_send', { thread: id, message: 'x' });
    expect(self.content[0]!.text).toContain('to yourself');
  });

  it('is like any other program when the thread is not known here', async () => {
    const { _meta } = await as('t_gone', 'thread_start', { message: 'say x' });
    expect(await thread(idOf(_meta!['agent-kit'].ref))).toMatchObject({
      parent: null,
      permission: 'ask',
    });
  });
});
