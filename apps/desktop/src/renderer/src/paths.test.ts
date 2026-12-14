import { expect, it } from 'vitest';
import { pathInCode, pathOfLink, wholePath } from './paths.ts';

it.each([
  ['/a/b', '/a/b'],
  ['~/a', '~/a'],
  ['./a', './a'],
  ['a/b.ts', 'a/b.ts'],
  ['notes.md', 'notes.md'],
  ['../my%20notes.md', '../my notes.md'],
  ['100%.md', '100%.md'],
  ['file:///a/b%20c.md', '/a/b c.md'],
  ['file://localhost/a/b', '/a/b'],
  ['src/list.ts:12', 'src/list.ts'],
  ['notes.ts:12:3', 'notes.ts'],
  ['notes.ts#L12', 'notes.ts'],
  ['/a/b.ts#L12-L20', '/a/b.ts'],
  // No files.
  ['https://example.com/a.ts', null],
  ['mailto:anna@example.com', null],
  ['javascript:1', null],
  ['tel:123456', null],
  ['data:text/html,a/b.ts', null],
  ['//example.com/a', null],
  ['file://example.com/a', null],
  ['#below', null],
  ['', null],
] as const)('the link %s leads to %s', (target, path) =>
  expect(pathOfLink(target)).toBe(path)
);

it.each([
  ['src/list.ts', 'src/list.ts'],
  ['src/list.ts:12', 'src/list.ts'],
  ['src/list.ts:12-20', 'src/list.ts'],
  ['/etc/hosts', '/etc/hosts'],
  ['/readme.md', '/readme.md'],
  ['~/dev/shop', '~/dev/shop'],
  ['./run', './run'],
  ['../b/c.json', '../b/c.json'],
  ['packages/.env', 'packages/.env'],
  ['app/[id]/page.tsx', 'app/[id]/page.tsx'],
  ['/Users/anna/my notes.md', '/Users/anna/my notes.md'],
  ['music/a.mp3', 'music/a.mp3'],
  // Other code.
  ['npm run build', null],
  ['npm run src/build.ts', null],
  ['/usr/bin/env -S node.js', null],
  ['./gradlew build', null],
  ['and/or', null],
  ['list.ts', null],
  ['/help', null],
  ['@scope/parts', null],
  ['src/**/*.ts', null],
  ['https://example.com/a.ts', null],
  ['//example.com/a.ts', null],
  ['release/1.2', null],
  ['a/b.ts\nc/d.ts', null],
  ['/a/g.test(b.c)', null],
] as const)('the code %s is %s', (code, path) =>
  expect(pathInCode(code)).toBe(path)
);

it('makes whole paths', () => {
  expect(wholePath('/home/anna/shop', './docs/../a.md')).toBe(
    '/home/anna/shop/a.md'
  );
  expect(wholePath('/home/anna/shop', '/etc/hosts')).toBe('/etc/hosts');
  expect(wholePath('/home/anna/shop', '~/a')).toBe('~/a');
});
