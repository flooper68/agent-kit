import { devices, listThreads } from '@agent-kit/features';

export const timeAgo = (at: number) => {
  const age = Math.max(0, Date.now() - at);
  if (age < 60000) return 'just now';
  if (age < 3600000) return Math.floor(age / 60000) + ' min ago';
  if (age < 86400000) return Math.floor(age / 3600000) + ' h ago';
  return Math.floor(age / 86400000) + ' d ago';
};

export async function overview(db: D1Database) {
  const today = Math.floor(Date.now() / 86400000) * 86400000;
  const [threads, hosts, placement, inbox] = await Promise.all([
    listThreads(db),
    devices(db),
    db
      .prepare(
        `SELECT t.id,c.label AS machine,
     EXISTS(SELECT 1 FROM messages m JOIN turns u ON u.message=m.id WHERE m.thread_id=t.id AND u.state='claimed') AS running
     FROM threads t LEFT JOIN assignments a ON a.thread=t.id LEFT JOIN controllers c ON a.controller=c.id`
      )
      .all<{
        id: string;
        machine: string | null;
        running: number;
      }>(),
    db
      .prepare(
        `SELECT * FROM (
     SELECT 'GitBranch' AS icon, title, 'Child requested' AS reason, requested AS at, '/roles' AS href FROM decisions WHERE state='pending'
     UNION ALL SELECT 'CircleAlert',t.title,'Turn failed',u.finished,'/activity?message='||u.message FROM turns u JOIN messages m ON m.id=u.message JOIN threads t ON t.id=m.thread_id WHERE u.state='failed' AND t.harness!='Local fixture' AND u.finished>=? AND t.state!='archived' AND NOT EXISTS (SELECT 1 FROM messages m2 JOIN turns u2 ON u2.message=m2.id WHERE m2.thread_id=t.id AND u2.finished>u.finished AND u2.state='completed')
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

  const connected = hosts.filter((h) => !h.revoked);
  const info = new Map(placement.results.map((c) => [c.id, c]));
  const rows = threads.map((t) => {
    const detail = info.get(t.id);
    const state =
      t.state === 'archived'
        ? 'Archived'
        : detail?.running
          ? 'Running'
          : t.state === 'sleeping'
            ? 'Sleeping'
            : t.pending
              ? ['Chat', 'Cloud sandbox'].includes(t.target)
                ? 'Needs attention'
                : 'Queued'
              : 'Active';
    return { ...t, machine: detail?.machine || t.target, state };
  });
  const open = rows.filter((t) => t.state !== 'Archived');
  const pending = open.filter((t) => t.pending > 0);
  const attention = [
    ...inbox.results,
    ...pending.map((t) => ({
      icon: 'MessagesSquare',
      title: t.title,
      reason:
        t.pending + ' queued ' + (t.pending === 1 ? 'message' : 'messages'),
      at: t.last_at,
      href: '/threads?id=' + t.id,
    })),
  ].sort((a, b) => b.at - a.at);
  return { rows, connected, attention, open };
}
export type SummaryThread = Awaited<
  ReturnType<typeof overview>
>['rows'][number];
