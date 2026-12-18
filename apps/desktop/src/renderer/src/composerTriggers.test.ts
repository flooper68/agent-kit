import { describe, expect, it } from 'vitest';
import type { Command } from '@agent-kit/protocol';
import {
  detectComposerTrigger,
  formatWorkspaceMention,
  isTriggerDismissed,
  rankCommands,
  scoreMatch,
  splitWorkspacePath,
} from './composerTriggers.ts';

describe('detectComposerTrigger', () => {
  it('detects prompt-start /command even when text follows the caret', () => {
    expect(detectComposerTrigger('/comp', 5)).toEqual({
      kind: 'command',
      rangeStart: 0,
      rangeEnd: 5,
      query: 'comp',
    });
    expect(detectComposerTrigger('/gr rest of prompt', 3)).toEqual({
      kind: 'command',
      rangeStart: 0,
      rangeEnd: 3,
      query: 'gr',
    });
    expect(detectComposerTrigger('/compact ', 9)).toBeNull();
  });

  it('detects mid-message /skill after whitespace without triggering on paths or URLs', () => {
    expect(detectComposerTrigger('please run /rev', 15)).toEqual({
      kind: 'skill',
      rangeStart: 11,
      rangeEnd: 15,
      query: 'rev',
    });
    expect(detectComposerTrigger('line one\n/triage', 16)).toEqual({
      kind: 'skill',
      rangeStart: 9,
      rangeEnd: 16,
      query: 'triage',
    });
    expect(detectComposerTrigger('see https://example.com/foo', 27)).toBeNull();
    expect(detectComposerTrigger('edit src/app.ts', 15)).toBeNull();
  });

  it('detects @ mentions and respects existing thread mentions and mid-word carets', () => {
    expect(detectComposerTrigger('check @src/App', 14)).toEqual({
      kind: 'mention',
      rangeStart: 6,
      rangeEnd: 14,
      query: 'src/App',
    });
    expect(
      detectComposerTrigger('ask @Critic', 11, [
        { title: 'Critic', ref: 'mac/t_1', at: 4 },
      ])
    ).toBeNull();
    // Clicking inside a multi-word thread mention does not re-trigger.
    expect(
      detectComposerTrigger('ask @Parser design notes', 11, [
        { title: 'Parser design notes', ref: 'mac/t_1', at: 4 },
      ])
    ).toBeNull();
    // Mid-word caret does not trigger and corrupt the rest of the token.
    expect(detectComposerTrigger('/compact', 4)).toBeNull();
    expect(detectComposerTrigger('check @src/parser.ts', 13)).toBeNull();
    expect(detectComposerTrigger('email test@example.com', 22)).toBeNull();
  });

  it('tracks dismissed triggers per token and clears when query or position changes', () => {
    const trigger = detectComposerTrigger('run /rev', 8);
    expect(
      isTriggerDismissed(trigger, {
        kind: 'skill',
        rangeStart: 4,
        query: 'rev',
      })
    ).toBe(true);
    expect(
      isTriggerDismissed(detectComposerTrigger('run /revi', 9), {
        kind: 'skill',
        rangeStart: 4,
        query: 'rev',
      })
    ).toBe(false);
  });
});

describe('rankCommands & scoreMatch', () => {
  const list: Command[] = [
    { name: 'compact', description: 'Shorten conversation', kind: 'command' },
    { name: 'clear', description: 'Start fresh', kind: 'command' },
    { name: 'review', description: 'Review current changes', kind: 'skill' },
    {
      name: 'release-notes',
      description: 'Write release notes',
      kind: 'skill',
    },
    { name: 'code-review', description: 'Deep audit', kind: 'skill' },
  ];

  it('ranks exact > prefix > boundary > substring > fuzzy matches', () => {
    expect(scoreMatch('review', 'review')).toBeGreaterThan(
      scoreMatch('review-pr', 'review')
    );
    expect(scoreMatch('review-pr', 'review')).toBeGreaterThan(
      scoreMatch('code-review', 'review')
    );
    expect(scoreMatch('code-review', 'review')).toBeGreaterThan(
      scoreMatch('previewer', 'review')
    );
    expect(scoreMatch('release-notes', 'rn')).toBeGreaterThan(0);
    expect(scoreMatch('compact', 'xyz')).toBe(-1);
  });

  it('returns all commands at prompt start and only skills mid-message', () => {
    expect(rankCommands(list, 'rev', 'command').map((c) => c.name)).toEqual([
      'review',
      'code-review',
    ]);
    expect(rankCommands(list, '', 'skill').map((c) => c.name)).toEqual([
      'review',
      'release-notes',
      'code-review',
    ]);
    expect(rankCommands(list, 'comp', 'skill')).toEqual([]);
  });

  it('falls back to excluding clear/compact mid-message when kind is omitted', () => {
    const legacy: Command[] = [
      { name: 'compact', description: 'Shorten' },
      { name: 'clear', description: 'Reset' },
      { name: 'triage', description: 'Triage issues' },
    ];
    expect(rankCommands(legacy, '', 'skill').map((c) => c.name)).toEqual([
      'triage',
    ]);
  });
});

describe('workspace mention formatting', () => {
  it('formats files, folders, and paths with spaces', () => {
    expect(
      formatWorkspaceMention({ path: 'src/Composer.tsx', kind: 'file' })
    ).toBe('@src/Composer.tsx');
    expect(formatWorkspaceMention({ path: 'src/utils', kind: 'folder' })).toBe(
      '@src/utils/'
    );
    expect(
      formatWorkspaceMention({ path: 'docs/my file.md', kind: 'file' })
    ).toBe('@"docs/my file.md"');
  });

  it('splits workspace paths into parent dir and leaf name', () => {
    expect(splitWorkspacePath('README.md')).toEqual({
      dir: '',
      name: 'README.md',
    });
    expect(splitWorkspacePath('src/renderer/Composer.tsx')).toEqual({
      dir: 'src/renderer/',
      name: 'Composer.tsx',
    });
  });
});
