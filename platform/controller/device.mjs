import {
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  createHash,
  randomUUID,
  sign,
} from 'node:crypto';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

import { homedir } from 'node:os';

const origin = process.env.AK_LOCAL_TEST || 'https://agent-kit.flooper.me';
const test = /^http:\/\/127\.0\.0\.1:\d+$/.test(origin);
if (!test && origin !== 'https://agent-kit.flooper.me')
  throw new Error('Unsupported controller origin');
const action = process.argv[2];
const dir = test ? process.env.AK_TEST_DIR : join(homedir(), '.agent-kit');
if (!dir) throw new Error('Test directory required');
const file = join(dir, test ? 'fixture-key.pem' : 'controller.pem');
if (action === 'init' && !existsSync(file)) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), {
    mode: 0o600,
    flag: 'wx',
  });
}
if (!existsSync(file) || (statSync(file).mode & 0o077) !== 0)
  throw new Error('Run init first. Keep key permissions at 0600.');
const privateKey = createPrivateKey(readFileSync(file));
const publicKey = createPublicKey(privateKey).export({ format: 'jwk' }).x;
const device = createHash('sha256')
  .update(Buffer.from(publicKey, 'base64url'))
  .digest('hex')
  .slice(0, 24);

async function call(data) {
  const raw = JSON.stringify(data);
  const nonce = randomUUID(),
    at = Date.now().toString();
  const signature = sign(
    null,
    Buffer.from(['agent-kit-v1', device, at, nonce, raw].join('\n')),
    privateKey
  ).toString('base64url');
  const res = await fetch(origin + '/api/controller', {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      'x-device': device,
      'x-nonce': nonce,
      'x-at': at,
      'x-signature': signature,
    },
    body: raw,
    signal: AbortSignal.timeout(data.action === 'environment' ? 240000 : 15000),
  });
  if (!res.ok)
    throw new Error(
      'Controller request refused (' +
        res.status +
        '). Check the pairing, assignment and message state.'
    );
  return res.json();
}

export { call, dir, origin, test, publicKey, device };
