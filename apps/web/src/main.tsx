import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import '@agent-kit/ui/styles.css';

// A direct visit to the product site needs neither the authenticated router
// nor the dashboard's editors, chat renderers and real-time clients.
const Entry =
  window.location.pathname === '/'
    ? lazy(() =>
        import('./pages/LandingPage').then((m) => ({ default: m.PublicSite }))
      )
    : lazy(() => import('./router').then((m) => ({ default: m.AppRouter })));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Suspense fallback={null}>
      <Entry />
    </Suspense>
  </React.StrictMode>
);
