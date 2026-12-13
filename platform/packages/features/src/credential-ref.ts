export type Provider = 'claude' | 'github';
export type SecretRef = {
  user: string;
  environment: string | null;
  provider: Provider;
  slot: string;
  expires: number;
  id: string;
  version: number;
};
export function bindingPrefix(user: string, provider: Provider) {
  const key =
    user === 'owner'
      ? 'OWNER'
      : 'U' +
        Array.from(new TextEncoder().encode(user), (x) =>
          x.toString(16).padStart(2, '0')
        )
          .join('')
          .toUpperCase();
  return 'AK_' + key + '_' + provider.toUpperCase() + '_';
}

// A separate binding namespace makes API billing an explicit choice.
export function isApiBinding(user: string, slot: string) {
  const prefix = bindingPrefix(user, 'claude').replace(
    /CLAUDE_$/,
    'ANTHROPIC_'
  );
  return (
    slot.startsWith(prefix) &&
    /^[A-Z][A-Z0-9_]{0,47}$/.test(slot.slice(prefix.length))
  );
}

// A caller supplies a typed reference, never an arbitrary env lookup.
export function allowedBinding(user: string, provider: Provider, slot: string) {
  if (
    !user ||
    !['claude', 'github'].includes(provider) ||
    typeof slot !== 'string'
  )
    return false;
  if (provider === 'claude' && isApiBinding(user, slot)) return true;
  const prefix = bindingPrefix(user, provider);
  if (slot.startsWith(prefix))
    return /^[A-Z][A-Z0-9_]{0,47}$/.test(slot.slice(prefix.length));
  // Upgrades can explicitly link pre-existing single-owner Worker secrets.
  return (
    user === 'owner' &&
    (provider === 'claude'
      ? /^CLAUDE_CODE_OAUTH_TOKEN(_[A-Z][A-Z0-9_]{0,30})?$/.test(slot)
      : slot === 'GITHUB_READ_TOKEN')
  );
}
export type References = { claude: SecretRef | null; github: SecretRef | null };
