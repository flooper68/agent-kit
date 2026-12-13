import { useState } from 'react';
import { Heading, Text, Button, cn } from '@agent-kit/ui/primitives';
import { CheckCircle2, CircleAlert } from 'lucide-react';

const spans = [
  {
    id: '01',
    depth: 0,
    name: 'Owner message',
    via: 'Agent Kit',
    duration: 3680,
    offset: 0,
    outcome: 'Delivered',
    detail:
      '“Check the Jira ticket before opening the PR.” This message starts the run.',
  },
  {
    id: '02',
    depth: 1,
    name: 'Developer',
    via: 'Antigravity · Cloudflare',
    duration: 3500,
    offset: 90,
    outcome: 'Finished',
    detail:
      'The PM assigned a developer to the checkout task. The run uses Cloud build v3.',
  },
  {
    id: '03',
    depth: 2,
    name: 'Gemini call',
    via: 'Model gateway',
    duration: 1750,
    offset: 180,
    outcome: '200 OK',
    detail:
      '8,200 input and 2,100 output tokens. A single usage receipt adds $0.04 to the task estimate.',
  },
  {
    id: '03a',
    depth: 3,
    name: 'Model request',
    via: 'Provider API',
    duration: 1620,
    offset: 240,
    outcome: '200 OK',
    detail:
      'The gateway authenticated this model request. The provider receipt is charged once to the parent call.',
    route: 'POST · generateContent',
    profile: 'Gemini build',
  },
  {
    id: '04',
    depth: 2,
    name: 'Jira lookup',
    via: 'Jira MCP',
    duration: 1380,
    offset: 2010,
    outcome: 'Returned',
    detail:
      'One tool invocation requested the issue summary. It produced two network attempts.',
  },
  {
    id: '05',
    depth: 3,
    name: 'HTTP attempt 1',
    via: 'Jira gateway',
    route: 'GET /issue/{id}',
    profile: 'Jira read',
    duration: 410,
    offset: 2050,
    outcome: '503',
    detail:
      'An upstream service was unavailable. The connector scheduled one retry of the read.',
  },
  {
    id: '06',
    depth: 3,
    name: 'HTTP attempt 2',
    via: 'Jira gateway',
    route: 'GET /issue/{id}',
    profile: 'Jira read',
    duration: 620,
    offset: 2710,
    outcome: '200 OK',
    detail:
      'The second request returned the issue. Both attempts belong to the same Jira lookup.',
  },
  {
    id: '07',
    depth: 2,
    name: 'Registry request',
    via: 'Network policy',
    route: 'Package registry',
    profile: 'None',
    duration: 12,
    offset: 3460,
    outcome: 'Denied',
    detail:
      'This destination is outside the allowlist. The gateway refused the connection before sending any bytes.',
  },
];

export function TraceExplorer() {
  const [id, setId] = useState('06');
  const [missing, setMissing] = useState(false);
  const selected = spans.find((s) => s.id === id)!;
  const parent = spans
    .slice(0, spans.indexOf(selected))
    .reverse()
    .find((s) => s.depth < selected.depth);
  const lost = missing && id === '06';
  const expected = spans.filter((s) => s.route);
  const received = expected.filter((s) => !(missing && s.id === '06'));
  return (
    <section id="trace" className="ak-trace ak-zone">
      <div className="ak-width">
        <p className="ak-kicker">04 / Trace explorer</p>
        <h2 className="ak-title">From a message to a network request.</h2>
        <p className="ak-description mt-4 max-w-2xl">
          Explore a sample trace. Select a call to inspect the agent,
          destination and cost. Remove a gateway receipt to see what the trace
          can still prove.
        </p>
        <div className="mt-8 overflow-hidden rounded-xl border bg-card shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
            <span className="font-mono text-xs">
              AK-0418 &nbsp; / &nbsp; 3.68 s &nbsp; / &nbsp; $0.04 est.
            </span>
            <span
              aria-live="polite"
              className="flex items-center gap-2 text-sm font-medium"
            >
              {missing ? (
                <CircleAlert size={16} className="text-warning" />
              ) : (
                <CheckCircle2 size={16} className="text-success" />
              )}
              {received.length === expected.length ? 'Matched' : 'Incomplete'} ·{' '}
              {received.length} of {expected.length} decisions
            </span>
          </div>
          <div className="grid lg:grid-cols-[1.65fr_1fr]">
            <div className="divide-y">
              {spans.map((s) => {
                const gap = missing && s.id === '06';
                return (
                  <button
                    key={s.id}
                    aria-pressed={id === s.id}
                    onClick={() => setId(s.id)}
                    className={cn(
                      'grid min-h-14 w-full grid-cols-[1fr_auto] items-center gap-3 px-4 text-left text-sm hover:bg-muted sm:grid-cols-[220px_1fr_80px]',
                      id === s.id && 'bg-muted'
                    )}
                  >
                    <span
                      style={{ paddingLeft: s.depth * 12 }}
                      className="font-medium"
                    >
                      {s.depth > 0 && (
                        <span className="mr-2 font-mono text-muted-foreground">
                          └
                        </span>
                      )}
                      {s.name}
                    </span>
                    <span className="relative hidden h-2 rounded-sm bg-foreground/5 sm:block">
                      <span
                        className={cn(
                          'absolute h-full min-w-0.5 rounded-sm',
                          gap
                            ? 'border border-dashed border-warning'
                            : s.outcome === '503' || s.outcome === 'Denied'
                              ? 'bg-warning'
                              : s.depth >= 2
                                ? 'bg-info'
                                : 'bg-foreground/60'
                        )}
                        style={{
                          left: (s.offset * 100) / spans[0]!.duration + '%',
                          width: (s.duration * 100) / spans[0]!.duration + '%',
                        }}
                      />
                    </span>
                    <span className="text-right font-mono text-xs">
                      {gap ? 'Unknown' : s.outcome}
                    </span>
                  </button>
                );
              })}
            </div>
            <aside
              className="border-t p-6 lg:border-l lg:border-t-0"
              aria-live="polite"
            >
              <Heading size="20" as="h3">
                {selected.name}
              </Heading>
              <dl className="my-4 space-y-2 text-sm">
                {[
                  ['Parent', parent?.name ?? 'Run start'],
                  ['Actor', id === '01' ? 'Owner' : 'Developer · D-07'],
                  ['Via', selected.via],
                  ['Offset', '+' + selected.offset + ' ms'],
                  ...(selected.route
                    ? [
                        ['Target', selected.route],
                        ['Profile', selected.profile],
                      ]
                    : []),
                  ['Duration', lost ? 'Unknown' : selected.duration + ' ms'],
                  ['Attempt', '0418 / 01'],
                  ['Evidence', lost ? 'Receipt missing' : 'AK-0418 / ' + id],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="text-right">{value}</dd>
                  </div>
                ))}
              </dl>
              <Text variant="muted">
                {lost
                  ? 'The runner reported a retry, but there is no corresponding gateway receipt. The network outcome cannot be verified.'
                  : selected.detail}
              </Text>
            </aside>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 border-t px-5 py-4">
            <Text variant="muted" size="13">
              Three outbound attempts and one policy denial are expected. Remove
              a receipt to test coverage.
            </Text>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setMissing(!missing);
                setId('06');
              }}
            >
              {missing ? 'Restore receipt' : 'Simulate missing receipt'}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
