import { useEffect, useRef, useState } from 'react';
import { Button, buttonVariants } from '@agent-kit/ui/primitives';
import { ArrowDown, Box, Layers3, Play } from 'lucide-react';

const frames = Object.entries(
  import.meta.glob<string>('./studio/stack-*.webp', {
    eager: true,
    query: '?url',
    import: 'default',
  })
)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, src]) => src);

function Assembly() {
  const end = frames.length - 1;
  const [frame, setFrame] = useState(end);
  const loaded = useRef<Promise<void> | null>(null);
  const animation = useRef(0);
  const version = useRef(0);
  function preload() {
    loaded.current ??= Promise.all(
      frames.map((src) => {
        const img = new Image();
        img.src = src;
        return img.decode();
      })
    )
      .then(() => undefined)
      .catch(() => undefined);
    return loaded.current;
  }
  useEffect(
    () => () => {
      version.current++;
      cancelAnimationFrame(animation.current);
    },
    []
  );
  function stop() {
    version.current++;
    cancelAnimationFrame(animation.current);
  }
  async function toggle() {
    stop();
    const target = frame > end / 2 ? 0 : end;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setFrame(target);
      return;
    }
    const request = version.current;
    await preload();
    if (request !== version.current) return;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - start) / 820));
      setFrame(Math.round(frame + (target - frame) * t));
      if (t < 1) animation.current = requestAnimationFrame(tick);
    };
    animation.current = requestAnimationFrame(tick);
  }
  return (
    <div
      className="ak-model"
      onPointerEnter={() => void preload()}
      onFocus={() => void preload()}
    >
      <div className="ak-model-halo" />
      <div
        className="ak-model-shadow"
        style={{ opacity: 0.48 - (0.24 * frame) / end }}
      />
      <button
        className="ak-object"
        onClick={() => void toggle()}
        aria-label={
          frame > end / 2 ? 'Assemble the 3D stack' : 'Separate the 3D layers'
        }
      >
        <img
          src={frames[frame]}
          alt="Three layers of Agent Kit in silver, cobalt glass and graphite"
          width={1000}
          height={1000}
          draggable={false}
        />
      </button>
      <div className="ak-model-control">
        <Box size={15} aria-hidden />
        <input
          type="range"
          min={0}
          max={end}
          value={frame}
          onChange={(e) => {
            stop();
            setFrame(e.currentTarget.valueAsNumber);
          }}
          aria-label="Separate the layers"
          aria-valuetext={
            frame === end
              ? 'Exploded'
              : frame === 0
                ? 'Assembled'
                : Math.round((frame / end) * 100) + '% open'
          }
        />
        <Layers3 size={15} aria-hidden />
      </div>
    </div>
  );
}

export function HeroSection({ onWatch }: { onWatch: () => void }) {
  return (
    <section className="ak-hero" aria-labelledby="headline">
      <div className="ak-width ak-hero-grid">
        <div className="ak-intro">
          <div className="ak-eyebrow">
            <span className="ak-signal" />
            Product preview
          </div>
          <h1 id="headline">
            All your agents.
            <br />
            One control plane<span>.</span>
          </h1>
          <p>
            Coordinate Claude Code, Codex and Antigravity across your machines
            and the cloud. Follow every thread, tool call and cost in one place.
          </p>
          <div className="ak-actions">
            <Button size="lg" onClick={onWatch}>
              <Play size={15} fill="currentColor" aria-hidden />
              Watch demo
            </Button>
            <a
              className={buttonVariants({ size: 'lg', variant: 'outline' })}
              href="#workflows"
            >
              Explore use cases <ArrowDown size={16} aria-hidden />
            </a>
          </div>
        </div>
        <Assembly />
      </div>
    </section>
  );
}
