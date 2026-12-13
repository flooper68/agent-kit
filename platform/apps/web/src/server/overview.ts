import { devices, listThreads } from '@agent-kit/features';

export const compact = (value: number) =>
  new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 1,
  })
    .format(value)
    .toLowerCase();
export const initials = (s: string) =>
  s
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0))
    .join('')
    .toUpperCase();
export const timeAgo = (at: number) => {
  const age = Math.max(0, Date.now() - at);
  if (age < 60000) return 'just now';
  if (age < 3600000) return Math.floor(age / 60000) + ' min ago';
  if (age < 86400000) return Math.floor(age / 3600000) + ' h ago';
  return Math.floor(age / 86400000) + ' d ago';
};

export async function overview(db: D1Database) {
  const today = Math.floor(Date.now() / 86400000) * 86400000;
  const [threads, hosts, usage, costs, inbox] = await Promise.all([
    listThreads(db),
    devices(db),
    db
      .prepare(
        `SELECT daily,concurrency,
     (SELECT count(*) FROM turns WHERE state='claimed') AS working,
     (SELECT coalesce(sum(input_tokens+output_tokens),0) FROM turns WHERE finished>=?) AS tokens,
     (SELECT sum(estimated_micros) FROM turns WHERE finished>=?) AS micros,
     (SELECT count(*) FROM turns WHERE finished>=? AND estimated_micros IS NOT NULL) AS priced FROM limits WHERE id=1`
      )
      .bind(today, today, today)
      .first<{
        daily: number | null;
        concurrency: number;
        working: number;
        tokens: number;
        micros: number | null;
        priced: number;
      }>(),
    db
      .prepare(
        `SELECT t.id,c.label AS machine,s.spent,
     EXISTS(SELECT 1 FROM messages m JOIN turns u ON u.message=m.id WHERE m.thread_id=t.id AND u.state='claimed') AS running
     FROM threads t JOIN thread_costs s ON s.id=t.id LEFT JOIN assignments a ON a.thread=t.id LEFT JOIN controllers c ON a.controller=c.id`
      )
      .all<{
        id: string;
        machine: string | null;
        spent: number;
        running: number;
      }>(),
    db
      .prepare(
        `SELECT * FROM (
     SELECT 'GitBranch' AS icon, title, 'Child requested' AS reason, requested AS at, '/roles' AS href FROM decisions WHERE state='pending'
     UNION ALL SELECT 'ShieldCheck',title,CASE WHEN stage='owner' THEN 'Ready for review' ELSE 'Blocked' END,updated,'/missions?id='||id FROM missions WHERE stage IN ('owner','blocked')
     UNION ALL SELECT 'Bot',name,'Role draft',created,'/roles' FROM roles WHERE published IS NULL AND retired IS NULL
     UNION ALL SELECT 'CircleAlert',t.title,'Turn failed',u.finished,'/activity?message='||u.message FROM turns u JOIN messages m ON m.id=u.message JOIN threads t ON t.id=m.thread_id WHERE u.state='failed' AND u.finished>=? AND t.state!='archived' AND NOT EXISTS (SELECT 1 FROM messages m2 JOIN turns u2 ON u2.message=m2.id WHERE m2.thread_id=t.id AND u2.finished>u.finished AND u2.state='completed')
   ) ORDER BY at DESC LIMIT 10`
      )
      .bind(today)
      .all<{
        icon: string;
        title: string;
        reason: string;
        at: number;
        href: string;
      }>(),
  ]);
  if (!usage) throw new Error('Missing workspace limits');
  const connected = hosts.filter((h) => !h.revoked);
  const info = new Map(costs.results.map((c) => [c.id, c]));
  const rows = threads.map((t) => {
    const detail = info.get(t.id);
    const spent = detail?.spent ?? 0;
    const state =
      t.state === 'archived'
        ? 'Archived'
        : detail?.running
          ? 'Running'
          : t.state === 'sleeping'
            ? 'Sleeping'
            : spent >= t.budget
              ? 'At limit'
              : t.pending
                ? ['Chat', 'Cloud sandbox'].includes(t.target)
                  ? 'Needs attention'
                  : 'Queued'
                : 'Active';
    return { ...t, spent, machine: detail?.machine || t.target, state };
  });
  const open = rows.filter((t) => t.state !== 'Archived');
  const pending = open.filter((t) => t.pending > 0);
  const attention = [
    ...inbox.results,
    ...pending.map((t) => ({
      icon: t.state === 'At limit' ? 'Pause' : 'MessagesSquare',
      title: t.title,
      reason:
        t.state === 'At limit'
          ? 'Token target reached'
          : t.pending + ' queued ' + (t.pending === 1 ? 'message' : 'messages'),
      at: t.last_at,
      href: '/threads?id=' + t.id,
    })),
  ].sort((a, b) => b.at - a.at);
  const byId = new Map(open.map((t) => [t.id, t]));
  let root =
    open.find((t) => t.state === 'Running') ??
    open.find((t) => t.parent_id) ??
    open[0];
  for (let i = 0; i < 3 && root?.parent_id; i++) {
    const parent = byId.get(root.parent_id);
    if (!parent) break;
    root = parent;
  }
  const children = open.filter((t) => t.parent_id === root?.id);
  return { rows, root, children, usage, connected, attention, open };
}
export type SummaryThread = Awaited<
  ReturnType<typeof overview>
>['rows'][number];
