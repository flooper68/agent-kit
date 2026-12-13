import { useState, useRef } from 'react';
import { Button, Heading, Text, cn } from '@agent-kit/ui/primitives';
import {
  Code2,
  MessagesSquare,
  Headphones,
  Clapperboard,
  Activity,
  Network,
  Play,
  ArrowRight,
} from 'lucide-react';
import { VideoMaker } from './VideoMaker';
import scenarios from './scenarios.json';

export type Scenario = (typeof scenarios)[number];
const symbols = [
  Code2,
  MessagesSquare,
  Headphones,
  Clapperboard,
  Activity,
  Network,
];
const secondsPerStep = 5;

interface Props {
  scenario: Scenario;
  select: (scenario: Scenario) => void;
}

export function WorkflowShowcase({ scenario, select }: Props) {
  return (
    <section
      id="workflows"
      aria-label="Workflow previews"
      className="ak-films ak-zone"
    >
      <div className="ak-width">
        <p className="ak-kicker">03 / Use cases</p>
        <h2 className="ak-title">See the work unfold.</h2>
        <div role="group" aria-label="Choose a use case" className="ak-tabs">
          {scenarios.map((item, i) => {
            const Icon = symbols[i]!;
            const selected = item.id === scenario.id;
            return (
              <Button
                key={item.id}
                variant={selected ? 'primary' : 'ghost'}
                className={cn(
                  'gap-1.5 px-2.5 text-xs sm:px-4 sm:text-sm',
                  !selected && 'text-muted-foreground'
                )}
                aria-pressed={selected}
                onClick={() => select(item)}
              >
                <Icon size={16} aria-hidden />
                {item.label}
              </Button>
            );
          })}
        </div>
        <Demo key={scenario.id} scenario={scenario} />
      </div>
      {scenario.id === 'marketing' && (
        <div id="gpu-preview" className="ak-width">
          <VideoMaker />
        </div>
      )}
    </section>
  );
}

function Demo({ scenario }: { scenario: Scenario }) {
  const film = useRef<HTMLVideoElement>(null);
  const [chapter, setChapter] = useState(-1);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState(false);
  const path = '/demos/' + scenario.id;

  async function play(step: number) {
    const player = film.current;
    if (!player) return;
    const bounds = player.getBoundingClientRect();
    if (bounds.top < 65 || bounds.bottom > window.innerHeight)
      player.scrollIntoView({ block: 'center' });
    try {
      player.currentTime = step * secondsPerStep;
      await player.play();
    } catch (reason) {
      if (
        player.isConnected &&
        !(reason instanceof DOMException && reason.name === 'AbortError')
      )
        setError(true);
    }
  }

  return (
    <div className="ak-demo-grid">
      <div className="relative isolate overflow-hidden rounded-xl border bg-[#080b12] shadow-xl shadow-black/10 sm:rounded-2xl">
        <video
          ref={film}
          className="aspect-video w-full"
          controls={started}
          playsInline
          preload="none"
          poster={path + '.jpg'}
          src={path + '.mp4'}
          aria-label={scenario.title + ' — simulated video'}
          aria-describedby="chapters"
          onPlay={() => setStarted(true)}
          onTimeUpdate={(e) =>
            setChapter(
              Math.min(
                scenario.steps.length - 1,
                Math.floor(e.currentTarget.currentTime / secondsPerStep)
              )
            )
          }
          onError={() => setError(true)}
        />
        {!started && !error && (
          <button
            className="group absolute inset-0 flex items-end justify-center pb-[6%] focus-visible:outline focus-visible:-outline-offset-4 focus-visible:outline-white"
            onClick={() => void play(0)}
            aria-label={'Play demo — ' + scenario.label}
          >
            <span className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-neutral-950 transition-transform motion-safe:group-hover:scale-105 sm:px-6 sm:py-3 sm:text-base">
              <Play className="h-4 w-4 fill-current" aria-hidden /> Play demo{' '}
              <span className="ml-1 border-l border-neutral-300 pl-3 font-mono text-xs text-neutral-600">
                0:25
              </span>
            </span>
          </button>
        )}
        {error && (
          <div
            role="alert"
            className="absolute inset-x-0 bottom-0 bg-black/90 p-2 text-center text-sm text-white"
          >
            Playback unavailable.{' '}
            <a className="underline" href={path + '.mp4'} download>
              Download the video
            </a>{' '}
            or read the steps below.
          </div>
        )}
      </div>
      <div className="ak-demo-description">
        <div>
          <p className="mb-4 font-mono text-xs uppercase tracking-widest text-muted-foreground">
            Simulated workflow · {scenario.label}
          </p>
          <Heading as="h2" size="32" className="text-balance">
            {scenario.title}
          </Heading>
          <Text size="16" variant="muted" className="mt-4">
            {scenario.summary}
          </Text>
          <a
            className="mt-6 inline-flex items-center gap-2 text-sm font-medium hover:underline"
            href="#verification"
          >
            View delivery checks <ArrowRight size={16} />
          </a>
        </div>
      </div>
      <ol aria-label="Video chapters" id="chapters" className="ak-chapters">
        {scenario.steps.map(([, , title, description], i) => (
          <li key={title}>
            <button
              type="button"
              className={cn('ak-chapter', chapter === i && 'is-active')}
              onClick={() => void play(i)}
              aria-current={chapter === i ? 'step' : undefined}
            >
              <span className="mt-0.5 font-mono text-xs text-muted-foreground">
                0:{String(i * secondsPerStep).padStart(2, '0')}
              </span>
              <span>
                <span className="block text-sm font-semibold">{title}</span>
                <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">
                  {description}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
