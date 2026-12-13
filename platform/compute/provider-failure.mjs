// Do not return or log upstream text. It may contain source, credentials or user input.
export function providerFailure(result) {
  const reason = typeof result?.result === 'string' ? result.result : '';
  if (
    result?.subtype === 'error_max_turns' ||
    /max_turns/i.test(result?.subtype || '')
  )
    return 'turns';
  if (
    /oauth.{0,60}(?:not (?:allowed|supported)|disabled)|(?:not (?:allowed|supported)|disabled).{0,60}oauth/i.test(
      reason
    )
  )
    return 'oauth_unavailable';
  if (/rate.limit|\b429\b|usage limit/i.test(reason)) return 'limit';
  if (
    /\b401\b|authentication_error|invalid (?:oauth |api |bearer )?(?:token|key)|expired token|token (?:has )?expired/i.test(
      reason
    )
  )
    return 'credential_rejected';
  if (
    /model.{0,80}(not (?:available|found|supported)|unavailable|does not exist|not have access)|(?:access to|unknown|invalid|unavailable) (?:the |this )?model|unsupported effort/i.test(
      reason
    )
  )
    return 'model';
  if (/\b403\b|permission_error|forbidden|access denied/i.test(reason))
    return 'access_denied';
  if (
    /not logged in|please (?:run )?\/?login|credentials? (?:not found|missing)/i.test(
      reason
    )
  )
    return 'login_required';
  if (/authenticat|login/i.test(reason)) return 'authentication';
  if (/model|effort/i.test(reason)) return 'model';
  return 'runner';
}
