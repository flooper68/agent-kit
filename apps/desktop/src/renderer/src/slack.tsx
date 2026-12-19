import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import {
  AGENT_COLORS,
  PROJECT_COLORS,
  PROJECT_ICONS,
  type AgentColor,
  type ChannelMessage,
  type MachineKind,
  type Project,
  type ProjectColor,
  type ProjectIcon,
} from '@agent-kit/protocol';
import { cn, MarkdownRenderer, type MarkdownParts } from '@agent-kit/ui';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Bell,
  Blocks,
  BookOpen,
  Bot,
  Braces,
  Brain,
  Briefcase,
  Bug,
  Calendar,
  ChevronDown,
  ClipboardList,
  Cloud,
  Code2,
  Compass,
  Cpu,
  Database,
  FileText,
  Flag,
  FlaskConical,
  FolderKanban,
  Gauge,
  GitBranch,
  Globe,
  Laptop,
  Layers,
  LayoutGrid,
  Lightbulb,
  Mail,
  Monitor,
  Package,
  Palette,
  PenTool,
  Rocket,
  Search,
  Server,
  Shield,
  Sparkles,
  Target,
  Terminal,
  User,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { mergeChannelStreams } from './channels.ts';
import type { Client } from './client.ts';
import { TextArea } from './ui.tsx';
import { FILES } from './opening.tsx';
import { channelsOf } from './projects.ts';

// Shared Slack-style visual primitives used across Sidebar, Channels (Boards 2.1–2.4),
// Agent Messages & Work (Boards 3.1–3.4), Inbox & Home (Boards 4.1–4.2), and
// Project Activity & Setup (Boards 5.1–5.4).

/** Calendar day key and label ("Today", "Yesterday", "Thursday, Dec 17"). */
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
      weekday: 'long',
      month: 'short',
      day: 'numeric',
    }),
  };
}

/** Slack-style full-width day divider with a centered collapsible pill. */
export function DayDivider({
  label,
  collapsed,
  hiddenCount,
  unreadCount,
  dayKey,
  onToggle,
}: {
  label: string;
  collapsed: boolean;
  hiddenCount?: number;
  unreadCount?: number;
  dayKey?: string;
  onToggle: () => void;
}) {
  const hasCollapsedUnread = Boolean(
    collapsed && unreadCount && unreadCount > 0
  );
  return (
    <div
      className="day-divider"
      role="separator"
      data-unread={hasCollapsedUnread ? 'true' : undefined}
      data-unread-count={hasCollapsedUnread ? unreadCount : undefined}
      data-unread-day={hasCollapsedUnread ? dayKey : undefined}
    >
      <button
        type="button"
        className="day-divider-pill"
        aria-expanded={!collapsed}
        onClick={onToggle}
      >
        <span>{label}</span>
        {collapsed && hiddenCount && hiddenCount > 0 ? (
          <span className="font-normal text-muted-foreground">
            · {hiddenCount}
          </span>
        ) : null}
        <ChevronDown
          size={13}
          strokeWidth={2}
          className={cn(
            'text-muted-foreground transition-transform',
            collapsed && '-rotate-90'
          )}
        />
      </button>
    </div>
  );
}

/**
 * Slack-style floating pill showing off-screen unread items above or below the
 * scroll viewport. Clicking jumps smoothly to the nearest off-screen unread;
 * clicking × dismisses the pill until the unread set changes.
 */
export function UnreadJumpPill({
  scrollerRef,
  signature,
  singular,
  plural,
  extraAbove = 0,
  extraBelow = 0,
  onJumpOutside,
  onBeforeJump,
  onBottomVisible,
}: {
  scrollerRef: RefObject<HTMLElement | null>;
  signature: string;
  singular: string;
  plural: string;
  /** Off-window unread count above the rendered slice (e.g. windowed Timeline). */
  extraAbove?: number;
  /** Off-window unread count below the rendered slice (e.g. windowed Timeline). */
  extraBelow?: number;
  /** Called when jumping to an off-window unread count above/below the rendered slice. */
  onJumpOutside?: (dir: 'up' | 'down') => void;
  onBeforeJump?: (el: HTMLElement) => void;
  onBottomVisible?: (visible: boolean) => void;
}) {
  const [counts, setCounts] = useState<{ above: number; below: number }>({
    above: 0,
    below: 0,
  });
  const [dismissedUp, setDismissedUp] = useState<string | null>(null);
  const [dismissedDown, setDismissedDown] = useState<string | null>(null);
  const onBottomVisibleRef = useRef(onBottomVisible);
  onBottomVisibleRef.current = onBottomVisible;
  const jumpRafRef = useRef(0);

  useEffect(() => {
    return () => {
      if (jumpRafRef.current) cancelAnimationFrame(jumpRafRef.current);
    };
  }, []);

  useEffect(() => {
    if (!signature) {
      setDismissedUp(null);
      setDismissedDown(null);
      setCounts((prev) =>
        prev.above === 0 && prev.below === 0 ? prev : { above: 0, below: 0 }
      );
      return;
    }
    const scroller = scrollerRef.current;
    if (!scroller) return;

    let raf = 0;
    const measure = () => {
      raf = 0;
      const box = scroller.getBoundingClientRect();
      if (!box.height) return;
      const nodes = scroller.querySelectorAll<HTMLElement>(
        '[data-unread="true"]'
      );
      let above = extraAbove;
      let below = extraBelow;
      for (const el of nodes) {
        const r = el.getBoundingClientRect();
        if (r.height === 0 && r.width === 0) continue;
        const n = Math.max(1, Number(el.dataset.unreadCount) || 1);
        if (r.bottom <= box.top + 8) above += n;
        else if (r.top >= box.bottom - 8) below += n;
      }
      setCounts((prev) =>
        prev.above === above && prev.below === below ? prev : { above, below }
      );
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };

    schedule();
    scroller.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(scroller);
    if (scroller.firstElementChild) ro.observe(scroller.firstElementChild);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      scroller.removeEventListener('scroll', schedule);
      ro.disconnect();
    };
  }, [scrollerRef, signature, extraAbove, extraBelow]);

  const showUp = counts.above > 0 && dismissedUp !== signature;
  const showDown = counts.below > 0 && dismissedDown !== signature;

  useEffect(() => {
    onBottomVisibleRef.current?.(showDown);
  }, [showDown]);

  const jump = (dir: 'up' | 'down') => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const box = scroller.getBoundingClientRect();
    const nodes = Array.from(
      scroller.querySelectorAll<HTMLElement>('[data-unread="true"]')
    );
    const matches = nodes.filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.height === 0 && r.width === 0) return false;
      return dir === 'up' ? r.bottom <= box.top + 8 : r.top >= box.bottom - 8;
    });
    const target = dir === 'up' ? matches.at(-1) : matches[0];
    if (!target) {
      if (
        (dir === 'up' && extraAbove > 0) ||
        (dir === 'down' && extraBelow > 0)
      ) {
        onJumpOutside?.(dir);
      }
      return;
    }
    const expandedDay = target.dataset.unreadDay;
    onBeforeJump?.(target);
    if (expandedDay) {
      if (jumpRafRef.current) cancelAnimationFrame(jumpRafRef.current);
      jumpRafRef.current = requestAnimationFrame(() => {
        jumpRafRef.current = 0;
        const section = scroller.querySelector<HTMLElement>(
          `[data-day-key="${CSS.escape(expandedDay)}"]`
        );
        const firstUnread =
          section?.querySelector<HTMLElement>('[data-unread="true"]') ??
          section ??
          target;
        firstUnread.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    } else {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  return (
    <>
      {showUp && (
        <div
          className="unread-jump-pill top-3"
          role="region"
          aria-label="Unread items above"
        >
          <button
            type="button"
            className="unread-jump-pill-go"
            onClick={() => jump('up')}
          >
            <ArrowUp size={13} strokeWidth={2.25} />
            <span>
              {counts.above} unread {counts.above === 1 ? singular : plural}
            </span>
          </button>
          <button
            type="button"
            className="unread-jump-pill-close"
            aria-label="Dismiss unread indicator"
            onClick={() => setDismissedUp(signature)}
          >
            <X size={13} strokeWidth={2.25} />
          </button>
        </div>
      )}
      {showDown && (
        <div
          className="unread-jump-pill bottom-3"
          role="region"
          aria-label="Unread items below"
        >
          <button
            type="button"
            className="unread-jump-pill-go"
            onClick={() => jump('down')}
          >
            <ArrowDown size={13} strokeWidth={2.25} />
            <span>
              {counts.below} unread {counts.below === 1 ? singular : plural}
            </span>
          </button>
          <button
            type="button"
            className="unread-jump-pill-close"
            aria-label="Dismiss unread indicator"
            onClick={() => setDismissedDown(signature)}
          >
            <X size={13} strokeWidth={2.25} />
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Rich Markdown field that renders formatted Markdown by default so long
 * instructions, roles and descriptions read cleanly, and switches seamlessly
 * into a resizable autosaving textarea on click or via the Edit toggle.
 */
export function MarkdownField({
  id,
  entityKey,
  label,
  value,
  placeholder,
  rows = 5,
  minHeightClass = 'min-h-[112px]',
  focusSeq = 0,
  onChange,
  onBlur,
  hint,
}: {
  id: string;
  /** Resets back to preview mode when switching between projects or agents. */
  entityKey?: string;
  label: string;
  value: string;
  placeholder?: string;
  rows?: number;
  minHeightClass?: string;
  /** Increment to open in edit mode and focus the textarea reliably. */
  focusSeq?: number;
  onChange: (next: string) => void;
  onBlur?: () => void;
  hint?: string;
}) {
  const [editing, setEditing] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const focusNextRef = useRef<'area' | 'preview' | null>(null);
  const focusRafRef = useRef(0);
  const prevFocusSeq = useRef(0);

  useEffect(() => {
    setEditing(false);
  }, [entityKey]);

  useEffect(() => {
    if (focusSeq > 0 && focusSeq !== prevFocusSeq.current) {
      focusNextRef.current = 'area';
      setEditing(true);
    }
    prevFocusSeq.current = focusSeq;
  }, [focusSeq]);

  const hasContent = value.trim().length > 0;
  const isEditing = editing || !hasContent;

  useEffect(() => {
    const target = focusNextRef.current;
    if (!target) return;
    if (target === 'area' && !isEditing) return;
    if (target === 'preview' && isEditing) return;
    focusNextRef.current = null;
    if (focusRafRef.current) cancelAnimationFrame(focusRafRef.current);
    focusRafRef.current = requestAnimationFrame(() => {
      focusRafRef.current = 0;
      if (target === 'area') areaRef.current?.focus();
      else previewRef.current?.focus();
    });
  }, [isEditing, focusSeq]);

  useEffect(() => {
    return () => {
      if (focusRafRef.current) cancelAnimationFrame(focusRafRef.current);
    };
  }, []);

  const enterEdit = () => {
    focusNextRef.current = 'area';
    setEditing(true);
    if (isEditing) {
      focusNextRef.current = null;
      areaRef.current?.focus();
    }
  };

  const exitEdit = (returnFocus = false) => {
    onBlur?.();
    if (hasContent) {
      if (returnFocus) focusNextRef.current = 'preview';
      setEditing(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="cursor-pointer font-medium"
          onClick={(e) => {
            if (!isEditing) {
              e.preventDefault();
              enterEdit();
            }
          }}
        >
          {label}
        </label>
        {hasContent && (
          <button
            type="button"
            className="rounded-md px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => (isEditing ? exitEdit(true) : enterEdit())}
          >
            {isEditing ? 'Preview' : 'Edit'}
          </button>
        )}
      </div>
      {isEditing ? (
        <TextArea
          ref={areaRef}
          id={id}
          rows={rows}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => exitEdit(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && hasContent) {
              e.preventDefault();
              exitEdit(true);
            }
          }}
          className={cn(minHeightClass, 'resize-y')}
        />
      ) : (
        <div
          ref={previewRef}
          id={id}
          role="button"
          tabIndex={0}
          aria-label={`${label} (Markdown preview, click to edit)`}
          className={cn(
            'markdown-field-body cursor-text rounded-lg border bg-card/40 px-3.5 py-2.5 text-left transition-colors hover:border-foreground/25',
            minHeightClass
          )}
          onClick={(e) => {
            if (window.getSelection()?.toString()) return;
            if ((e.target as Element).closest('a')) return;
            enterEdit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              enterEdit();
            }
          }}
        >
          <MarkdownRenderer content={value} parts={FILES} className="md" />
        </div>
      )}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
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

function hashText(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return hash;
}

/** Curated agent avatar colours ("Who is who", T-11). */
export const AGENT_COLOR_META: Record<
  AgentColor,
  { label: string; avatar: string; swatch: string }
> = {
  sky: {
    label: 'Sky',
    avatar: 'bg-sky-500/15 text-sky-700 dark:bg-sky-400/20 dark:text-sky-300',
    swatch: 'bg-sky-500',
  },
  violet: {
    label: 'Violet',
    avatar:
      'bg-violet-500/15 text-violet-700 dark:bg-violet-400/20 dark:text-violet-300',
    swatch: 'bg-violet-500',
  },
  rose: {
    label: 'Rose',
    avatar:
      'bg-rose-500/15 text-rose-700 dark:bg-rose-400/20 dark:text-rose-300',
    swatch: 'bg-rose-500',
  },
  emerald: {
    label: 'Emerald',
    avatar:
      'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300',
    swatch: 'bg-emerald-500',
  },
  amber: {
    label: 'Amber',
    avatar:
      'bg-amber-500/15 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300',
    swatch: 'bg-amber-500',
  },
  indigo: {
    label: 'Indigo',
    avatar:
      'bg-indigo-500/15 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-300',
    swatch: 'bg-indigo-500',
  },
  teal: {
    label: 'Teal',
    avatar:
      'bg-teal-500/15 text-teal-700 dark:bg-teal-400/20 dark:text-teal-300',
    swatch: 'bg-teal-500',
  },
  orange: {
    label: 'Orange',
    avatar:
      'bg-orange-500/15 text-orange-700 dark:bg-orange-400/20 dark:text-orange-300',
    swatch: 'bg-orange-500',
  },
};

export function agentColorId(name: string, color?: AgentColor): AgentColor {
  if (color && color in AGENT_COLOR_META) return color;
  return AGENT_COLORS[hashText(name) % AGENT_COLORS.length]!;
}

export function agentTint(name: string, color?: AgentColor): string {
  return AGENT_COLOR_META[agentColorId(name, color)].avatar;
}

/** Curated project colours ("Who is who", T-11). */
export const PROJECT_COLOR_META: Record<
  ProjectColor,
  { label: string; bar: string; badge: string; swatch: string }
> = {
  indigo: {
    label: 'Indigo',
    bar: 'bg-indigo-500',
    badge: 'bg-indigo-600 text-white',
    swatch: 'bg-indigo-600',
  },
  rose: {
    label: 'Rose',
    bar: 'bg-rose-500',
    badge: 'bg-rose-600 text-white',
    swatch: 'bg-rose-600',
  },
  emerald: {
    label: 'Emerald',
    bar: 'bg-emerald-600',
    badge: 'bg-emerald-600 text-white',
    swatch: 'bg-emerald-600',
  },
  purple: {
    label: 'Purple',
    bar: 'bg-purple-600',
    badge: 'bg-purple-600 text-white',
    swatch: 'bg-purple-600',
  },
  sky: {
    label: 'Sky',
    bar: 'bg-sky-500',
    badge: 'bg-sky-600 text-white',
    swatch: 'bg-sky-600',
  },
  amber: {
    label: 'Amber',
    bar: 'bg-amber-500',
    badge: 'bg-amber-600 text-white',
    swatch: 'bg-amber-600',
  },
  teal: {
    label: 'Teal',
    bar: 'bg-teal-500',
    badge: 'bg-teal-600 text-white',
    swatch: 'bg-teal-600',
  },
  slate: {
    label: 'Slate',
    bar: 'bg-slate-500',
    badge: 'bg-slate-600 text-white',
    swatch: 'bg-slate-600',
  },
};

/** Curated icons shared by projects and agents ("Who is who", T-11). */
export const PROJECT_ICON_META: Record<
  ProjectIcon,
  { label: string; icon: LucideIcon; keywords: string }
> = {
  braces: { label: 'braces', icon: Braces, keywords: 'code json curly syntax' },
  mail: { label: 'mail', icon: Mail, keywords: 'email inbox messages' },
  document: { label: 'document', icon: FileText, keywords: 'doc file notes' },
  flask: {
    label: 'flask',
    icon: FlaskConical,
    keywords: 'lab test qa science',
  },
  folder: {
    label: 'folder',
    icon: FolderKanban,
    keywords: 'project kanban board',
  },
  terminal: {
    label: 'terminal',
    icon: Terminal,
    keywords: 'cli shell bash dev',
  },
  book: {
    label: 'book',
    icon: BookOpen,
    keywords: 'docs guide wiki knowledge',
  },
  sparkles: { label: 'sparkles', icon: Sparkles, keywords: 'ai magic polish' },
  rocket: {
    label: 'rocket',
    icon: Rocket,
    keywords: 'launch ship release deploy',
  },
  globe: { label: 'globe', icon: Globe, keywords: 'web site internet world' },
  code: {
    label: 'code',
    icon: Code2,
    keywords: 'dev developer engineer programming',
  },
  cpu: { label: 'cpu', icon: Cpu, keywords: 'chip hardware compute system' },
  bug: { label: 'bug', icon: Bug, keywords: 'debug qa fix issue test' },
  wrench: {
    label: 'wrench',
    icon: Wrench,
    keywords: 'tool fix build ops maintenance',
  },
  'git-branch': {
    label: 'git-branch',
    icon: GitBranch,
    keywords: 'git repo merge pr',
  },
  blocks: {
    label: 'blocks',
    icon: Blocks,
    keywords: 'components modules ui library',
  },
  database: {
    label: 'database',
    icon: Database,
    keywords: 'db sql storage data',
  },
  server: { label: 'server', icon: Server, keywords: 'backend host infra vps' },
  cloud: { label: 'cloud', icon: Cloud, keywords: 'deploy sync infra hosting' },
  shield: {
    label: 'shield',
    icon: Shield,
    keywords: 'security auth guard review',
  },
  palette: {
    label: 'palette',
    icon: Palette,
    keywords: 'design art theme colour ui',
  },
  compass: {
    label: 'compass',
    icon: Compass,
    keywords: 'discovery explore strategy product',
  },
  layers: {
    label: 'layers',
    icon: Layers,
    keywords: 'architecture stack design',
  },
  layout: {
    label: 'layout',
    icon: LayoutGrid,
    keywords: 'grid dashboard ui interface',
  },
  'pen-tool': {
    label: 'pen-tool',
    icon: PenTool,
    keywords: 'design draw vector figma',
  },
  lightbulb: {
    label: 'lightbulb',
    icon: Lightbulb,
    keywords: 'idea brainstorm research',
  },
  target: {
    label: 'target',
    icon: Target,
    keywords: 'goal okr focus product pm',
  },
  flag: { label: 'flag', icon: Flag, keywords: 'milestone release priority' },
  calendar: {
    label: 'calendar',
    icon: Calendar,
    keywords: 'schedule plan timeline',
  },
  clipboard: {
    label: 'clipboard',
    icon: ClipboardList,
    keywords: 'tasks checklist spec pm',
  },
  bot: { label: 'bot', icon: Bot, keywords: 'agent robot automation ai' },
  brain: {
    label: 'brain',
    icon: Brain,
    keywords: 'memory knowledge thinking ai',
  },
  chart: {
    label: 'chart',
    icon: BarChart3,
    keywords: 'analytics metrics data report',
  },
  search: {
    label: 'search',
    icon: Search,
    keywords: 'research find audit inspect',
  },
  zap: {
    label: 'zap',
    icon: Zap,
    keywords: 'fast performance automation energy',
  },
  activity: {
    label: 'activity',
    icon: Activity,
    keywords: 'health monitor pulse metrics',
  },
  gauge: {
    label: 'gauge',
    icon: Gauge,
    keywords: 'speed benchmark ops monitor',
  },
  package: {
    label: 'package',
    icon: Package,
    keywords: 'release bundle npm build',
  },
  bell: { label: 'bell', icon: Bell, keywords: 'alerts notifications inbox' },
  briefcase: {
    label: 'briefcase',
    icon: Briefcase,
    keywords: 'work business lead staff',
  },
};

const DEFAULT_PROJECT_PAIRINGS: readonly {
  color: ProjectColor;
  icon: ProjectIcon;
}[] = [
  { color: 'indigo', icon: 'braces' },
  { color: 'rose', icon: 'mail' },
  { color: 'emerald', icon: 'document' },
  { color: 'purple', icon: 'flask' },
  { color: 'sky', icon: 'folder' },
];

export function projectAppearance(
  project: Pick<Project, 'name' | 'color' | 'icon'>
) {
  const fallback =
    DEFAULT_PROJECT_PAIRINGS[
      hashText(project.name) % DEFAULT_PROJECT_PAIRINGS.length
    ]!;
  const colorId: ProjectColor =
    project.color && project.color in PROJECT_COLOR_META
      ? project.color
      : fallback.color;
  const iconId: ProjectIcon =
    project.icon && project.icon in PROJECT_ICON_META
      ? project.icon
      : fallback.icon;
  const c = PROJECT_COLOR_META[colorId];
  const i = PROJECT_ICON_META[iconId];
  return {
    colorId,
    name: c.label,
    bar: c.bar,
    badge: c.badge,
    swatch: c.swatch,
    iconId,
    iconName: i.label,
    icon: i.icon,
  };
}

/** @deprecated Prefer `projectAppearance(project)` so explicit colour/icon are respected. */
export function projectAccent(name: string) {
  return projectAppearance({ name });
}

export function ProjectBadge({
  project,
  name,
  color,
  icon,
  size = 'md',
}: {
  project?: Pick<Project, 'name' | 'color' | 'icon'>;
  name?: string;
  color?: ProjectColor;
  icon?: ProjectIcon;
  size?: 'xs' | 'sm' | 'md';
}) {
  const appearance = projectAppearance(
    project ?? { name: name ?? '', color, icon }
  );
  const Icon = appearance.icon;
  const dims =
    size === 'xs'
      ? 'h-[18px] w-[18px] rounded-[4px]'
      : size === 'sm'
        ? 'h-5 w-5 rounded-[5px]'
        : 'h-8 w-8 rounded-lg';
  const iconPx = size === 'xs' ? 11 : size === 'sm' ? 12 : 16;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        dims,
        appearance.badge
      )}
      aria-hidden="true"
    >
      <Icon size={iconPx} strokeWidth={2} />
    </span>
  );
}

export function AgentAvatar({
  name,
  color,
  icon,
  size = 'md',
  online,
  offline,
  className,
}: {
  name: string;
  color?: AgentColor;
  icon?: ProjectIcon;
  size?: 'xs' | 'sm' | 'md';
  online?: boolean;
  offline?: boolean;
  className?: string;
}) {
  const dims =
    size === 'xs'
      ? 'h-5 w-5 rounded-[5px] text-[11px]'
      : size === 'sm'
        ? 'h-6 w-6 rounded-md text-[11px]'
        : 'h-8 w-8 rounded-lg text-[13px]';
  const iconPx = size === 'xs' ? 11 : size === 'sm' ? 13 : 16;
  const Icon =
    icon && icon in PROJECT_ICON_META ? PROJECT_ICON_META[icon].icon : null;
  const dimmed = offline ?? online === false;
  return (
    <span
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center font-semibold',
        dims,
        agentTint(name, color),
        dimmed && 'opacity-50',
        className
      )}
      aria-hidden="true"
    >
      {Icon ? (
        <Icon size={iconPx} strokeWidth={2} />
      ) : (
        name.slice(0, 1).toUpperCase()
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
      ? 'h-5 w-5 rounded-[5px]'
      : size === 'sm'
        ? 'h-6 w-6 rounded-md'
        : 'h-8 w-8 rounded-lg';
  const iconSize = size === 'xs' ? 11 : size === 'sm' ? 13 : 15;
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

const MACHINE_STYLES = [
  'bg-sky-500/15 text-sky-600 dark:bg-sky-400/20 dark:text-sky-300',
  'bg-orange-500/15 text-orange-600 dark:bg-orange-400/20 dark:text-orange-300',
  'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-400/20 dark:text-emerald-300',
  'bg-violet-500/15 text-violet-600 dark:bg-violet-400/20 dark:text-violet-300',
  'bg-rose-500/15 text-rose-600 dark:bg-rose-400/20 dark:text-rose-300',
  'bg-amber-500/15 text-amber-600 dark:bg-amber-400/20 dark:text-amber-300',
] as const;

function machineKindOf(machineName: string, client?: Client): MachineKind {
  if (client?.machine?.kind) return client.machine.kind;
  const platform = client?.machine?.platform;
  if (platform === 'linux') return 'server';
  if (/book|laptop|air|pro/i.test(machineName)) return 'laptop';
  if (/linux|vps|server|box|vm/i.test(machineName)) return 'server';
  return 'desktop';
}

function platformLabelOf(client?: Client): string {
  const p = client?.machine?.platform;
  if (p === 'darwin') return 'Mac';
  if (p === 'linux') return 'Linux';
  if (p === 'win32') return 'Windows';
  return '';
}

export function shortFolderPath(folder?: string): string {
  if (!folder) return '';
  return folder.replace(
    /^(?:\/(?:Users|home)\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/,
    '~'
  );
}

/**
 * Compact coloured machine-kind icon ("Who is who", T-11).
 * Hover shows machine name, kind, online/offline state, and folder.
 */
export function MachineBadge({
  machine,
  client,
  folder,
  className,
}: {
  machine: string;
  client?: Client;
  folder?: string;
  className?: string;
}) {
  const kind = machineKindOf(machine, client);
  const Icon =
    kind === 'laptop' ? Laptop : kind === 'server' ? Server : Monitor;
  const colorCls = MACHINE_STYLES[hashText(machine) % MACHINE_STYLES.length]!;
  const plat = platformLabelOf(client);
  const kindText = plat ? `${plat} ${kind}` : kind;
  const stateText =
    client?.state === 'online'
      ? 'online'
      : client?.state === 'connecting'
        ? 'connecting'
        : 'offline';
  const shortDir = shortFolderPath(folder);
  const moreLines = [`${kindText} · ${stateText}`, shortDir]
    .filter(Boolean)
    .join('\n');

  return (
    <span
      role="img"
      aria-label={`${machine} (${kindText}, ${stateText})`}
      data-tip={machine}
      data-tip-more={moreLines}
      className={cn(
        'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[4px]',
        colorCls,
        className
      )}
    >
      <Icon size={11} strokeWidth={2} aria-hidden="true" />
    </span>
  );
}

function onRadioGroupKey<T extends string>(
  e: KeyboardEvent<HTMLButtonElement>,
  items: readonly T[],
  index: number,
  onPick: (value: T) => void
) {
  let next: number | null = null;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    next = (index + 1) % items.length;
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    next = (index - 1 + items.length) % items.length;
  } else if (e.key === 'Home') {
    next = 0;
  } else if (e.key === 'End') {
    next = items.length - 1;
  }
  if (next === null) return;
  e.preventDefault();
  onPick(items[next]!);
  const group = e.currentTarget.closest('[role="radiogroup"]');
  const radios = group?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  radios?.[next]?.focus();
}

function filterIcons(query: string): readonly ProjectIcon[] {
  const q = query.trim().toLowerCase();
  if (!q) return PROJECT_ICONS;
  return PROJECT_ICONS.filter((id) => {
    const meta = PROJECT_ICON_META[id];
    return (
      id.includes(q) ||
      meta.label.toLowerCase().includes(q) ||
      meta.keywords.includes(q)
    );
  });
}

/** Inline picker for project colour and icon (Board 5.3 Setup). */
export function ProjectAppearancePicker({
  name,
  color,
  icon,
  onChange,
}: {
  name: string;
  color?: ProjectColor;
  icon?: ProjectIcon;
  onChange: (next: { color?: ProjectColor; icon?: ProjectIcon }) => void;
}) {
  const [query, setQuery] = useState('');
  const active = projectAppearance({ name, color, icon });
  const visibleIcons = useMemo(() => filterIcons(query), [query]);
  const hasSelectedVisible = visibleIcons.includes(active.iconId);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className="mb-1.5 text-xs font-medium text-muted-foreground">
          Colour
        </div>
        <div
          role="radiogroup"
          aria-label="Project colour"
          className="flex flex-wrap gap-1.5"
        >
          {PROJECT_COLORS.map((id, idx) => {
            const meta = PROJECT_COLOR_META[id];
            const selected = active.colorId === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={meta.label}
                data-tip={meta.label}
                tabIndex={selected ? 0 : -1}
                className={cn(
                  'inline-flex h-6 w-6 items-center justify-center rounded-full transition-transform hover:scale-110',
                  meta.swatch,
                  selected &&
                    'ring-2 ring-foreground ring-offset-2 ring-offset-background'
                )}
                onClick={() => onChange({ color: id })}
                onKeyDown={(e) =>
                  onRadioGroupKey(e, PROJECT_COLORS, idx, (picked) =>
                    onChange({ color: picked })
                  )
                }
              />
            );
          })}
        </div>
      </div>
      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Icon
          </span>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {visibleIcons.length}
          </span>
        </div>
        <div className="relative mb-2">
          <Search
            size={12}
            strokeWidth={2}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter icons…"
            aria-label="Filter project icons"
            className="h-7 w-full rounded-md border bg-background pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
          />
        </div>
        {visibleIcons.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">
            No matching icons.
          </p>
        ) : (
          <div
            role="radiogroup"
            aria-label="Project icon"
            className="grid max-h-[176px] grid-cols-8 gap-1.5 overflow-y-auto p-0.5"
          >
            {visibleIcons.map((id, idx) => {
              const meta = PROJECT_ICON_META[id];
              const Icon = meta.icon;
              const selected = active.iconId === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={meta.label}
                  data-tip={meta.label}
                  tabIndex={
                    selected || (!hasSelectedVisible && idx === 0) ? 0 : -1
                  }
                  className={cn(
                    'inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors',
                    selected
                      ? `${active.badge} border-transparent`
                      : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                  )}
                  onClick={() => onChange({ icon: id })}
                  onKeyDown={(e) =>
                    onRadioGroupKey(e, visibleIcons, idx, (picked) =>
                      onChange({ icon: picked })
                    )
                  }
                >
                  <Icon size={14} strokeWidth={2} />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Compact swatch row for picking an agent's avatar colour. */
export function AgentColorPicker({
  name,
  color,
  onChange,
}: {
  name: string;
  color?: AgentColor;
  onChange: (next: AgentColor) => void;
}) {
  const active = agentColorId(name, color);
  return (
    <div
      role="radiogroup"
      aria-label="Agent colour"
      className="flex flex-wrap items-center gap-1.5"
    >
      {AGENT_COLORS.map((id, idx) => {
        const meta = AGENT_COLOR_META[id];
        const selected = active === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={meta.label}
            data-tip={meta.label}
            tabIndex={selected ? 0 : -1}
            className={cn(
              'inline-flex h-5 w-5 items-center justify-center rounded-full transition-transform hover:scale-110',
              meta.swatch,
              selected &&
                'ring-2 ring-foreground ring-offset-2 ring-offset-background'
            )}
            onClick={() => onChange(id)}
            onKeyDown={(e) => onRadioGroupKey(e, AGENT_COLORS, idx, onChange)}
          />
        );
      })}
    </div>
  );
}

/** Picker for an agent's avatar colour and optional curated icon (or initial letter). */
export function AgentAppearancePicker({
  name,
  color,
  icon,
  onChange,
}: {
  name: string;
  color?: AgentColor;
  icon?: ProjectIcon;
  onChange: (next: { color?: AgentColor; icon?: ProjectIcon | null }) => void;
}) {
  const [query, setQuery] = useState('');
  const activeColor = agentColorId(name, color);
  const activeTint = AGENT_COLOR_META[activeColor].avatar;
  const visibleIcons = useMemo(() => filterIcons(query), [query]);
  const showLetter =
    !query.trim() ||
    'initial letter default none'.includes(query.trim().toLowerCase());
  const options: readonly ('__letter__' | ProjectIcon)[] = useMemo(
    () => (showLetter ? ['__letter__', ...visibleIcons] : visibleIcons),
    [showLetter, visibleIcons]
  );
  const selectedKey: '__letter__' | ProjectIcon =
    icon && icon in PROJECT_ICON_META ? icon : '__letter__';
  const hasSelectedVisible = options.includes(selectedKey);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className="mb-1.5 text-xs font-medium text-muted-foreground">
          Colour
        </div>
        <AgentColorPicker
          name={name}
          color={color}
          onChange={(nextColor) => onChange({ color: nextColor })}
        />
      </div>
      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Icon
          </span>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {options.length}
          </span>
        </div>
        <div className="relative mb-2">
          <Search
            size={12}
            strokeWidth={2}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter icons…"
            aria-label="Filter agent icons"
            className="h-7 w-full rounded-md border bg-background pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
          />
        </div>
        {options.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">
            No matching icons.
          </p>
        ) : (
          <div
            role="radiogroup"
            aria-label="Agent icon"
            className="grid max-h-[176px] grid-cols-8 gap-1.5 overflow-y-auto p-0.5"
          >
            {options.map((item, idx) => {
              const selected = selectedKey === item;
              if (item === '__letter__') {
                return (
                  <button
                    key="__letter__"
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label="Initial letter"
                    data-tip="Initial letter"
                    tabIndex={
                      selected || (!hasSelectedVisible && idx === 0) ? 0 : -1
                    }
                    className={cn(
                      'inline-flex h-7 w-7 items-center justify-center rounded-md border text-xs font-semibold transition-colors',
                      selected
                        ? `${activeTint} border-transparent`
                        : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                    )}
                    onClick={() => onChange({ icon: null })}
                    onKeyDown={(e) =>
                      onRadioGroupKey(e, options, idx, (picked) =>
                        onChange({
                          icon: picked === '__letter__' ? null : picked,
                        })
                      )
                    }
                  >
                    {(name || 'A').slice(0, 1).toUpperCase()}
                  </button>
                );
              }
              const meta = PROJECT_ICON_META[item];
              const Icon = meta.icon;
              return (
                <button
                  key={item}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={meta.label}
                  data-tip={meta.label}
                  tabIndex={
                    selected || (!hasSelectedVisible && idx === 0) ? 0 : -1
                  }
                  className={cn(
                    'inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors',
                    selected
                      ? `${activeTint} border-transparent`
                      : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                  )}
                  onClick={() => onChange({ icon: item })}
                  onKeyDown={(e) =>
                    onRadioGroupKey(e, options, idx, (picked) =>
                      onChange({
                        icon: picked === '__letter__' ? null : picked,
                      })
                    )
                  }
                >
                  <Icon size={14} strokeWidth={2} />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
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
const CHANNEL_MANUAL_UNREAD_KEY = 'inbox-manual-unread-channels';
const CHANNEL_READ_MAX = 500;
const channelReadListeners = new Set<() => void>();

function loadChannelManualUnread(): Set<string> {
  try {
    const raw = localStorage.getItem(CHANNEL_MANUAL_UNREAD_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === 'string'));
  } catch {
    return new Set();
  }
}

function saveChannelManualUnread(set: Set<string>) {
  try {
    const list = [...set].slice(-CHANNEL_READ_MAX);
    if (list.length === 0) localStorage.removeItem(CHANNEL_MANUAL_UNREAD_KEY);
    else localStorage.setItem(CHANNEL_MANUAL_UNREAD_KEY, JSON.stringify(list));
  } catch {
    /* ignore storage errors */
  }
}

export function isChannelTopicManualUnread(rootId: string): boolean {
  return loadChannelManualUnread().has(rootId);
}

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
  const manual = loadChannelManualUnread();
  let changed = false;
  let manualChanged = false;
  for (const { rootId, at } of updates) {
    if (at > (map[rootId] ?? 0)) {
      map[rootId] = at;
      changed = true;
    }
    if (manual.delete(rootId)) manualChanged = true;
  }
  if (!changed && !manualChanged) return false;
  if (changed) saveChannelReadMap(map);
  if (manualChanged) saveChannelManualUnread(manual);
  for (const fn of channelReadListeners) fn();
  return true;
}

export function markChannelTopicRead(rootId: string, at: number): boolean {
  return markChannelTopicsRead([{ rootId, at }]);
}

/** Explicitly sets a topic's read cursor and manual-unread flag (works even when the last message is from You). */
export function setChannelTopicReadAt(
  rootId: string,
  at: number,
  manualUnread = true
): boolean {
  const map = loadChannelReadMap();
  const manual = loadChannelManualUnread();
  const next = Math.max(0, at);
  let changed = false;
  if ((map[rootId] ?? 0) !== next) {
    if (next === 0) delete map[rootId];
    else map[rootId] = next;
    saveChannelReadMap(map);
    changed = true;
  }
  if (manualUnread) {
    if (!manual.has(rootId)) {
      manual.add(rootId);
      saveChannelManualUnread(manual);
      changed = true;
    }
  } else if (manual.delete(rootId)) {
    saveChannelManualUnread(manual);
    changed = true;
  }
  if (!changed) return false;
  for (const fn of channelReadListeners) fn();
  return true;
}

/** Threads explicitly marked unread while currently open (prevents auto-read from immediately undoing it). */
const manuallyUnreadThreads = new Set<string>();

export function isThreadManuallyUnread(key: string): boolean {
  return manuallyUnreadThreads.has(key);
}

export function clearThreadManuallyUnread(key: string): void {
  manuallyUnreadThreads.delete(key);
}

export function markThreadUnreadState(
  client: Client,
  threadId: string,
  key: string,
  nextUnread: boolean,
  suppressAutoRead = false
): void {
  if (nextUnread && suppressAutoRead) manuallyUnreadThreads.add(key);
  else manuallyUnreadThreads.delete(key);
  if (client.state !== 'online') return;
  void client
    .call('PATCH', `threads/${threadId}`, { unread: nextUnread })
    .catch(() => {});
}

export function subscribeChannelRead(fn: () => void): () => void {
  channelReadListeners.add(fn);
  return () => {
    channelReadListeners.delete(fn);
  };
}

export interface ChannelStat {
  /** Unread Inbox-worthy topics (replied / mentions you / includes person). */
  unread: number;
  /** Unread topics mentioning `@you`. */
  mentions: number;
  /** Any unread agent message in the channel (for bold sidebar state). */
  hasUnread: boolean;
  /** Newest messages for hover detail cards (newest first, up to 3). */
  recent: ChannelMessage[];
}

/**
 * Shared live channel unread, `@you` mention, and recent-message stats across
 * Sidebar, ProjectsSection, and Home so counts and bold states stay in sync.
 */
export function useChannelStats(
  projects: readonly Project[],
  clients: readonly Client[]
): Map<string, ChannelStat> {
  const [tick, setTick] = useState(0);
  const activeProjects = useMemo(
    () => projects.filter((p) => !p.archived),
    [projects]
  );
  const onlineChatClients = useMemo(
    () =>
      clients.filter(
        (c) => c.state === 'online' && Boolean(c.machine?.channelChat)
      ),
    [clients]
  );
  const chatSig = onlineChatClients
    .map((c) => c.connection.id)
    .sort()
    .join(',');

  useEffect(() => {
    const unsubs = [
      subscribeChannelRead(() => setTick((n) => n + 1)),
      ...onlineChatClients.map((c) =>
        c.channelChanged.subscribe(() => setTick((n) => n + 1))
      ),
    ];
    return () => unsubs.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by chatSig
  }, [chatSig]);

  const channelIdsSig = activeProjects
    .flatMap((p) => channelsOf(p).map((c) => c.id))
    .sort()
    .join(',');

  useEffect(() => {
    if (!onlineChatClients.length || !channelIdsSig) return;
    let cancelled = false;
    const ids = channelIdsSig.split(',');
    void Promise.all(
      ids.flatMap((chId) =>
        onlineChatClients.map(async (client) => {
          try {
            const { messages } = await client.call<{
              messages: ChannelMessage[];
            }>('GET', `channels/${chId}/messages`);
            if (cancelled) return;
            for (const m of messages) client.putChannelMessage(m);
          } catch {
            /* ignore unavailable channel */
          }
        })
      )
    ).then(() => {
      if (!cancelled) setTick((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by channelIdsSig + chatSig
  }, [channelIdsSig, chatSig]);

  return useMemo(() => {
    void tick;
    const byChannel = new Map<string, ChannelStat>();
    for (const project of activeProjects) {
      for (const ch of channelsOf(project)) {
        const stream = mergeChannelStreams(
          onlineChatClients.map((c) => c.channelMessagesOf(ch.id))
        );
        if (!stream.length) continue;
        const roots: ChannelMessage[] = [];
        const repliesByRoot = new Map<string, ChannelMessage[]>();
        for (const msg of stream) {
          if (msg.replyTo) {
            const list = repliesByRoot.get(msg.replyTo) ?? [];
            list.push(msg);
            repliesByRoot.set(msg.replyTo, list);
          } else {
            roots.push(msg);
          }
        }
        let unread = 0;
        let mentions = 0;
        let hasUnread = false;
        for (const root of roots) {
          const replies = repliesByRoot.get(root.id) ?? [];
          const full = [root, ...replies];
          const updatedAt = Math.max(...full.map((m) => m.createdAt));
          const lastMsg = full.at(-1)!;
          const isTopicUnread =
            isChannelTopicManualUnread(root.id) ||
            (lastMsg.author.kind !== 'person' &&
              updatedAt > getChannelReadAt(root.id));
          if (isTopicUnread) hasUnread = true;
          const mentionsYou = full.some(
            (m) => m.author.kind !== 'person' && hasYouMention(m.text)
          );
          const hasPerson = full.some((m) => m.author.kind === 'person');
          if (!replies.length && !mentionsYou && !hasPerson) continue;
          if (isTopicUnread) {
            unread += 1;
            if (mentionsYou) mentions += 1;
          }
        }
        const recent = [...stream]
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 3);
        byChannel.set(ch.id, { unread, mentions, hasUnread, recent });
      }
    }
    return byChannel;
  }, [activeProjects, onlineChatClients, tick]);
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
