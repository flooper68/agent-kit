import {
  allowedBinding,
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
      return provider === 'claude' ? value.trim() : value;
  } catch {
    // A missing or deleted secret must never select another account.
  }
}
