import { createRoot } from 'react-dom/client';
import { ThemeProvider, ToastProvider, TooltipProvider } from '@agent-kit/ui';
import type { DesktopApi } from '../../shared.ts';
import { App } from './App.tsx';
import './styles.css';

declare global {
  interface Window {
    desktop: DesktopApi;
  }
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <TooltipProvider>
      <ToastProvider>
        <App />
      </ToastProvider>
    </TooltipProvider>
  </ThemeProvider>
);
