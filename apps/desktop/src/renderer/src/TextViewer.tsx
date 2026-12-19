import { useEffect, useState } from 'react';
import { Dialog as Base, MarkdownRenderer } from '@agent-kit/ui';
import { X } from 'lucide-react';
import { FILES } from './opening.tsx';
import { CopyButton, IconButton } from './ui.tsx';

export interface ViewerDoc {
  title: string;
  subtitle?: string;
  text: string;
  /** Render formatted markdown by default with a toggle to raw text. */
  markdown?: boolean;
}

/**
 * Overlay text viewer modal for inspecting full thread instructions, project
 * instructions, agent roles, injected notes, and session message history.
 */
export function TextViewer({
  doc,
  onClose,
}: {
  doc: ViewerDoc;
  onClose: () => void;
}) {
  const [raw, setRaw] = useState(!doc.markdown);
  useEffect(() => {
    setRaw(!doc.markdown);
  }, [doc]);
  return (
    <Base open onOpenChange={(open) => !open && onClose()}>
      <Base.Content
        size="lg"
        className="flex max-h-[84vh] w-[min(780px,92vw)] max-w-none flex-col gap-0 overflow-hidden p-0"
      >
        <header className="flex shrink-0 items-center gap-2 border-b px-4 py-3">
          <div className="min-w-0 flex-1">
            <Base.Title className="truncate text-[14.5px] font-semibold text-foreground">
              {doc.title}
            </Base.Title>
            {doc.subtitle && (
              <Base.Description className="truncate text-xs text-muted-foreground">
                {doc.subtitle}
              </Base.Description>
            )}
          </div>
          {doc.markdown && (
            <div
              role="group"
              aria-label="View mode"
              className="inline-flex rounded-md border bg-muted/40 p-0.5 text-xs"
            >
              <button
                type="button"
                aria-pressed={!raw}
                className={`rounded px-2 py-0.5 transition-colors ${
                  !raw
                    ? 'bg-background font-medium text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
                onClick={() => setRaw(false)}
              >
                Formatted
              </button>
              <button
                type="button"
                aria-pressed={raw}
                className={`rounded px-2 py-0.5 transition-colors ${
                  raw
                    ? 'bg-background font-medium text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
                onClick={() => setRaw(true)}
              >
                Raw
              </button>
            </div>
          )}
          <CopyButton text={doc.text} label={`Copy ${doc.title}`} />
          <IconButton
            icon={X}
            label="Close viewer"
            keys="Esc"
            onClick={onClose}
          />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[13.5px] leading-[21px]">
          {raw || !doc.markdown ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-[19px] text-foreground">
              {doc.text}
            </pre>
          ) : (
            <MarkdownRenderer content={doc.text} parts={FILES} className="md" />
          )}
        </div>
      </Base.Content>
    </Base>
  );
}
