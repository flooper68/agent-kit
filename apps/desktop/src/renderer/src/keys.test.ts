import { expect, it } from 'vitest';
import { matchesAccelerator } from './keys.ts';

const ev = (
  key: string,
  mods: Partial<{
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  }> = {}
) => ({
  key,
  code: mods.code ?? '',
  ctrlKey: Boolean(mods.ctrlKey),
  metaKey: Boolean(mods.metaKey),
  altKey: Boolean(mods.altKey),
  shiftKey: Boolean(mods.shiftKey),
});

it('matches CmdOrCtrl accelerators per platform', () => {
  expect(
    matchesAccelerator(ev('j', { metaKey: true }), 'CmdOrCtrl+J', true)
  ).toBe(true);
  expect(
    matchesAccelerator(ev('j', { ctrlKey: true }), 'CmdOrCtrl+J', true)
  ).toBe(false);
  expect(
    matchesAccelerator(ev('j', { ctrlKey: true }), 'CmdOrCtrl+J', false)
  ).toBe(true);
  expect(
    matchesAccelerator(ev('j', { metaKey: true }), 'CmdOrCtrl+J', false)
  ).toBe(false);
  expect(
    matchesAccelerator(
      ev('J', { ctrlKey: true, shiftKey: true }),
      'CmdOrCtrl+Shift+J',
      false
    )
  ).toBe(true);
  expect(
    matchesAccelerator(
      ev('`', { ctrlKey: true, code: 'Backquote' }),
      'Ctrl+`',
      true
    )
  ).toBe(true);
  expect(matchesAccelerator(ev('j', { ctrlKey: true }), null, false)).toBe(
    false
  );
  // Arrow keys, Plus, and shifted punctuation recorded by Settings -> Shortcuts.
  expect(
    matchesAccelerator(
      ev('ArrowDown', { metaKey: true, code: 'ArrowDown' }),
      'CmdOrCtrl+Down',
      true
    )
  ).toBe(true);
  expect(
    matchesAccelerator(
      ev('+', { ctrlKey: true, shiftKey: true, code: 'Equal' }),
      'CmdOrCtrl+Shift+Plus',
      false
    )
  ).toBe(true);
  expect(
    matchesAccelerator(
      ev('?', { ctrlKey: true, shiftKey: true, code: 'Slash' }),
      'CmdOrCtrl+Shift+/',
      false
    )
  ).toBe(true);
});
