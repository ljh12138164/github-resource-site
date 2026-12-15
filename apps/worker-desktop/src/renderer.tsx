import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './renderer/App.tsx';

if (!window.openpickDesktop && '__TAURI_INTERNALS__' in window) {
  const { tauriDesktop } = await import('./renderer/tauri-bridge.ts');
  window.openpickDesktop = tauriDesktop;
}

const rootEl = document.getElementById('root');
if (rootEl && window.openpickDesktop) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
