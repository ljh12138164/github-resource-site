import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './renderer/App.tsx';
import { tauriDesktop } from './renderer/tauri-bridge.ts';

window.openpickDesktop = tauriDesktop;

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
