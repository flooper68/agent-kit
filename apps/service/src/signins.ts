import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentKind, SignIn } from '@agent-kit/protocol';
import type { AgentAdapter, Setup, SignInRun } from './adapters/types.ts';
import { newId, UserError } from './common.ts';

// Signing in to a provider from an app. Links and codes are kept only here, in
// memory, as long as they are needed. They are never logged.

const OPEN_MS = 15 * 60_000;
/** A program that shows no link in this time does not work. */
const LINK_MS = 30_000;

interface Open extends Omit<SignIn, 'state'> {
  /** `starting` until there is a link. */
  state: SignIn['state'] | 'starting';
  /** The app that started it. */
  device: string;
  run: SignInRun | null;
  /** The program has saved the account, so it is too late to cancel. */
  saved: boolean;
  timer?: NodeJS.Timeout;
  started: () => void;
}

interface Deps {
  adapters: AgentAdapter[];
  machine: string;
  setup: (kind: AgentKind) => Setup;
  /** Makes the programs notice another account. Says whether there is one. */
  onAccount: (kind: AgentKind) => Promise<boolean>;
  openMs?: number;
}

export type SignIns = ReturnType<typeof createSignIns>;

export function createSignIns(deps: Deps) {
  const openMs = deps.openMs ?? OPEN_MS;
  /** The latest one of each provider, also when it is over. */
  const latest = new Map<AgentKind, Open>();
  const isOver = ({ state }: Open) => state === 'done' || state === 'ended';

  const shown = (each: Open): SignIn => {
    const { id, startedAt, url, code, until, problem } = each;
    const state = each.state === 'starting' ? 'waiting' : each.state;
    return isOver(each)
      ? { id, state, startedAt, problem }
      : { id, state, startedAt, url, code, until, problem };
  };

  /** Ends the program too. The old account stays as it was. */
  const end = (each: Open, problem: NonNullable<SignIn['problem']>) => {
    if (isOver(each) || each.saved) return;
    each.run?.cancel();
    close(each, 'ended', problem);
  };
  const close = (
    each: Open,
    state: 'done' | 'ended',
    problem?: SignIn['problem']
  ) => {
    clearTimeout(each.timer);
    Object.assign(each, { state, problem, run: null });
    delete each.url;
    delete each.code;
    each.started();
  };

  const adapterOf = (kind: AgentKind) => {
    const adapter = deps.adapters.find((a) => a.kind === kind);
    if (!adapter?.signIn || !adapter.signOut)
      throw new UserError(`${kind} has no sign-in on ${deps.machine}.`, 404);
    return adapter as Required<AgentAdapter>;
  };
  const find = (kind: AgentKind, id: string) => {
    const each = latest.get(kind);
    if (each?.id !== id) throw new UserError('This sign-in is over.', 404);
    return each;
  };

  const begin = (kind: AgentKind, device: string) => {
    let started = () => {};
    const linked = new Promise<void>((resolve) => (started = resolve));
    const now = Date.now();
    const each: Open = {
      id: newId('s'),
      state: 'starting',
      startedAt: now,
      until: now + openMs,
      device,
      run: null,
      saved: false,
      started,
    };
    each.run = adapterOf(kind).signIn(deps.setup(kind), {
      link: ({ url, code }) => {
        if (each.state !== 'starting') return;
        // It is opened on another computer, so it can only be a web page.
        if (!/^https:\/\//.test(url)) return end(each, 'other');
        Object.assign(each, { state: 'waiting', url, code });
        started();
      },
      refused: () => {
        if (each.state === 'checking')
          Object.assign(each, { state: 'waiting', problem: 'code' });
      },
      ended: async (why) => {
        if (isOver(each)) return;
        // The program may be a moment faster than the clock here.
        const old = Date.now() > each.until! - 30_000;
        if (why) return close(each, 'ended', old ? 'old' : why);
        clearTimeout(each.timer);
        Object.assign(each, { state: 'checking', saved: true });
        const works = await deps.onAccount(kind).catch(() => false);
        close(each, works ? 'done' : 'ended', works ? undefined : 'other');
      },
    });
    each.timer = setTimeout(() => end(each, 'old'), openMs).unref();
    latest.set(kind, each);
    return { each, linked };
  };

  return {
    async start(
      kind: AgentKind,
      device: string,
      replace: boolean
    ): Promise<SignIn> {
      adapterOf(kind);
      const before = latest.get(kind);
      if (before && !isOver(before)) {
        if (before.saved || (before.device !== device && !replace))
          return { id: '', state: 'taken', startedAt: before.startedAt };
        end(before, 'cancelled');
      }
      const { each, linked } = begin(kind, device);
      await Promise.race([linked, sleep(LINK_MS, undefined, { ref: false })]);
      if (each.state === 'starting') end(each, 'other');
      return shown(each);
    },
    get: (kind: AgentKind, id: string) => shown(find(kind, id)),
    finish(kind: AgentKind, id: string, input: unknown) {
      const each = find(kind, id);
      const code = typeof input === 'string' ? input.trim() : '';
      if (!/^[\x21-\x7e]{1,4000}$/.test(code))
        throw new UserError('This is not a code.');
      if (each.state !== 'waiting' || !each.run?.finish) return shown(each);
      Object.assign(each, { state: 'checking', problem: undefined });
      each.run.finish(code);
      return shown(each);
    },
    /** The answer says whether it was still possible. */
    cancel(kind: AgentKind, id: string) {
      const each = find(kind, id);
      end(each, 'cancelled');
      return shown(each);
    },
    async signOut(kind: AgentKind) {
      const adapter = adapterOf(kind);
      const open = latest.get(kind);
      if (open) end(open, 'cancelled');
      const ok = await adapter.signOut(deps.setup(kind));
      const still = await deps.onAccount(kind);
      if (!ok && still)
        throw new UserError(`The sign-out on ${deps.machine} did not work.`);
    },
    /** The app is gone, so nobody can finish what it began. */
    leave(device: string) {
      for (const each of latest.values())
        if (each.device === device) end(each, 'cancelled');
    },
    close() {
      for (const each of latest.values()) end(each, 'cancelled');
    },
  };
}
