import { afterEach, describe, expect, it } from 'vitest';
import {
  keysOfAll,
  keysText,
  parseKeys,
  shortcutProblem,
  writeKeysFor,
} from './commands.ts';

describe('shortcuts', () => {
  it('writes keys in one order, and as a person reads them', () => {
    expect(parseKeys('Shift+Cmd+u')).toBeNull();
    expect(parseKeys('Shift+Cmd+U')!.text).toBe('Shift+CmdOrCtrl+U');
    expect(keysText('CmdOrCtrl+Alt+Down')).toBe('⌥⌘↓');
    expect(keysText('Ctrl+CmdOrCtrl+J')).toBe('⌃⌘J');
    expect(parseKeys('CmdOrCtrl+Hyper+U')).toBeNull();
  });

  it('refuses keys without ⌘ or ⌃, the system’s, and says who has them', () => {
    expect(shortcutProblem('usage', 'Shift+U')!.problem).toBe(
      'Add ⌘ or ⌃. Otherwise you could not type it any more.'
    );
    expect(shortcutProblem('usage', 'F5')).toBeNull();
    expect(shortcutProblem('usage', 'CmdOrCtrl+Q')!.problem).toBe(
      '⌘Q is needed by the system.'
    );
    expect(shortcutProblem('usage', 'Ctrl+K')!.problem).toBe(
      '⌃K is needed by the system.'
    );
    expect(shortcutProblem('message', 'CmdOrCtrl+B')).toEqual({
      problem: '⌘B is Show or hide the sidebar.',
      usedBy: 'toggle-sidebar',
    });
    // Taken away there, it is free.
    expect(
      shortcutProblem('message', 'CmdOrCtrl+B', { 'toggle-sidebar': null })
    ).toBeNull();
  });

  it('keeps the person’s choice over a default, and forgets no unknown one', () => {
    const keys = keysOfAll({ usage: 'CmdOrCtrl+B', gone: 'CmdOrCtrl+7' });
    expect(keys.usage).toBe('CmdOrCtrl+B');
    // The default that the person took has no key now.
    expect(keys['toggle-sidebar']).toBeUndefined();
    expect(keys.gone).toBeUndefined();
    expect(keys['new-thread']).toBe('CmdOrCtrl+N');
  });
});

describe('keys on Linux and Windows', () => {
  afterEach(() => writeKeysFor('darwin'));
  it('are written with their names', () => {
    for (const platform of ['linux', 'win32']) {
      writeKeysFor(platform);
      expect(keysText('CmdOrCtrl+Alt+Down')).toBe('Ctrl+Alt+↓');
      expect(keysText('Shift+CmdOrCtrl+U')).toBe('Ctrl+Shift+U');
      expect(keysText('CmdOrCtrl+N')).toBe('Ctrl+N');
      expect(keysText('F6')).toBe('F6');
      expect(shortcutProblem('usage', 'Alt+K')!.problem).toBe(
        'Add Ctrl. Otherwise you could not type it any more.'
      );
    }
    writeKeysFor('darwin');
    expect(keysText('CmdOrCtrl+N')).toBe('⌘N');
  });
});
