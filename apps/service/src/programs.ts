import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentKind, Program, ProgramJob } from '@agent-kit/protocol';
import { startGuarded } from './adapters/guard.ts';
import type { Setup } from './adapters/types.ts';
import { UserError } from './common.ts';
import type { Events } from './events.ts';
import { findProgram } from './system.ts';

// Installing and updating the agents' programs. Only from where their makers
// offer them, only after a click, and never as administrator. A program that
// came another way, such as npm, is left to the person: the app shows how.

const LONGEST_MS = 20 * 60_000;
const ASK_MS = 10_000;
/** The newest versions are asked for again after this time. */
const KEEP_MS = 10 * 60_000;

/** How one program is installed and updated. Tests bring their own. */
export interface Source {
  /** The command. */
  name: string;
  /** The text of the official installer, and the shell it is written for. */
  script(): Promise<string>;
  shell: 'sh' | 'bash';
  find?(): string | null;
  env?: Record<string, string>;
  /** Whether the installer put the program there. It can update itself then. */
  own(path: string): boolean;
  newest(setup: Setup): Promise<string | undefined>;
}

const ask = async (url: string) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(ASK_MS) });
  if (!res.ok || !res.url.startsWith('https:'))
    throw new Error(`${url} answered ${res.status}`);
  return res.text();
};
const field = async (url: string, name: string) => {
  const value = (JSON.parse(await ask(url)) as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
};

const CLAUDE = 'https://downloads.claude.ai/claude-code-releases';
const ANTIGRAVITY =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';

/** The owner may have asked Claude for the calmer versions. */
const claudeChannel = (setup: Setup) => {
  try {
    const file = join(
      setup.home ?? join(homedir(), '.claude'),
      'settings.json'
    );
    const settings = JSON.parse(readFileSync(file, 'utf8')) as {
      autoUpdatesChannel?: unknown;
    };
    return settings.autoUpdatesChannel === 'stable' ? 'stable' : 'latest';
  } catch {
    return 'latest';
  }
};

export const SOURCES: Partial<Record<AgentKind, Source>> = {
  claude: {
    name: 'claude',
    script: () => ask('https://claude.ai/install.sh'),
    shell: 'bash',
    own: (path) => /\/claude\/versions\/[^/]+$/.test(path),
    newest: (setup) => ask(`${CLAUDE}/${claudeChannel(setup)}`),
  },
  codex: {
    name: 'codex',
    script: () => ask('https://chatgpt.com/codex/install.sh'),
    shell: 'sh',
    env: { CODEX_NON_INTERACTIVE: '1' },
    own: (path) => /\/packages\/standalone\//.test(path),
    newest: () =>
      field('https://releases.openai.com/codex/channels/latest', 'tag_name'),
  },
  antigravity: {
    name: 'agy',
    script: () => ask('https://antigravity.google/cli/install.sh'),
    shell: 'bash',
    own: (path) => path === join(realpathSync(homedir()), '.local/bin/agy'),
    newest: () => {
      const system = process.platform === 'darwin' ? 'darwin' : 'linux';
      const chip = process.arch === 'arm64' ? 'arm64' : 'amd64';
      return field(`${ANTIGRAVITY}/${system}_${chip}.json`, 'version');
    },
  },
};

const VERSION = /\d+\.\d+\.\d+[\w.-]*/;

/** What a person types to update a program that came another way. */
export function commandFor(path: string, name: string) {
  const [, cask] = /\/Caskroom\/([^/]+)\//.exec(path) ?? [];
  if (cask) return `brew upgrade --cask ${cask}`;
  const [, formula] = /\/Cellar\/([^/]+)\//.exec(path) ?? [];
  if (formula) return `brew upgrade ${formula}`;
  // Each Node has its own npm, and only that one knows the program.
  const [, prefix, id] =
    /^(.*)\/lib\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path) ?? [];
  if (prefix && id) return `${prefix}/bin/npm install -g ${id}@latest`;
  return `${name} update`;
}

/** Why it did not work, as far as the output says it. */
const reasonOf = (output: string): NonNullable<Program['failed']> =>
  /no space left|ENOSPC|disk (is )?full|quota exceeded/i.test(output)
    ? 'disk'
    : /could not resolve|couldn't connect|failed to connect|network|timed? ?out|ENOTFOUND|ECONN|EAI_AGAIN/i.test(
          output
        )
      ? 'network'
      : 'other';

interface Job extends ProgramJob {
  kill?: () => void;
  cancelled?: boolean;
}

interface Deps {
  sources: Partial<Record<AgentKind, Source>>;
  machine: string;
  setup: (kind: AgentKind) => Setup;
  /** How many of its threads work. */
  working: (kind: AgentKind) => number;
  /** The version that is there now. */
  version: (kind: AgentKind) => string | null;
  /** Looks at the program again, and lets threads start with the new one. */
  onInstalled: (kind: AgentKind) => Promise<unknown>;
  onChange: () => void;
  keepMs?: number;
  log: (line: string) => void;
  event: Events['event'];
}

export function createPrograms(deps: Deps) {
  const jobs = new Map<AgentKind, Job>();
  const failed = new Map<AgentKind, NonNullable<Program['failed']>>();
  let closed = false;
  const newest = new Map<AgentKind, { version: string; at: number }>();

  const where = (kind: AgentKind, source: Source) => {
    const path = source.find
      ? source.find()
      : findProgram(source.name, deps.setup(kind).path);
    if (!path) return null;
    try {
      const real = realpathSync(path);
      const own = source.own(real);
      return { path, command: own ? null : commandFor(real, source.name) };
    } catch {
      return null;
    }
  };
  /** Files that belong to the administrator would lock the person out. */
  const asRoot = () => process.getuid?.() === 0;

  const envOf = (kind: AgentKind, source: Source) => {
    const { home, env } = deps.setup(kind);
    return {
      ...env,
      ...(home && kind === 'claude' ? { CLAUDE_CONFIG_DIR: home } : {}),
      ...(home && kind === 'codex' ? { CODEX_HOME: home } : {}),
      ...source.env,
    };
  };

  /** Runs one program to its end. The output is only for the log of this machine. */
  const run = (job: Job, path: string, args: string[], env: object) =>
    new Promise<{ ok: boolean; output: string }>((resolve) => {
      const { child, kill } = startGuarded({
        path,
        args,
        env: env as Record<string, string>,
      });
      let output = '';
      const read = (data: Buffer) =>
        void (output = `${output}${data}`.slice(-4_000));
      const timer = setTimeout(kill, LONGEST_MS);
      job.kill = kill;
      // Cancelled while it was downloaded.
      if (job.cancelled) kill();
      child.stdin!.end();
      child.stdout!.on('data', read);
      child.stderr!.on('data', read);
      child.on('error', (error) => resolve({ ok: false, output: `${error}` }));
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ ok: code === 0, output });
      });
    });

  const install = async (job: Job, kind: AgentKind, source: Source) => {
    const folder = mkdtempSync(join(tmpdir(), 'agent-kit-install-'));
    try {
      const script = join(folder, 'install.sh');
      await writeFile(script, await source.script());
      return await run(
        job,
        findProgram(source.shell) ?? source.shell,
        [script],
        envOf(kind, source)
      );
    } catch (error) {
      const { message, cause } = error as Error;
      return { ok: false, output: `network: ${message} ${cause ?? ''}` };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  const begin = async (kind: AgentKind, source: Source, job: Job) => {
    job.state = 'running';
    deps.onChange();
    const there = where(kind, source);
    const before = deps.version(kind);
    const { ok, output } =
      job.kind === 'install'
        ? await install(job, kind, source)
        : await run(job, there!.path, ['update'], envOf(kind, source));
    if (closed) return;
    await deps.onInstalled(kind).catch(() => {});
    if (!job.cancelled) {
      if (!ok) {
        failed.set(kind, reasonOf(output));
        deps.log(`${job.kind} of ${kind} failed: ${output.trim().slice(-600)}`);
        deps.event(`${job.kind} failed`, { agent: kind, code: 'error' });
      }
      const now = deps.version(kind);
      if (
        ok &&
        (job.kind === 'install' ? !now : now === before && job.version !== now)
      ) {
        failed.set(kind, 'same');
        deps.event(`${job.kind} failed`, { agent: kind, code: 'same version' });
      }
      if (ok && now) deps.log(`${job.kind} of ${kind}: ${now}`);
    }
    if (jobs.get(kind) === job) jobs.delete(kind);
    deps.onChange();
  };

  const sourceOf = (kind: AgentKind) => {
    const source = deps.sources[kind];
    if (!source)
      throw new UserError(`${kind} cannot be installed from here.`, 404);
    return source;
  };

  return {
    /** Installs the program, or updates it when its threads have finished. */
    start(kind: AgentKind) {
      const source = sourceOf(kind);
      if (jobs.has(kind)) return;
      if (asRoot())
        throw new UserError(
          `The service on ${deps.machine} runs as administrator, so it installs nothing.`
        );
      const there = where(kind, source);
      const chosen = deps.setup(kind).path;
      if (!there && chosen)
        throw new UserError(
          `There is no program at ${chosen}. Empty the binary path first.`
        );
      if (there?.command)
        throw new UserError(
          `This program was installed another way. Run \`${there.command}\` on ${deps.machine}.`
        );
      const job: Job = {
        kind: there ? 'update' : 'install',
        state: 'waiting',
        version: newest.get(kind)?.version,
      };
      jobs.set(kind, job);
      failed.delete(kind);
      if (deps.working(kind)) deps.onChange();
      else void begin(kind, source, job);
    },
    /** What is there already stays. */
    cancel(kind: AgentKind) {
      sourceOf(kind);
      failed.delete(kind);
      const job = jobs.get(kind);
      if (job) {
        job.cancelled = true;
        job.kill?.();
        // One that runs is removed when its program has ended.
        if (job.state === 'waiting') jobs.delete(kind);
      }
      deps.onChange();
    },
    /** A thread has finished: maybe it was the last one. */
    check() {
      for (const [kind, job] of jobs)
        if (job.state === 'waiting' && !deps.working(kind))
          void begin(kind, sourceOf(kind), job);
    },
    /** Asks the makers for their newest versions. */
    async look() {
      await Promise.all(
        (Object.entries(deps.sources) as [AgentKind, Source][]).map(
          async ([kind, source]) => {
            const known = newest.get(kind);
            if (known && Date.now() - known.at < (deps.keepMs ?? KEEP_MS))
              return;
            const text = await source.newest(deps.setup(kind)).catch(() => '');
            const version = VERSION.exec(text ?? '')?.[0];
            if (version) newest.set(kind, { version, at: Date.now() });
          }
        )
      );
    },
    shown(kind: AgentKind): Program | undefined {
      const source = deps.sources[kind];
      if (!source) return undefined;
      const job = jobs.get(kind);
      return {
        newest: newest.get(kind)?.version,
        command: where(kind, source)?.command ?? undefined,
        job: job && {
          kind: job.kind,
          state: job.state,
          version: job.version,
        },
        failed: failed.get(kind),
      };
    },
    close() {
      closed = true;
      for (const job of jobs.values()) {
        job.cancelled = true;
        job.kill?.();
      }
    },
  };
}

export type Programs = ReturnType<typeof createPrograms>;
