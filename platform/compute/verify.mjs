import { createHash } from 'node:crypto';
import { writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const cases = [
  { event: 'checkout-1', total: 120 },
  { event: 'checkout-1', total: 120 },
  { event: 'checkout-2', total: 80 },
];
const unique = new Map(cases.map((item) => [item.event, item.total]));
const total = [...unique.values()].reduce((a, b) => a + b, 0);
assert.equal(total, 200);
const file = join(tmpdir(), 'verified.json');
writeFileSync(file, JSON.stringify({ unique: unique.size, total }));
console.log(
  JSON.stringify({
    os: process.platform,
    arch: process.arch,
    checks: 2,
    digest: createHash('sha256').update(readFileSync(file)).digest('hex'),
  })
);
