import type { AgentInfo, PermissionLevel } from '@agent-kit/protocol';
import { Select } from '@agent-kit/ui';

export interface Choices {
  model: string | null;
  effort: string | null;
  permission: PermissionLevel;
}

const PERMISSIONS: Record<PermissionLevel, string> = {
  ask: 'Ask first',
  edits: 'Edit files',
  auto: 'Decide itself',
  full: 'Full access',
};

const DEFAULT = 'default';
const small =
  'h-7 w-auto gap-1 border-0 bg-transparent px-2 text-xs shadow-none';

/** Model, effort and permission, each limited to what the agent offers. */
export function Pickers({
  agent,
  value,
  onChange,
}: {
  agent: AgentInfo | undefined;
  value: Choices;
  onChange: (change: Partial<Choices>) => void;
}) {
  const models = agent?.models ?? [];
  const model = models.find((m) => m.id === value.model);
  const efforts = (model ?? models[0])?.efforts ?? [];
  const choice = (id: string | null) => id ?? DEFAULT;
  const chosen = (id: string) => (id === DEFAULT ? null : id);
  const options = models.map((m) => ({ value: m.id, label: m.name }));
  if (!models.some((m) => m.id === DEFAULT))
    options.unshift({ value: DEFAULT, label: 'Default model' });
  if (value.model && !model)
    options.push({ value: value.model, label: value.model });

  return (
    <>
      <Select
        ariaLabel="Model"
        className={small}
        value={choice(value.model)}
        options={options}
        onValueChange={(id) => {
          const next = models.find((m) => m.id === id);
          const keeps = !value.effort || next?.efforts.includes(value.effort);
          onChange({ model: chosen(id), ...(!keeps && { effort: null }) });
        }}
      />
      {efforts.length > 0 && (
        <Select
          ariaLabel="Effort"
          className={small}
          value={choice(value.effort)}
          options={[
            { value: DEFAULT, label: 'Default effort' },
            ...efforts.map((effort) => ({
              value: effort,
              label: effort[0]!.toUpperCase() + effort.slice(1),
            })),
          ]}
          onValueChange={(id) => onChange({ effort: chosen(id) })}
        />
      )}
      <Select
        ariaLabel="Permission"
        className={small}
        value={value.permission}
        options={(agent?.permissions ?? [value.permission]).map((level) => ({
          value: level,
          label: PERMISSIONS[level],
        }))}
        onValueChange={(level) =>
          onChange({ permission: level as PermissionLevel })
        }
      />
    </>
  );
}
