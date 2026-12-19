import { createRoot } from 'react-dom/client';
import { writeKeysFor } from '@agent-kit/protocol';
import { ThemeProvider, ToastProvider } from '@agent-kit/ui';
import type { DesktopApi, WindowState } from '../../shared.ts';
import { App } from './App.tsx';
import { CopyReport } from './Diagnostics.tsx';
import { HoverCardProvider } from './HoverCard.tsx';
import { Failed, Safe } from './Safe.tsx';
import { Tips } from './Tips.tsx';
import './styles.css';

declare global {
  interface Window {
    desktop: DesktopApi;
  }
}

// The head of the sidebar leaves room for the buttons of the window, and
// nothing moves while nobody can see it.
const { dataset } = document.documentElement;
const setWindow = ({ lights, shown }: WindowState) => {
  dataset.lights = `${lights}`;
  dataset.shown = `${shown}`;
};
setWindow({ lights: window.desktop.platform === 'darwin', shown: true });
writeKeysFor(window.desktop.platform);
window.desktop.onWindow(setWindow);

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <ToastProvider>
      <Safe
        instead={
          <main className="flex h-full select-none flex-col bg-background text-foreground">
            <div className="drag h-[52px] shrink-0" />
            <Failed
              title="Something went wrong in this window"
              about="Your threads go on. Reload shows them again."
              more={<CopyReport />}
            />
          </main>
        }
      >
        <HoverCardProvider>
          <App />
        </HoverCardProvider>
      </Safe>
    </ToastProvider>
    <Tips />
  </ThemeProvider>
);
