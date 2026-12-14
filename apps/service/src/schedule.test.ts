import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Machine, NewSchedule, Thread, When } from '@agent-kit/protocol';
import { boot, call, home, items, say, service, settle } from './harness.ts';
import { start, thread, until } from './harness.ts';
import { nextTime } from './schedule.ts';

const schedule = (id: string, input: Partial<NewSchedule>) =>
  call<Thread>('POST', `threads/${id}/schedules`, input);
const once = (ms: number): When => ({ kind: 'once', at: Date.now() + ms });
/** The scheduled messages that arrived. */
const came = async (id: string) =>
  (await items(id)).flatMap(({ content: c }) =>
    c.kind === 'user' && c.from.kind === 'schedule' ? c.text : []
  );
const idle = async (text = 'say hello', extra = {}) =>
  until((await start(text, extra)).id, 'idle');

describe('the next time', () => {
  const at = (...parts: [number, number, number, number, number]) =>
    new Date(...parts).getTime();

  it('is the same time on the next chosen day', () => {
    // 14 December 2026 is a Monday.
    const monday = at(2026, 11, 14, 8, 30);
    const days = { kind: 'days', days: [1, 5], time: '08:30' } as const;
    const when = { ...days, days: [...days.days] };
    expect(nextTime(when, monday - 1)).toBe(monday);
    expect(nextTime(when, monday)).toBe(at(2026, 11, 18, 8, 30));
    expect(nextTime({ ...when, days: [1] }, monday)).toBe(
      at(2026, 11, 21, 8, 30)
    );
  });

  it('keeps the hour when the clocks change', () => {
    const when: When = {
      kind: 'days',
      days: [0, 1, 2, 3, 4, 5, 6],
      time: '08:30',
    };
    let time = at(2026, 2, 27, 12, 0);
    for (let i = 0; i < 4; i++) {
      time = nextTime(when, time);
      expect(new Date(time).getHours()).toBe(8);
      expect(new Date(time).getDate()).toBe(
        new Date(2026, 2, 28 + i).getDate()
      );
    }
  });
});

describe('scheduled messages', () => {
  it('arrive once and wake the thread', async () => {
    const { id } = await idle();
    const { schedules } = await schedule(id, {
      text: 'say later',
      when: once(500),
    });
    expect(schedules).toHaveLength(1);
    expect(await came(id)).toEqual([]);
    await expect.poll(() => came(id), { timeout: 4000 }).toEqual(['say later']);
    await settle(100);
    expect(await came(id)).toEqual(['say later']);
    expect((await thread(id)).schedules).toEqual([]);
  });

  it('can be taken back', async () => {
    const { id } = await idle();
    const { schedules } = await schedule(id, { text: 'x', when: once(80) });
    await call('DELETE', `threads/${id}/schedules/${schedules[0]!.id}`);
    await settle(150);
    expect(await came(id)).toEqual([]);
  });

  it('are refused when they make no sense', async () => {
    const { id } = await idle();
    const bad = (when: unknown, text = 'x') =>
      expect(schedule(id, { text, when: when as When })).rejects.toThrow();
    await bad(once(1_000), ' ');
    await bad(once(-3_600_000));
    await bad({ kind: 'every', minutes: 1 });
    await bad({ kind: 'days', days: [], time: '08:30' });
    await bad({ kind: 'days', days: [1], time: '25:00' });
    await bad(undefined);
  });

  /** As if the computer had slept, by default through many times. */
  const sleepThrough = async (id: string, next = -3 * 3_600_000) => {
    await service.close();
    const db = new DatabaseSync(join(home, 'agent-kit.db'));
    const row = db.prepare('SELECT data FROM threads WHERE id = ?').get(id)!;
    const data = JSON.parse(row.data as string) as Thread;
    for (const s of data.schedules) s.next = Date.now() + next;
    db.prepare('UPDATE threads SET data = ? WHERE id = ?').run(
      JSON.stringify(data),
      id
    );
    db.close();
    await boot();
  };

  it('make up once for all the times that were missed', async () => {
    const { id } = await idle();
    await schedule(id, {
      text: 'say again',
      when: { kind: 'every', minutes: 5 },
    });
    await sleepThrough(id);
    await settle(150);
    expect(await came(id)).toEqual(['say again']);
    expect((await thread(id)).schedules[0]!.next).toBeGreaterThan(Date.now());
  });

  it('do not pile up, and start again after a failure', async () => {
    const { id } = await idle();
    await schedule(id, {
      text: 'say again',
      when: { kind: 'every', minutes: 5 },
    });
    await sleepThrough(id, 150);
    await say(id, 'wait 60000');
    await settle(250);
    expect((await thread(id)).queued).toBe(1);
    // The restart ends the turn. The same message is due once more.
    await sleepThrough(id);
    await settle(150);
    expect(await came(id)).toEqual(['say again']);
    expect(await thread(id)).toMatchObject({ status: 'idle', queued: 0 });
  });

  it('bring a settled thread back', async () => {
    const { id } = await idle();
    await schedule(id, { text: 'say later', when: once(100) });
    await call('PATCH', `threads/${id}`, { archived: true });
    await expect.poll(() => came(id), { timeout: 4000 }).toEqual(['say later']);
    expect(await thread(id)).toMatchObject({ archived: false });
  });

  it('do not wake a thread that was archived before it could be settled', async () => {
    const { id } = await idle();
    await schedule(id, { text: 'old', when: { kind: 'every', minutes: 5 } });
    await service.close();
    const db = new DatabaseSync(join(home, 'agent-kit.db'));
    const row = db.prepare('SELECT data FROM threads WHERE id = ?').get(id)!;
    const data = JSON.parse(row.data as string) as Thread;
    data.archived = true;
    data.schedules[0]!.next = Date.now() - 1000;
    db.prepare('UPDATE threads SET data = ? WHERE id = ?').run(
      JSON.stringify(data),
      id
    );
    db.close();
    await boot();
    await settle(120);
    expect(await came(id)).toEqual([]);
    expect(await thread(id)).toMatchObject({
      archived: true,
      schedules: data.schedules,
    });
  });
});

describe('after a limit', () => {
  it('continues when a person asked for it', async () => {
    const { id } = await start('limit 3600000');
    const failed = await until(id, 'failed');
    const { schedules } = await schedule(id, { resume: true });
    expect(schedules[0]!.next).toBeGreaterThan(failed.limit!.resetsAt!);
    // Asked twice, it is still one.
    expect((await schedule(id, { resume: true })).schedules).toHaveLength(1);
  });

  it('forgets it when the thread works again before', async () => {
    const { id } = await start('limit');
    await until(id, 'failed');
    await schedule(id, { resume: true });
    await schedule(id, { text: 'stays', when: once(3_600_000) });
    await say(id, 'say hello');
    await until(id, 'idle');
    expect((await thread(id)).schedules.map((s) => s.text)).toEqual(['stays']);
  });

  it('continues by itself only when the setting says so', async () => {
    const first = await start('limit');
    expect((await until(first.id, 'failed')).schedules).toEqual([]);
    const { settings } = await call<Machine>('PATCH', 'machine', {
      continueAfterLimit: true,
    });
    expect(settings.continueAfterLimit).toBe(true);
    const second = await start('limit');
    expect((await until(second.id, 'failed')).schedules).toMatchObject([
      { resume: true },
    ]);
  });

  it('cannot wait for a limit that is not there', async () => {
    const { id } = await idle();
    await expect(schedule(id, { resume: true })).rejects.toThrow('no limit');
  });
});

describe('search', () => {
  const search = async (words: string) =>
    (
      await call<{
        found: { threadId: string; text: string; count: number }[];
      }>('GET', `search?q=${encodeURIComponent(words)}`)
    ).found;

  it('finds messages without regard to capitals and accents', async () => {
    const { id } = await idle('say Příliš žluťoučký kůň');
    await idle('say something else');
    const found = await search('ZLUTOUCKY kun');
    expect(found).toMatchObject([{ threadId: id, count: 2 }]);
    expect(found[0]!.text).toContain('žluťoučký kůň');
    expect(await search('100%')).toEqual([]);
    expect(await search('  ')).toEqual([]);
  });

  it('says when there are more than it gives', async () => {
    const find = () =>
      call<{ found: unknown[]; more: boolean }>('GET', 'search?q=haystack');
    for (let i = 0; i < 50; i++) await idle(`haystack ${i}`);
    expect(await find()).toMatchObject({ more: false });
    await idle('haystack 50');
    const { found, more } = await find();
    expect([found.length, more]).toEqual([50, true]);
  });

  it('shows the place in a long message', async () => {
    await idle(`say ${'before '.repeat(100)}needle${' after'.repeat(100)}`);
    const { text } = (await search('needle'))[0]!;
    expect(text).toMatch(/^….*before needle after/);
    expect(text.length).toBeLessThan(300);
  });
});
