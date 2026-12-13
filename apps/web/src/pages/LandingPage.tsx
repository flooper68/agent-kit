import { ArrowUpRight, Bot } from 'lucide-react';
import { ThemeProvider } from '@agent-kit/ui/primitives';

export function PublicSite() {
  return (
    <ThemeProvider>
      <LandingPage />
    </ThemeProvider>
  );
}

export function LandingPage() {
  return (
    <div className="min-h-dvh bg-background text-foreground font-sans grid grid-rows-[auto_1fr]">
      <header className="flex items-center justify-between px-6 py-5 text-sm">
        <span className="flex items-center gap-2 font-semibold">
          <Bot size={19} />
          Agent Kit
        </span>
        <a
          className="text-muted-foreground hover:text-foreground"
          href="/sign-in"
        >
          Sign in
        </a>
      </header>
      <main className="flex flex-col items-center justify-center text-center pb-20 px-6">
        <h1 className="text-5xl font-semibold tracking-tight">Agent Kit</h1>
        <p className="mt-4 max-w-sm text-muted-foreground">
          Run and manage AI agents on your machines and in the cloud.
        </p>
        <a
          href="/app"
          className="inline-flex items-center gap-2 mt-6 rounded-lg bg-foreground text-background font-medium text-sm px-4 py-2 hover:opacity-80"
        >
          Open app <ArrowUpRight size={16} />
        </a>
      </main>
    </div>
  );
}
