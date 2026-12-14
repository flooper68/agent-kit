import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import type { UsageCost } from '@agent-kit/protocol';
import { asObject } from './format.ts';
import { LONG, type Total } from './store.ts';

// What the tokens would cost at the prices of a public list. The list is
// downloaded as it is for everybody, so it tells nobody anything about the
// person, the machine or the models in use. Its content is checked: only
// numbers of known fields are kept.

export const PRICE_LIST =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const DAY_MS = 86_400_000;
/** After a try that failed. */
const AGAIN_MS = 3_600_000;
const TIMEOUT_MS = 30_000;
const LARGEST = 20_000_000;
/** Dollars for one token. More than this is a mistake in the list. */
const HIGHEST = 0.01;
/** A list with less is not the one we know. */
const FEWEST = 50;

const PROVIDERS = ['anthropic', 'openai', 'gemini'];
const FIELD =
  /^(input_cost_per_token|output_cost_per_token|cache_read_input_token_cost|cache_creation_input_token_cost(_above_1hr)?)(_above_\d+k_tokens)?(_priority)?$/;

/** The prices of one model, with the names of the list. */
type Prices = Record<string, number>;
interface Kept {
  /** When the list was downloaded, and when we tried last. */
  at: number | null;
  triedAt: number;
  models: Record<string, Prices>;
}

/** The part of the list that we need, or null when it is something else. */
export function checkList(text: string) {
  let list;
  try {
    list = asObject(JSON.parse(text));
  } catch {
    return null;
  }
  const models: Kept['models'] = {};
  for (const [name, value] of Object.entries(list ?? {})) {
    const entry = asObject(value);
    const provider = String(entry?.litellm_provider);
    if (!entry || !PROVIDERS.includes(provider)) continue;
    const prices: Prices = {};
    for (const [field, price] of Object.entries(entry))
      if (FIELD.test(field)) {
        if (typeof price !== 'number' || !(price >= 0 && price <= HIGHEST))
          continue;
        prices[field] = price;
      }
    const times = asObject(entry.provider_specific_entry)?.fast;
    if (typeof times === 'number' && times >= 1 && times <= 100)
      prices.fast = times;
    if (
      prices.input_cost_per_token !== undefined &&
      prices.output_cost_per_token !== undefined
    )
      models[`${provider}/${name.replace(/^.*\//, '')}`] = prices;
  }
  return Object.keys(models).length < FEWEST ? null : models;
}

function readKept(path: string): Kept {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Kept;
  } catch {
    return { at: null, triedAt: 0, models: {} };
  }
}

/** Downloads the list when the one here is a day old. The old one stays until
 * a new one is good. */
export async function renewPrices(path: string, url: string) {
  const kept = readKept(path);
  const now = Date.now();
  if (now - (kept.at ?? 0) < DAY_MS || now - kept.triedAt < AGAIN_MS) return;
  const keep = (next: Kept) => {
    writeFileSync(`${path}.new`, JSON.stringify(next));
    renameSync(`${path}.new`, path);
  };
  keep({ ...kept, triedAt: now });
  try {
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok || !response.body) return;
    const pieces: Uint8Array[] = [];
    let size = 0;
    for await (const piece of response.body) {
      size += piece.length;
      if (size > LARGEST) return;
      pieces.push(piece);
    }
    const models = checkList(Buffer.concat(pieces).toString('utf8'));
    if (models) keep({ at: now, triedAt: now, models });
  } catch {
    // Without a network the last list is good enough.
  }
}

/** Their names in the list have no date and no size of the context. */
const nameOf = (model: string) =>
  model.replace(/\[.*\]$/, '').replace(/^models\//, '');
const providerOf = (name: string) =>
  name.startsWith('claude-')
    ? 'anthropic'
    : name.startsWith('gemini-')
      ? 'gemini'
      : 'openai';

/** Null when one of the prices that it needs is not in the list. */
export function costOf(
  models: Record<string, Prices>,
  total: Total
): UsageCost | null {
  const name = nameOf(total.model);
  const id = `${providerOf(name)}/${name}`;
  const prices = models[id] ?? models[id.replace(/-\d{8}$/, '')];
  if (!prices) return null;
  const limits = Object.keys(prices).flatMap(
    (field) => /_above_(\d+)k_tokens/.exec(field)?.[1] ?? []
  );
  // We did not keep apart what is longer than this limit.
  if (limits.some((limit) => !LONG.includes(Number(limit) * 1000))) return null;
  const over = Math.max(
    0,
    ...limits.map(Number).filter((limit) => limit * 1000 <= total.long)
  );
  const fast = total.speed === 'fast';
  const usual = (field: string) =>
    prices[`${field}_above_${over}k_tokens`] ?? prices[field];
  const price = (field: string) => {
    if (!fast) return usual(field);
    if (prices.fast) return (usual(field) ?? NaN) * prices.fast;
    // OpenAI answers long requests at the usual speed and price, unless the
    // list has another.
    const long = over
      ? (prices[`${field}_above_${over}k_tokens_priority`] ??
        prices[`${field}_above_${over}k_tokens`])
      : undefined;
    return long ?? prices[`${field}_priority`];
  };
  const of = (tokens: number, price: number | undefined) =>
    tokens === 0 ? 0 : price === undefined ? NaN : tokens * price;
  const input = price('input_cost_per_token');
  const cost = {
    input: of(total.input, input),
    // Without a price of its own it costs the same as other input.
    cached: of(total.cached, price('cache_read_input_token_cost') ?? input),
    written:
      of(total.written, price('cache_creation_input_token_cost')) +
      of(
        total.written_hour,
        price('cache_creation_input_token_cost_above_1hr')
      ),
    output: of(total.output, price('output_cost_per_token')),
  };
  const throughCache = total.cached + total.written + total.written_hour;
  const saved = of(throughCache, input) - cost.cached - cost.written;
  return Object.values(cost).some(Number.isNaN) || Number.isNaN(saved)
    ? null
    : { ...cost, saved };
}

/** Reads the kept list again only when it changed. */
export function openPrices(path: string) {
  let seen = '';
  let kept: Kept = { at: null, triedAt: 0, models: {} };
  return () => {
    const file = statSync(path, { throwIfNoEntry: false });
    // On Linux two files written shortly after each other can have one time.
    const now = file ? `${file.ino} ${file.mtimeMs}` : '';
    if (now !== seen) {
      seen = now;
      kept = readKept(path);
    }
    return kept;
  };
}
