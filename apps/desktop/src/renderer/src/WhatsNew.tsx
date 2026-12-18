import { Fragment, useEffect } from 'react';
import { Sparkles } from 'lucide-react';
import { getChangelog } from './changelog.ts';
import { count } from './words.ts';

// Full changelog shown inside Settings → What's new (and opened from the
// command palette or app menu). Renders inline code and bold text without HTML.

function InlineText({ text }: { text: string }) {
  // Split on inline code (``...`` or `...`, allowing \` escapes) and bold (**...**).
  const parts = text.split(
    /(``(?:[^`]|`(?!`))+``|`(?:\\`|[^`])+`|\*\*[^*]+\*\*)/g
  );
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith('``') && part.endsWith('``') && part.length > 4)
          return (
            <code
              key={i}
              className="rounded bg-muted px-1 py-0.5 font-mono text-[12px]"
            >
              {part.slice(2, -2).trim()}
            </code>
          );
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2)
          return (
            <code
              key={i}
              className="rounded bg-muted px-1 py-0.5 font-mono text-[12px]"
            >
              {part.slice(1, -1).replace(/\\`/g, '`')}
            </code>
          );
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4)
          return (
            <strong key={i} className="font-medium text-foreground">
              {part.slice(2, -2)}
            </strong>
          );
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

const BADGE_CLASS: Record<string, string> = {
  Added: 'bg-info/15 text-info-text',
  Changed: 'bg-accent text-foreground',
  Fixed: 'bg-warning/15 text-warning-text',
};

export function WhatsNewSection({
  version,
  onSeen,
}: {
  version: string;
  onSeen: () => void;
}) {
  const releases = getChangelog();
  const published = releases.filter(
    (r) => r.version.toLowerCase() !== 'unreleased'
  ).length;
  useEffect(() => {
    onSeen();
  }, [onSeen]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Sparkles size={14} strokeWidth={1.75} />
          Running{' '}
          <b className="font-medium text-foreground">Agent Kit v{version}</b>
        </span>
        {published > 0 && (
          <span className="tabular-nums">{count(published, 'release')}</span>
        )}
      </div>
      {releases.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">
          No release notes available.
        </p>
      ) : (
        releases.map((release) => {
          const isCurrent = release.version === version;
          return (
            <section
              key={release.version}
              aria-label={`Version ${release.version}`}
              className="card overflow-hidden"
            >
              <header className="flex items-center gap-2 border-b px-4 py-2.5">
                <h3 className="text-[14px] font-semibold tabular-nums">
                  {release.version === 'Unreleased'
                    ? 'Unreleased'
                    : `v${release.version}`}
                </h3>
                {isCurrent && (
                  <span className="rounded-full bg-info/15 px-2 py-0.5 text-[11px] font-medium text-info-text">
                    Current
                  </span>
                )}
                {release.date && (
                  <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                    {release.date}
                  </span>
                )}
              </header>
              <div className="flex flex-col gap-3 px-4 py-3">
                {release.sections.map((sec) => (
                  <div key={sec.kind} className="flex flex-col gap-1.5">
                    <span
                      className={`inline-flex w-fit rounded-md px-1.5 py-0.5 text-[11px] font-medium ${BADGE_CLASS[sec.kind] ?? 'bg-accent text-foreground'}`}
                    >
                      {sec.kind}
                    </span>
                    <ul className="flex list-disc flex-col gap-1.5 pl-4 text-[13px] leading-[19px] text-muted-foreground">
                      {sec.items.map((item, idx) => (
                        <li key={idx}>
                          <InlineText text={item} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
