import { memo, useState, useCallback } from 'react';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { drawCode } from './colours';

interface CopyButtonProps {
  content: string;
}

const CopyButton = memo(({ content }: CopyButtonProps) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  }, [content]);

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      aria-label={copied ? 'Copied!' : 'Copy code'}
      data-tip={copied ? 'Copied!' : 'Copy code'}
    >
      {copied ? (
        <svg
          className="h-3.5 w-3.5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M5 13l4 4L19 7"
          />
        </svg>
      ) : (
        <svg
          className="h-3.5 w-3.5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
          />
        </svg>
      )}
    </button>
  );
});

CopyButton.displayName = 'CodeCopyButton';

/** The colours are in `styles/code.css` and `colours.tsx`. */
const NO_STYLE = {};

const WRAP = {
  fontFamily: 'var(--font-mono)',
  fontSize: 12,
  lineHeight: '18px',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
} as const;

export interface CodeBlockProps {
  children: string;
  language?: string;
  isDark: boolean;
}

export const CodeBlock = memo(
  ({ children, language, isDark }: CodeBlockProps) => {
    return (
      <div className="not-prose group relative w-full overflow-hidden rounded-xl border bg-code">
        {/* Header with language label and copy button */}
        <div className="flex h-[34px] items-center justify-between pl-3 pr-1.5">
          <span className="text-xs text-muted-foreground">
            {language || 'text'}
          </span>
          <CopyButton content={children} />
        </div>
        {/* Long lines wrap, so that nothing hides at the side */}
        <div className="code-colours" data-dark={isDark || undefined}>
          <SyntaxHighlighter
            language={language || 'text'}
            style={NO_STYLE}
            useInlineStyles={false}
            renderer={drawCode}
            customStyle={{
              margin: 0,
              padding: '2px 12px 12px',
              background: 'transparent',
              ...WRAP,
            }}
            codeTagProps={{
              style: {
                background: 'transparent',
                ...WRAP,
              },
            }}
          >
            {children}
          </SyntaxHighlighter>
        </div>
      </div>
    );
  }
);

CodeBlock.displayName = 'CodeBlock';
