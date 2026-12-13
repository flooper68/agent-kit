import process from 'node:process';
import console from 'node:console';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const platform = dirname(dirname(fileURLToPath(import.meta.url)));

export function releaseSource(cwd, expected) {
  function git(...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  }
  if (git('status', '--porcelain=v1', '--untracked-files=normal')) {
    throw new Error(
      'Uncommitted source. Inspect git status and use a clean checkout of the reviewed commit.'
    );
  }
  const head = git('rev-parse', '--verify', 'HEAD');
  if (expected && head !== expected)
    throw new Error('HEAD changed during the build.');
  if (head !== git('rev-parse', '--verify', 'refs/remotes/origin/main')) {
    throw new Error(
      'HEAD differs from origin/main. Refresh the upstream ref and verify the release SHA.'
    );
  }
  return head;
}

function main(target) {
  if (process.argv.length !== 3)
    throw new Error(
      'Unsupported release arguments. Use the separate dry-run command to preview a deployment.'
    );
  if (!['check', 'web', 'compute'].includes(target))
    throw new Error('Choose check, web or compute.');
  const head = releaseSource(platform);
  console.log('Release source', head, '(matches cached origin/main)');
  if (target === 'check') return;
  if (target === 'web')
    execFileSync('bun', ['run', 'build'], { cwd: platform, stdio: 'inherit' });
  releaseSource(platform, head);
  const web = join(platform, 'apps/web');
  execFileSync(join(web, 'node_modules/.bin/wrangler'), ['deploy'], {
    cwd: target === 'web' ? web : join(platform, 'compute'),
    stdio: 'inherit',
  });
}

if (import.meta.main) {
  try {
    main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
