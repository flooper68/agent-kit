import type { AgentInfo, PermissionLevel } from '@agent-kit/protocol';

// How an agent works in a thread, as a person chooses it.

export interface Choices {
  model: string | null;
  effort: string | null;
  /** Only for one thread, and never remembered. */
  fast?: boolean;
  permission: PermissionLevel;
}

export const isDefault = (model: string | null) =>
  !model || model === 'default';
export const sameModel = (a: string | null, b: string | null) =>
  a === b || (isDefault(a) && isDefault(b));

/**
 * Earlier choices, as far as the agent still has them. Models go away when an
 * agent is updated, and another machine may have other ones.
 */
export function fitting(
  { models, permissions }: Pick<AgentInfo, 'models' | 'permissions'>,
  { model, effort, permission }: Choices
): Choices {
  const found = models.find((m) => sameModel(m.id, model));
  // An agent that is not ready lists no models. Nothing is known then.
  const known = !models.length || isDefault(model) || Boolean(found);
  const efforts = (found ?? models[0])?.efforts;
  return {
    model: known ? model : null,
    effort:
      known && (!efforts || efforts.includes(effort ?? '')) ? effort : null,
    permission:
      !permissions.length || permissions.includes(permission)
        ? permission
        : permissions[0]!,
  };
}
