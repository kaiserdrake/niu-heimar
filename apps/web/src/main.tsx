import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { LockScreen } from './components/LockScreen';
import { PairingGate } from './components/PairingGate';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PairingGate>
      <App />
      <LockScreen />
    </PairingGate>
  </React.StrictMode>
);
