import { expect, it } from 'vitest';
import type { Resources } from '@agent-kit/protocol';
import { control } from './control.ts';
import { call, home, start, thread, until } from './harness.ts';

const ask = () => call<Resources>('GET', 'resources');

it('says which threads have a program open and do not work', async () => {
  const [works, rests] = [await start('wait 60000'), await start('one')];
  await until(rests.id, 'idle');
  expect((await ask()).idle).toEqual([rests.id]);
  expect((await thread(works.id)).startedAt).not.toBeNull();
  await call('PATCH', `threads/${rests.id}`, { archived: true });
  expect((await ask()).idle).toEqual([]);
});

it('does not answer the command, which agents can use', async () => {
  process.env.AGENT_KIT_HOME = home;
  await expect(control('GET', 'resources')).rejects.toThrow(/Only the app/);
  delete process.env.AGENT_KIT_HOME;
});
