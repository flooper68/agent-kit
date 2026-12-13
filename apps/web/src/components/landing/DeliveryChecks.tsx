import { Text } from '@agent-kit/ui/primitives';
import { CircleDashed, ArrowUpRight } from 'lucide-react';
import type { Scenario } from './WorkflowShowcase';
import scenarios from './scenarios.json';

export function DeliveryChecks({
  scenario,
  select,
}: {
  scenario: Scenario;
  select: (scenario: Scenario) => void;
}) {
  return (
    <section id="verification" className="ak-zone ak-verification">
      <div className="ak-width ak-checks">
        <div>
          <p className="ak-kicker">05 / Delivery checks</p>
          <h2 className="ak-title">What counts as ready?</h2>
          <Text size="16" variant="muted" className="mt-5 max-w-md">
            Each preview is a specification. It stays unverified until we can
            repeat the workflow on real machines and inspect the resulting trace
            and artifacts.
          </Text>
        </div>
        <div className="divide-y border-y">
          {scenarios.map((item) => (
            <details key={item.id} open={item === scenario} className="group">
              <summary className="cursor-pointer py-5 text-sm font-medium hover:underline sm:text-base">
                {item.label}{' '}
                <span className="float-right font-mono text-xs font-normal text-muted-foreground">
                  Awaiting live run
                </span>
              </summary>
              <div className="pb-6 pl-4">
                <ul className="space-y-3">
                  {item.checks.map((check) => (
                    <li
                      key={check}
                      className="flex items-start gap-3 text-sm leading-6"
                    >
                      <CircleDashed
                        aria-hidden
                        className="mt-1 shrink-0 text-muted-foreground"
                        size={16}
                      />
                      {check}
                    </li>
                  ))}
                </ul>
                <button
                  className="mt-5 flex items-center gap-1 text-sm font-semibold hover:underline"
                  onClick={() => {
                    select(item);
                    document.getElementById('workflows')?.scrollIntoView();
                  }}
                >
                  View {item.label.toLowerCase()} demo{' '}
                  <ArrowUpRight size={15} />
                </button>
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
