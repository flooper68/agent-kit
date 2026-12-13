// Disposable recording host. No production config, mail, model or GitHub binding.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const web = join(root, 'platform/apps/web');
const built = join(web, 'dist');
const original = JSON.parse(
  readFileSync(join(built, 'server/wrangler.json'), 'utf8')
);
const port = Number(process.env.FILM_PORT || 8896);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('Invalid FILM_PORT');
const tmp = join(root, 'apps/web/tmp');
mkdirSync(tmp, { recursive: true });
const home = mkdtempSync(join(tmp, 'film-state-'));
const server = join(home, 'server');
const output = (file, content) =>
  writeFileSync(join(server, file), content, { mode: 0o600 });
cpSync(join(built, 'client'), join(home, 'client'), { recursive: true });
cpSync(join(built, 'server'), server, {
  recursive: true,
  filter: (src) => !src.split('/').at(-1).startsWith('.'),
});
const url = 'http://127.0.0.1:' + port;
const local = {
  name: 'film-web',
  main: original.main,
  compatibility_date: original.compatibility_date,
  compatibility_flags: original.compatibility_flags,
  assets: { binding: 'ASSETS', directory: '../client' },
  no_bundle: original.no_bundle,
  rules: original.rules,
  find_additional_modules: original.find_additional_modules,
  vars: { APP_URL: url, EMAIL_FROM: 'agent@example.test' },
  send_email: [{ name: 'EMAIL' }],
  services: [{ binding: 'COMPUTE', service: 'film-compute' }],
  queues: {
    producers: [{ binding: 'APP_QUEUE', queue: 'film-queue' }],
    consumers: [{ queue: 'film-queue', max_batch_timeout: 1 }],
  },
  d1_databases: [
    {
      binding: 'DB',
      database_name: 'film-local',
      database_id: '00000000-0000-0000-0000-000000000117',
      migrations_dir: join(root, 'platform/packages/features/migrations'),
    },
  ],
  r2_buckets: [{ binding: 'FILES', bucket_name: 'film-local' }],
  ratelimits: [
    {
      name: 'RL_AUTH_IP',
      namespace_id: '12345',
      simple: { limit: 30, period: 60 },
    },
  ],
  version_metadata: { binding: 'CF_VERSION_METADATA' },
};
output('film.json', JSON.stringify(local));
output(
  '.dev.vars',
  'BETTER_AUTH_SECRET=' + randomBytes(40).toString('hex') + '\n'
);
output(
  'compute.json',
  JSON.stringify({
    name: 'film-compute',
    main: 'fixture.mjs',
    services: [
      { binding: 'CHAT_TOOLS', service: 'film-web', entrypoint: 'ChatTools' },
    ],
    compatibility_date: local.compatibility_date,
  })
);
cpSync(
  join(root, 'apps/web/media/film/fixture.mjs'),
  join(server, 'fixture.mjs')
);
const wrangler = join(web, 'node_modules/.bin/wrangler');
const cfg = ['--config', join(server, 'film.json')];
const args = ['--local', '--persist-to', join(home, 'state'), ...cfg];
const options = { cwd: server, stdio: 'inherit' };
execFileSync(wrangler, ['d1', 'migrations', 'apply', 'DB', ...args], {
  ...options,
  stdio: ['ignore', 'ignore', 'inherit'],
});
execFileSync(
  wrangler,
  [
    'd1',
    'execute',
    'DB',
    ...args,
    '--command',
    "INSERT INTO user(id,name,email,email_verified) VALUES('owner','Demo owner','owner@example.test',1); INSERT INTO user_credentials VALUES('9f7d0084-9f35-410a-83e4-7ff1181ef501','owner','claude','default','AK_OWNER_CLAUDE_DEMO',4102444800000,1,1,NULL)",
  ],
  options
);
const child = spawn(
  wrangler,
  [
    'dev',
    ...args,
    '-c',
    'compute.json',
    '--port',
    String(port),
    '--ip',
    '127.0.0.1',
  ],
  options
);
child.once('exit', (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => child.kill(signal));
writeFileSync(
  join(tmp, 'film-mail-' + port),
  join(server, '.wrangler/tmp/email'),
  { mode: 0o600 }
);
