import { ThemeToggle, Text, buttonVariants } from '@agent-kit/ui/primitives';
import { ArrowUpRight, Menu, X } from 'lucide-react';
import { useState } from 'react';
import './product.css';

const links = [
  ['Platform', '#platform'],
  ['Machines', '#machines'],
  ['Use cases', '#workflows'],
  ['Trace explorer', '#trace'],
  ['FAQ', '#faq'],
] as const;

export function Brand() {
  return (
    <a className="ak-brand" href="#top" aria-label="Agent Kit home">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary">
        <Text
          as="span"
          size="14"
          variant="strong"
          className="text-primary-foreground"
        >
          AK
        </Text>
      </span>
      Agent Kit
    </a>
  );
}

export function Header({ landing = false, standalone = false }) {
  const [open, setOpen] = useState(false);
  const hasApp =
    !standalone &&
    (import.meta.env.VITE_PLATFORM === 'cloudflare' ||
      Boolean(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY));
  return (
    <header
      className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur-md"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <div className="ak-width flex h-[72px] items-center justify-between gap-3">
        {landing ? (
          <Brand />
        ) : (
          <a className="font-semibold" href="/">
            ← Agent Kit
          </a>
        )}
        {landing && (
          <nav
            aria-label="Website"
            id="site-nav"
            className={`${open ? 'flex' : 'hidden'} absolute inset-x-0 top-full flex-col gap-5 border-b bg-background p-5 text-sm md:static md:flex md:flex-row md:gap-5 lg:gap-9 md:border-0 md:bg-transparent md:p-0`}
          >
            {links.map(([name, href]) => (
              <a
                key={href}
                href={href}
                onClick={() => setOpen(false)}
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                {name}
              </a>
            ))}
          </nav>
        )}
        <div className="flex items-center gap-2 sm:gap-4">
          <ThemeToggle />
          {landing && (
            <a
              className={buttonVariants({ size: 'md' })}
              onClick={() => setOpen(false)}
              href={hasApp ? '/app' : '#platform'}
            >
              {hasApp ? 'Open app' : 'Try preview'} <ArrowUpRight size={15} />
            </a>
          )}
          {landing && (
            <button
              className="py-2 pl-1 md:hidden"
              aria-label="Toggle navigation"
              aria-expanded={open}
              aria-controls="site-nav"
              onClick={() => setOpen(!open)}
            >
              {open ? <X size={20} /> : <Menu size={20} />}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
