import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claudeProjectSlug,
  isAllowedSessionPath,
  packClaudeSession,
  unpackClaudeSession,
} from './session-bundle.ts';

const UUID = '11111111-2222-3333-4444-555555555555';
const dirs: string[] = [];

const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ak-sb-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('session-bundle', () => {
  it('encodes Claude project slugs matching Claude Code', () => {
    expect(claudeProjectSlug('/workspace')).toBe('-workspace');
    expect(claudeProjectSlug('/home/node/my.app/src')).toBe(
      '-home-node-my-app-src'
    );
  });

  it('validates allowed session paths strictly', () => {
    expect(isAllowedSessionPath(`${UUID}.jsonl`, UUID)).toBe(true);
    expect(isAllowedSessionPath(`${UUID}/subagents/a.jsonl`, UUID)).toBe(true);
    expect(isAllowedSessionPath(`${UUID}/tool-results/r1.txt`, UUID)).toBe(
      true
    );

    expect(isAllowedSessionPath('../evil.jsonl', UUID)).toBe(false);
    expect(isAllowedSessionPath(`${UUID}/../evil.jsonl`, UUID)).toBe(false);
    expect(isAllowedSessionPath('/etc/passwd', UUID)).toBe(false);
    expect(isAllowedSessionPath(`${UUID}/other/file.txt`, UUID)).toBe(false);
    expect(isAllowedSessionPath(`${UUID}.jsonl\0.txt`, UUID)).toBe(false);
  });

  it('packs and unpacks .jsonl, subagents, and tool-results while ignoring symlinks', () => {
    const src = makeDir();
    const dst = makeDir();
    writeFileSync(join(src, `${UUID}.jsonl`), '{"type":"user","text":"hi"}\n');
    mkdirSync(join(src, UUID, 'subagents'), { recursive: true });
    mkdirSync(join(src, UUID, 'tool-results'), { recursive: true });
    writeFileSync(join(src, UUID, 'subagents', 'sub1.jsonl'), '{"sub":1}\n');
    writeFileSync(join(src, UUID, 'tool-results', 'out.txt'), 'tool output');
    // Plant a symlink inside tool-results pointing outside; pack must ignore it.
    symlinkSync('/etc/hosts', join(src, UUID, 'tool-results', 'leak.txt'));

    const packed = packClaudeSession(src, UUID);
    expect(packed).not.toBeNull();

    const result = unpackClaudeSession(packed!, dst, UUID);
    expect(result.files.sort()).toEqual([
      `${UUID}.jsonl`,
      `${UUID}/subagents/sub1.jsonl`,
      `${UUID}/tool-results/out.txt`,
    ]);
    expect(readFileSync(join(dst, `${UUID}.jsonl`), 'utf8')).toContain('"hi"');
    expect(
      readFileSync(join(dst, UUID, 'tool-results', 'out.txt'), 'utf8')
    ).toBe('tool output');
    expect(existsSync(join(dst, UUID, 'tool-results', 'leak.txt'))).toBe(false);
  });

  it('rejects hostile Zip-Slip bundles without corrupting existing session data', () => {
    const dst = makeDir();
    writeFileSync(join(dst, `${UUID}.jsonl`), '{"good":true}\n');

    const magic = Buffer.from('AKSB01\0\0', 'ascii');
    const count = Buffer.alloc(4);
    count.writeUInt32BE(1, 0);
    const data = Buffer.from('pwned', 'utf8');
    const header = Buffer.from(
      JSON.stringify({ path: '../authorized_keys', size: data.byteLength }),
      'utf8'
    );
    const len = Buffer.alloc(4);
    len.writeUInt32BE(header.byteLength, 0);
    const hostile = gzipSync(Buffer.concat([magic, count, len, header, data]));

    expect(() => unpackClaudeSession(hostile, dst, UUID)).toThrow(
      /Disallowed path/
    );
    expect(readFileSync(join(dst, `${UUID}.jsonl`), 'utf8')).toBe(
      '{"good":true}\n'
    );
  });

  it('rejects duplicate entry paths in a bundle and skips FIFOs without hanging', () => {
    const dst = makeDir();
    const magic = Buffer.from('AKSB01\0\0', 'ascii');
    const count = Buffer.alloc(4);
    count.writeUInt32BE(2, 0);
    const data = Buffer.from('x', 'utf8');
    const header = Buffer.from(
      JSON.stringify({ path: `${UUID}.jsonl`, size: data.byteLength }),
      'utf8'
    );
    const len = Buffer.alloc(4);
    len.writeUInt32BE(header.byteLength, 0);
    const dup = gzipSync(
      Buffer.concat([magic, count, len, header, data, len, header, data])
    );
    expect(() => unpackClaudeSession(dup, dst, UUID)).toThrow(
      /Disallowed path/
    );

    if (process.platform !== 'win32') {
      const src = makeDir();
      writeFileSync(join(src, `${UUID}.jsonl`), '{"ok":1}\n');
      mkdirSync(join(src, UUID, 'tool-results'), { recursive: true });
      execFileSync('mkfifo', [join(src, UUID, 'tool-results', 'hang.pipe')]);
      const packed = packClaudeSession(src, UUID);
      expect(packed).not.toBeNull();
      const unpacked = unpackClaudeSession(packed!, makeDir(), UUID);
      expect(unpacked.files).toEqual([`${UUID}.jsonl`]);
    }
  });
});
