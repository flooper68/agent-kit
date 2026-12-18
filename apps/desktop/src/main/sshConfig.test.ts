import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseSshConfigText,
  parseSshTarget,
  readSshConfigHosts,
} from './sshConfig.ts';

describe('parseSshConfigText', () => {
  it('parses host aliases, skips wildcards/negations, and preserves first-win values', () => {
    const hosts = parseSshConfigText(`
      # Global defaults (skipped)
      Host *
        ServerAliveInterval 60

      Host dev-vps staging-vps *.internal !excluded
        HostName 10.0.0.12
        User ubuntu
        Port 2222

      Host build-box
        HostName=build.example.net
        User="ci-runner"
        Port=2200

      Host dev-vps
        HostName 10.0.0.99

      Match host dev-vps
        User ignored
    `);
    expect(hosts).toEqual([
      { alias: 'dev-vps', hostName: '10.0.0.12', user: 'ubuntu', port: 2222 },
      {
        alias: 'staging-vps',
        hostName: '10.0.0.12',
        user: 'ubuntu',
        port: 2222,
      },
      {
        alias: 'build-box',
        hostName: 'build.example.net',
        user: 'ci-runner',
        port: 2200,
      },
    ]);
  });
});

describe('readSshConfigHosts', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('follows Include globs safely and ignores missing files', () => {
    dir = mkdtempSync(join(tmpdir(), 'ak-ssh-cfg-'));
    const sshDir = join(dir, '.ssh');
    mkdirSync(join(sshDir, 'config.d'), { recursive: true });
    writeFileSync(
      join(sshDir, 'config.d/01-work.conf'),
      'Host gpu-node\n  HostName 192.0.2.5\n  User worker\n'
    );
    writeFileSync(
      join(sshDir, 'config'),
      'Include config.d/*.conf\nInclude missing/*.conf\nHost home-box\n  HostName 192.0.2.10\n'
    );
    expect(readSshConfigHosts(join(sshDir, 'config'), dir)).toEqual([
      { alias: 'gpu-node', hostName: '192.0.2.5', user: 'worker' },
      { alias: 'home-box', hostName: '192.0.2.10' },
    ]);
    expect(readSshConfigHosts(join(sshDir, 'does-not-exist'), dir)).toEqual([]);

    // Cyclic includes terminate cleanly without infinite recursion.
    writeFileSync(join(sshDir, 'a.conf'), 'Include b.conf\nHost alpha\n');
    writeFileSync(join(sshDir, 'b.conf'), 'Include a.conf\nHost beta\n');
    expect(readSshConfigHosts(join(sshDir, 'a.conf'), dir)).toEqual([
      { alias: 'beta' },
      { alias: 'alpha' },
    ]);
  });
});

describe('parseSshTarget', () => {
  it('accepts aliases, user@host, custom ports, and bracketed IPv6 with zone IDs', () => {
    expect(parseSshTarget('dev-vps')).toEqual({
      destination: 'dev-vps',
      canonical: 'dev-vps',
    });
    expect(parseSshTarget('dev@192.0.2.5:2222')).toEqual({
      destination: 'dev@192.0.2.5',
      port: 2222,
      canonical: 'dev@192.0.2.5:2222',
    });
    expect(parseSshTarget('ssh://ops@box.example.com:2200')).toEqual({
      destination: 'ops@box.example.com',
      port: 2200,
      canonical: 'ops@box.example.com:2200',
    });
    expect(parseSshTarget('user@[fe80::1%en0]:2222')).toEqual({
      destination: 'user@fe80::1%en0',
      port: 2222,
      canonical: 'user@[fe80::1%en0]:2222',
    });
  });

  it('rejects option injection, whitespace, and non-decimal/invalid ports', () => {
    for (const bad of [
      '',
      '   ',
      '-oProxyCommand=id',
      'user@-badhost',
      '-user@host',
      'host with spaces',
      'host:0',
      'host:70000',
      'host:0x16',
      'host:1e2',
      'host:abc',
      'a@b@c',
    ]) {
      expect(parseSshTarget(bad)).toBeNull();
    }
  });
});
