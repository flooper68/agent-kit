import { useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronRight,
  Cloud,
  Cpu,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Laptop,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@agent-kit/ui/primitives';
import gpu from './studio/gpu.webp';
import cloud from './studio/cloud.webp';
import desktop from './studio/desktop.webp';

const agents = [
  {
    name: 'Product manager',
    harness: 'Claude Code',
    location: 'Cloud',
    status: 'Coordinating',
    icon: GitBranch,
    action: 'Assign the checkout fix',
    text: 'I split the epic into a browser fix and a regression test. The developer can use the Mac while the test runs in a cloud sandbox.',
    receipt: '2 assignments created',
    cost: '$0.32',
    tokens: '4,208',
    request: 'Ask for the next milestone',
    reply:
      'The next milestone is a reviewable patch with desktop and mobile captures. I’ll wait for both before requesting approval.',
  },
  {
    name: 'Developer',
    harness: 'Antigravity',
    location: 'Mac Studio',
    status: 'Working',
    icon: Terminal,
    action: 'Fix mobile checkout',
    text: 'The payment sheet now fits on smaller screens. I ran Playwright against the checkout flow and attached two screenshots to the pull request.',
    receipt: '2 screenshots attached',
    cost: '$0.18',
    tokens: '6,240',
    request: 'Request a tablet check',
    reply:
      'The tablet run passed at 768 pixels. I added the new capture to the same pull request and notified the reviewer.',
  },
  {
    name: 'Reviewer',
    harness: 'Codex',
    location: 'Cloud',
    status: 'Reviewing',
    icon: GitPullRequest,
    action: 'Review the patch',
    text: 'The patch passes the checkout tests. I’m checking keyboard focus after the payment sheet closes before sending my review to the PM.',
    receipt: '3 checks passed',
    cost: '$0.09',
    tokens: '2,135',
    request: 'Ask about keyboard focus',
    reply:
      'Focus returns to the checkout button in both browsers. I recorded the result on the current commit. The merge still needs your approval.',
  },
];

export function ProductTour() {
  const [index, show] = useState(1);
  const [asked, setAsked] = useState<number[]>([]);
  const active = agents[index]!;
  const sent = asked.includes(index);
  return (
    <section
      className="ak-tour ak-zone"
      id="platform"
      aria-labelledby="tour-title"
    >
      <div className="ak-width">
        <div className="ak-tour-heading">
          <div>
            <p className="ak-kicker">01 / Platform</p>
            <h2 className="ak-title" id="tour-title">
              One task, many threads.
            </h2>
          </div>
          <p className="ak-description">
            See what each agent is doing. Pick a thread and try a follow-up
            without going through the orchestrator.
          </p>
        </div>
        <div className="ak-console">
          <div className="ak-console-bar">
            <span className="ak-traffic" aria-hidden>
              <i />
              <i />
              <i />
            </span>
            <span>Agent Kit</span>
            <ChevronRight size={14} />
            <strong>Checkout reliability</strong>
            <span className="ak-preview">Interactive demo</span>
          </div>
          <div className="ak-console-body">
            <div className="ak-inbox" role="group" aria-label="Example threads">
              <div className="ak-label">
                Threads <span>03</span>
              </div>
              {agents.map(({ name, harness, icon: Icon }, i) => (
                <button
                  key={harness}
                  aria-pressed={i === index}
                  onClick={() => show(i)}
                >
                  <span className="ak-agent-icon">
                    <Icon size={18} />
                  </span>
                  <span>
                    <strong>{name}</strong>
                    <small>{harness}</small>
                  </span>
                </button>
              ))}
            </div>
            <div className="ak-thread">
              <div className="ak-thread-meta">
                <span className="ak-signal" />
                {active.status}
                <span>·</span>
                {active.location}
                <span>·</span>
                {active.harness}
              </div>
              <h3>{active.action}</h3>
              <div aria-live="polite">
                <p>{sent ? active.reply : active.text}</p>
                <span className="ak-receipt">
                  <Check size={14} />
                  {sent ? 'Reply received' : active.receipt}
                </span>
              </div>
              <Button
                variant="outline"
                disabled={sent}
                onClick={() => setAsked([...asked, index])}
              >
                {sent ? 'Message delivered' : active.request}
                {!sent && <ArrowRight size={15} />}
              </Button>
            </div>
            <aside className="ak-details">
              <div className="ak-label">Run details</div>
              <dl>
                {[
                  ['Role', active.name],
                  ['Machine', active.location],
                  ['Tokens', active.tokens],
                  ['Est. cost', active.cost],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <a href="#trace">
                Explore a sample trace <ArrowRight size={14} />
              </a>
            </aside>
          </div>
        </div>
      </div>
    </section>
  );
}

const machines: {
  art: string;
  name: string;
  icon: LucideIcon;
  text: string;
  demo: string;
  link: string;
}[] = [
  {
    art: desktop,
    name: 'Local workstation',
    icon: Laptop,
    text: 'Pair your Mac with an outbound controller. Run browser checks next to the code and queue messages while the machine is offline.',
    demo: 'threads',
    link: 'See a thread resume',
  },
  {
    art: cloud,
    name: 'Cloud sandbox',
    icon: Cloud,
    text: 'Start a clean workspace for a ticket. Save the developer’s progress and release compute while the reviewer reads the patch.',
    demo: 'development',
    link: 'Follow a pull request',
  },
  {
    art: gpu,
    name: 'Office GPU',
    icon: Cpu,
    text: 'Give a spare machine a Video Maker environment. Check the GPU, render a scene in Blender and cut the finished frames together.',
    demo: 'marketing',
    link: 'Try GPU placement',
  },
];

export function Machines({ onSelect }: { onSelect: (id: string) => void }) {
  return (
    <section
      className="ak-width ak-zone"
      id="machines"
      aria-labelledby="machines-heading"
    >
      <p className="ak-kicker">02 / Machines</p>
      <h2 className="ak-title" id="machines-heading">
        Run the job where it fits.
      </h2>
      <div className="ak-machines">
        {machines.map(({ art, name, icon: Icon, text, demo, link }) => (
          <button key={name} onClick={() => onSelect(demo)}>
            <div className="ak-hardware">
              <img src={art} loading="lazy" alt="" width="920" height="626" />
            </div>
            <div className="ak-machine-copy">
              <h3>
                <Icon size={21} />
                {name}
              </h3>
              <p>{text}</p>
              <span>
                {link} <ExternalLink size={14} />
              </span>
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}
