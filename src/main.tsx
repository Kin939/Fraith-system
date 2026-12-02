import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installChunkRecovery } from './lib/chunkRecovery';
import { installPerf } from './lib/perf';
import './index.css';

(window as unknown as { __FRAITH_MOUNTED__?: boolean }).__FRAITH_MOUNTED__ = true;

// Раздел может не догрузиться уже после старта — слушаем сигнал Vite о
// провалившейся предзагрузке модуля/стилей и уводим на рабочую базу ассетов.
installChunkRecovery();

// Телеметрия: без неё «лагает» не проверить. Собирает долгие задачи, CWV и
// отправляет пачкой раз в 15 секунд (см. src/lib/perf.ts).
installPerf();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

