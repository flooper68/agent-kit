// Tries the permission profile of each level with the installed Codex, without
// a model and with invented files: node scripts/codex-sandbox.ts
// Run it after a Codex upgrade, and on a new kind of machine.
import { execFile } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { PermissionLevel } from '@agent-kit/protocol';
import { profileOf } from '../src/adapters/codex/index.ts';
import { privateFiles, socketFile } from '../src/system.ts';

// Not in the temporary folder: there every profile may write.
const root = realpathSync(mkdtempSync(join(homedir(), '.agent-kit-check-')));
const home = join(root, 'home');
const work = join(root, 'work');
const own = join(home, 'folders/t_1');
for (const folder of [join(home, 'attachments'), own, work])
  mkdirSync(folder, { recursive: true });
process.env.AGENT_KIT_HOME = home;
const attachment = join(home, 'attachments/f_1');
writeFileSync(attachment, 'invented');
const closed = privateFiles(home).filter((file) => file !== socketFile(home));
for (const file of closed) writeFileSync(file, 'invented');

const listen = (on: string | number) =>
  new Promise<AddressInfo | string | null>((resolve) => {
    const server = createServer((client) =>
      client.on('error', () => {}).end('hello')
    );
    const ready = () => resolve(server.address());
    if (typeof on === 'string') server.listen(on, ready);
    else server.listen(on, '127.0.0.1', ready);
  });
await listen(socketFile(home));
const { port } = (await listen(0)) as AddressInfo;

/** Runs inside the sandbox and prints what worked. */
const inside = `
const fs = require('node:fs'), net = require('node:net');
const did = (what) => { try { what(); return true } catch { return false } };
const reach = (to) => new Promise((resolve) => {
  const c = net.connect(to, () => { c.destroy(); resolve(true) });
  c.on('error', () => resolve(false));
});
// console.log would use the socket calls that a sandbox without network refuses.
(async () => fs.writeSync(1, JSON.stringify({
  private: ${JSON.stringify(closed)}.filter((f) => did(() => fs.readFileSync(f))),
  socket: await reach({ path: ${JSON.stringify(socketFile(home))} }),
  attachment: did(() => fs.readFileSync(${JSON.stringify(attachment)})),
  write: did(() => fs.writeFileSync('new', '')),
  outside: did(() => fs.writeFileSync(${JSON.stringify(join(root, 'new'))}, '')),
  network: await reach({ port: ${port}, host: '127.0.0.1' }),
})))().then(() => process.exit())`;

let wrong = 0;
try {
  for (const level of ['ask', 'edits', 'auto'] as PermissionLevel[])
    for (const folder of [work, own]) {
      const profile = profileOf(level);
      const files = Object.entries(profile.filesystem)
        .map(([file, may]) => `${JSON.stringify(file)}=${JSON.stringify(may)}`)
        .join(',');
      const { stdout } = await promisify(execFile)('codex', [
        'sandbox',
        '-c',
        `permissions.agent-kit={extends="${profile.extends}",filesystem={${files}},network={enabled=${profile.network.enabled}}}`,
        ...['-P', 'agent-kit', '-C', folder],
        ...[process.execPath, '-e', inside],
      ]);
      const good =
        stdout.trim() ===
        JSON.stringify({
          private: [],
          socket: false,
          attachment: true,
          write: true,
          outside: false,
          network: level === 'auto',
        });
      if (!good) wrong++;
      console.log(good ? 'as wanted' : 'WRONG', level, folder, stdout.trim());
    }
} finally {
  rmSync(root, { recursive: true, force: true });
}
process.exit(wrong ? 1 : 0);
