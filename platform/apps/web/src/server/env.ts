import type { JobEnvelope } from '@agent-kit/features';
export interface AppEnv {
  CONNECTOR_CONFIG?: string;
  WEBHOOK_SECRET?: string;
  COMPUTE?: Fetcher;
  DB: D1Database;
  FILES: R2Bucket;
  APP_QUEUE: Queue<JobEnvelope>;
  EMAIL: SendEmail;
  EMAIL_FROM: string;
  APP_URL: string;
  BETTER_AUTH_SECRET: string;
  RL_AUTH_IP: RateLimit;
  CF_VERSION_METADATA: WorkerVersionMetadata;
}
declare global {
  namespace Cloudflare {
    interface Env extends AppEnv {}
  }
}
