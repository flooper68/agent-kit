import { expect, it } from 'vitest';
import { PROTOCOL_VERSION } from './index.ts';

it('has a version number', () => expect(PROTOCOL_VERSION).toBe(2));
