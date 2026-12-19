import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { generateCa } from './x509.ts';

// Host-only secret store for Elastic & Managed Machines (`elastic-secrets.json`,
// mode 0o600). Real API keys, Claude setup tokens, DAM egress credentials, and
// pool CA private keys live ONLY here and are never returned to the UI or passed
// directly into container env vars when DAM injection is enabled.

interface ElasticSecretsData {
  /** User-supplied secrets referenced by `secretKey` (`machineId:key` or global key). */
  secrets: Record<string, string>;
  /** Per-pool proxy credentials & root CA cert/key pair. */
  pools: Record<
    string,
    {
      proxyUser: string;
      proxyPassword: string;
      adminToken: string;
      caCertPem: string;
      caKeyPem: string;
    }
  >;
}

const EMPTY: ElasticSecretsData = { secrets: {}, pools: {} };

export type ElasticSecrets = ReturnType<typeof createElasticSecrets>;

export function createElasticSecrets(deps: {
  home: string;
  registerHidden: (value: string) => void;
  log?: (line: string) => void;
}) {
  const file = join(deps.home, 'elastic-secrets.json');

  const load = (): ElasticSecretsData => {
    if (!existsSync(file)) return { secrets: {}, pools: {} };
    try {
      const parsed = JSON.parse(
        readFileSync(file, 'utf8')
      ) as Partial<ElasticSecretsData>;
      return {
        secrets:
          parsed.secrets && typeof parsed.secrets === 'object'
            ? { ...parsed.secrets }
            : {},
        pools:
          parsed.pools && typeof parsed.pools === 'object'
            ? { ...parsed.pools }
            : {},
      };
    } catch {
      deps.log?.('elastic-secrets.json could not be parsed; starting empty.');
      return { ...EMPTY, secrets: {}, pools: {} };
    }
  };

  const data = load();

  const registerAll = () => {
    for (const v of Object.values(data.secrets)) deps.registerHidden(v);
    for (const p of Object.values(data.pools)) {
      deps.registerHidden(p.proxyPassword);
      deps.registerHidden(p.adminToken);
      deps.registerHidden(p.caKeyPem);
    }
  };
  registerAll();

  const save = () => {
    const tmp = `${file}.new`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Ignore on platforms without POSIX chmod.
    }
    renameSync(tmp, file);
  };

  return {
    get(key: string): string | undefined {
      return data.secrets[key];
    },
    has(key: string): boolean {
      return Boolean(data.secrets[key]);
    },
    set(key: string, value: string | null) {
      if (value === null || value === '') {
        delete data.secrets[key];
      } else {
        data.secrets[key] = value;
        deps.registerHidden(value);
      }
      save();
    },
    setMany(entries: Record<string, string | null | undefined>) {
      let changed = false;
      for (const [k, v] of Object.entries(entries)) {
        if (v === undefined) continue;
        if (v === null || v === '') {
          if (k in data.secrets) {
            delete data.secrets[k];
            changed = true;
          }
        } else {
          data.secrets[k] = v;
          deps.registerHidden(v);
          changed = true;
        }
      }
      if (changed) save();
    },
    keys(): string[] {
      return Object.keys(data.secrets);
    },
    snapshotForKeys(keys: string[]): Record<string, string> {
      const out: Record<string, string> = {};
      for (const k of keys) {
        const v = data.secrets[k];
        if (v) out[k] = v;
      }
      return out;
    },
    ensurePool(poolId: string) {
      let pool = data.pools[poolId];
      if (!pool) {
        const ca = generateCa(`Agent Kit Elastic CA (${poolId})`);
        pool = {
          proxyUser: poolId,
          proxyPassword: randomBytes(24).toString('hex'),
          adminToken: randomBytes(32).toString('hex'),
          caCertPem: ca.certPem,
          caKeyPem: ca.keyPem,
        };
        data.pools[poolId] = pool;
        deps.registerHidden(pool.proxyPassword);
        deps.registerHidden(pool.adminToken);
        deps.registerHidden(pool.caKeyPem);
        save();
      }
      return { ...pool };
    },
    removePool(poolId: string) {
      let changed = false;
      if (poolId in data.pools) {
        delete data.pools[poolId];
        changed = true;
      }
      const prefix = `${poolId}:`;
      for (const k of Object.keys(data.secrets)) {
        if (k.startsWith(prefix)) {
          delete data.secrets[k];
          changed = true;
        }
      }
      if (changed) save();
    },
  };
}
