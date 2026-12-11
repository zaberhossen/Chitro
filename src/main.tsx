import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import './ui/styles.css';

// No StrictMode: its double-mount would create and destroy a GPU context on start-up.
createRoot(document.getElementById('root')!).render(<App />);

// Offline + installable (production only: the dev server must never be cached).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
