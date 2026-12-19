import { useEffect, useMemo, useRef, useState } from 'react';
import { cn, Popover } from '@agent-kit/ui';
import {
  Clock,
  Flag,
  Heart,
  Leaf,
  Lightbulb,
  Plane,
  Search,
  Smile,
  SmilePlus,
  Trophy,
  Utensils,
  type LucideIcon,
} from 'lucide-react';
import { PICKER_EMOJIS } from './channels.ts';
import { IconButton } from './ui.tsx';

// Full Slack-style searchable Unicode emoji picker backed by emojibase-data
// (lazy-loaded on first open so app startup pays zero cost).

interface RawEmoji {
  unicode: string;
  label: string;
  group?: number;
  tags?: string[];
}

interface EmojiEntry {
  unicode: string;
  label: string;
  labelLower: string;
  group: number;
  tags: string[];
  search: string;
}

type CategoryId =
  | 'recent'
  | 'people'
  | 'nature'
  | 'food'
  | 'travel'
  | 'activities'
  | 'objects'
  | 'symbols'
  | 'flags';

const CATEGORIES: {
  id: CategoryId;
  label: string;
  icon: LucideIcon;
  groups?: number[];
}[] = [
  { id: 'recent', label: 'Frequently used', icon: Clock },
  {
    id: 'people',
    label: 'Smileys & people',
    icon: Smile,
    groups: [0, 1],
  },
  { id: 'nature', label: 'Animals & nature', icon: Leaf, groups: [3] },
  { id: 'food', label: 'Food & drink', icon: Utensils, groups: [4] },
  { id: 'travel', label: 'Travel & places', icon: Plane, groups: [5] },
  { id: 'activities', label: 'Activities', icon: Trophy, groups: [6] },
  { id: 'objects', label: 'Objects', icon: Lightbulb, groups: [7] },
  { id: 'symbols', label: 'Symbols', icon: Heart, groups: [8] },
  { id: 'flags', label: 'Flags', icon: Flag, groups: [9] },
];

const RECENT_KEY = 'agent-kit:recent-emojis';
const MAX_RECENT = 27;

let cachedEmojis: EmojiEntry[] | null = null;
let loadingEmojis: Promise<EmojiEntry[]> | null = null;

function loadAllEmojis(): Promise<EmojiEntry[]> {
  if (cachedEmojis) return Promise.resolve(cachedEmojis);
  if (!loadingEmojis) {
    loadingEmojis = import('emojibase-data/en/compact.json')
      .then((mod) => {
        const raw = (mod.default ?? mod) as RawEmoji[];
        const entries: EmojiEntry[] = [];
        for (const item of raw) {
          if (item.group === undefined || item.group === 2) continue;
          const labelLower = item.label.toLowerCase();
          const tags = (item.tags ?? []).map((t) => t.toLowerCase());
          entries.push({
            unicode: item.unicode,
            label: item.label,
            labelLower,
            group: item.group,
            tags,
            search: `${labelLower} ${tags.join(' ')}`,
          });
        }
        cachedEmojis = entries;
        return entries;
      })
      .catch((err) => {
        loadingEmojis = null;
        throw err;
      });
  }
  return loadingEmojis;
}

function emojiScore(entry: EmojiEntry, query: string): number {
  if (entry.labelLower === query) return 0;
  if (entry.tags.includes(query)) return 1;
  if (entry.labelLower.startsWith(query)) return 2;
  if (
    entry.labelLower.split(/\s+/).some((w) => w.startsWith(query)) ||
    entry.tags.some((t) => t.startsWith(query))
  ) {
    return 3;
  }
  return 4;
}

function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [...PICKER_EMOJIS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...PICKER_EMOJIS];
    const valid = parsed.filter((x): x is string => typeof x === 'string');
    return valid.length ? valid : [...PICKER_EMOJIS];
  } catch {
    return [...PICKER_EMOJIS];
  }
}

function recordRecent(emoji: string): string[] {
  const next = [emoji, ...readRecent().filter((e) => e !== emoji)].slice(
    0,
    MAX_RECENT
  );
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors in restricted environments.
  }
  return next;
}

export function EmojiPickerButton({
  onPick,
  compact = false,
  variant,
  disabled = false,
  align = 'end',
  side = 'top',
}: {
  onPick: (emoji: string) => void;
  compact?: boolean;
  variant?: 'toolbar' | 'compact' | 'composer';
  disabled?: boolean;
  align?: 'start' | 'end';
  side?: 'top' | 'bottom';
}) {
  const mode = variant ?? (compact ? 'compact' : 'toolbar');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryId>('recent');
  const [all, setAll] = useState<EmojiEntry[] | null>(() => cachedEmojis);
  const [recent, setRecent] = useState<string[]>(() => readRecent());
  const [hovered, setHovered] = useState<{
    unicode: string;
    label: string;
  } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCategory('recent');
    setRecent(readRecent());
    setHovered(null);
  }, [open]);

  useEffect(() => {
    if (!open || all) return;
    let alive = true;
    void loadAllEmojis()
      .then((entries) => {
        if (alive) setAll(entries);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, all]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [category, query]);

  const byUnicode = useMemo(() => {
    const map = new Map<string, EmojiEntry>();
    if (all) {
      for (const e of all) map.set(e.unicode, e);
    }
    return map;
  }, [all]);

  const trimmed = query.trim().toLowerCase();

  const searchResults = useMemo(() => {
    if (!trimmed || !all) return [];
    const terms = trimmed.split(/\s+/).filter(Boolean);
    const matched: { entry: EmojiEntry; score: number }[] = [];
    for (const e of all) {
      if (terms.every((t) => e.search.includes(t))) {
        matched.push({ entry: e, score: emojiScore(e, trimmed) });
      }
    }
    matched.sort((a, b) => a.score - b.score);
    return matched.slice(0, 120).map((m) => m.entry);
  }, [all, trimmed]);

  const activeCategoryMeta = CATEGORIES.find((c) => c.id === category)!;

  const categoryEmojis = useMemo(() => {
    if (!all) return [];
    if (category === 'recent') {
      // Show Smileys & Emotion right below Frequently Used so the default view feels rich.
      return all.filter((e) => e.group === 0);
    }
    const groups = activeCategoryMeta.groups ?? [];
    return all.filter((e) => groups.includes(e.group));
  }, [all, category, activeCategoryMeta]);

  const choose = (emoji: string) => {
    setRecent(recordRecent(emoji));
    setOpen(false);
    onPick(emoji);
  };

  const renderGrid = (items: { unicode: string; label: string }[]) => (
    <div className="grid grid-cols-9 gap-0.5">
      {items.map((item) => (
        <button
          key={item.unicode}
          type="button"
          className="emoji-choice"
          aria-label={
            mode === 'composer'
              ? `Insert ${item.unicode}`
              : `React with ${item.unicode}`
          }
          title={item.label}
          onMouseEnter={() => setHovered(item)}
          onFocus={() => setHovered(item)}
          onClick={() => choose(item.unicode)}
        >
          {item.unicode}
        </button>
      ))}
    </div>
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {mode === 'composer' ? (
          <IconButton icon={Smile} label="Insert emoji" disabled={disabled} />
        ) : (
          <button
            type="button"
            className={
              mode === 'compact' ? 'reaction-add' : 'channel-action-btn'
            }
            aria-label="Add reaction"
            data-tip="Add reaction"
            disabled={disabled}
          >
            <SmilePlus size={mode === 'compact' ? 13 : 15} strokeWidth={1.75} />
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          aria-label={
            mode === 'composer' ? 'Choose an emoji' : 'Choose a reaction'
          }
          className="emoji-picker-full"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            searchRef.current?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.stopPropagation();
          }}
        >
          <div
            className="flex items-center justify-between border-b px-2 pt-1"
            role="tablist"
            aria-label="Emoji categories"
          >
            {CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              const selected = !trimmed && category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={cat.label}
                  title={cat.label}
                  className={cn(
                    'flex h-8 w-8 items-center justify-center border-b-2 text-muted-foreground transition-colors hover:text-foreground',
                    selected
                      ? 'border-foreground text-foreground'
                      : 'border-transparent'
                  )}
                  onClick={() => {
                    setQuery('');
                    setCategory(cat.id);
                  }}
                >
                  <Icon size={15} strokeWidth={1.75} />
                </button>
              );
            })}
          </div>

          <div className="p-2 pb-1.5">
            <div className="relative flex items-center">
              <Search
                size={13}
                strokeWidth={1.75}
                className="pointer-events-none absolute left-2.5 text-muted-foreground"
              />
              <input
                ref={searchRef}
                type="search"
                value={query}
                placeholder="Search all emoji"
                aria-label="Search all emoji"
                className="h-8 w-full rounded-lg border bg-background pl-8 pr-2.5 text-[13px] text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && trimmed && searchResults[0]) {
                    e.preventDefault();
                    choose(searchResults[0].unicode);
                  }
                }}
              />
            </div>
          </div>

          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
          >
            {trimmed ? (
              !all ? (
                <p className="py-10 text-center text-xs text-muted-foreground">
                  Loading emoji…
                </p>
              ) : searchResults.length === 0 ? (
                <p className="py-10 text-center text-xs text-muted-foreground">
                  No emoji matches &ldquo;{query.trim()}&rdquo;
                </p>
              ) : (
                <div>
                  <div className="px-1 py-1 text-[11.5px] font-medium text-muted-foreground">
                    Search results
                  </div>
                  {renderGrid(searchResults)}
                </div>
              )
            ) : category === 'recent' ? (
              <div className="flex flex-col gap-2">
                <div>
                  <div className="px-1 py-1 text-[11.5px] font-medium text-muted-foreground">
                    Frequently used
                  </div>
                  {renderGrid(
                    recent.map((unicode) => ({
                      unicode,
                      label: byUnicode.get(unicode)?.label ?? unicode,
                    }))
                  )}
                </div>
                {categoryEmojis.length > 0 && (
                  <div>
                    <div className="px-1 py-1 text-[11.5px] font-medium text-muted-foreground">
                      Smileys &amp; emotion
                    </div>
                    {renderGrid(categoryEmojis)}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div className="px-1 py-1 text-[11.5px] font-medium text-muted-foreground">
                  {activeCategoryMeta.label}
                </div>
                {!all ? (
                  <p className="py-10 text-center text-xs text-muted-foreground">
                    Loading emoji…
                  </p>
                ) : (
                  renderGrid(categoryEmojis)
                )}
              </div>
            )}
          </div>

          <div className="flex h-8 items-center gap-2 border-t px-3 text-xs text-muted-foreground">
            {hovered ? (
              <>
                <span className="emoji text-[16px]">{hovered.unicode}</span>
                <span className="truncate font-medium text-foreground">
                  {hovered.label}
                </span>
              </>
            ) : (
              <span>Pick an emoji</span>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
