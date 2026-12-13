// Do not return or log upstream text. It may contain source, credentials or user input.
export function providerFailure(result) {
  const reason = [
    result?.result,
    ...(Array.isArray(result?.errors) ? result.errors : []),
    result?.startup_failure_reason,
    Number.isInteger(result?.api_error_status)
      ? String(result.api_error_status)
      : '',
  ]
    .filter((value) => typeof value === 'string')
    .join('\n');
  if (
    result?.subtype === 'error_max_turns' ||
    /max_turns/i.test(result?.subtype || '')
  )
    return 'turns';
  if (
    /oauth_org_not_allowed|oauth.{0,60}(?:not (?:allowed|supported)|disabled)|(?:not (?:allowed|supported)|disabled).{0,60}oauth/i.test(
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
  if (
    /org_config_refused|verification_required|\b403\b|permission_error|forbidden|access denied/i.test(
      reason
    )
  )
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
