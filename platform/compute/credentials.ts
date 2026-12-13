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
      return value;
  } catch {
    // A missing or deleted secret must never select another account.
  }
}
