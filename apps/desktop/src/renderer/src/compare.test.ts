import { describe, expect, it } from 'vitest';
import type { Provider } from '@agent-kit/protocol';
import { compare, shared } from './compare.ts';

const provider = (part: Partial<Provider> = {}): Provider => ({
  enabled: true,
  usage: true,
  args: '',
  variables: [],
  hiddenModels: [],
  ownModels: [],
  path: null,
  home: null,
  compactAfter: null,
  compactIdle: 'never',
  signIn: 'google',
  project: null,
  location: null,
  keySet: false,
  found: [{ id: 'small', name: 'Small', efforts: [] }],
  waits: false,
  ...part,
});
const lines = (from: Partial<Provider>, to: Partial<Provider>) =>
  compare('claude', provider(from), provider(to)).changes.map(
    ({ what, before, after }) => [what, before, after]
  );

describe('what a sync replaces', () => {
  it('names only what differs, with the old and the new value', () => {
    expect(
      lines(
        { args: '--chrome', hiddenModels: ['small', 'old'] },
        {
          enabled: false,
          compactAfter: 300_000,
          hiddenModels: ['old', 'small'],
        }
      )
    ).toEqual([
      [null, 'Off', 'On'],
      ['Auto-compact after', '300,000', 'Claude decides'],
      ['Launch arguments', 'none', '--chrome'],
    ]);
    expect(lines({ hiddenModels: ['small'] }, {})).toEqual([
      ['Hidden models', 'none', 'Small'],
    ]);
  });

  it('leaves out what belongs to one machine', () => {
    const own = {
      path: '/opt/claude',
      home: '/data/claude',
      keySet: true,
      waits: true,
      found: [],
    };
    expect(lines(own, {})).toEqual([]);
    const sent = shared(
      provider({
        ...own,
        variables: [
          { name: 'TOKEN', sensitive: true, set: true },
          { name: 'LEVEL', value: '1' },
        ],
      })
    );
    for (const field of Object.keys(own))
      expect(sent).not.toHaveProperty(field);
    expect(sent.variables).toEqual([
      { name: 'TOKEN', sensitive: true },
      { name: 'LEVEL', value: '1' },
    ]);
  });

  it('never removes or replaces a sensitive variable', () => {
    const { changes, kept } = compare(
      'claude',
      provider({ variables: [{ name: 'SAME', value: 'plain' }] }),
      provider({
        variables: [
          { name: 'SAME', sensitive: true, set: true },
          { name: 'ONLY_THERE', sensitive: true, set: true },
        ],
      })
    );
    expect(changes).toEqual([]);
    expect(kept).toEqual(['SAME']);
  });

  it('says what happens to variables', () => {
    const secret = { name: 'TOKEN', sensitive: true, set: true };
    expect(
      lines(
        { variables: [secret, { name: 'LEVEL', value: '2' }] },
        {
          variables: [
            { name: 'LEVEL', value: '1' },
            { name: 'OLD', value: 'x' },
          ],
        }
      )
    ).toEqual([
      ['TOKEN', undefined, 'Added, you type its value there'],
      ['LEVEL', '1', '2'],
      ['OLD', 'x', 'Removed'],
    ]);
    expect(
      lines(
        { variables: [secret] },
        { variables: [{ name: 'TOKEN', value: 'here' }] }
      )
    ).toEqual([['TOKEN', undefined, 'Hidden, keeps its value there']]);
    expect(
      lines({ variables: [secret] }, { variables: [{ ...secret, set: false }] })
    ).toEqual([]);
  });
});
