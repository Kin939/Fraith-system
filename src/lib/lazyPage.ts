import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { SectionLoadError, isRecoverableSectionError, recoverFromChunkError } from './chunkRecovery';

/**
 * `lazy()` для разделов портала, который не оставляет игрока с мёртвой вкладкой.
 *
 * Раздел импортируется по имени экспорта (`lazyPage(() => import('./pages/X'),
 * 'XPage')`), а не через `.then((m) => m.XPage)`. Это важно: если чанк не
 * приехал, Vite иногда отдаёт вместо модуля `undefined`, и старый вариант падал
 * с `Cannot read properties of undefined (reading 'XPage')` — игрок видел
 * техническую ошибку вместо того, чтобы портал тихо перезагрузился.
 *
 * Теперь любая беда (обрыв на ТСПУ, устаревшая база ассетов, зеркало отдало
 * 404, пустой модуль) считается провалом загрузки: перезагружаемся начисто —
 * свежий HTML, свежие чанки. Ошибку показываем только когда попытки кончились:
 * её ловит `PageErrorBoundary` и предлагает обновить страницу.
 *
 * Пропсы раздела задаются параметром типа (`lazyPage<{ kind: string }>`),
 * по умолчанию — компонент без обязательных свойств.
 */
export function lazyPage<P = Record<string, never>>(
  loader: () => Promise<unknown>,
  exportName: string
): LazyExoticComponent<ComponentType<P>> {
  return lazy(async () => {
    try {
      const module = (await loader()) as Record<string, unknown> | undefined;
      const component = module?.[exportName] as ComponentType<P> | undefined;
      if (!component) {
        // Модуль приехал пустым — это тот же провал загрузки, что и 404.
        throw new SectionLoadError(exportName);
      }
      return { default: component };
    } catch (error) {
      if (isRecoverableSectionError(error) && recoverFromChunkError()) {
        // Страница прямо сейчас перезагружается — придерживаем Suspense,
        // чтобы не мигнуть ошибкой на полкадра.
        return new Promise<{ default: ComponentType<P> }>(() => {});
      }
      throw error;
    }
  });
}
