import { useEffect, useState } from 'react';
export type ReviewFlow = {
  parent: string;
  phase:
    | 'implement'
    | 'queued'
    | 'review'
    | 'verify'
    | 'approved'
    | 'blocked'
    | 'cancelled';
  round: number;
  limit: number;
  reviewEnvironment: string;
  reviewAccount: string;
  head: string | null;
  pr: string | null;
  reason: string | null;
  rounds: {
    child: string;
    round: number;
    head: string;
    checks: string;
    verdict: 'approved' | 'changes_requested' | null;
    findings: string | null;
  }[];
};
export type Thread = {
  workflow?: ReviewFlow;
  id: string;
  parent_id: string | null;
  title: string;
  harness: string;
  role: string;
  role_id: string | null;
  target: string;
  state: string;
  depth: number;
  pending: number;
  last_at: number;
  running: number;
  spent: number;
  checkout_sha: string | null;
  account: string | null;
  environment_id: string | null;
  controller: string | null;
};
export type Device = {
  id: string;
  name: string;
  features: string[];
  seen: number | null;
};
export type Transcript = {
  setups: {
    message: string;
    name: string;
    environment: string | null;
    finished: number | null;
    failure: string | null;
    receipt: {
      configured: boolean;
      workspace: {
        sha: string;
        node: string;
        pnpm: string;
        bun?: string;
        ffmpeg?: string;
        setup?: string;
      };
    } | null;
  }[];

  messages: {
    id: string;
    body: string;
    actor: string;
    cloud_error?: string | null;
    created_at: number;
    received_at: number | null;
    sender_id: string | null;
  }[];
  turns: {
    message: string;
    state: string;
    partial: string | null;
    failure: string | null;
    workspace: string | null;
    model: string | null;
    stop_requested: number | null;
  }[];
  events: { id: number; cause: string; event: string; at: number }[];
};
export type Inbox = {
  owner: string;
  credentials: {
    environment: string | null;
    provider: 'claude' | 'github';
    alias: string;
    expires_at: number;
    status: string;
  }[];
  threads: Thread[];
  devices: Device[];
  logs: Record<string, Transcript>;
  profiles: {
    id: string;
    name: string;
    revision: number;
    profile: string;
    mac?: {
      controller: string;
      repository: string;
      model: string;
      effort: string;
    };
    target: string;
    review: {
      setup?: string;
      image?: string;
      packages?: string[];
      repository: string;
      ref: string;
      model: string;
      effort: string;
      privateRepo: boolean;
      githubProfile?: string;
    } | null;
    revoked: number | null;
  }[];
  revisions: {
    id: string;
    name: string;
    revision: number;
    harness: string;
    environment: string | null;
    children: string[];
  }[];
  roles: string[];
  harnesses: string[];
};
export type PaneSpec = {
  id: string;
  cloud?: string;
  parent?: string;
  revision?: string;
  advanced?: boolean;
  draft?: string;
};
export type Layout = { panes: PaneSpec[]; active: number; stack: boolean };
export const keyFor = (p: PaneSpec) => p.id || p.draft || p.cloud || 'new';
export const workflowLabels = {
  implement: 'Implementing',
  queued: 'Review queued',
  review: 'In review',
  verify: 'Verifying',
  approved: 'Approved',
  blocked: 'Needs attention',
  cancelled: 'Cancelled',
};
export const status = (t: Thread) =>
  t.workflow?.parent === t.id && t.state !== 'archived'
    ? workflowLabels[t.workflow.phase]
    : t.state === 'archived'
      ? 'Archived'
      : t.running
        ? 'Running'
        : t.state === 'sleeping'
          ? 'Sleeping'
          : t.pending
            ? ['Chat', 'Cloud sandbox'].includes(t.target)
              ? 'Needs attention'
              : 'Queued'
            : 'Open';
export const supports = (d: Device, h: string) =>
  h === 'Manual' ||
  d.features.includes(h) ||
  (!d.features.length && ['Claude Code', 'Codex'].includes(h));
export function readLayout(url: URL): Layout {
  const q = url.searchParams;
  const read = (suffix: string): PaneSpec => ({
    id: q.get(suffix ? 'second' : 'id') || '',
    cloud: q.get('cloud' + suffix) || undefined,
    parent: q.get('parent' + suffix) || undefined,
    revision: q.get('role' + suffix) || undefined,
    advanced:
      q.has('setup' + suffix) ||
      (url.pathname === '/threads' && q.has('new') && !suffix),
    draft: q.get('draft' + suffix) || undefined,
  });
  const panes = [read('')];
  if (q.has('second') && keyFor(read('2')) !== keyFor(panes[0]!))
    panes.push(read('2'));
  return {
    panes,
    active: q.has('right') && panes.length > 1 ? 1 : 0,
    stack: q.has('stack'),
  };
}
export function address(layout: Layout) {
  const q = new URLSearchParams();
  layout.panes.forEach((p, i) => {
    const s = i ? '2' : '';
    if (i || p.id) q.set(i ? 'second' : 'id', p.id);
    else q.set('new', '1');
    if (p.draft) q.set('draft' + s, p.draft);
    if (p.cloud) q.set('cloud' + s, p.cloud);
    if (p.parent) q.set('parent' + s, p.parent);
    if (p.revision) q.set('role' + s, p.revision);
    if (p.advanced) q.set('setup' + s, '1');
  });
  if (layout.stack) q.set('stack', '1');
  if (layout.active) q.set('right', '1');
  return (layout.panes[0]?.id ? '/threads' : '/app') + '?' + q;
}
export async function post(data: Record<string, string>) {
  const r = await fetch('/api/chat', {
    method: 'POST',
    body: new URLSearchParams(data),
  });
  if (r.status === 403) {
    location.assign('/sign-in');
    throw Error('Sign in again.');
  }
  const result = await r.json();
  if (!r.ok) throw Error(result.error || 'Unable to update thread.');
  return result.id as string;
}
export function useInbox(layout: Layout, enabled: boolean) {
  const [inbox, setInbox] = useState<Inbox>();
  const observing = inbox?.threads.some(
    (t) =>
      t.workflow &&
      ['implement', 'queued', 'review', 'verify'].includes(t.workflow.phase)
  );
  const [problem, setProblem] = useState(false);
  const [rev, bump] = useState(0);
  const query = new URLSearchParams({
    workspace: '2',
    id: enabled ? layout.panes[0]?.id || '' : '',
    second: enabled ? layout.panes[1]?.id || '' : '',
  }).toString();
  useEffect(() => {
    let pending = false;
    const controller = new AbortController();
    const read = async () => {
      if (pending || (document.hidden && !observing)) return;
      pending = true;
      try {
        const r = await fetch('/api/chat?' + query, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (r.status === 401) {
          location.assign('/sign-in');
          return;
        }
        if (!r.ok) throw Error();
        const next = await r.json();
        if (!controller.signal.aborted) {
          setInbox(next);
          setProblem(false);
        }
      } catch {
        if (!controller.signal.aborted) setProblem(true);
      } finally {
        pending = false;
      }
    };
    void read();
    const timer = setInterval(read, enabled ? 4000 : 20000);
    document.addEventListener('visibilitychange', read);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [query, rev, enabled, observing]);
  return { inbox, problem, refresh: () => bump((n) => n + 1) };
}
