import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { KeyTipOverlay } from './components/KeyTipOverlay';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
      <KeyTipOverlay />
    </ErrorBoundary>
  </StrictMode>
);
