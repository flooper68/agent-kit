import { createDatabase, type Database } from '@agent-kit/features';

import type { AppEnv } from './env';

/** Per-isolate cache: the `env` from `cloudflare:workers` is stable for the isolate's lifetime. */
let cache: { readonly d1: D1Database; readonly db: Database } | undefined;

export function getDb(env: Pick<AppEnv, 'DB'>): Database {
  if (!cache || cache.d1 !== env.DB) {
    cache = { d1: env.DB, db: createDatabase(env.DB) };
  }
  return cache.db;
}
