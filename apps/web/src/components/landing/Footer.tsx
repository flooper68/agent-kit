import { ArrowUp, ArrowRight, Plus } from 'lucide-react';
import { Brand } from './Header';

const questions = [
  [
    'What can I try today?',
    'The thread tour, six films, GPU placement simulator and trace explorer use sample data. They work without an account. No machines are paired or model calls made by this preview.',
  ],
  [
    'Can the PM and developer use different models?',
    'Yes, that’s the design. The development demo pairs a Claude Code product manager with an Antigravity developer and a Codex reviewer. Each keeps its own thread, runtime and budget.',
  ],
  [
    'Where do credentials live?',
    'The planned gateway holds API keys and injects them only for approved calls. An environment declares its MCP servers and allowed operations. Native sign-ins stay with their provider client on a trusted device.',
  ],
  [
    'What if a machine goes offline?',
    'The controller will queue messages and reconcile the previous job before resuming from a checkpoint. A GPU job waits for an approved GPU machine. You can try both cases in the marketing demo.',
  ],
  [
    'How will I know what an agent spent?',
    'Each model call should record its provider receipt, tokens and cost against one run. The trace explorer shows how a missing network receipt leaves an action unverified, even when the task succeeds.',
  ],
];

export function FAQ() {
  return (
    <section className="ak-width ak-zone ak-faq" id="faq">
      <div>
        <p className="ak-kicker">06 / FAQ</p>
        <h2 className="ak-title">Questions, answered.</h2>
      </div>
      <div>
        {questions.map(([question, answer]) => (
          <details key={question}>
            <summary>
              {question}
              <Plus size={19} />
            </summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function Footer({ landing = false }) {
  return (
    <footer className="ak-footer">
      <div className="ak-width">
        {landing && (
          <div className="ak-footer-links">
            <Brand />
            <nav aria-label="Footer">
              <a href="#platform">Platform</a>
              <a href="#machines">Machines</a>
              <a href="#trace">Trace explorer</a>
              <a href="#verification">Delivery checks</a>
            </nav>
            <a href="#workflows" className="ak-more">
              Browse demos <ArrowRight size={16} />
            </a>
          </div>
        )}
        <div className="ak-legal">
          <span>Agent Kit &copy; {new Date().getFullYear()}</span>
          <a href="#top">
            Back to top <ArrowUp size={14} />
          </a>
        </div>
      </div>
    </footer>
  );
}
