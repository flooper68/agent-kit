import type {
  AgentInfo,
  ContextUse,
  PermissionLevel,
} from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import { FilePenLine, Hand, Route, ShieldOff } from 'lucide-react';
import type { Choices } from './choices.ts';
import { ContextCard } from './ContextCard.tsx';
import { MenuItem, Pick } from './ui.tsx';
import type { Entry } from './world.ts';
import { PERMISSIONS } from './words.ts';

export interface PickerProps {
  agent: AgentInfo | undefined;
  value: Choices;
  onChange: (change: Partial<Choices>) => void;
  disabled?: boolean;
  /** Menus open down on the new-thread screen and up in a thread. */
  side?: 'top' | 'bottom';
  /** A turn runs, which may finish with what it began with. */
  working?: boolean;
}

export const ICONS = {
  ask: Hand,
  edits: FilePenLine,
  auto: Route,
  full: ShieldOff,
};
const ALL: PermissionLevel[] = ['ask', 'edits', 'auto', 'full'];

export function PermissionPicker({
  agent,
  value,
  onChange,
  disabled,
  side = 'top',
  working,
  next,
}: PickerProps & {
  /** It gets less when its turn ends. */
  next?: PermissionLevel;
}) {
  const shown = next ?? value.permission;
  const Icon = ICONS[shown];
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Pick
          aria-label="Permission"
          disabled={disabled}
          data-warn={value.permission === 'full' || undefined}
        >
          <Icon size={14} strokeWidth={1.75} />
          <span>
            {PERMISSIONS[shown].label}
            {next && (
              <span className="text-muted-foreground"> after this turn</span>
            )}
          </span>
        </Pick>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" side={side} className="w-[330px]">
        {(agent?.permissions.length ? agent.permissions : ALL).map((level) => (
          <MenuItem
            key={level}
            icon={ICONS[level]}
            about={PERMISSIONS[level].about}
            chosen={level === shown}
            onSelect={() => onChange({ permission: level })}
          >
            {PERMISSIONS[level].label}
          </MenuItem>
        ))}
        {working && (
          <p className="mt-1 border-t px-2 pb-1 pt-2 text-xs text-muted-foreground">
            {next
              ? `It still works with “${PERMISSIONS[value.permission].label}”. The thread that started it has less now.`
              : 'More permission may count only from the next turn.'}
          </p>
        )}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

/** How full the context is. A click shows what it holds. */
export function ContextRing({
  entry,
  usage,
}: {
  entry: Entry;
  usage: ContextUse;
}) {
  const percent = Math.min(100, Math.round((usage.used / usage.total) * 100));
  const colour =
    percent >= 80 ? 'hsl(var(--warning))' : 'hsl(var(--muted-foreground))';
  return (
    <ContextCard
      entry={entry}
      trigger={
        <button
          type="button"
          className="icon-button"
          aria-label={`Context ${percent}% full`}
          data-tip={`Context ${percent}% full`}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            {[
              { stroke: 'hsl(var(--border))' },
              { stroke: colour, strokeDasharray: `${percent * 0.377} 37.7` },
            ].map((line, i) => (
              <circle
                key={i}
                cx="8"
                cy="8"
                r="6"
                fill="none"
                strokeWidth="2.5"
                transform="rotate(-90 8 8)"
                {...line}
              />
            ))}
          </svg>
        </button>
      }
    />
  );
}
