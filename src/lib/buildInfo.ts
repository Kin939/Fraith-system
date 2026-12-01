/**
 * Данные сборки, которая прямо сейчас работает в браузере.
 *
 * Подставляются Vite при сборке (см. `vite.config.ts` → `define`) и нужны в двух
 * местах: подпись версии в сайдбаре и восстановление после «мёртвых» разделов
 * (см. `chunkRecovery.ts`).
 */
export const BUILD_SHA = typeof __FRAITH_BUILD_SHA__ === 'string' ? __FRAITH_BUILD_SHA__ : '';
export const BUILD_AT = typeof __FRAITH_BUILD_AT__ === 'string' ? __FRAITH_BUILD_AT__ : '';
