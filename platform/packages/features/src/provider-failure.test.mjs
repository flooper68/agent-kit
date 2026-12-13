import { test, expect } from 'bun:test';
import { providerFailure } from '../../../compute/provider-failure.mjs';
test('Claude errors are classified without returning upstream strings', () => {
  for (const [result, failure] of [
    ['401 authentication_error', 'credential_rejected'],
    ['OAuth token expired. Please login', 'credential_rejected'],
    ['403 OAuth authentication is not supported', 'oauth_unavailable'],
    ['403 permission_error', 'access_denied'],
    ['403 model not available', 'model'],
    ['Not logged in · Please run /login', 'login_required'],
    ['429 rate limited', 'limit'],
    ['authentication failed', 'authentication'],
    ['unknown service issue', 'runner'],
  ]) {
    expect(providerFailure({ result: result + ' private-fixture' })).toBe(
      failure
    );
  }
  expect(
    providerFailure({
      subtype: 'error_during_execution',
      errors: ['401 authentication_error', 'sensitive fixture'],
    })
  ).toBe('credential_rejected');
  expect(providerFailure({ api_error_status: 403 })).toBe('access_denied');
  expect(providerFailure({ errors: [null, {}] })).toBe('runner');
  expect(providerFailure({ subtype: 'error_max_turns' })).toBe('turns');
});
