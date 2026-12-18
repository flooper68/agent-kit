import { execFile } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Machine, ProjectHistory, Thread } from '@agent-kit/protocol';
import { expect, it } from 'vitest';
import { call, home, items, lines, until } from './harness.ts';

/** `agent-kit` in a terminal, against the service of the tests. */
const run = (...words: string[]) =>
  new Promise<string>((resolve) =>
    execFile(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        fileURLToPath(new URL('cli.ts', import.meta.url)),
        ...words,
      ],
      {
        cwd: home,
        env: { PATH: process.env.PATH, HOME: home, AGENT_KIT_HOME: home },
      },
      (_, out, errors) => resolve(out + errors)
    )
  );
const projects = async () =>
  (await call<Machine>('GET', 'machine')).projects ?? [];

it('does what the app does with projects, from a terminal', async () => {
  expect(await run('project', 'list')).toBe('There is no project yet.\n');
  expect(
    await run('project', 'create', 'Parser', '--description', 'A parser.')
  ).toMatch(/^Created Parser \(p_\w+\)\.\n$/);
  mkdirSync(join(home, 'work'));
  // As the command gives it: on a Mac the temporary folder is below /private.
  const work = realpathSync(join(home, 'work'));
  expect(
    await run(
      'agent',
      'add',
      'Parser',
      'Builder',
      '--role',
      'Builds it.',
      '--folder',
      'work',
      '--agent',
      'fake',
      '--permission',
      'full'
    )
  ).toMatch(/^Added Builder \(m_\w+\): fake, permission "full", on test in /);
  // The second agent starts with the program and permission of the first.
  await run('agent', 'add', 'Parser', 'Reviewer', '--folder', 'work', '--head');
  const [parser] = await projects();
  const [builder, reviewer] = parser!.members;
  expect(builder).toMatchObject({
    folder: work,
    agent: 'fake',
    permission: 'full',
    machine: 'test',
  });
  expect(reviewer).toMatchObject({ agent: 'fake', permission: 'full' });
  expect(parser!.head).toBe(reviewer!.id);
  await run('agent', 'update', 'Builder', '--head');
  expect((await projects())[0]!.head).toBe(builder!.id);

  expect(
    await run('agent', 'update', 'Parser/Builder', '--role', 'Builds more.')
  ).toMatch(/^Changed Builder: /);
  expect(
    (await call<ProjectHistory>('GET', `projects/${parser!.id}/history`)).roles[
      builder!.id
    ]!.map((v) => [v.text, v.by])
  ).toEqual([
    ['Builds more.', 'A terminal'],
    ['Builds it.', 'A terminal'],
  ]);
  await run('project', 'update', 'Parser', '--description', 'A new parser.');
  expect((await projects())[0]!.description).toBe('A new parser.');

  expect(await run('summary', 'Builder')).toBe('Builder has no summary yet.\n');
  const noteAdded = await run('note', 'add', 'Parser', 'Done so far.');
  expect(noteAdded).toMatch(/^Added project note \(pn_\w+\) to Parser\.\n$/);
  const noteId = /\((pn_\w+)\)/.exec(noteAdded)![1]!;
  expect(await run('note', 'list', 'Parser')).toContain(noteId);

  const sent = await run('agent', 'send', 'Builder', 'role');
  const id = /^Started test\/(t_\w+) for Builder\.\n$/.exec(sent)![1]!;
  await until(id, 'idle');
  expect(lines(await items(id)).join('\n')).toContain('Done so far.');
  expect(await run('note', 'remove', 'Parser', noteId)).toBe(
    `Removed project note ${noteId} from Parser.\n`
  );
  expect(await run('agent', 'feed', 'Builder')).toMatch(
    new RegExp(`^## .* \\(test/${id}, .*\\)\\n- A terminal: role\\n`)
  );

  expect(await run('agent', 'search', 'Builder', 'ROLE')).toContain(
    `, A terminal, in "role" (test/${id}): role\n`
  );
  expect(await run('agent', 'search', 'Builder', ' ')).toBe(
    'Give words to search.\n'
  );
  expect(await run('agent', 'search', 'Builder', 'nowhere')).toBe(
    'No topic of that agent here has "nowhere".\n'
  );

  // Pause and resume, of one agent and of the whole project.
  expect(await run('agent', 'pause', 'Builder')).toMatch(
    /^Changed Builder: .*, paused\.\n$/
  );
  expect((await projects())[0]!.members[0]!.paused).toBe(true);
  expect(await run('project', 'list')).toMatch(
    /Builder \(m_\w+\), head of staff, paused:/
  );
  await run('agent', 'resume', 'Builder');
  expect((await projects())[0]!.members[0]!.paused).toBeUndefined();
  expect(await run('project', 'pause', 'Parser')).toBe(
    'Changed Parser. Its agents finish their turns and start nothing until it goes on.\n'
  );
  expect((await projects())[0]!.paused).toBe(true);
  expect(await run('project', 'resume', 'Parser')).toBe(
    'Changed Parser. Its agents go on.\n'
  );
  expect((await projects())[0]!.paused).toBeUndefined();
  expect(await run('project', 'archive', 'Parser')).toBe(
    'Changed Parser. Moved to Archived.\n'
  );
  expect((await projects())[0]!.archived).toBe(true);
  expect(await run('project', 'restore', 'Parser')).toBe(
    'Changed Parser. Restored from Archived.\n'
  );
  expect((await projects())[0]!.archived).toBeUndefined();

  expect(await run('project', 'lately', 'Parser')).toMatch(
    new RegExp(`^- \\S+ A terminal to Builder \\(test/${id}\\): role\\n`)
  );

  expect(await run('project', 'remove', 'Parser')).toBe(
    'Remove the agents of the project first.\n'
  );
  expect(await run('agent', 'remove', 'Builder')).toBe(
    'Removed Builder from Parser. Its threads stay, under Threads.\n'
  );
  expect((await projects())[0]!.head).toBe(reviewer!.id);
  await run('agent', 'remove', 'Reviewer');
  expect(await run('project', 'remove', 'Parser')).toBe('Removed Parser.\n');
  expect(await projects()).toEqual([]);
  expect(await run('agent', 'remove', 'Nobody')).toBe(
    'There is no agent Nobody.\n'
  );
}, 30_000);

it('reads what a thread asks, finds threads, and the earlier roles', async () => {
  const asking = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'ask',
    title: 'Clean up',
    message: { text: 'run rm -rf build' },
  });
  await until(asking.id, 'needs_you');
  expect(await run('thread', 'read', asking.id)).toContain(
    'It asks a person, and waits: Run a command:\nrm -rf build\nA person answers it in the app.'
  );

  const question = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    title: 'Drinks',
    message: { text: 'ask Tea or water?' },
  });
  await until(question.id, 'needs_you');
  expect(await run('thread', 'read', question.id)).toContain(
    'It asks a person, and waits:\nTea or water? (Tea / Water)\nA person answers it in the app.'
  );

  const animals = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    title: 'Animals',
    message: { text: 'zebra stripes' },
  });
  await until(animals.id, 'idle');
  expect(await run('thread', 'search', 'ZEBRA', 'stripes')).toBe(
    `- "Animals" (test/${animals.id}), 2 messages, the latest: zebra stripes\n`
  );
  expect(await run('thread', 'search', 'clean')).toBe(
    `- "Clean up" (test/${asking.id}): the title\n`
  );
  expect(await run('thread', 'search', 'nowhere')).toBe(
    'No thread on test has "nowhere".\n'
  );

  await run('project', 'create', 'Atlas', '--description', 'Maps.');
  await run(
    'agent',
    'add',
    'Atlas',
    'Drawer',
    '--role',
    'Draws.',
    '--folder',
    home
  );
  await run('agent', 'update', 'Atlas/Drawer', '--role', 'Draws maps.');
  const history = await run('project', 'history', 'Atlas');
  expect(history).toMatch(
    /^The description of Atlas:\n- [\d-]+ [\d:]+, by A terminal: Maps\.\n\nThe role of Drawer:\n- [\d-]+ [\d:]+, by A terminal: Draws maps\.\n- [\d-]+ [\d:]+, by A terminal: Draws\.\n$/
  );
  await run('agent', 'remove', 'Atlas/Drawer');
  await run('project', 'remove', 'Atlas');
}, 30_000);

it('takes back a message from the terminal that still waits', async () => {
  const busy = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    title: 'Busy',
    message: { text: 'wait 20000' },
  });
  await until(busy.id, 'working');
  const writer = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    message: {
      text: `use thread_send {"thread":"${busy.id}","message":"From a thread."}`,
    },
  });
  await until(writer.id, 'idle');
  await run('thread', 'send', busy.id, 'Later.');
  expect(await run('thread', 'unsend', busy.id)).toBe(
    'Took back your message to "Busy". It was:\nLater.\n'
  );
  expect(await run('thread', 'unsend', busy.id)).toBe(
    'No message of yours waits in the queue of "Busy".\n'
  );
  // The message of the thread stays.
  expect((await call<Thread>('GET', `threads/${busy.id}`)).queued).toBe(1);
  await call('POST', `threads/${busy.id}/stop`, {});
  await until(busy.id, 'idle');
}, 30_000);

it('schedules a message for a thread from the terminal', async () => {
  const later = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    title: 'Later',
    message: { text: 'hi' },
  });
  await until(later.id, 'idle');
  const every = await run(
    'thread',
    'schedule',
    later.id,
    'How is it?',
    '--every',
    '30'
  );
  expect(every).toMatch(
    /^Scheduled for "Later" \(s_\w+\): every 30 minutes, next at [\d-]+ [\d:]+\.\n$/
  );
  expect(
    await run(
      'thread',
      'schedule',
      later.id,
      'Good morning.',
      '--days',
      'Mon,Friday',
      '--time',
      '08:30'
    )
  ).toContain('on mon, fri at 08:30');
  const [, id] = every.match(/\((s_\w+)\)/)!;
  expect(await run('thread', 'unschedule', later.id, id!)).toMatch(
    /^Removed the schedule of "Later": every 30 minutes/
  );
  const { schedules } = await call<Thread>('GET', `threads/${later.id}`);
  expect(schedules).toMatchObject([
    { text: 'Good morning.', by: 'A terminal' },
  ]);
  await call('DELETE', `threads/${later.id}/schedules/${schedules[0]!.id}`);
}, 30_000);
