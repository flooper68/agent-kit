import { env } from 'cloudflare:workers';
import {
  changeCredential,
  field,
  InputError,
  type Change,
} from '@agent-kit/features';
import { signedInOwner, sameOrigin } from './auth';
export async function credentialSettings(request: Request, providers: boolean) {
  const page = providers ? '/providers' : '/credentials';
  const owner = await signedInOwner(request, env);
  if (!owner)
    return new Response(null, {
      status: 302,
      headers: { location: '/sign-in' },
    });
  let error = '';
  if (request.method === 'POST') {
    if (!sameOrigin(request, env)) return new Response(null, { status: 403 });
    const form = await request.formData();
    const identity = (suffix = '') => ({
      id: field(form, 'id' + suffix),
      version: Number(field(form, 'version' + suffix)),
    });
    const replacement = (suffix = '') => ({
      ...identity(suffix),
      slot: field(form, 'slot' + suffix, 128),
      expiresAt: field(form, 'expiry' + suffix) + 'Z',
    });
    try {
      const action = field(form, 'action');
      let change: Change;
      switch (action) {
        case 'link': {
          const [provider, slot] = field(form, 'binding', 140).split('/');
          if (!slot || provider !== (providers ? 'claude' : 'github'))
            throw new InputError('Choose a binding.');
          change = {
            action,
            ...(provider === 'github'
              ? { environment: field(form, 'environment') }
              : {}),
            provider,
            alias: provider === 'github' ? '' : field(form, 'alias', 31),
            slot,
            expiresAt: field(form, 'expiry') + 'Z',
          };
          break;
        }
        case 'assign':
          change = {
            action,
            environment: field(form, 'environment'),
            ...identity(),
          };
          break;
        case 'rotate':
          change = { action, ...replacement() };
          break;
        case 'expiry':
          change = {
            action,
            ...identity(),
            expiresAt: field(form, 'expiry') + 'Z',
          };
          break;
        case 'remove':
          change = { action, ...identity() };
          break;
        case 'remove_all':
          if (field(form, 'confirmation') !== 'REMOVE ALL')
            throw new InputError('Type REMOVE ALL to unlink all credentials.');
          change = {
            action,
            provider: providers ? 'claude' : 'github',
            confirm: 'REMOVE ALL',
          };
          break;
        case 'rotate_all':
          change = {
            action,
            provider: providers ? 'claude' : 'github',
            replacements: form
              .getAll('row')
              .map((row) => replacement(String(row))),
          };
          break;
        default:
          throw new InputError('Unknown credential action.');
      }
      await changeCredential(env, owner.id, change);
      return new Response(null, {
        status: 303,
        headers: {
          location:
            page +
            '?saved=1' +
            ('environment' in change && change.environment
              ? '&environment=' + encodeURIComponent(change.environment)
              : ''),
        },
      });
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      error = e.message;
    }
  }

  return { owner, error, providers };
}
