import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installChunkRecovery } from './lib/chunkRecovery';
import './index.css';

(window as unknown as { __FRAITH_MOUNTED__?: boolean }).__FRAITH_MOUNTED__ = true;

// Раздел может не догрузиться уже после старта — слушаем сигнал Vite о
// провалившейся предзагрузке модуля/стилей и уводим на рабочую базу ассетов.
installChunkRecovery();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

