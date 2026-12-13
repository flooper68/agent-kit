import { createDb, type Db } from './platform/db';
import * as schema from './accounts/accounts.schema';
export { schema };
export type Database = Db<typeof schema>;
export function createDatabase(d1: D1Database): Database {
  return createDb(d1, schema);
}
export { createCloudflareEmail } from './platform/adapters/cloudflare/cloudflare-email';
export * from './runs';
export * from './owner';
export * from './threads';
export * from './controller';
export * from './automation';
export * from './cases';
export * from './environments';
export * from './roles';
export * from './missions';
export * from './business';
export * from './limits';
export * from './review-config';
export * from './cloud';
export * from './setup';
export * from './credentials';
export * from './cli-keys';
