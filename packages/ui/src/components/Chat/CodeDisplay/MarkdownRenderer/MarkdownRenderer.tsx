import {
  forwardRef,
  memo,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '../../../../lib/utils';
import { useTheme } from '../../../../theme';
import { CodeBlock } from '../CodeBlock';
import { MermaidDiagram } from '../MermaidDiagram';
import { KATEX_OPTIONS, prepareMath } from './math';

type Plugins = NonNullable<
  Parameters<typeof ReactMarkdown>[0]['remarkPlugins']
>;
/** Loaded with their style sheet and fonts only when a reply has a formula. */
let math: { remark: Plugins; rehype: Plugins } | null = null;
let loading: Promise<void> | null = null;
const loadMath = () =>
  (loading ??= Promise.all([
    import('remark-math'),
    import('rehype-katex'),
    import('katex/dist/katex.min.css'),
  ]).then(([remark, rehype]) => {
    math = {
      remark: [remarkGfm, remark.default],
      rehype: [[rehype.default, KATEX_OPTIONS]],
    };
  }));

export interface MarkdownRendererProps
  extends React.HTMLAttributes<HTMLDivElement> {
  content: string;
  /** Draws formulas. Only for what an agent wrote. */
  math?: boolean;
  /** What an app draws itself. It has to be the same object every time. */
  parts?: MarkdownParts;
}

export interface MarkdownParts {
  link?: ComponentType<{ href?: string; title?: string; children?: ReactNode }>;
  /** Code in a line. */
  code?: ComponentType<{ children?: ReactNode }>;
  picture?: ComponentType<{ src?: string; alt?: string }>;
  /** Targets that are no address of the web, and that these parts know. */
  keeps?: (target: string) => boolean;
}

// Default styling for markdown prose - uses theme colors
// Uses text-base and leading-relaxed to match chat message styling
const proseClasses = `
  prose prose-sm dark:prose-invert max-w-none
  overflow-hidden break-words text-sm leading-normal
  prose-headings:text-foreground prose-headings:font-semibold
  prose-h1:text-lg prose-h2:text-base prose-h3:text-sm
  prose-p:text-foreground prose-p:my-1.5 prose-p:leading-normal
  prose-ul:my-1.5 prose-ol:my-1.5 prose-li:text-foreground
  prose-li:my-0
  prose-strong:text-foreground prose-strong:font-semibold
  prose-code:text-foreground prose-code:bg-muted prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded prose-code:text-sm
  prose-code:before:content-none prose-code:after:content-none
  prose-pre:bg-transparent prose-pre:p-0
  prose-a:text-primary prose-a:no-underline hover:prose-a:underline prose-a:break-all
  prose-blockquote:border-l-primary prose-blockquote:text-muted-foreground prose-blockquote:not-italic
  prose-hr:border-border prose-hr:my-4
`;

export const MarkdownRenderer = memo(
  forwardRef<HTMLDivElement, MarkdownRendererProps>(
    ({ content, className, parts, math: withMath, ...props }, ref) => {
      const prepared = useMemo(
        () => (withMath ? prepareMath(content) : null),
        [withMath, content]
      );
      const wanted = Boolean(prepared?.found);
      const [, loaded] = useState(0);
      useEffect(() => {
        if (wanted && !math) void loadMath().then(() => loaded((n) => n + 1));
      }, [wanted]);
      const drawn = wanted && math;
      // Use theme context for reactive dark mode detection
      const { resolvedTheme } = useTheme();
      const isDark = resolvedTheme === 'dark';
      const { link: Link, code: Code, picture: Picture } = parts ?? {};
      // The same ones while the text grows, so that nothing in it starts again.
      const components = useMemo<Components>(
        () => ({
          // The app draws its own tooltips.
          a({ node: _, title, children, ...rest }) {
            if (Link)
              return (
                <Link href={rest.href} title={title}>
                  {children}
                </Link>
              );
            // Empty when the address was not safe: plain text then.
            if (!rest.href) return <span data-tip={title}>{children}</span>;
            return (
              <a data-tip={title} {...rest}>
                {children}
              </a>
            );
          },
          img({ node: _, title, alt, ...rest }) {
            if (Picture) return <Picture src={rest.src} alt={alt} />;
            return <img alt={alt} data-tip={title} {...rest} />;
          },
          code({ className, children, ...codeProps }) {
            const match = /language-(\w+)/.exec(className || '');
            const language = match?.[1];
            // Check if inline: either no parent pre element, or content has no newlines
            const codeContent = String(children);
            const hasNewlines = codeContent.includes('\n');
            const isInline = !hasNewlines && !match;

            if (isInline) {
              if (Code) return <Code>{children}</Code>;
              // Inline code
              return (
                <code className={className} {...codeProps}>
                  {children}
                </code>
              );
            }

            const codeString = String(children).replace(/\n$/, '');

            // Handle mermaid diagrams
            if (language === 'mermaid') {
              return <MermaidDiagram chart={codeString} />;
            }

            // Code block with syntax highlighting
            return (
              <CodeBlock language={language} isDark={isDark}>
                {codeString}
              </CodeBlock>
            );
          },
          pre({ children }) {
            // Just render children directly, CodeBlock handles the wrapper
            return <>{children}</>;
          },
          table({ children }) {
            // Wrap tables in scrollable container
            return (
              <div className="overflow-x-auto my-2">
                <table>{children}</table>
              </div>
            );
          },
        }),
        [isDark, Link, Code, Picture]
      );

      return (
        <div ref={ref} className={cn(proseClasses, className)} {...props}>
          <ReactMarkdown
            remarkPlugins={drawn ? math!.remark : [remarkGfm]}
            rehypePlugins={drawn ? math!.rehype : undefined}
            urlTransform={(url) =>
              parts?.keeps?.(url) ? url : defaultUrlTransform(url)
            }
            components={components}
          >
            {drawn ? prepared!.text : content}
          </ReactMarkdown>
        </div>
      );
    }
  )
);

MarkdownRenderer.displayName = 'MarkdownRenderer';
