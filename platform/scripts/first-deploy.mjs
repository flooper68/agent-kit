// Initial release only. Leave existing production secrets in place on all later deploys.
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('../apps/web/', import.meta.url)));
const config = JSON.parse(readFileSync('dist/server/wrangler.json', 'utf8'));
if (
  config.name !== 'agent-kit-production' ||
  config.workers_dev !== false ||
  config.preview_urls !== false ||
  config.routes.length !== 1 ||
  config.routes[0].pattern !== 'agent-kit.flooper.me' ||
  !config.routes[0].custom_domain ||
  config.vars.APP_URL !== 'https://agent-kit.flooper.me' ||
  config.d1_databases[0].database_name !== 'agent-kit-production' ||
  'BETTER_AUTH_SECRET' in config.vars
)
  throw new Error('Review deployment configuration');
const wrangler = './node_modules/.bin/wrangler';
const exists = spawnSync(
  wrangler,
  ['deployments', 'list', '--name', config.name, '--json'],
  { encoding: 'utf8' }
);
if (exists.status === 0 || !/10007/.test(exists.stderr + exists.stdout))
  throw new Error(
    'Could not confirm a new Worker. Use normal deploy for existing Workers.'
  );
const dir = mkdtempSync(join(tmpdir(), 'ak-initial-'));
const path = join(dir, 'bindings.json');
try {
  writeFileSync(
    path,
    JSON.stringify({
      BETTER_AUTH_SECRET: randomBytes(48).toString('base64url'),
    }),
    { mode: 0o600, flag: 'wx' }
  );
  const result = spawnSync(wrangler, ['deploy', '--secrets-file', path], {
    stdio: 'inherit',
  });
  process.exitCode = result.status ?? 1;
} finally {
  unlinkSync(path);
  rmdirSync(dir);
}
