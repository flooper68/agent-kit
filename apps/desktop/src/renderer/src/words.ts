import type {
  AgentInfo,
  AgentKind,
  Machine,
  Model,
  PermissionLevel,
  Thread,
  UsageWindow,
  When,
} from '@agent-kit/protocol';

// Words and numbers the way the app writes them.

const AGENTS: Record<AgentKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  fake: 'Fake',
};
export const agentName = (kind: AgentKind) => AGENTS[kind];

export const PERMISSIONS: Record<
  PermissionLevel,
  { label: string; about: string }
> = {
  ask: { label: 'Ask first', about: 'Asks before edits and commands' },
  edits: { label: 'Edit files', about: 'Edits files, asks before commands' },
  auto: {
    label: 'Decide itself',
    about: 'Asks only when it finds an action risky',
  },
  full: { label: 'Full access', about: 'Never asks. It can run any command.' },
};

const LEVELS = Object.keys(PERMISSIONS);
export const less = (a: PermissionLevel, b: PermissionLevel) =>
  LEVELS.indexOf(a) < LEVELS.indexOf(b);

export const folderName = (path: string) =>
  path.split('/').filter(Boolean).at(-1) ?? path;

/** The home folder is `~`, on this machine and on others. */
export const shortPath = (path: string) =>
  path.replace(/^(\/Users|\/home)\/[^/]+(?=\/|$)/, '~');

/** Inside the thread's folder the rest of the path is enough. */
export const pathIn = (folder: string, path: string) =>
  path.startsWith(`${folder}/`)
    ? path.slice(folder.length + 1)
    : shortPath(path);

export const threadFolder = ({
  ownFolder,
  folder,
}: Pick<Thread, 'ownFolder' | 'folder'>) =>
  ownFolder ? 'No folder' : folderName(folder);

export const firstLine = (text: string) =>
  text.trim().split('\n')[0]!.replace(/^#+ /, '');

export const capital = (word: string) =>
  word.charAt(0).toUpperCase() + word.slice(1);

export const effortName = (effort: string | null) =>
  !effort ? 'Default' : effort === 'xhigh' ? 'Extra high' : capital(effort);

/** `Signed in · Max plan`, or what is in the way. */
export const agentState = ({ problem, plan }: AgentInfo) =>
  problem ??
  ['Signed in', plan && `${capital(plan)} plan`].filter(Boolean).join(' · ');

/** `48s`, `2m 14s`, `1h 5m`. */
export function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The largest unit only: `48s`, `2m`, `3h`, `5d`. */
export function brief(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 604_800) return `${Math.floor(seconds / 86_400)}d`;
  return `${Math.floor(seconds / 604_800)}w`;
}
export const ago = (time: number, now: number) =>
  now - time < 60_000 ? 'now' : brief(now - time);

/** `Checked 3 minutes ago` */
export function checkedText(time: number | null | undefined, now: number) {
  if (!time) return 'Not checked yet';
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return 'Checked just now';
  if (minutes < 60) return `Checked ${count(minutes, 'minute')} ago`;
  return `Checked ${dayAndTime(time, now)}`;
}

/** The app is in English, but times are written the way of the person's region. */
const locale = () => globalThis.window?.desktop.locale;
export const clock = (time: number) =>
  new Date(time).toLocaleTimeString(locale(), {
    hour: '2-digit',
    minute: '2-digit',
  });

/**
 * When the agent began to remember less. The service writes the same words for
 * every agent; the time is the one where the person sits.
 */
export const noticeText = (text: string, at: number) =>
  text.startsWith('Conversation compacted')
    ? `Conversation compacted at ${clock(at)}. The agent keeps a summary.`
    : text.replace(
        /^Conversation cleared\./,
        `Conversation cleared at ${clock(at)}.`
      );

/** `today at 18:00`, `on Sunday at 18:00`. */
export function dayAndTime(time: number, now = Date.now()) {
  const day = new Date(time);
  const days = Math.round(
    (new Date(time).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) /
      86_400_000
  );
  const name =
    days === 0
      ? 'today'
      : days === 1
        ? 'tomorrow'
        : days === -1
          ? 'yesterday'
          : `on ${day.toLocaleDateString('en', Math.abs(days) < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'long' })}`;
  return `${name} at ${clock(time)}`;
}

export const DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
/** `Monday to Friday at 08:30`, `Every 2 hours`. */
export function whenText(when: When) {
  switch (when.kind) {
    case 'once':
      return 'Once';
    case 'every':
      return when.minutes % 60
        ? `Every ${when.minutes} minutes`
        : when.minutes === 60
          ? 'Every hour'
          : `Every ${when.minutes / 60} hours`;
    case 'days': {
      const days = [...when.days].sort().join('');
      const names = [1, 2, 3, 4, 5, 6, 0]
        .filter((d) => when.days.includes(d))
        .map((d) => DAYS[d]!);
      const which =
        days === '0123456'
          ? 'Every day'
          : days === '12345'
            ? 'Monday to Friday'
            : listOf(
                names.length > 2 ? names.map((n) => n.slice(0, 3)) : names
              );
      return `${which} at ${when.time}`;
    }
  }
}

/** The limit that ends first: `Week 62% used`, and when it resets if it is high. */
export function mostUsed(windows: UsageWindow[] = [], now = Date.now()) {
  const [most] = [...windows].sort((a, b) => b.percent - a.percent);
  if (!most) return null;
  const { name, percent, resetsAt } = most;
  const high = percent >= 80;
  const text = `${name} ${Math.round(percent)}% used`;
  return {
    high,
    text: high && resetsAt ? `${text}, resets ${soon(resetsAt, now)}` : text,
  };
}

/** For a narrow column: `18:40`, `Thu 09:00`, `3 Jan 09:00`. */
export function soon(time: number, now = Date.now()) {
  const day = new Date(time);
  if (day.toDateString() === new Date(now).toDateString()) return clock(time);
  const name = day.toLocaleDateString(
    'en-GB',
    time - now < 6 * 86_400_000
      ? { weekday: 'short' }
      : { day: 'numeric', month: 'short' }
  );
  return `${name} ${clock(time)}`;
}

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** `Claude, Codex and Antigravity` */
export const listOf = (words: string[]) =>
  words.length < 2
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** `Found Claude and Codex, all signed in.` */
export function foundAgents(agents: Pick<AgentInfo, 'kind' | 'problem'>[]) {
  const names = (ready: boolean) =>
    agents.filter((a) => !a.problem === ready).map((a) => agentName(a.kind));
  const [ready, others] = [names(true), names(false)];
  if (!agents.length) return 'It is still looking for its agents.';
  if (!ready.length) return 'No agent is ready there. Settings says why.';
  if (others.length)
    return `${listOf(ready)} ${ready.length > 1 ? 'are' : 'is'} ready. ${listOf(others)} ${others.length > 1 ? 'are' : 'is'} not, and Settings says why.`;
  return ready.length === 1
    ? `Found ${ready[0]}, signed in.`
    : `Found ${listOf(ready)}, all signed in.`;
}

export const modelName = (models: Model[], id: string | null) =>
  id && id !== 'default'
    ? (models.find((m) => m.id === id)?.name ?? id)
    : 'Default model';

export const modelsOf = (machine: Machine | null, kind: AgentKind) =>
  machine?.agents.find((a) => a.kind === kind)?.models ?? [];

/** `Claude, Opus 5.5` */
export const agentWithModel = (
  { agent, model }: Pick<Thread, 'agent' | 'model'>,
  machine: Machine | null
) => {
  const name = modelName(modelsOf(machine, agent), model);
  return `${agentName(agent)}, ${name === 'Default model' ? 'default model' : name}`;
};
