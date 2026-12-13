import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { mcp } from '@better-auth/mcp';
import { emailOTP, jwt } from 'better-auth/plugins';
import {
  createCloudflareEmail,
  schema,
  isOwner,
  ownerEmail,
  OWNER_ID,
} from '@agent-kit/features';
import { getDb } from './db';
import type { AppEnv } from './env';

export function auth(env: AppEnv) {
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32)
    throw new Error('Auth is not configured');
  const mail = createCloudflareEmail({
    binding: env.EMAIL,
    from: { email: env.EMAIL_FROM, name: 'Agent Kit' },
  });
  return betterAuth({
    appName: 'Agent Kit',
    baseURL: env.APP_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.APP_URL],
    database: drizzleAdapter(getDb(env), {
      provider: 'sqlite',
      schema,
      transaction: false,
    }),
    advanced: {
      cookiePrefix: 'agent_kit',
      useSecureCookies: env.APP_URL.startsWith('https:'),
    },
    session: { expiresIn: 7 * 86400, disableSessionRefresh: true },
    emailAndPassword: { enabled: false },
    databaseHooks: {
      user: { create: { before: async () => false as const } },
      session: {
        create: {
          before: async (session) =>
            session.userId === OWNER_ID ? undefined : false,
        },
      },
    },
    telemetry: { enabled: false },
    rateLimit: { enabled: true, storage: 'database', window: 60, max: 90 },
    plugins: [
      jwt(),
      mcp({
        resource: env.APP_URL + '/mcp',
        loginPage: '/connect',
        consentPage: '/consent',
        scopes: ['openid', 'profile', 'email', 'offline_access'],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        extensions: [
          {
            claims: {
              accessToken: async ({ user, sessionId }) => {
                if (!user || user.id !== OWNER_ID || !sessionId)
                  throw new Error('Owner session required');
                return { ak_session: sessionId };
              },
            },
          },
        ],
      }),
      emailOTP({
        disableSignUp: true,
        storeOTP: 'hashed',
        allowedAttempts: 5,
        expiresIn: 600,
        otpLength: 8,
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== 'sign-in' || email !== (await ownerEmail(env.DB)))
            throw new Error('Owner only');
          await mail.send({
            to: { email },
            subject: 'Your Agent Kit sign-in code',
            text:
              'Your Agent Kit code is ' +
              otp +
              '. It expires in 10 minutes. Ignore this email if you did not request a code.',
            html:
              '<h2>Sign in to Agent Kit</h2><p>Your code expires in 10 minutes.</p><p style="font-size:28px;letter-spacing:5px"><b>' +
              otp +
              '</b></p><p>If you did not request this code, you can ignore this message.</p>',
          });
        },
      }),
    ],
  });
}

export async function signedInOwner(request: Request, env: AppEnv) {
  const current = await auth(env).api.getSession({ headers: request.headers });
  if (
    !current ||
    !isOwner(current.user) ||
    current.user.email !== (await ownerEmail(env.DB))
  )
    return null;
  return current.user;
}
export function sameOrigin(request: Request, env: AppEnv) {
  return (
    request.headers.get('origin') === env.APP_URL &&
    request.headers.get('content-type')?.split(';')[0] ===
      'application/x-www-form-urlencoded'
  );
}

export function redirectWithCookies(result: Response, path: string) {
  const headers = new Headers({ location: path });
  for (const cookie of result.headers.getSetCookie())
    headers.append('set-cookie', cookie);
  return new Response(null, { status: 303, headers });
}
