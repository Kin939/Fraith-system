import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { isChunkLoadError, recoverFromChunkError } from './chunkRecovery';

/**
 * `lazy()` для разделов портала, который не оставляет игрока с мёртвой вкладкой.
 *
 * Если чанк раздела не приехал (обрыв на ТСПУ, устаревшая база ассетов после
 * деплоя, зеркало отдало 404) — молча перезагружаем портал с другой базы, а
 * ошибку показываем только когда попытки кончились. Тогда её ловит
 * `PageErrorBoundary` и предлагает обновить страницу.
 *
 * Модуль-загрузчик принимаем любой: важно лишь, чтобы в нём был `default`.
 * Пропсы раздела задаются параметром типа (`lazyPage<{ kind: string }>`),
 * по умолчанию — компонент без обязательных свойств.
 */
export function lazyPage<P = Record<string, never>>(
  loader: () => Promise<unknown>
): LazyExoticComponent<ComponentType<P>> {
  return lazy(async () => {
    try {
      const module = await loader();
      return module as { default: ComponentType<P> };
    } catch (error) {
      if (isChunkLoadError(error) && recoverFromChunkError()) {
        // Страница прямо сейчас перезагружается — придерживаем Suspense,
        // чтобы не мигнуть ошибкой на полкадра.
        return new Promise<{ default: ComponentType<P> }>(() => {});
      }
      throw error;
    }
  });
}
