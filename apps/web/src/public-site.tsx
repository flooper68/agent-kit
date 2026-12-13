import { createRoot } from 'react-dom/client';
import { PublicSite } from './pages/LandingPage';
import '@agent-kit/ui/styles.css';

createRoot(document.getElementById('root')!).render(<PublicSite />);
