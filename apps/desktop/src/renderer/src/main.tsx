import { createRoot } from 'react-dom/client';
import { ThemeProvider, ToastProvider } from '@agent-kit/ui';
import type { DesktopApi, WindowState } from '../../shared.ts';
import { App } from './App.tsx';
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
window.desktop.onWindow(setWindow);

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <ToastProvider>
      <App />
    </ToastProvider>
    <Tips />
  </ThemeProvider>
);
