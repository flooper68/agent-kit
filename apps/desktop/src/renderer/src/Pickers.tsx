import { useState } from 'react';
import type {
  AgentInfo,
  ContextUse,
  PermissionLevel,
} from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import { FilePenLine, Hand, Route, ShieldOff } from 'lucide-react';
import { Button, MenuItem, Pick } from './ui.tsx';
import { capital, modelName, PERMISSIONS } from './words.ts';

export interface Choices {
  model: string | null;
  effort: string | null;
  permission: PermissionLevel;
}

interface PickerProps {
  agent: AgentInfo | undefined;
  value: Choices;
  onChange: (change: Partial<Choices>) => void;
  disabled?: boolean;
  /** Menus open down on the new-thread screen and up in a thread. */
  side?: 'top' | 'bottom';
}

const ICONS = { ask: Hand, edits: FilePenLine, auto: Route, full: ShieldOff };
const ALL: PermissionLevel[] = ['ask', 'edits', 'auto', 'full'];

export function PermissionPicker({
  agent,
  value,
  onChange,
  disabled,
  side = 'top',
}: PickerProps) {
  const Icon = ICONS[value.permission];
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Pick
          aria-label="Permission"
          disabled={disabled}
          data-warn={value.permission === 'full' || undefined}
        >
          <Icon size={14} strokeWidth={1.75} />
          {PERMISSIONS[value.permission].label}
        </Pick>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" side={side} className="w-[330px]">
        {(agent?.permissions.length ? agent.permissions : ALL).map((level) => (
          <MenuItem
            key={level}
            icon={ICONS[level]}
            about={PERMISSIONS[level].about}
            chosen={level === value.permission}
            onSelect={() => onChange({ permission: level })}
          >
            {PERMISSIONS[level].label}
          </MenuItem>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

export function ModelPicker({
  agent,
  value,
  onChange,
  disabled,
  side = 'top',
}: PickerProps) {
  const models = agent?.models ?? [];
  const isDefault = (id: string | null) => !id || id === 'default';
  const model = models.find((m) =>
    isDefault(value.model) ? isDefault(m.id) : m.id === value.model
  );
  const efforts = (model ?? models[0])?.efforts ?? [];
  const choose = (id: string | null) => {
    const next = models.find((m) => m.id === id) ?? models[0];
    const keeps = !value.effort || next?.efforts.includes(value.effort);
    onChange({ model: id, ...(!keeps && { effort: null }) });
  };
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Pick
          aria-label="Model"
          disabled={disabled}
          className="min-w-0 max-w-[260px]"
        >
          <b>{modelName(models, value.model)}</b>
          {value.effort && capital(value.effort)}
        </Pick>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" side={side} className="w-[280px]">
        <DropdownMenu.Label>Model</DropdownMenu.Label>
        <div className="max-h-[300px] overflow-y-auto">
          <MenuItem
            chosen={isDefault(value.model)}
            onSelect={() => choose(null)}
          >
            Default model
          </MenuItem>
          {models
            .filter((m) => !isDefault(m.id))
            .map(({ id, name }) => (
              <MenuItem
                key={id}
                chosen={id === value.model}
                onSelect={() => choose(id)}
              >
                {name}
              </MenuItem>
            ))}
        </div>
        {efforts.length > 0 && (
          <>
            <DropdownMenu.Separator />
            <DropdownMenu.Label>Effort</DropdownMenu.Label>
            <div className="flex flex-wrap gap-0.5 px-1 pb-[5px]">
              {[null, ...efforts].map((effort) => (
                <DropdownMenu.Item
                  key={effort ?? 'default'}
                  onSelect={() => onChange({ effort })}
                  data-on={effort === value.effort || undefined}
                  aria-label={`Effort: ${effort ? capital(effort) : 'Default'}`}
                  className="pick min-h-7 flex-1 justify-center px-1.5 py-0"
                >
                  {effort ? capital(effort) : 'Default'}
                </DropdownMenu.Item>
              ))}
            </div>
          </>
        )}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

const thousands = (tokens: number) =>
  tokens < 1000 ? `${tokens}` : `${Math.round(tokens / 1000)}k`;

/** How full the context is, and what to do about it. */
export function ContextRing({
  usage,
  disabled,
  onSay,
}: {
  usage: ContextUse;
  disabled: boolean;
  onSay: (command: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const percent = Math.min(100, Math.round((usage.used / usage.total) * 100));
  const colour =
    percent >= 80 ? 'hsl(var(--warning))' : 'hsl(var(--muted-foreground))';
  const say = (command: string) => {
    setOpen(false);
    onSay(command);
  };
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="icon-button"
          aria-label={`Context ${percent}% full`}
          title={`Context ${percent}% full`}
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
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="end" className="w-[264px] p-3">
        <div className="flex justify-between">
          <span className="font-medium">Context</span>
          <span className="text-muted-foreground">
            {thousands(usage.used)} of {thousands(usage.total)} · {percent}%
          </span>
        </div>
        <div className="mb-3 mt-2.5 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full"
            style={{ width: `${percent}%`, background: colour }}
          />
        </div>
        <p className="mb-2.5 text-xs text-muted-foreground">
          When it is full, the agent cannot read more of the conversation.
        </p>
        <div className="flex gap-2">
          <Button
            kind="second"
            small
            disabled={disabled}
            onClick={() => say('/compact')}
          >
            Compact
          </Button>
          <Button
            kind="quiet"
            small
            disabled={disabled}
            onClick={() => say('/clear')}
          >
            Clear
          </Button>
        </div>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
