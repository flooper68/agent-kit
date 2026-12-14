import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

// Which folders belong together. A link counts as the folder that it leads to.

/** With the capitals the disk has. Null when it is not there. */
const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};
const lineOf = (path: string) => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
};

/** Whether it is that folder or one in it. */
export const isInside = (folder: string, outer: string) => {
  const [a, b] = [real(folder), real(outer)];
  if (!a || !b) return false;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
};

/**
 * The Git folder that this one belongs to, and the top of its own files. A
 * worktree counts only when its repository knows it: the file in the worktree
 * says what anybody wrote there.
 */
const repositoryOf = (folder: string) => {
  const start = real(folder);
  for (let top = start; top; top = dirname(top)) {
    const git = join(top, '.git');
    const kind = statSync(git, { throwIfNoEntry: false });
    if (kind?.isDirectory()) return { top, git: real(git) };
    if (kind) {
      const link = /^gitdir: (.+)$/.exec(lineOf(git) ?? '')?.[1];
      const own = link && real(resolve(top, link));
      const common = own && lineOf(join(own, 'commondir'));
      const back = own && lineOf(join(own, 'gitdir'));
      if (!common || !back || real(resolve(own, back)) !== real(git))
        return null;
      const shared = real(resolve(own, common));
      // Git keeps its worktrees there, and a thread could write one elsewhere.
      if (!shared || dirname(own) !== join(shared, 'worktrees')) return null;
      return { top, git: shared };
    }
    if (dirname(top) === top) return null;
  }
  return null;
};

/** Whether one folder is in another worktree of the other one's repository. */
export const isWorktreeOf = (folder: string, other: string) => {
  const [a, b] = [repositoryOf(folder), repositoryOf(other)];
  return Boolean(a?.git && b && a.git === b.git && a.top !== b.top);
};
