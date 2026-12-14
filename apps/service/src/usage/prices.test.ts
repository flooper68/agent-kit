import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { checkList, costOf, openPrices, renewPrices } from './prices.ts';
import type { Total } from './store.ts';

// Invented prices in the shape of the public list.

const M = 1e-6;
const claude = {
  litellm_provider: 'anthropic',
  input_cost_per_token: 10 * M,
  output_cost_per_token: 50 * M,
  cache_read_input_token_cost: 1 * M,
  cache_creation_input_token_cost: 12 * M,
  cache_creation_input_token_cost_above_1hr: 20 * M,
  provider_specific_entry: { fast: 2 },
  source: 'some text',
};
const gpt = {
  litellm_provider: 'openai',
  input_cost_per_token: 4 * M,
  input_cost_per_token_above_272k_tokens: 8 * M,
  input_cost_per_token_priority: 6 * M,
  output_cost_per_token: 20 * M,
  output_cost_per_token_above_272k_tokens: 30 * M,
  output_cost_per_token_priority: 40 * M,
};
const others = Object.fromEntries(
  Array.from({ length: 60 }, (_, i) => [`gpt-${i}`, gpt])
);
const list = (more: object = {}) =>
  JSON.stringify({ 'claude-a-1': claude, 'gpt-b': gpt, ...others, ...more });

const total = (change: Partial<Total>): Total => ({
  slot: 0,
  kind: 'claude',
  model: 'claude-a-1',
  speed: 'standard',
  long: 0,
  input: 0,
  cached: 0,
  written: 0,
  written_hour: 0,
  output: 0,
  ...change,
});

it('has a price for each kind of tokens', () => {
  const models = checkList(list())!;
  const all = {
    input: 1e6,
    cached: 1e6,
    written: 1e6,
    written_hour: 1e6,
    output: 1e6,
  };
  expect(costOf(models, total(all))).toEqual({
    input: expect.closeTo(10),
    cached: expect.closeTo(1),
    written: expect.closeTo(32),
    output: expect.closeTo(50),
    // Three millions without a cache are 30.
    saved: expect.closeTo(-3),
  });
  expect(costOf(models, total({ ...all, speed: 'fast' }))).toMatchObject({
    input: expect.closeTo(20),
    written: expect.closeTo(64),
  });
  // An unknown speed is counted as the usual one.
  expect(
    costOf(models, total({ input: 1e6, speed: 'unknown' }))!.input
  ).toBeCloseTo(10);
});

it('has other prices for long requests and for the fast mode', () => {
  const models = checkList(list())!;
  const cost = (change: Partial<Total>) =>
    costOf(
      models,
      total({ model: 'gpt-b', input: 1e6, output: 1e6, ...change })
    );
  expect(cost({ long: 200_000 })!.input).toBeCloseTo(4);
  expect(cost({ long: 272_000 })).toMatchObject({
    input: expect.closeTo(8),
    output: expect.closeTo(30),
  });
  expect(cost({ speed: 'fast' })!.input).toBeCloseTo(6);
  expect(cost({ speed: 'fast', long: 272_000 })!.input).toBeCloseTo(8);
  // Input from the cache has no price of its own here.
  expect(cost({ cached: 1e6 })!.cached).toBeCloseTo(4);
});

it('does not guess a price', () => {
  const models = checkList(
    list({
      'claude-slow': { ...claude, provider_specific_entry: {} },
      'gpt-other': {
        ...gpt,
        input_cost_per_token_above_300k_tokens: 1 * M,
      },
    })
  )!;
  const cost = (model: string, change: Partial<Total> = {}) =>
    costOf(models, total({ model, input: 1, ...change }));
  expect(cost('claude-new')).toBeNull();
  expect(cost('')).toBeNull();
  expect(cost('claude-slow')).not.toBeNull();
  expect(cost('claude-slow', { speed: 'fast' })).toBeNull();
  // We did not keep apart what is over 300,000.
  expect(cost('gpt-other')).toBeNull();
  // Nothing was said about writing to the cache.
  expect(cost('gpt-b', { written: 1 })).toBeNull();
  expect(cost('claude-a-1-20260101')).not.toBeNull();
});

it('takes only checked numbers of the list', () => {
  expect(checkList('<html>')).toBeNull();
  expect(checkList('[]')).toBeNull();
  expect(checkList(JSON.stringify({ 'claude-a-1': claude }))).toBeNull();
  const models = checkList(
    list({
      'gpt-text': { ...gpt, input_cost_per_token: '1' },
      'gpt-minus': { ...gpt, output_cost_per_token: -1 },
      'gpt-much': { ...gpt, output_cost_per_token: 1 },
      'gpt-elsewhere': { ...gpt, litellm_provider: 'azure' },
    })
  )!;
  expect(Object.keys(models)).toHaveLength(62);
  expect(JSON.stringify(models)).not.toContain('some text');
});

let folder: string;
let server: Server;
let asked: string[];
let answer: string;
let url: string;
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'agent-kit-prices-'));
  asked = [];
  server = createServer((req, res) => {
    asked.push(JSON.stringify([req.url, req.headers]));
    res.end(answer);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/list.json`;
});
afterEach(() => {
  server.close();
  rmSync(folder, { recursive: true, force: true });
});

it('downloads the list once a day, and keeps the last good one', async () => {
  const path = join(folder, 'prices.json');
  const prices = openPrices(path);
  expect(prices().at).toBeNull();
  answer = list();
  await renewPrices(path, url);
  await renewPrices(path, url);
  expect(asked).toHaveLength(1);
  // Nothing about the models or the machine.
  expect(asked[0]).not.toMatch(/claude|gpt|agent-kit/i);
  const { at, models } = prices();
  expect(at).toBeGreaterThan(Date.now() - 60_000);
  expect(models['anthropic/claude-a-1']).toBeDefined();

  const old = JSON.parse(readFileSync(path, 'utf8')) as object;
  const age = (hours: number) => Date.now() - hours * 3_600_000;
  const before = { ...old, at: age(25), triedAt: age(25) };
  writeFileSync(path, JSON.stringify(before));
  answer = 'Not found';
  await renewPrices(path, url);
  expect(asked).toHaveLength(2);
  expect(prices()).toMatchObject({ at: before.at, models });
  // Not again at once.
  await renewPrices(path, url);
  expect(asked).toHaveLength(2);
  server.close();
  writeFileSync(path, JSON.stringify({ ...before, triedAt: age(2) }));
  await renewPrices(path, url);
  expect(prices()).toMatchObject({ at: before.at, models });
});
