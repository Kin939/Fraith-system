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

/** Время коммита — единственная метка сборки, общая для всех билдеров. */
function resolveGitCommitIso(): string {
  try {
    return execSync('git log -1 --format=%cI HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
}

/**
 * Метка сборки — от коммита, а не от часов машины.
 *
 * Этот же ISO-таймстамп уезжает и в HTML (`<meta name="fraith-build">`), и
 * внутрь бандла (`__FRAITH_BUILD_AT__`). Пока здесь стоял `new Date()`, сборка
 * одного и того же коммита получала разные имена файлов: имя `index-<hash>.js`
 * считается от содержимого, а содержимое менялось от одного времени сборки.
 *
 * Копий собирается две — наша в GitHub Actions (она публикуется в зеркало
 * jsDelivr) и та, что делает Cloudflare Workers Builds (она лежит на origin).
 * HTML с origin просил файл своего хеша, зеркало такого файла не имело, и
 * игрок в РФ оставался на карточке «Обновить страницу»: оба зеркала отдавали
 * 404, а Cloudflare в РФ режется по ТСПУ. С временем коммита обе сборки
 * совпадают байт в байт — и зеркало снова содержит ровно те имена, что просит
 * HTML.
 */
const COMMIT_SHORT = resolveGitShortSha();
const COMMIT_ISO = resolveGitCommitIso() || new Date().toISOString();

/**
 * Rewrites production index.html so heavy JS & CSS bundles load from Russia-accessible
 * non-Cloudflare CDN mirrors (G-Core / Fastly jsDelivr) first, with automatic fallback to
 * same-origin ./assets/*. This avoids Roskomnadzor TSPU's 16 KB Cloudflare TCP freeze in RU.
 */
function fraithCdnBootstrapPlugin(): Plugin {
  let entryJs = '';
  let entryCss = '';
  const commitShort = COMMIT_SHORT;
  // Время сборки кладём прямо в HTML: по нему клиент понимает, что на origin
  // уже лежит другая сборка, и предлагает обновиться (см. UpdatePrompt).
  // Метка — время коммита, чтобы сборка была воспроизводимой (см. COMMIT_ISO).
  const builtAt = COMMIT_ISO;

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
  var BUILD = ${JSON.stringify(commitShort)};
  var BUILT_AT = ${JSON.stringify(builtAt)};
  var TAG = BUILD ? "cdn-" + BUILD : "";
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
  var REPORT_STORE = "fraith:boot-report";
  // Имена файлов, которые назвало зеркало. Своё имя из HTML к зеркалу не
  // относится: origin собирает один билдер, зеркало — другой (в GitHub Actions
  // есть ключ tldraw, в Cloudflare его нет), и хеши у них расходятся. Запомнив
  // имена зеркала, следующий холодный запуск идёт туда одним запросом.
  var NAMES_STORE = "fraith:asset-names";

  // Живое зеркало отдаёт первый байт заметно раньше двух секунд. Origin даём
  // больше: в РФ соединение с Cloudflare либо рвётся сразу, либо идёт.
  var MIRROR_TIMEOUT = 2000;
  var ORIGIN_TIMEOUT = 5000;
  var PROBE_TIMEOUT = 1500;

  // Что ответил каждый хост. Эти строки видит игрок на карточке, и по ним
  // сразу понятно, кого именно режет сеть: блокировку не лечат ретраем, а
  // «файла нет» — лечат.
  var report = [];
  var cacheBust = "";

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

  function stamp() {
    return String(Date.now());
  }

  function readStoredNames() {
    try {
      var raw = sessionStorage.getItem(NAMES_STORE);
      if (!raw) return null;
      var names = JSON.parse(raw);
      if (!names || names.sha !== BUILD || !names.js) return null;
      return names;
    } catch (e) {
      return null;
    }
  }

  function storeNames(js, css) {
    try {
      sessionStorage.setItem(NAMES_STORE, JSON.stringify({ sha: BUILD, js: js, css: css || "" }));
    } catch (e) {
      // приватный режим — обойдёмся именами из HTML
    }
  }

  // К зеркалам идём с именами зеркала (если они уже известны), к origin — всегда
  // с именами из своего HTML: это разные сборки одного коммита.
  var storedNames = readStoredNames();
  var mirrorJs = storedNames ? storedNames.js : ENTRY_JS;
  var mirrorCss = storedNames ? storedNames.css : ENTRY_CSS;

  function pushReport(name, note) {
    for (var i = 0; i < report.length; i++) {
      if (report[i].name === name) {
        report[i].note = note;
        renderReport();
        return;
      }
    }
    report.push({ name: name, note: note });
    renderReport();
  }

  function renderReport() {
    var lines = ["Сборка " + (BUILD || "неизвестна") + (BUILT_AT ? " · " + BUILT_AT : "")];
    for (var i = 0; i < report.length; i++) {
      lines.push(report[i].name + " — " + report[i].note);
    }
    var text = lines.join(String.fromCharCode(10));
    var box = document.getElementById("fraith-boot-report");
    if (box) {
      box.textContent = text;
      box.style.display = report.length ? "block" : "none";
    }
    window.__FRAITH_BOOT_REPORT__ = text;
    try {
      sessionStorage.setItem(REPORT_STORE, text);
    } catch (e) {
      // приватный режим — отчёт живёт только на экране
    }
  }

  function setStatus(msg, showRetry) {
    var el = document.getElementById("fraith-boot-status");
    if (el) el.innerHTML = msg;
    var btn = document.getElementById("fraith-boot-retry");
    if (btn) btn.style.display = showRetry ? "inline-block" : "none";
  }

  function injectCss(href) {
    if (!href) return;
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.crossOrigin = "anonymous";
    link.href = href;
    document.head.appendChild(link);
  }

  function hostOf(base) {
    if (base === "./") return "origin";
    var rest = base.indexOf("//") >= 0 ? base.slice(base.indexOf("//") + 2) : base;
    var slash = rest.indexOf("/");
    return slash >= 0 ? rest.slice(0, slash) : rest;
  }

  function labelOf(base) {
    var name = hostOf(base);
    if (TAG && base.indexOf("@" + TAG + "/") >= 0) return name + " (тег сборки)";
    if (base.indexOf("@gh-pages/") >= 0) return name + " (gh-pages)";
    return name;
  }

  function busted(path) {
    if (!cacheBust || !path) return path;
    return path + (path.indexOf("?") >= 0 ? "&" : "?") + "b=" + cacheBust;
  }

  /**
   * Причину провала уточняем отдельным HEAD-запросом и никого им не держим:
   * он уходит параллельно, а карточка обновляется, когда вернётся. Именно эта
   * строка отличает «сеть режет хост» от «сервер отдал страницу вместо файла» —
   * лечатся они по-разному.
   */
  function probe(url, name) {
    if (typeof fetch !== "function") return;
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (ctrl) ctrl.abort();
    }, PROBE_TIMEOUT);
    var opts = { method: "HEAD", cache: "no-store", credentials: "omit" };
    if (ctrl) opts.signal = ctrl.signal;
    fetch(url, opts)
      .then(function (r) {
        clearTimeout(timer);
        var type = r.headers && r.headers.get ? r.headers.get("content-type") || "" : "";
        if (!r.ok) {
          pushReport(name, "ответ " + r.status);
          return;
        }
        if (type.indexOf("html") >= 0) {
          pushReport(name, "страница вместо скрипта");
          return;
        }
        if (type.indexOf("javascript") >= 0 || type.indexOf("ecmascript") >= 0) {
          pushReport(name, "файл есть, но браузер не запустил его");
          return;
        }
        pushReport(name, "ответ " + r.status + (type ? ", " + type : ""));
      })
      .catch(function (e) {
        clearTimeout(timer);
        pushReport(name, e && e.name === "AbortError" ? "проверка не ответила" : "сеть/блокировка");
      });
  }

  function loadBundle(base, jsPath, cssPath, timeoutMs, name, onFail) {
    if (window.__FRAITH_MOUNTED__) return;
    var done = false;
    var url = base + busted(jsPath);
    var timer = setTimeout(function () {
      if (done || window.__FRAITH_MOUNTED__) return;
      done = true;
      pushReport(name, "нет ответа за " + timeoutMs / 1000 + " с");
      probe(url, name);
      onFail();
    }, timeoutMs);

    if (cssPath) injectCss(base + busted(cssPath));
    var s = document.createElement("script");
    s.type = "module";
    s.crossOrigin = "anonymous";
    s.src = url;
    s.onload = function () {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pushReport(name, "скрипт загружен");
      storeBase(base);
    };
    s.onerror = function () {
      if (done || window.__FRAITH_MOUNTED__) return;
      done = true;
      clearTimeout(timer);
      pushReport(name, "браузер не смог загрузить скрипт");
      probe(url, name);
      onFail();
    };
    document.head.appendChild(s);
  }

  /**
   * Манифест зеркала — второй ключ к тому же замку.
   *
   * Имена файлов зависят от содержимого сборки. Если две сборки одного коммита
   * разошлись (другой билдер, другой ключ tldraw, другая версия Node), на
   * зеркале лежит файл с другим хешем, и ENTRY_JS с origin не приедет оттуда
   * никогда. Манифест называет файлы самой сборки — их и грузим. Сверка
   * коммита при этом обязательна: старый бандл с зеркала хуже, чем никакой.
   */
  function tryManifest(base, onFail) {
    var name = labelOf(base) + ", манифест";
    if (typeof fetch !== "function") {
      onFail();
      return;
    }
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (ctrl) ctrl.abort();
    }, PROBE_TIMEOUT);
    var opts = { cache: "no-store" };
    if (ctrl) opts.signal = ctrl.signal;
    fetch(base + "cdn-manifest.json?b=" + stamp(), opts)
      .then(function (r) {
        if (!r.ok) throw new Error("ответ " + r.status);
        return r.json();
      })
      .then(function (m) {
        clearTimeout(timer);
        if (window.__FRAITH_MOUNTED__) return;
        if (!m || !m.js) {
          pushReport(name, "нет имён файлов");
          onFail();
          return;
        }
        if (m.commit && BUILD && String(m.commit).slice(0, 12) !== BUILD) {
          pushReport(name, "другая сборка " + String(m.commit).slice(0, 7));
          onFail();
          return;
        }
        pushReport(name, "сборка " + String(m.commit || BUILD || "?").slice(0, 7));
        storeNames(m.js, m.css);
        loadBundle(base, m.js, m.css || "", ORIGIN_TIMEOUT, labelOf(base), onFail);
      })
      .catch(function (e) {
        clearTimeout(timer);
        pushReport(name, e && e.message ? e.message : "недоступен");
        onFail();
      });
  }

  function tryOrigin(bust, onFail) {
    var saved = cacheBust;
    if (bust && !cacheBust) cacheBust = stamp();
    loadBundle("./", ENTRY_JS, ENTRY_CSS, ORIGIN_TIMEOUT, bust ? "origin, мимо кэша" : "origin", function () {
      cacheBust = saved;
      onFail();
    });
  }

  function finish() {
    if (window.__FRAITH_MOUNTED__) return;
    setStatus(
      "Не удалось загрузить скрипты портала.<br/><br/>" +
        "В РФ провайдеры режут Cloudflare (ТСПУ, ~16 КБ) и jsDelivr. Помогает VPN, ByeDPI или Zapret с ipset Cloudflare.<br/><br/>" +
        "Ниже — что ответил каждый хост. Эта карточка больше не тупик: кнопка пробует заново и мимо кэша, а строки отчёта показывают, кого именно блокирует сеть.",
      true
    );
    renderReport();
  }

  function run() {
    var bases = [];
    if (TAG) {
      bases.push("https://gcore.jsdelivr.net/gh/" + REPO + "@" + TAG + "/");
      bases.push("https://fastly.jsdelivr.net/gh/" + REPO + "@" + TAG + "/");
      bases.push("https://cdn.jsdelivr.net/gh/" + REPO + "@" + TAG + "/");
    }

    // Зеркало, с которого портал уже грузился в этой сессии, пробуем первым:
    // в РФ jsDelivr обычно живее Cloudflare, а лишние секунды на мёртвом хосте
    // съедают запуск.
    var stored = readStoredBase();
    // Origin в хранилище появляется не просто так: это chunkRecovery переключил
    // сессию на origin после «мёртвого» раздела. Такой выбор обязан работать,
    // иначе портал вечно возвращается на зеркало, которое его и подвело.
    var preferOrigin = stored === "./";
    if (stored && !preferOrigin && bases.indexOf(stored) >= 0) {
      bases.splice(bases.indexOf(stored), 1);
      bases.unshift(stored);
    }

    // Список читает рантайм (src/lib/chunkRecovery.ts): по нему он решает, с
    // какой базы перезагрузить портал, если чанк раздела не приехал.
    var runtimeBases = bases.slice();
    if (runtimeBases.indexOf("./") < 0) runtimeBases.push("./");
    if (preferOrigin) {
      runtimeBases.splice(runtimeBases.indexOf("./"), 1);
      runtimeBases.unshift("./");
    }
    window.__FRAITH_ASSET_BASE__ = "./";
    window.__FRAITH_ASSET_BASES__ = runtimeBases;

    var steps = [];
    if (preferOrigin) {
      steps.push(function (next) {
        tryOrigin(false, next);
      });
    }
    for (var i = 0; i < bases.length; i++) {
      (function (base) {
        steps.push(function (next) {
          loadBundle(base, mirrorJs, mirrorCss, MIRROR_TIMEOUT, labelOf(base), next);
        });
      })(bases[i]);
    }
    if (TAG) {
      steps.push(function (next) {
        tryManifest("https://gcore.jsdelivr.net/gh/" + REPO + "@" + TAG + "/", next);
      });
      steps.push(function (next) {
        tryManifest("https://fastly.jsdelivr.net/gh/" + REPO + "@" + TAG + "/", next);
      });
    }
    if (!preferOrigin) {
      steps.push(function (next) {
        tryOrigin(false, next);
      });
    }
    steps.push(function (next) {
      tryOrigin(true, next);
    });
    // Ветка gh-pages — последней: jsDelivr держит её в кэше часами, и манифест
    // оттуда может называть файлы, которых на ветке уже нет.
    steps.push(function (next) {
      tryManifest("https://gcore.jsdelivr.net/gh/" + REPO + "@gh-pages/", next);
    });
    steps.push(function () {
      finish();
    });

    var index = 0;
    function next() {
      if (window.__FRAITH_MOUNTED__) return;
      if (index >= steps.length) {
        finish();
        return;
      }
      steps[index++](next);
    }
    next();
  }

  if (isLocal) {
    window.__FRAITH_ASSET_BASE__ = "./";
    window.__FRAITH_ASSET_BASES__ = ["./"];
    loadBundle("./", ENTRY_JS, ENTRY_CSS, 15000, "origin", function () {});
    return;
  }

  // Кнопка на карточке — не «перезагрузить страницу» (это тот же самый запрос,
  // который только что провалился), а повторная попытка мимо кэша: пути
  // получают метку времени в адресе, закреплённая база снимается.
  window.__fraithBootRetry = function () {
    try {
      sessionStorage.removeItem(BASE_STORE);
    } catch (e) {
      // приватный режим
    }
    report = [];
    cacheBust = stamp();
    setStatus("Пробую загрузить скрипты портала ещё раз…", false);
    renderReport();
    run();
  };

  run();
})();
</script>`;

        const buildMeta =
          `<meta name="fraith-build" content="${commitShort}|${builtAt}" />`;
        // Рукопожатие с зеркалами — это два лишних круга до первого байта
        // скрипта. Заранее открытые соединения снимают их с критического пути.
        const preconnect =
          '<link rel="preconnect" href="https://gcore.jsdelivr.net" crossorigin>' +
          '<link rel="preconnect" href="https://fastly.jsdelivr.net" crossorigin>' +
          '<link rel="dns-prefetch" href="https://cdn.jsdelivr.net">';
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
    __FRAITH_BUILD_SHA__: JSON.stringify(COMMIT_SHORT),
    __FRAITH_BUILD_AT__: JSON.stringify(COMMIT_ISO),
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
