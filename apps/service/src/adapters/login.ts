import { stripVTControlCharacters } from 'node:util';
import { findProgram, runProgram } from '../system.ts';
import { startGuarded, type Program } from './guard.ts';
import type { SignInEvents, SignInRun } from './types.ts';

// Signing in through an agent's own program, which keeps the account itself.
// What it prints has the link in it, so nothing of it is logged or passed on.

export const runAccount = async ({ path, args, env }: Program) =>
  (await runProgram(path, args, undefined, env)).ok;

/**
 * The program shows a link, and wants the code from the page behind it.
 * `again` is what it says when it lets the person paste another one.
 */
export function signInWithLink(
  { path, args, env }: Program,
  on: SignInEvents,
  again?: RegExp
): SignInRun {
  const { child, kill } = startGuarded({
    path,
    args,
    // It must not open the page itself: the person may sit elsewhere.
    env: { ...env, BROWSER: findProgram('true') ?? 'true' },
  });
  let linked = false;
  let pasted = false;
  let over = false;
  let text = '';
  const end = (code: number | null) => {
    if (over) return;
    over = true;
    on.ended(code === 0 ? null : pasted ? 'code' : 'other');
  };
  const read = (data: Buffer) => {
    if (over) return;
    text = `${text}${data}`.slice(-20_000);
    if (!linked) {
      // The space after it says that the link is complete.
      const link = /https:\/\/\S+(?=\s)/.exec(stripVTControlCharacters(text));
      if (!link) return;
      linked = true;
      text = '';
      on.link({ url: link[0] });
    } else if (pasted && again?.test(text)) {
      pasted = false;
      text = '';
      on.refused();
    }
  };
  child.stdout!.on('data', read);
  child.stderr!.on('data', read);
  child.on('error', () => end(1));
  child.on('close', end);
  return {
    finish: (code) => {
      pasted = true;
      text = '';
      child.stdin!.write(`${code}\n`);
    },
    cancel: () => {
      over = true;
      kill();
    },
  };
}
