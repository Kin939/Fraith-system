import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installChunkRecovery } from './lib/chunkRecovery';
import { installPerf } from './lib/perf';
import './index.css';
// Рукописная гарнитура реплик НПС (сущность, телевизор, надпись на стекле).
// Доска грузит её лениво, вместе со своим чанком, а игре она нужна сразу:
// иначе первые кадры рисуются запасным Inter и текст «перескакивает».
import '@fontsource/neucha/cyrillic-400.css';
import '@fontsource/neucha/latin-400.css';

(window as unknown as { __FRAITH_MOUNTED__?: boolean }).__FRAITH_MOUNTED__ = true;

// Просим браузер загрузить рукописную гарнитуру заранее: канвас не умеет
// «доотрисовать» текст, когда шрифт доедет, поэтому лучше подождать его до
// первого кадра карты. Ошибку глотаем: не загрузился — нарисуем Inter.
if (typeof document !== 'undefined' && document.fonts) {
  void document.fonts.load('400 16px Neucha').catch(() => undefined);
}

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

