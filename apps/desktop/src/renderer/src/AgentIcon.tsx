import type { AgentKind } from '@agent-kit/protocol';
import { Bot } from 'lucide-react';

const turns = (n: number) => Array.from({ length: n }, (_, i) => (360 / n) * i);

/** The mark people know each agent by. */
export function AgentIcon({
  kind,
  size = 14,
}: {
  kind: AgentKind;
  size?: number;
}) {
  const box = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  } as const;
  switch (kind) {
    case 'claude':
      return (
        <svg {...box} stroke="#d97757" strokeWidth={2.2}>
          {turns(11).map((turn) => (
            <path
              key={turn}
              d="M12 9.5V2.5"
              transform={`rotate(${turn} 12 12)`}
            />
          ))}
        </svg>
      );
    case 'codex':
      return (
        <svg {...box} stroke="currentColor" strokeWidth={1.7}>
          {turns(6).map((turn) => (
            <path
              key={turn}
              d="M11.2 19.4a3.5 3.5 0 0 0 6.8-1.2V13l-6-3.4"
              transform={`rotate(${turn} 12 12)`}
            />
          ))}
        </svg>
      );
    case 'antigravity':
      return (
        <svg {...box} strokeWidth={3.4}>
          <defs>
            <linearGradient id="antigravity" x1="0" y1="1" x2="1" y2="0.4">
              <stop offset="0" stopColor="#3b82f6" />
              <stop offset="0.4" stopColor="#22b07d" />
              <stop offset="0.65" stopColor="#f59e0b" />
              <stop offset="1" stopColor="#4f7cf7" />
            </linearGradient>
          </defs>
          <path
            stroke="url(#antigravity)"
            d="M3.5 20C8 19 7.5 4.5 12 4.5S16 19 20.5 20"
          />
        </svg>
      );
    default:
      return <Bot size={size} strokeWidth={1.75} aria-hidden />;
  }
}
