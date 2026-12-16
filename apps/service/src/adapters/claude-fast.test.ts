import { expect, test } from 'vitest';
import type { Setup } from './types.ts';
import { launch, slowBecause } from './claude.ts';

// How Claude Code is launched, without a turn (fast costs money): these read
// what Claude Code would get.

const setup = (compactAfter: number | null): Setup => ({
  path: null,
  home: null,
  args: [],
  env: {},
  usage: true,
  compactAfter,
  signIn: 'google',
  key: null,
  project: null,
  location: null,
});

test('tells a thread fast or not, so that the own setting of Claude Code does not count', () => {
  expect(launch(setup(null), { fast: false })).toMatchObject({
    settings: { fastMode: false },
    settingsDelivery: 'argv',
  });
  expect(launch(setup(200_000), { fast: true }).settings).toEqual({
    autoCompactWindow: 200_000,
    fastMode: true,
  });
  // A look at the agent, without a thread, says nothing.
  expect(launch(setup(null)).settings).toBeUndefined();
});

test('gives Claude its Artifact tools, unless the owner says otherwise', () => {
  expect(launch(setup(null), { thread: 't_1' }).env).toMatchObject({
    CLAUDE_CODE_ARTIFACT: '1',
  });
  expect(
    launch({ ...setup(null), env: { CLAUDE_CODE_ARTIFACT: '0' } }).env
  ).toMatchObject({ CLAUDE_CODE_ARTIFACT: '0' });
});

test('says why a turn was not fast', () => {
  expect(slowBecause('off', 'extra_usage_disabled')).toBe(
    'Claude worked at normal speed: usage credits are turned off.'
  );
  expect(slowBecause('cooldown', undefined)).toBe(
    'Claude worked at normal speed: it pauses after a limit.'
  );
  expect(slowBecause('off', 'model_not_allowed')).toBe(
    'Claude worked at normal speed (model not allowed).'
  );
});
