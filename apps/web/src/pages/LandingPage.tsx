import { useState, useEffect, useRef } from 'react';
import { ThemeProvider } from '@agent-kit/ui/primitives';
import { X } from 'lucide-react';
import { Header, HeroSection, Footer } from '../components/landing';
import {
  WorkflowShowcase,
  type Scenario,
} from '../components/landing/WorkflowShowcase';
import { DeliveryChecks } from '../components/landing/DeliveryChecks';
import { TraceExplorer } from '../components/landing/TraceExplorer';
import { ProductTour, Machines } from '../components/landing/ProductTour';
import { FAQ } from '../components/landing/Footer';
import scenarios from '../components/landing/scenarios.json';

export function PublicSite() {
  return (
    <ThemeProvider>
      <LandingPage />
    </ThemeProvider>
  );
}

function currentScenario() {
  const id = new URLSearchParams(window.location.search).get('demo');
  return scenarios.find((s) => s.id === id) ?? scenarios[0]!;
}

export function LandingPage({ standalone = false }: { standalone?: boolean }) {
  const [scenario, setScenario] = useState(currentScenario);
  const dialog = useRef<HTMLDialogElement>(null);
  const [watching, watch] = useState(false);
  function select(item: Scenario) {
    const url = new URL(window.location.href);
    url.searchParams.set('demo', item.id);
    url.hash = 'workflows';
    if (url.href !== window.location.href)
      window.history.pushState(window.history.state, '', url);
    setScenario(item);
  }
  useEffect(() => {
    const sync = () => setScenario(currentScenario());
    window.addEventListener('popstate', sync);
    const anchor = window.location.hash.slice(1);
    if (anchor) document.getElementById(anchor)?.scrollIntoView();
    return () => window.removeEventListener('popstate', sync);
  }, []);
  function explore(id: string) {
    const target = scenarios.find((item) => item.id === id);
    if (!target) return;
    select(target);
    requestAnimationFrame(() =>
      document
        .getElementById(id === 'marketing' ? 'gpu-preview' : 'workflows')
        ?.scrollIntoView()
    );
  }
  return (
    <div
      id="top"
      className="ak-site min-h-full bg-background font-sans text-foreground antialiased"
    >
      <Header landing standalone={standalone} />
      <main>
        <HeroSection
          onWatch={() => {
            document
              .querySelector<HTMLVideoElement>('#workflows video')
              ?.pause();
            watch(true);
            dialog.current?.showModal();
          }}
        />
        <ProductTour />
        <Machines onSelect={explore} />
        <WorkflowShowcase scenario={scenario} select={select} />
        <TraceExplorer />
        <DeliveryChecks scenario={scenario} select={select} />
        <FAQ />
      </main>
      <Footer landing />
      <dialog
        className="ak-film-dialog"
        ref={dialog}
        onClose={() => watch(false)}
        aria-labelledby="trailer-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <div>
          <div className="ak-film-head">
            <strong id="trailer-title">{scenario.title}</strong>
            <button
              aria-label="Close demo"
              onClick={() => dialog.current?.close()}
            >
              <X size={20} />
            </button>
          </div>
          {watching && (
            <video
              className="aspect-video w-full"
              controls
              autoPlay
              muted
              playsInline
              src={'/demos/' + scenario.id + '.mp4'}
              aria-label={'Simulated demo — ' + scenario.label}
            />
          )}
          <a href="#workflows" onClick={() => dialog.current?.close()}>
            View chapters and transcript ↓
          </a>
        </div>
      </dialog>
    </div>
  );
}
