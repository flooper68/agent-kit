import {
  allowedBinding,
  isApiBinding,
  type Provider,
  type SecretRef,
} from '../packages/features/src/credential-ref';
type Bindings = Record<string, unknown>;

export function inventory(env: object, user: string) {
  return (['claude', 'github'] as const).flatMap((provider) =>
    Object.keys(env)
      .filter((slot) => allowedBinding(user, provider, slot))
      .map((slot) => ({ provider, slot }))
  );
}

// Reject obvious paste errors before starting a guest. Readiness is not a provider login.
export function validProviderValue(value: string) {
  return (
    !/[\s"'\x60]/.test(value) &&
    !/^(?:CLAUDE_CODE_OAUTH_TOKEN=|ANTHROPIC_API_KEY=)/i.test(value) &&
    value.length > 0
  );
}

// Terminal copies can wrap one long subscription value across display lines.
// Only join a single, complete token-shaped value. Do not search surrounding
// prose, parse shell commands, or transform GitHub credentials or API keys.
export function subscriptionValue(raw: string) {
  const value = raw.trim();
  if (validProviderValue(value)) return value;
  // Some terminal paste modes replace a soft line break with horizontal spacing.
  const pieces = value.split(/[ \t]*\r?\n[ \t]*|[ \t]+/);
  if (
    pieces.length !== 2 ||
    !pieces[0]?.startsWith('sk-ant-oat') ||
    pieces.some((part) => !part || !/^[-A-Za-z0-9_]+$/.test(part))
  )
    return value;
  const joined = pieces.join('');
  if (
    !/^sk-ant-oat[0-9]+-[A-Za-z0-9_-]+$/.test(joined) ||
    joined.indexOf('sk-ant-', 1) !== -1
  )
    return value;
  return joined;
}

export async function readBinding(
  env: object,
  provider: Provider,
  ref?: SecretRef | null
) {
  if (
    !ref ||
    ref.provider !== provider ||
    !Number.isSafeInteger(ref.expires) ||
    ref.expires <= Date.now() ||
    !allowedBinding(ref.user, provider, ref.slot) ||
    !Object.hasOwn(env, ref.slot)
  )
    return;
  const binding = (env as Bindings)[ref.slot];
  try {
    const value =
      typeof binding === 'string'
        ? binding
        : await (binding as SecretsStoreSecret).get();
    if (typeof value === 'string' && value.trim() && ref.expires > Date.now())
      return provider === 'github'
        ? value
        : isApiBinding(ref.user, ref.slot)
          ? value.trim()
          : subscriptionValue(value);
  } catch {
    // A missing or deleted secret must never select another account.
  }
}
