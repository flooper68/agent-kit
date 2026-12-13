export const OWNER_ID = 'owner';
export function isOwner(
  user: { id: string; emailVerified: boolean } | undefined | null
) {
  return user?.id === OWNER_ID && user.emailVerified === true;
}
export function normalizeEmail(email: unknown) {
  return typeof email === 'string' ? email.toLowerCase().trim() : '';
}
export async function ownerEmail(db: D1Database) {
  return db
    .prepare(
      'SELECT email FROM user WHERE id=? AND email_verified=1 AND coalesce(banned,0)=0'
    )
    .bind(OWNER_ID)
    .first<string>('email');
}
