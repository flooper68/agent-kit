import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { nativeTurn, profileFor } from './session.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{40}$/;
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120000,
  }).trim();
function cleanEnv() {
  const { HOME, PATH, TMPDIR, USER, LOGNAME, SHELL, LANG, TERM } = process.env;
  return { HOME, PATH, TMPDIR, USER, LOGNAME, SHELL, LANG, TERM };
}

export function localProvider(
  dir,
  command,
  alias = 'default',
  harness = 'codex'
) {
  if (
    !['claude', 'codex'].includes(harness) ||
    !['login', 'status'].includes(command)
  )
    throw Error('Use provider login|status ALIAS codex|claude.');
  const { codexHome, claudeConfigDir } = profileFor(dir, alias);
  const codex = harness === 'codex';
  const location = codex ? codexHome : claudeConfigDir;
  mkdirSync(location, { recursive: true, mode: 0o700 });
  chmodSync(location, 0o700);
  const child = spawnSync(
    harness,
    codex
      ? ['login', ...(command === 'status' ? ['status'] : [])]
      : ['auth', command],
    {
      env: {
        ...cleanEnv(),
        [codex ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR']: location,
      },
      cwd: location,
      stdio: 'inherit',
    }
  );
  if (child.status !== 0)
    throw Error('Could not complete local provider ' + command);
}

function github(cwd) {
  const origin = git(cwd, 'remote', 'get-url', 'origin');
  if (git(cwd, 'remote', 'get-url', '--push', 'origin') !== origin)
    throw Error('Push and fetch destinations differ');
  const match =
    /^(?:git@github\.com:|https:\/\/github\.com\/)([A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(
      origin
    );
  if (!match) throw Error('Use a GitHub origin with no embedded credentials.');
  return match[1];
}

export async function registerLocal(dir, call, args) {
  const [
    name,
    source,
    profile = 'default',
    effort = 'medium',
    model = '',
    ...checks
  ] = args;
  if (!name || !source || !checks.length || !checks[0] || checks[0] === '--')
    throw Error(
      'Expected workspace NAME PATH PROFILE EFFORT MODEL CHECK_COMMAND [ARGS...]. Use - for the installed model.'
    );
  profileFor(dir, profile);
  const root = realpathSync(
    git(resolve(source), 'rev-parse', '--show-toplevel')
  );
  const repository = github(root),
    environment = randomUUID();
  const info = {
    environment,
    name,
    repository,
    profile,
    effort,
    model: model === '-' ? '' : model,
  };
  const folder = join(dir, 'workspaces');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(folder, environment + '.json'),
    JSON.stringify({ ...info, root, checks }),
    { mode: 0o600, flag: 'wx' }
  );
  await call({ action: 'workspace', ...info });
  return info;
}

export function localWorkspace(dir, job) {
  const w = job.workflow;
  if (
    !w ||
    !uuid.test(w.environment) ||
    !uuid.test(job.thread_id) ||
    w.branch !== 'codex/ak-' + job.thread_id ||
    job.harness !== 'Codex' ||
    job.chat_tools ||
    job.connectors !== '[]'
  )
    throw Error('Invalid workflow');
  const file = join(dir, 'workspaces', w.environment + '.json');
  if ((statSync(file).mode & 0o077) !== 0)
    throw Error('Protect workspace settings with mode 0600.');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (
    w.environment !== config.environment ||
    config.repository !== w.repository ||
    config.profile !== job.profile ||
    config.model !== w.model ||
    config.effort !== w.effort ||
    github(config.root) !== w.repository
  )
    throw Error('Untrusted workspace.');
  return config;
}

function check(workspace, checks) {
  const result = spawnSync(checks[0], checks.slice(1), {
    cwd: workspace,
    env: cleanEnv(),
    timeout: 300000,
    stdio: 'ignore',
  });
  if (result.status !== 0) throw Error('Workspace checks failed.');
  return 'Local checks passed (' + checks[0].split('/').pop() + ')';
}

export async function runImplementation(dir, job, progress) {
  let stage = 'workspace';
  try {
    const w = job.workflow,
      config = localWorkspace(dir, job);
    const workspace = join(
      homedir(),
      '.codex',
      'worktrees',
      'ak-' + job.thread_id,
      w.repository.split('/')[1]
    );
    const fork = w.round === 1 && w.phase === 'implement';
    let base = w.base;
    if (fork) {
      if (existsSync(workspace) || w.head || base)
        throw Error('Workspace already exists.');
      git(config.root, 'fetch', '--no-tags', 'origin', 'refs/heads/main');
      base = git(config.root, 'rev-parse', 'FETCH_HEAD');
      if (!sha.test(base)) throw Error('Invalid base.');
      git(config.root, 'worktree', 'add', '-b', w.branch, workspace, base);
    } else if (!sha.test(w.head) || !sha.test(base) || !existsSync(workspace))
      throw Error('Missing workspace.');
    const local = (...args) => git(workspace, ...args);
    const remoteHead = () =>
      local('ls-remote', '--heads', 'origin', 'refs/heads/' + w.branch).split(
        /\s/
      )[0];
    const assertHead = (expected) => {
      if (
        github(workspace) !== config.repository ||
        local('branch', '--show-current') !== w.branch ||
        local('rev-parse', 'HEAD') !== expected
      )
        throw Error('Unexpected branch or head.');
    };
    stage = 'stale_head';
    assertHead(fork ? base : w.head);
    if (local('status', '--porcelain') || (!fork && remoteHead() !== w.head))
      throw Error('Unexpected changes.');
    const gh = (...args) =>
      execFileSync('gh', args, {
        cwd: config.root,
        encoding: 'utf8',
        timeout: 90000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    let seq = 0;
    const pulse = async (text) => {
      if (!(await progress(++seq, text))) throw Error('Stopped');
    };
    let result = {
      body:
        'Review approved. Verified the draft PR and checks at ' + w.head + '.',
      input: 0,
      output: 0,
      cached: 0,
    };
    let pr = w.pr;
    if (w.phase === 'implement') {
      stage = 'implementation';
      await pulse('Working in a dedicated Git worktree…');
      result = await nativeTurn({
        dir,
        job,
        workspace,
        progress: (_, text) => progress(++seq, text),
      });
      await pulse('Running the locally configured checks…');
      assertHead(fork ? base : w.head);
      local('add', '--all', '--', '.');
      if (!local('diff', '--cached', '--name-only'))
        throw Error('No implementation changes.');
      const paths = local('diff', '--cached', '--name-only', '-z')
        .split('\0')
        .filter(Boolean);
      if (
        paths.some((p) =>
          /(^|\/)(?:\.env(?:\..*)?|\.agent-kit|\.codex|\.github\/workflows|[^/]*\.(?:pem|p12|key))($|\/)/i.test(
            p
          )
        )
      )
        throw Error('Unpublishable path.');
      local('diff', '--cached', '--check');
      local(
        'commit',
        '-m',
        'Implement thread ' +
          job.thread_id.slice(0, 8) +
          ' (round ' +
          w.round +
          ')'
      );
    }
    const head = local('rev-parse', 'HEAD');
    stage = 'checks';
    const checks = check(workspace, config.checks);
    await pulse('Checking the exact Git revision…');
    assertHead(head);
    if (local('status', '--porcelain'))
      throw Error('Checks changed the checkout.');
    if (w.phase === 'implement') {
      stage = 'push';
      if (!fork && remoteHead() !== w.head) throw Error('Branch changed.');
      await pulse('Publishing checked commit…');
      local('push', 'origin', head + ':refs/heads/' + w.branch);
      stage = 'pr';
      if (fork) await pulse('Creating the draft pull request…');
      if (fork)
        pr = gh(
          'pr',
          'create',
          '--repo',
          config.repository,
          '--base',
          'main',
          '--head',
          w.branch,
          '--draft',
          '--title',
          'Agent Kit implementation ' + job.thread_id.slice(0, 8),
          '--body',
          'Draft implementation for independent review. Local checks passed. Review the current commit before merging.'
        );
    }
    stage = 'stale_head';
    if (
      typeof pr !== 'string' ||
      !pr.startsWith('https://github.com/' + config.repository + '/pull/') ||
      !/^\d+$/.test(pr.split('/').pop())
    )
      throw Error('Unknown PR.');
    const current = JSON.parse(
      gh('pr', 'view', pr, '--json', 'headRefOid,headRefName,baseRefName,state')
    );
    if (
      current.state !== 'OPEN' ||
      current.baseRefName !== 'main' ||
      current.headRefName !== w.branch ||
      current.headRefOid !== head ||
      remoteHead() !== head
    )
      throw Error('PR head changed.');
    await pulse('Verified ' + head.slice(0, 12) + ' · ' + checks);
    return { ...result, review: { base, head, branch: w.branch, checks, pr } };
  } catch {
    throw Object.assign(Error('Mac workflow stopped at ' + stage), {
      reason: stage,
    });
  }
}
