import { expect, it } from 'vitest';
import { wayOf } from './kinds.ts';

const file = { folder: false, runs: false };

it.each([
  ['/a/plan.md', 'own'],
  ['/a/report.PDF', 'own'],
  ['/a/page.html', 'own'],
  ['/a/list.ts', 'own'],
  ['/a/run.sh', 'editor'],
  ['/a/import.PY', 'editor'],
  ['/a/Makefile', 'editor'],
  ['/a/.gitignore', 'editor'],
  ['/a/setup.command', 'show'],
  ['/a/Setup.PKG', 'show'],
  ['/a/tool.jar', 'show'],
  ['/a/site.webloc', 'show'],
  ['/a/report.pdf.exe', 'show'],
] as const)('%s: %s', (path, way) => expect(wayOf(path, file)).toBe(way));

it('never opens what may run', () => {
  expect(wayOf('/a/server', { folder: false, runs: true })).toBe('show');
  // Files on some disks may all run.
  expect(wayOf('/a/plan.md', { folder: false, runs: true })).toBe('own');
});

it('opens a folder, but not a program that is one', () => {
  expect(wayOf('/a/docs', { folder: true, runs: true })).toBe('own');
  expect(wayOf('/a/site.old', { folder: true, runs: true })).toBe('own');
  expect(wayOf('/a/Tool.app', { folder: true, runs: true })).toBe('show');
});
