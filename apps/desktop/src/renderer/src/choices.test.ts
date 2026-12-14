import { expect, it } from 'vitest';
import type { AgentInfo } from '@agent-kit/protocol';
import { fitting, type Choices } from './choices.ts';

const agent: Pick<AgentInfo, 'models' | 'permissions'> = {
  models: [
    { id: 'default', name: 'Default', efforts: ['low', 'high'] },
    { id: 'small', name: 'Small', efforts: ['low'] },
  ],
  permissions: ['ask', 'full'],
};
const fit = (change: Partial<Choices>, to = agent) =>
  fitting(to, { model: null, effort: null, permission: 'ask', ...change });

it('keeps earlier choices as far as the agent has them', () => {
  expect(fit({ model: 'small', effort: 'low', permission: 'full' })).toEqual({
    model: 'small',
    effort: 'low',
    permission: 'full',
  });
  expect(fit({ model: 'small', effort: 'high' }).effort).toBeNull();
  expect(fit({ effort: 'high' }).effort).toBe('high');
  expect(fit({ model: 'gone', effort: 'low', permission: 'auto' })).toEqual({
    model: null,
    effort: null,
    permission: 'ask',
  });
});

it('keeps all of them when the agent is not ready', () => {
  const last = { model: 'small', effort: 'low', permission: 'auto' } as const;
  expect(fit(last, { models: [], permissions: [] })).toEqual(last);
});
