import { useState } from 'react';
import { Button, Heading, Text } from '@agent-kit/ui/primitives';
import { Cpu, Clock, CircleAlert } from 'lucide-react';

const options = [
  {
    name: 'GPU ready',
    icon: Cpu,
    decision: 'Resume on Office PC',
    reason:
      'The approved machine rendered a test frame on its GPU. Reserve one slot and start at frame 121. Finish the edit in FFmpeg.',
  },
  {
    name: 'Offline',
    icon: Clock,
    decision: 'Wait for the controller',
    reason:
      'The last 120 frames are saved. Reconcile the previous run before resuming here or moving it to another approved GPU machine.',
  },
  {
    name: 'CPU only',
    icon: CircleAlert,
    decision: 'Block placement',
    reason:
      'Blender ran the test on the CPU. Keep the job queued until a GPU render succeeds. No fallback to a local shell.',
  },
];

export function VideoMaker() {
  const [choice, choose] = useState(options[0]!);
  const Icon = choice.icon;
  return (
    <section
      aria-label="Video Maker placement simulator"
      className="mt-10 grid gap-8 rounded-xl border p-5 sm:p-8 md:grid-cols-2"
    >
      <div>
        <p className="mb-3 font-mono text-xs uppercase tracking-widest text-muted-foreground">
          Placement simulator
        </p>
        <Heading size="24" as="h3">
          Video Maker · Office PC
        </Heading>
        <Text variant="muted" className="mt-3">
          Pair a machine you control and grant this environment one GPU slot.
          Blender renders the scene, FFmpeg assembles the cut, and ElevenLabs
          runs through the credential gateway.
        </Text>
        <div
          role="group"
          aria-label="Simulated machine state"
          className="mt-5 flex flex-wrap gap-2"
        >
          {options.map((o) => (
            <Button
              key={o.name}
              size="sm"
              variant={o === choice ? 'primary' : 'outline'}
              aria-pressed={o === choice}
              onClick={() => choose(o)}
            >
              {o.name}
            </Button>
          ))}
        </div>
      </div>
      <div aria-live="polite" className="rounded-lg bg-muted p-5">
        <Icon aria-hidden size={22} className="mb-4" />
        <Heading size="16" as="h4">
          {choice.decision}
        </Heading>
        <Text variant="muted" className="mt-2">
          {choice.reason}
        </Text>
        <p className="mt-4 font-mono text-xs">
          120 / 300 frames saved · Example job
        </p>
      </div>
    </section>
  );
}
