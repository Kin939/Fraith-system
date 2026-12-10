import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function resolveGitShortSha(): string {
  try {
    return execSync('git rev-parse --short=12 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
}

/**
 * Rewrites production index.html so heavy JS & CSS bundles load from Russia-accessible
 * non-Cloudflare CDN mirrors (G-Core / Fastly jsDelivr) first, with automatic fallback to
 * same-origin ./assets/*. This avoids Roskomnadzor TSPU's 16 KB Cloudflare TCP freeze in RU.
 */
function fraithCdnBootstrapPlugin(): Plugin {
  let entryJs = '';
  let entryCss = '';
  const commitShort = resolveGitShortSha();
  // Время сборки кладём прямо в HTML: по нему клиент понимает, что на origin
  // уже лежит другая сборка, и предлагает обновиться (см. UpdatePrompt).
  const builtAt = new Date().toISOString();

  return {
    name: 'fraith-cdn-bootstrap',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const jsMatch = html.match(
          /<script[^>]+type="module"[^>]+src="\.?\/?(assets\/[^"]+\.js)"[^>]*><\/script>/i
        );
        const cssMatch = html.match(
          /<link[^>]+rel="stylesheet"[^>]+href="\.?\/?(assets\/[^"]+\.css)"[^>]*>/i
        );

        if (!jsMatch) return html;
        entryJs = jsMatch[1];
        entryCss = cssMatch ? cssMatch[1] : '';

        let cleaned = html.replace(jsMatch[0], '');
        if (cssMatch) {
          cleaned = cleaned.replace(cssMatch[0], '');
        }

        const bootstrapScript = `<script>
(function () {
  var REPO = "Kin939/Fraith-system";
  var TAG = ${JSON.stringify(commitShort ? `cdn-${commitShort}` : '')};
  var ENTRY_JS = ${JSON.stringify(entryJs)};
  var ENTRY_CSS = ${JSON.stringify(entryCss)};
  var host = window.location.hostname;
  var isLocal =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host.slice(-8) === ".e2b.app" ||
    host.slice(-6) === ".local";

  // Рабочая база ассетов запоминается на сессию: и чтобы не тратить секунды на
  // мёртвое зеркало, и чтобы восстановление после «мёртвых» разделов
  // (src/lib/chunkRecovery.ts) знало, куда переключаться.
  var BASE_STORE = "fraith:asset-base";

  function readStoredBase() {
    try {
      return sessionStorage.getItem(BASE_STORE) || "";
    } catch (e) {
      return "";
    }
  }

  function storeBase(base) {
    window.__FRAITH_ASSET_BASE__ = base;
    try {
      sessionStorage.setItem(BASE_STORE, base);
    } catch (e) {
      // приватный режим — живём без запоминания
    }
  }

  function setStatus(msg, showRetry) {
    var el = document.getElementById("fraith-boot-status");
    if (el) el.innerHTML = msg;
    var btn = document.getElementById("fraith-boot-retry");
    if (btn && showRetry) btn.style.display = "inline-block";
  }

  function injectCss(href) {
    if (!href) return;
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.crossOrigin = "anonymous";
    link.href = href;
    document.head.appendChild(link);
  }

  function loadBundle(base, jsPath, cssPath, timeoutMs, onFail) {
    if (window.__FRAITH_MOUNTED__) return;
    var done = false;
    var timer = setTimeout(function () {
      if (!done && !window.__FRAITH_MOUNTED__) {
        done = true;
        onFail();
      }
    }, timeoutMs);

    injectCss(base + cssPath);
    var s = document.createElement("script");
    s.type = "module";
    s.crossOrigin = "anonymous";
    s.src = base + jsPath;
    s.onload = function () {
      clearTimeout(timer);
      storeBase(base);
    };
    s.onerror = function () {
      if (!done && !window.__FRAITH_MOUNTED__) {
        done = true;
        clearTimeout(timer);
        onFail();
      }
    };
    document.head.appendChild(s);
  }

  if (isLocal) {
    window.__FRAITH_ASSET_BASE__ = "./";
    window.__FRAITH_ASSET_BASES__ = ["./"];
    loadBundle("./", ENTRY_JS, ENTRY_CSS, 15000, function () {});
    return;
  }

  // Порядок важен: сначала неизменяемый тег текущей сборки, затем origin.
  // Ветка gh-pages идёт отдельным путём через cdn-manifest: у неё свои имена
  // файлов, и jsDelivr может отдавать её из кэша часами.
  var bases = [];
  if (TAG) {
    bases.push("https://gcore.jsdelivr.net/gh/" + REPO + "@" + TAG + "/");
    bases.push("https://fastly.jsdelivr.net/gh/" + REPO + "@" + TAG + "/");
  }
  // Origin в список попыток не ставим: он один раз в конце (tryManifestThenOrigin
  // → tryOrigin), иначе Cloudflare пробуется дважды и второй раз — вслепую.
  // А рантайму (chunkRecovery) origin в списке баз нужен: это последняя
  // надежда догрузить чанк раздела, если зеркала мертвы.

  // Зеркало, с которого портал уже грузился в этой сессии, пробуем первым:
  // в РФ jsDelivr обычно живее Cloudflare, а лишние секунды на мёртвом хосте
  // съедают запуск. Origin первым не ставим никогда — именно он и обрывается.
  var storedBase = readStoredBase();
  if (storedBase && storedBase !== "./" && bases.indexOf(storedBase) >= 0) {
    bases.splice(bases.indexOf(storedBase), 1);
    bases.unshift(storedBase);
  }

  // Список читает рантайм (src/lib/chunkRecovery.ts): по нему он решает, с
  // какой базы перезагрузить портал, если чанк раздела не приехал. Origin —
  // последним: он же и самый ненадёжный в РФ.
  var runtimeBases = bases.slice();
  if (runtimeBases.indexOf("./") < 0) runtimeBases.push("./");
  window.__FRAITH_ASSET_BASE__ = "./";
  window.__FRAITH_ASSET_BASES__ = runtimeBases;


  // Зеркало, которое не ответило за две секунды, дальше только тянет запуск:
  // в РФ живое зеркало отдаёт первый байт заметно раньше.
  var MIRROR_TIMEOUT = 2000;
  var ORIGIN_TIMEOUT = 5000;
  var MANIFEST_TIMEOUT = 1500;

  function tryManifestThenOrigin() {
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, MANIFEST_TIMEOUT);
    fetch("https://gcore.jsdelivr.net/gh/" + REPO + "@gh-pages/cdn-manifest.json?t=" + Date.now(), ctrl ? { signal: ctrl.signal } : {})
      .then(function (r) { clearTimeout(t); return r.ok ? r.json() : Promise.reject(); })
      .then(function (m) {
        // Манифест ветки может быть устаревшим (jsDelivr кэширует gh-pages часами),
        // поэтому он используется только как последний шанс — после origin.
        if (m && m.js) {
          loadBundle("https://gcore.jsdelivr.net/gh/" + REPO + "@gh-pages/", m.js, m.css || "", ORIGIN_TIMEOUT, tryOrigin);
        } else {
          tryOrigin();
        }
      })
      .catch(function () {
        clearTimeout(t);
        tryOrigin();
      });
  }

  function tryOrigin() {
    loadBundle("./", ENTRY_JS, ENTRY_CSS, ORIGIN_TIMEOUT, function () {
      if (!window.__FRAITH_MOUNTED__) {
        setStatus(
          "Не удалось загрузить скрипты портала.<br/><br/>" +
          "В РФ провайдеры и мобильные операторы ограничивают Cloudflare (ТСПУ 16 КБ). " +
          "Попробуйте обновить страницу через 20 сек или включить VPN / ByeDPI / Zapret (с ipset Cloudflare).",
          true
        );
      }
    });
  }

  var idx = 0;
  function nextMirror() {
    if (window.__FRAITH_MOUNTED__) return;
    if (idx < bases.length) {
      var b = bases[idx++];
      // Origin — единственный, кто умеет отдавать без зеркал, ему даём больше
      // времени: в РФ соединение с Cloudflare либо рвётся сразу, либо идёт.
      loadBundle(b, ENTRY_JS, ENTRY_CSS, b === "./" ? ORIGIN_TIMEOUT : MIRROR_TIMEOUT, nextMirror);
    } else {
      tryManifestThenOrigin();
    }
  }

  nextMirror();
})();
</script>`;

        const buildMeta =
          `<meta name="fraith-build" content="${commitShort}|${builtAt}" />`;
        // Рукопожатие с зеркалами — это два лишних круга до первого байта
        // скрипта. Заранее открытые соединения снимают их с критического пути.
        const preconnect =
          '<link rel="preconnect" href="https://gcore.jsdelivr.net" crossorigin>' +
          '<link rel="preconnect" href="https://fastly.jsdelivr.net" crossorigin>' +
          '<link rel="dns-prefetch" href="https://raw.githubusercontent.com">';
        const headInjection = `${buildMeta}\n    ${preconnect}`;
        const withMeta = cleaned.match(/<head[^>]*>/i)
          ? cleaned.replace(/<head[^>]*>/i, (tag) => `${tag}\n    ${headInjection}`)
          : cleaned.replace(/<html[^>]*>/i, (tag) => `${tag}\n  <head>${headInjection}</head>`);

        return withMeta.replace('</body>', `${bootstrapScript}\n  </body>`);
      },
    },
    writeBundle(options) {
      const outDir = options.dir || 'dist';
      writeFileSync(
        resolve(outDir, 'cdn-manifest.json'),
        JSON.stringify(
          {
            commit: commitShort,
            js: entryJs,
            css: entryCss,
            builtAt,
          },
          null,
          2
        )
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), fraithCdnBootstrapPlugin()],
  base: './',
  define: {
    __FRAITH_BUILD_SHA__: JSON.stringify(resolveGitShortSha()),
    __FRAITH_BUILD_AT__: JSON.stringify(new Date().toISOString()),
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      output: {
        // tldraw — почти полмегабайта сжатого кода. Отдельным чанком он
        // кэшируется навсегда: правки доски больше не инвалидируют движок.
        manualChunks(id: string) {
          if (id.includes('node_modules/tldraw') || id.includes('node_modules/@tldraw')) {
            return 'tldraw';
          }
          if (id.includes('node_modules/mammoth')) return 'mammoth';
          // React выносим отдельно и обязательно: иначе сборщик кладёт его в
          // чанк tldraw, и тогда движок доски грузится на каждом экране, хотя
          // нужен только на вкладке «Доска».
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/scheduler/')
          ) {
            return 'react';
          }
          return undefined;
        },
      },
    },
  },
});
