import { expect, it } from 'vitest';
import { placeholder } from './main.ts';

it('loads the shared protocol', () =>
  expect(placeholder).toContain('protocol 1'));
