import { expect, it } from 'vitest';
import type { Client } from './client.ts';
import { mediaOf, whyNot } from './media.ts';

it('knows what it can show', () => {
  expect(
    ['a/shot.PNG', 'b.svg', 'c.heic', 'd.mov', 'e.mkv', 'png'].map(mediaOf)
  ).toEqual(['image', 'image', null, 'video', null, null]);
});

it('says why there is no picture', () => {
  const shown = {
    name: 'shot.png',
    client: { name: 'linux-box' } as Client,
    at: { file: 'f' },
  };
  const why = (message: string, status?: number) =>
    whyNot(shown, Object.assign(new Error(message), { status }));
  expect(why('There is no file ~/shot.png on linux-box.', 400)).toEqual({
    text: 'shot.png is no longer on linux-box.',
    again: false,
    large: false,
  });
  expect(why('linux-box does not answer.')).toEqual({
    text: 'linux-box does not answer.',
    again: true,
    large: false,
  });
});
