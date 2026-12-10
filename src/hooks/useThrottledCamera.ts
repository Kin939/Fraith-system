import { useEffect, useState } from 'react';
import type { Editor } from 'tldraw';

/**
 * Камера для оверлеев, которые живут в React (курсоры, пины, бейджи, миникарта).
 *
 * `useValue` на `editor.getCamera()` перерисовывал каждый оверлей на каждом кадре
 * панорамы/зума — при десятке оверлеев это ощутимо подтормаживало доску.
 * Здесь изменения камеры собираются в один rAF и применяются не чаще, чем раз
 * в `intervalMs`; в покое перерисовок нет вообще.
 *
 * Возвращает растущую «ревизию» — число, которое меняется вместе с камерой;
 * саму камеру компонент читает как обычно через `editor.getCamera()`.
 */
export function useThrottledCamera(editor: Editor, intervalMs = 40): number {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let raf = 0;
    let pending = false;
    let lastRun = -Infinity;

    const key = () => {
      const camera = editor.getCamera();
      return `${Math.round(camera.x * 2)}|${Math.round(camera.y * 2)}|${camera.z.toFixed(4)}`;
    };

    let prev = key();

    const flush = (time: number) => {
      raf = 0;
      if (!pending) return;
      if (time - lastRun < intervalMs) {
        raf = requestAnimationFrame(flush);
        return;
      }
      pending = false;
      const next = key();
      if (next === prev) return;
      prev = next;
      lastRun = time;
      setRevision((value) => (value + 1) % 100000);
    };

    const unsubscribe = editor.store.listen(
      () => {
        pending = true;
        if (!raf) raf = requestAnimationFrame(flush);
      },
      { scope: 'session', source: 'all' }
    );

    return () => {
      unsubscribe();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [editor, intervalMs]);

  return revision;
}
