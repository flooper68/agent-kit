import { cn, MarkdownRenderer, type MarkdownParts } from '@agent-kit/ui';
import {
  Braces,
  FileText,
  FlaskConical,
  FolderKanban,
  Mail,
  User,
} from 'lucide-react';
import { FILES } from './opening.tsx';

// Shared Slack-style visual primitives used across Channels (Boards 2.1–2.4),
// Agent Messages & Work (Boards 3.1–3.2), and Inbox (Board 4.1).

/** Calendar day key and label ("Today", "Yesterday", "12 Dec"). */
export function dayLabel(
  at: number,
  now: number
): { key: string; label: string } {
  const d = new Date(at);
  const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const startDay = new Date(at);
  startDay.setHours(0, 0, 0, 0);
  const diffDays = Math.round(
    (startToday.getTime() - startDay.getTime()) / 86_400_000
  );
  if (diffDays === 0) return { key, label: 'Today' };
  if (diffDays === 1) return { key, label: 'Yesterday' };
  return {
    key,
    label: d.toLocaleDateString(window.desktop.locale, {
      day: 'numeric',
      month: 'short',
    }),
  };
}

/** Short elapsed duration ("4m", "1h", "12s") for active work labels. */
export function elapsedOf(
  startedAt: number | null | undefined,
  now: number
): string {
  if (!startedAt) return '';
  const ms = Math.max(0, now - startedAt);
  if (ms < 60_000) return `${Math.max(1, Math.floor(ms / 1000))}s`;
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h`;
}

/** Deterministic soft avatar palette per agent name (extended with custom colours in PR 13). */
const AVATAR_STYLES = [
  'bg-sky-500/15 text-sky-700 dark:bg-sky-400/20 dark:text-sky-300',
  'bg-violet-500/15 text-violet-700 dark:bg-violet-400/20 dark:text-violet-300',
  'bg-rose-500/15 text-rose-700 dark:bg-rose-400/20 dark:text-rose-300',
  'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300',
  'bg-amber-500/15 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300',
] as const;

export function agentTint(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_STYLES[hash % AVATAR_STYLES.length]!;
}

const PROJECT_PALETTE = [
  {
    name: 'Indigo',
    iconName: 'braces',
    bar: 'bg-indigo-500',
    badge: 'bg-indigo-600 text-white',
    icon: Braces,
  },
  {
    name: 'Rose',
    iconName: 'mail',
    bar: 'bg-rose-500',
    badge: 'bg-rose-600 text-white',
    icon: Mail,
  },
  {
    name: 'Emerald',
    iconName: 'document',
    bar: 'bg-emerald-600',
    badge: 'bg-emerald-600 text-white',
    icon: FileText,
  },
  {
    name: 'Purple',
    iconName: 'flask',
    bar: 'bg-purple-600',
    badge: 'bg-purple-600 text-white',
    icon: FlaskConical,
  },
  {
    name: 'Sky',
    iconName: 'folder',
    bar: 'bg-sky-500',
    badge: 'bg-sky-600 text-white',
    icon: FolderKanban,
  },
] as const;

export function projectAccent(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return PROJECT_PALETTE[hash % PROJECT_PALETTE.length]!;
}

export function ProjectBadge({
  name,
  size = 'md',
}: {
  name: string;
  size?: 'sm' | 'md';
}) {
  const accent = projectAccent(name);
  const Icon = accent.icon;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        size === 'sm' ? 'h-5 w-5 rounded-[5px]' : 'h-8 w-8 rounded-lg',
        accent.badge
      )}
      aria-hidden="true"
    >
      <Icon size={size === 'sm' ? 12 : 16} strokeWidth={2} />
    </span>
  );
}

export function AgentAvatar({
  name,
  size = 'md',
  online,
  className,
}: {
  name: string;
  size?: 'xs' | 'sm' | 'md';
  online?: boolean;
  className?: string;
}) {
  const dims =
    size === 'xs'
      ? 'h-4 w-4 rounded text-[9.5px]'
      : size === 'sm'
        ? 'h-6 w-6 rounded-md text-[11px]'
        : 'h-8 w-8 rounded-lg text-[13px]';
  return (
    <span
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center font-semibold',
        dims,
        agentTint(name),
        className
      )}
      aria-hidden="true"
    >
      {name.slice(0, 1).toUpperCase()}
      {online && (
        <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border-[1.5px] border-background bg-emerald-500" />
      )}
    </span>
  );
}

export function PersonAvatar({
  size = 'md',
  className,
}: {
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}) {
  const dims =
    size === 'xs'
      ? 'h-4 w-4 rounded'
      : size === 'sm'
        ? 'h-6 w-6 rounded-md'
        : 'h-8 w-8 rounded-lg';
  const iconSize = size === 'xs' ? 10 : size === 'sm' ? 13 : 15;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center bg-accent text-muted-foreground',
        dims,
        className
      )}
      aria-hidden="true"
    >
      <User size={iconSize} strokeWidth={1.75} />
    </span>
  );
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CODE_SPAN_RE = /(```[\s\S]*?```|`[^`\n]+`)/g;
const YOU_MENTION_RE = /(?<![\w/])@you(?![\w-])/i;

/** Returns true if text contains an `@you` mention outside inline or fenced code. */
export function hasYouMention(text: string): boolean {
  const parts = text.split(CODE_SPAN_RE);
  for (let i = 0; i < parts.length; i += 2) {
    if (YOU_MENTION_RE.test(parts[i]!)) return true;
  }
  return false;
}

// Bounded shared store for channel-topic read watermarks (shared across Inbox,
// ChannelPage, and Home so opening a topic in any view updates unread counts).
const CHANNEL_READ_KEY = 'inbox-read-channels';
const CHANNEL_READ_MAX = 500;
const channelReadListeners = new Set<() => void>();

function loadChannelReadMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(CHANNEL_READ_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function saveChannelReadMap(map: Record<string, number>) {
  try {
    const entries = Object.entries(map);
    if (entries.length > CHANNEL_READ_MAX) {
      entries.sort((a, b) => b[1] - a[1]);
      const trimmed = Object.fromEntries(entries.slice(0, CHANNEL_READ_MAX));
      localStorage.setItem(CHANNEL_READ_KEY, JSON.stringify(trimmed));
    } else {
      localStorage.setItem(CHANNEL_READ_KEY, JSON.stringify(map));
    }
  } catch {
    /* ignore storage errors */
  }
}

export function getChannelReadAt(rootId: string): number {
  return loadChannelReadMap()[rootId] ?? 0;
}

export function markChannelTopicsRead(
  updates: readonly { rootId: string; at: number }[]
): boolean {
  if (!updates.length) return false;
  const map = loadChannelReadMap();
  let changed = false;
  for (const { rootId, at } of updates) {
    if (at > (map[rootId] ?? 0)) {
      map[rootId] = at;
      changed = true;
    }
  }
  if (!changed) return false;
  saveChannelReadMap(map);
  for (const fn of channelReadListeners) fn();
  return true;
}

export function markChannelTopicRead(rootId: string, at: number): boolean {
  return markChannelTopicsRead([{ rootId, at }]);
}

export function subscribeChannelRead(fn: () => void): () => void {
  channelReadListeners.add(fn);
  return () => {
    channelReadListeners.delete(fn);
  };
}

/**
 * Decorates `@you` and `@MemberName` tokens outside inline/fenced code into
 * safe `mention:` markdown links rendered as soft amber / blue pills.
 */
export function highlightMentions(text: string, memberNames: string[]): string {
  const names = [...new Set(memberNames.filter(Boolean))].sort(
    (a, b) => b.length - a.length
  );
  const alts = ['you', ...names.map(escapeRe)].join('|');
  const mentionRe = new RegExp(`(?<![\\w/])@(${alts})(?![\\w-])`, 'gi');
  // Split around fenced code blocks and inline code spans so code is untouched.
  const parts = text.split(CODE_SPAN_RE);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part.replace(mentionRe, (full, who: string) => {
        const kind = who.toLowerCase() === 'you' ? 'you' : 'agent';
        return `[${full}](mention:${kind})`;
      });
    })
    .join('');
}

export const SLACK_PARTS: MarkdownParts = {
  ...FILES,
  keeps: (target) =>
    target === 'mention:you' ||
    target === 'mention:agent' ||
    (FILES.keeps?.(target) ?? false),
  link: function SlackLink(props) {
    if (props.href === 'mention:you') {
      return <span className="mention-you">{props.children}</span>;
    }
    if (props.href === 'mention:agent') {
      return <span className="mention-agent">{props.children}</span>;
    }
    const Base = FILES.link!;
    return <Base {...props} />;
  },
};

export function SlackBody({
  content,
  memberNames,
  math = false,
}: {
  content: string;
  memberNames: string[];
  math?: boolean;
}) {
  return (
    <MarkdownRenderer
      className="md"
      content={highlightMentions(content, memberNames)}
      parts={SLACK_PARTS}
      math={math}
    />
  );
}
