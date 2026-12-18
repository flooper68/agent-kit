import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { parseChangelog } from './changelog.ts';

const SAMPLE = `# Changelog

Intro line ignored.

## [Unreleased]

## [0.4.0] - 2026-12-18

### Added

- Integrated terminal drawer in threads and
  agent pages (\`Ctrl+J\`).
- Project channels with \`@Agent\` routing.

### Fixed

- Permission changes sync open topics.

## 0.1.0 - 2026-12-14

### Added

- Initial desktop app and service.

[Unreleased]: https://example.com/compare/v0.4.0...HEAD
[0.4.0]: https://example.com/compare/v0.3.1...v0.4.0
`;

it('parses releases, merges wrapped bullets, skips empty Unreleased, and stops at links', () => {
  expect(parseChangelog(SAMPLE)).toEqual([
    {
      version: '0.4.0',
      date: '2026-12-18',
      sections: [
        {
          kind: 'Added',
          items: [
            'Integrated terminal drawer in threads and agent pages (`Ctrl+J`).',
            'Project channels with `@Agent` routing.',
          ],
        },
        {
          kind: 'Fixed',
          items: ['Permission changes sync open topics.'],
        },
      ],
    },
    {
      version: '0.1.0',
      date: '2026-12-14',
      sections: [
        {
          kind: 'Added',
          items: ['Initial desktop app and service.'],
        },
      ],
    },
  ]);
});

it('keeps Unreleased when it has entries and strips empty subsections', () => {
  const parsed = parseChangelog(
    '## [Unreleased]\n\n### Added\n\n### Fixed\n\n- Fresh work\nwith lazy wrap.\n'
  );
  expect(parsed).toHaveLength(1);
  expect(parsed[0]).toEqual({
    version: 'Unreleased',
    sections: [{ kind: 'Fixed', items: ['Fresh work with lazy wrap.'] }],
  });
});

it('parses the repository CHANGELOG.md cleanly without empty sections', () => {
  const raw = readFileSync(
    resolve(import.meta.dirname, '../../../../../CHANGELOG.md'),
    'utf8'
  );
  const parsed = parseChangelog(raw);
  expect(parsed.some((r) => r.version === '0.4.0')).toBe(true);
  expect(parsed.some((r) => r.version === '0.1.0')).toBe(true);
  for (const r of parsed) {
    expect(r.sections.length).toBeGreaterThan(0);
    for (const s of r.sections) expect(s.items.length).toBeGreaterThan(0);
  }
  const v030 = parsed.find((r) => r.version === '0.3.0');
  expect(
    v030?.sections
      .flatMap((s) => s.items)
      .some((i) => i.includes('`agent-kit agent pause`'))
  ).toBe(true);
});
