import type { Item, ItemContent } from '@agent-kit/protocol';
import {
  CircleCheck,
  FilePenLine,
  FilePlus,
  FileText,
  GitBranch,
  Globe,
  ListChecks,
  PenLine,
  Search,
  Send,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { firstLine, pathIn } from './words.ts';

// How a tool call reads as one line. The agents call the same tools differently;
// the service already gives them Claude's names where they match.

export type ToolContent = Extract<ItemContent, { kind: 'tool' }>;
type Verbs = [before: string, during: string, after: string];

const RUN: Verbs = ['Run', 'Running', 'Ran'];
const EDIT: Verbs = ['Edit', 'Editing', 'Edited'];
const SEARCH: Verbs = ['Search', 'Searching', 'Searched'];
const FETCH: Verbs = ['Fetch', 'Fetching', 'Fetched'];
const PLAN = {
  icon: ListChecks,
  verbs: ['Update the plan', 'Updating the plan', 'Updated the plan'] as Verbs,
  arg: [],
};
const PLAN_READ = {
  icon: ListChecks,
  verbs: ['Read the plan', 'Reading the plan', 'Read the plan'] as Verbs,
  arg: [],
};

const TOOLS: Record<string, { icon: LucideIcon; verbs: Verbs; arg: string[] }> =
  {
    Bash: { icon: SquareTerminal, verbs: RUN, arg: ['command'] },
    Edit: { icon: FilePenLine, verbs: EDIT, arg: ['file_path'] },
    MultiEdit: { icon: FilePenLine, verbs: EDIT, arg: ['file_path'] },
    NotebookEdit: { icon: FilePenLine, verbs: EDIT, arg: ['notebook_path'] },
    Write: {
      icon: FilePlus,
      verbs: ['Write', 'Writing', 'Wrote'],
      arg: ['file_path'],
    },
    Read: {
      icon: FileText,
      verbs: ['Read', 'Reading', 'Read'],
      arg: ['file_path'],
    },
    Grep: { icon: Search, verbs: SEARCH, arg: ['pattern'] },
    Glob: { icon: Search, verbs: SEARCH, arg: ['pattern'] },
    WebSearch: { icon: Search, verbs: SEARCH, arg: ['query'] },
    ToolSearch: { icon: Search, verbs: SEARCH, arg: ['query'] },
    WebFetch: { icon: Globe, verbs: FETCH, arg: ['url'] },
    // One call writes the whole plan, or, in newer Claude, one step of it.
    TodoWrite: PLAN,
    TaskCreate: PLAN,
    TaskUpdate: PLAN,
    TaskList: PLAN_READ,
    TaskGet: PLAN_READ,
    thread_start: {
      icon: GitBranch,
      verbs: ['Start', 'Starting', 'Started'],
      arg: ['title', 'name', 'message'],
    },
    thread_send: {
      icon: Send,
      verbs: ['Send to', 'Sending to', 'Sent to'],
      arg: ['thread'],
    },
    thread_read: {
      icon: FileText,
      verbs: ['Read thread', 'Reading thread', 'Read thread'],
      arg: ['thread'],
    },
    thread_list: {
      icon: FileText,
      verbs: ['List threads', 'Listing threads', 'Listed threads'],
      arg: [],
    },
    thread_stop: {
      icon: Wrench,
      verbs: ['Stop thread', 'Stopping thread', 'Stopped thread'],
      arg: ['thread'],
    },
    thread_settle: {
      icon: CircleCheck,
      verbs: ['Settle', 'Settling', 'Settled'],
      arg: ['thread'],
    },
    thread_update: {
      icon: PenLine,
      verbs: ['Change thread', 'Changing thread', 'Changed thread'],
      arg: ['title', 'thread'],
    },
  };

/** `mcp__agent-kit__thread_send` is `thread_send`; tools of other servers keep theirs. */
export const toolName = (name: string) => name.replace(/^mcp__agent-kit__/, '');

export const changesPlan = (name: string) => TOOLS[name] === PLAN;
export const aboutPlan = (name: string) =>
  changesPlan(name) || TOOLS[name] === PLAN_READ;

/** The file that the call is about, when there is one. */
export function fileOf({ name, input }: Pick<ToolContent, 'name' | 'input'>) {
  const key = TOOLS[toolName(name)]?.arg[0] ?? '';
  const path = /path$/.test(key) ? text(input[key]) : '';
  // Codex may change several in one call.
  return path.split(', ').filter(Boolean);
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function describeTool(
  { name, input, output }: ToolContent,
  state: Item['state'],
  folder: string
) {
  const known = TOOLS[toolName(name)];
  const [before, during, after] = known?.verbs ?? [];
  const word = name.replace(/^mcp__/, '').replace(/__/g, ' · ');
  // Its title says more than the reference.
  const settled =
    toolName(name) === 'thread_settle' &&
    /^Settled "(.*)"\./.exec(output ?? '')?.[1];
  const found = settled
    ? settled
    : known
      ? known.arg.map((key) => text(input[key])).find(Boolean)
      : text(input.description) || Object.values(input).map(text).find(Boolean);
  const path = /path$/.test(known?.arg[0] ?? '');
  return {
    icon: known?.icon ?? Wrench,
    before: before ?? word,
    verb: (state === 'open' ? during : after) ?? word,
    arg: !found
      ? ''
      : path
        ? found
            .split(', ')
            .map((p) => pathIn(folder, p))
            .join(', ')
        : firstLine(found),
    note:
      known?.verbs === SEARCH && state === 'done' ? results(output) : undefined,
  };
}

const results = (output = '') => {
  const said = /^Found (\d+)/.exec(output)?.[1];
  return said && `${said} ${said === '1' ? 'result' : 'results'}`;
};

/** What a tool got and gave, for the opened line and for a request. */
export function toolDetails(
  name: string,
  input: Record<string, unknown>,
  folder: string,
  done = false
): { title: string; text: string }[] {
  if (typeof input.old_string === 'string')
    return [
      {
        title: done ? 'Replaced' : 'Replace',
        text: input.old_string || '(nothing)',
      },
      { title: 'With', text: text(input.new_string) || '(nothing)' },
    ];
  if (typeof input.diff === 'string')
    return [{ title: 'Change', text: input.diff }];
  if (name === 'Write' && typeof input.content === 'string')
    return [{ title: 'Content', text: input.content }];
  const given = Object.entries(input).filter(
    ([key, value]) =>
      value !== undefined && !(name === 'Bash' && key === 'description')
  );
  const show = (value: unknown) =>
    typeof value === 'string'
      ? pathIn(folder, value)
      : JSON.stringify(value, null, 2);
  if (!given.length) return [];
  return [
    {
      title: 'Input',
      text:
        given.length === 1
          ? show(given[0]![1])
          : given.map(([key, value]) => `${key}: ${show(value)}`).join('\n'),
    },
  ];
}

/** The question a request asks: `Run a command?`, `Edit src/list.ts?` */
export function requestTitle(
  content: Extract<ItemContent, { kind: 'approval' }>,
  folder: string
) {
  const { tool, input, title } = content;
  const path = text(input.file_path);
  if (path && TOOLS[tool]) {
    const { before, arg } = describeTool(
      { kind: 'tool', callId: '', name: tool, input },
      'open',
      folder
    );
    return `${before} ${arg}?`;
  }
  return /[?.]$/.test(title) ? title : `${title}?`;
}

/** What a step was, for the line that folds them: in this order when equal. */
const KINDS = [
  ['edit', 'edits'],
  ['command', 'commands'],
  ['file read', 'files read'],
  ['search', 'searches'],
  ['page', 'pages'],
  ['call', 'calls'],
] as const;
const KIND_OF = new Map<Verbs | undefined, number>([
  [EDIT, 0],
  [RUN, 1],
  [SEARCH, 3],
  [FETCH, 4],
]);

/** "6 commands, 4 files read, 2 edits": at most three, most first. */
export function stepKinds(
  names: string[],
  thoughts: number,
  most = 3
): string[] {
  const counts = KINDS.map(() => 0);
  for (const name of names) {
    const known = TOOLS[toolName(name)];
    const i =
      known?.icon === FilePlus
        ? 0
        : known?.verbs[0] === 'Read'
          ? 2
          : (KIND_OF.get(known?.verbs) ?? 5);
    counts[i]!++;
  }
  const said = KINDS.map(([one, many], i) => ({
    n: counts[i]!,
    words: counts[i] === 1 ? one : many,
  }))
    .filter(({ n }) => n > 0)
    .sort((a, b) => b.n - a.n)
    .map(({ n, words }) => `${n} ${words}`);
  // Thoughts are named last, when there is room.
  if (thoughts)
    said.push(`${thoughts} ${thoughts === 1 ? 'thought' : 'thoughts'}`);
  return said.slice(0, most);
}

/** JSON that is whole and can be read gets lines and indents. */
export const readable = (text: string, short?: boolean) => {
  if (short || !/^\s*[[{]/.test(text)) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};
