/**
 * Краулер справочников dnd.su для вкладок «Артефакты», «Рассы» и
 * «Предыстории».
 *
 * Забирает списки разделов (/items/, /race/, /backgrounds/), затем каждую
 * карточку и складывает компактный JSON в public/data/compendium/:
 *   artifacts.json, races.json, backgrounds.json
 *
 * Запуск (нужен доступ к dnd.su — в CI он есть):
 *   node scripts/sync-dndsu-compendium.mjs [--limit=200] [--concurrency=6]
 *
 * Ничего не выдумывает: если поле не распозналось, оно остаётся пустым, а
 * запись всё равно попадает в каталог (там есть ссылка на dnd.su).
 */
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = 'https://dnd.su';
const OUT_DIR = 'public/data/compendium';
const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, value = ''] = arg.replace(/^--/, '').split('=');
    return [key, value];
  })
);
const CONCURRENCY = Math.max(1, Number(args.get('concurrency') ?? 6));
const LIMIT = args.get('limit') ? Number(args.get('limit')) : 0;
const ONLY = (args.get('only') ?? process.env.SYNC_ONLY ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/* ------------------------------------------------------------------ helpers */

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  laquo: '«',
  raquo: '»',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
};

function decodeEntities(text) {
  return text
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name] ?? match);
}

function removeTags(html) {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
}

function stripTags(html) {
  // Разметка бывает экранированной (&lt;span&gt;): снимаем теги ещё раз
  // после раскодирования сущностей, иначе в тексте остаются «<span>».
  let text = removeTags(decodeEntities(html));
  if (/<[a-z/!]/i.test(text)) text = removeTags(decodeEntities(text));
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function truncate(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (stop > max * 0.55) return cut.slice(0, stop + 1).trim();
  return `${cut.trim()}…`;
}

const REPORT = { startedAt: new Date().toISOString(), indexes: [], samples: [], errors: [] };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchHtml(url, attempt = 1) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'ru,en;q=0.8',
        Referer: `${BASE}/`,
      },
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } catch (err) {
    if (attempt >= 3) throw err;
    const tooMany = /429|403/.test(err.message);
    await sleep(tooMany ? 2500 * attempt * attempt : 500 * attempt);
    return fetchHtml(url, attempt + 1);
  }
}

/** Источники dnd.su → короткие бейджи, как их показывает сайт. */
const SOURCE_BADGES = [
  ["Player's Handbook", 'PH14'],
  ["Dungeon Master's Guide", 'DMG'],
  ["Monster Manual", 'MM'],
  ["Xanathar's Guide to Everything", 'XGE'],
  ["Tasha's Cauldron of Everything", 'TCE'],
  ["Volo's Guide to Monsters", 'VGM'],
  ["Mordenkainen's Tome of Foes", 'MTF'],
  ['Mordenkainen Presents: Monsters of the Multiverse', 'MPMM'],
  ["Eberron: Rising from the Last War", 'RLW'],
  ["Guildmasters' Guide to Ravnica", 'GGR'],
  ['Mythic Odysseys of Theros', 'MOT'],
  ['Spelljammer: Adventures in Space', 'SAS'],
  ["Van Richten's Guide to Ravenloft", 'VRGR'],
  ['Acquisition Incorporated', 'AI'],
  ["Dragonlance: Shadow of the Dragon Queen", 'SDQ'],
  ['Princes of the Apocalypse', 'POA'],
  ['Strixhaven: A Curriculum of Chaos', 'SCC'],
  ['The Wild Beyond the Witchlight', 'WBW'],
  ['Locathah Rising', 'LR'],
  ['One Grung Above', 'OGA'],
  ['The Tortle Package', 'TP'],
  ['Unearthed Arcana', 'UA'],
  ["Sword Coast Adventurer's Guide", 'SCAG'],
  ["Explorer's Guide to Wildemount", 'EGW'],
  ['Planescape: Adventures in the Multiverse', 'PS:A'],
  ['Bigby Presents: Glory of the Giants', 'BPGG'],
  ['The Book of Many Things', 'BMT'],
  ["Baldur's Gate: Descent Into Avernus", 'BGDIA'],
  ['Homebrew', 'HB'],
  // «PS:A» уже занят Planescape, поэтому у Plane Shift свои трёхбуквенные коды.
  ['Plane Shift: Amonkhet', 'PSA'],
  ['Plane Shift: Innistrad', 'PSI'],
];

/**
 * Отсев мусора из «Источника».
 *
 * Если на странице нет блока «Источник», `findSource` цепляет первый обрывок
 * текста карточки: «ов Авторизуйтесь, чтоб…», «и, откуда они произошл…».
 * В карточке такой обрывок выглядит как настоящее происхождение, поэтому
 * пускаем дальше только код книги («PH14», «XGE») или название с заглавной.
 */
function trustworthySource(value) {
  const clean = collapse(value ?? '').replace(/[«»"]/g, '').trim();
  if (clean.length < 3 || clean.length > 60) return '';
  if (/…|\.\.\./.test(clean)) return '';
  if (/[;,]$/.test(clean)) return '';
  if (clean.split(/\s+/).length > 6) return '';
  if (!/^[A-ZА-ЯЁ0-9]/.test(clean)) return '';
  if (/^(Авторизуйтесь|Поделиться|Распечатать|Галерея|Комментарии)/i.test(clean)) return '';
  return clean;
}

function sourceBadge(title) {
  const clean = collapse(title).replace(/[«»"]/g, '');
  for (const [needle, badge] of SOURCE_BADGES) {
    if (clean.toLowerCase().includes(needle.toLowerCase())) return badge;
  }
  return clean.length > 22 ? `${clean.slice(0, 22)}…` : clean;
}

/* -------------------------------------------------------------- index pages */

const RARITY_BY_CODE = { Об: 'Обычный', Не: 'Необычный', Ре: 'Редкий', Ор: 'Очень редкий', Ле: 'Легендарный', Ар: 'Артефакт' };
const RARITY_CODES = /(Об|Не|Ре|Ор|Ле|Ар|Н|П|\?|-)+$/;

/** Разбор ссылок индекса: <a href="/race/81-human/">…</a> */
function parseIndexLinks(html, matcher) {
  const links = [];
  const seen = new Set();
  // dnd.su в разных разделах ставит кавычки по-разному: href="…" и href='…'.
  const anchorRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(html)) !== null) {
    const href = decodeEntities(match[1]);
    const parsed = matcher(href);
    if (!parsed) continue;
    const text = collapse(stripTags(match[2]));
    if (!text || text.length > 200) continue;
    if (seen.has(parsed.url)) continue;
    seen.add(parsed.url);
    links.push({ ...parsed, indexText: text, at: match.index });
  }
  return links;
}

/**
 * Источник и имя прямо из индекса.
 *
 * Каждая карточка списка несёт `data-letter` (код книги) и `data-search`
 * («Бдительный,Alert,»), а внутри — ссылку и заголовок. На самой странице
 * черты/расы блока «Источник» часто нет, поэтому раньше источник уезжал в
 * обрывок текста или в заголовок группы («Черты»). Индекс — единственное
 * место, где источник проставлен сайтом явно.
 */
function indexSourceHints(html, matcher) {
  const hints = new Map();
  // В разметке списка кавычки местами экранированы (`class=\"col …\"`).
  const raw = html.replace(/\\"/g, '"');
  // Именно карточка (`list-item__spell`/`list-item__race`), а не заголовок
  // внутри неё (`list-item-title`): иначе источник берётся у соседа.
  const itemRe = /<div\b([^>]*class=["'][^"']*list-item__[^"']*["'][^>]*)>/gi;
  let match;
  while ((match = itemRe.exec(raw)) !== null) {
    const attrs = match[1];
    const tail = raw.slice(match.index, match.index + 1200);
    const href = tail.match(/href=["']([^"']+)["']/);
    if (!href) continue;
    const parsed = matcher(decodeEntities(href[1]));
    if (!parsed) continue;
    const attr = (name) => {
      const hit = attrs.match(new RegExp(`${name}=["']([^"']*)["']`, 'i'));
      return hit ? decodeEntities(hit[1]) : '';
    };
    const badge = collapse(attr('data-letter'));
    const search = attr('data-search');
    const [searchRu, searchEn] = search.split(',').map((part) => collapse(part));
    const titleHit = tail.match(/list-item-title[^>]*>([\s\S]*?)<\//);
    const title = titleHit ? collapse(stripTags(titleHit[1])) : '';
    hints.set(parsed.url, {
      badge,
      name: title || searchRu,
      nameEn: searchEn,
    });
  }
  return hints;
}

function raceMatcher(href) {
  const m = href.match(/^\/(?:(multiverse|homebrew)\/)?race\/(\d+)-([a-z0-9_-]+)\/?$/i);
  if (!m) return null;
  return {
    id: Number(m[2]),
    slug: m[3],
    url: `${BASE}${href.startsWith('/') ? '' : '/'}${href.replace(/\/?$/, '/')}`,
    section: m[1] ?? 'official',
  };
}

function backgroundMatcher(href) {
  const m = href.match(/^\/(?:(multiverse|homebrew)\/)?backgrounds?\/(\d+)-([a-z0-9_-]+)\/?$/i);
  if (!m) return null;
  return {
    id: Number(m[2]),
    slug: m[3],
    url: `${BASE}${href.startsWith('/') ? '' : '/'}${href.replace(/\/?$/, '/')}`,
    section: m[1] ?? 'official',
  };
}

function featMatcher(href) {
  const m = href.match(/^\/(?:(homebrew)\/)?feats\/(\d+)-([a-z0-9_-]+)\/?$/i);
  if (!m) return null;
  return {
    id: Number(m[2]),
    slug: m[3],
    url: `${BASE}${href.startsWith('/') ? '' : '/'}${href.replace(/\/?$/, '/')}`,
    section: m[1] ?? 'official',
  };
}

function itemMatcher(href) {
  const m = href.match(/^\/(?:(homebrew)\/)?items\/(\d+)-([a-z0-9_-]+)\/?$/i);
  if (!m) return null;
  return {
    id: Number(m[2]),
    slug: m[3],
    url: `${BASE}${href.startsWith('/') ? '' : '/'}${href.replace(/\/?$/, '/')}`,
    section: m[1] ?? 'official',
  };
}

/** Редкость из «хвоста» текста ссылки: «…БезумногоНАр» → Артефакт + настройка. */
function readItemRarity(indexText) {
  const tail = indexText.slice(-8);
  const hit = tail.match(RARITY_CODES);
  if (!hit) return { rarity: '', attunement: false };
  const code = hit[0];
  const attunement = code.includes('Н');
  let rarity = '';
  for (const [short, full] of Object.entries(RARITY_BY_CODE)) {
    if (code.includes(short)) rarity = full;
  }
  return { rarity, attunement };
}

/** Приводим редкость к единому виду: «Легендарное» → «Легендарный». */
function normalizeRarity(value) {
  const text = collapse(String(value ?? '')).toLowerCase();
  if (!text) return '';
  if (text.includes('артефакт')) return 'Артефакт';
  if (text.includes('легендар')) return 'Легендарный';
  if (text.includes('очень редк')) return 'Очень редкий';
  if (text.includes('редк')) return 'Редкий';
  if (text.includes('необыч')) return 'Необычный';
  if (text.includes('обычн')) return 'Обычный';
  if (text.includes('вар')) return 'Варьируется';
  return '';
}

/* -------------------------------------------------------------- entry pages */

function extractMeta(html) {
  const get = (re) => {
    const hit = html.match(re);
    return hit ? decodeEntities(hit[1]) : '';
  };
  return {
    ogImage: get(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i),
    description: get(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i),
    title: collapse(stripTags(get(/<title>([\s\S]*?)<\/title>/i))),
  };
}

/** Заголовок вида «Человек [Human]» → русское и английское названия. */
function splitNames(rawTitle) {
  let text = collapse(rawTitle);
  text = text.replace(/^[#\s]+/, '');
  const bracket = text.match(/\[([A-Za-z][^\]\[]{0,80})\]/);
  let nameEn = bracket ? collapse(bracket[1]) : '';
  let name = bracket ? collapse(text.slice(0, bracket.index ?? text.length)) : text;
  name = name.replace(/[[\]\\]/g, '').trim();
  if (!nameEn) {
    const paren = name.match(/\(([A-Za-z][^)]{0,80})\)/);
    if (paren) {
      nameEn = collapse(paren[1]);
      name = collapse(name.replace(paren[0], ''));
    }
  }
  return { name, nameEn };
}

/**
 * Заголовок карточки. У dnd.su <h1> — хлебная крошка («Человек — Расы и
 * происхождения»), а настоящее имя с английским вариантом лежит в <h2>:
 * «Человек [Human]». Поэтому сначала ищем h2 с квадратными скобками.
 */
function findHeadline(html) {
  const candidates = [];
  const h2Re = /<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi;
  let match;
  while ((match = h2Re.exec(html)) !== null) {
    const text = collapse(stripTags(match[1]));
    if (text) candidates.push(text);
  }
  const withBrackets = candidates.find((text) => /\[[A-Za-z]/.test(text));
  if (withBrackets) return withBrackets;
  const withoutBreadcrumb = candidates.find((text) => !/\s—\s|\s-\s/.test(text));
  return withoutBreadcrumb ?? candidates[0] ?? '';
}

/** Ярлыки, по которым режем значения полей, чтобы не тянуть соседний текст. */
const LABEL_KEYS = [
  'Размер', 'Скорость', 'Навыки', 'Инструменты', 'Языки', 'Снаряжение',
  'Редкость', 'Тип', 'Настройка', 'Источник', 'Характеристики', 'Подрасы', 'Заряды',
];

/**
 * Чистим значение поля: снимаем разметку/сущности, отбрасываем обрывки кода
 * вроде «data-icon=dropdown» и «em>», которые попадаются в служебных блоках.
 */
function sanitizeValue(raw, max = 60) {
  let value = collapse(stripTags(decodeEntities(String(raw ?? ''))));
  value = value.replace(/^[\s:\-–.,;]+/, '').replace(/[\s.,;:]+$/, '');
  if (value.length < 2 || value.length > max) return '';
  if (/[=<>{}[\]"']/.test(value)) return '';
  if (/\b(data|class|style|href|src|div|span|strong|em|li|ul|option|input)\b/i.test(value)) return '';
  if (!/[А-ЯЁа-яёA-Za-z]/.test(value)) return '';
  return value;
}

/** Источник: «Источник: «Player's Handbook»» либо код книги на карточке предмета. */
function findSource(html) {
  const re = /Источник/gi;
  let match;
  let guard = 0;
  while ((match = re.exec(html)) !== null && guard < 12) {
    guard += 1;
    const slice = html.slice(match.index, match.index + 200);
    const quoted = slice.match(/«([^»]{2,60})»/);
    if (quoted) {
      const value = sanitizeValue(quoted[1]);
      if (value) return value;
    }
    const text = collapse(stripTags(slice)).replace(/^Источник\s*:?\s*/i, '');
    const value = sanitizeValue(text.split(/[.;·|]/)[0]);
    if (value) return value;
  }
  const title = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (title) {
    const parts = collapse(stripTags(title[1])).split('/');
    const last = parts.length >= 3 ? sanitizeValue(parts[parts.length - 1], 80) : '';
    if (last) return last;
  }
  return '';
}

/** Основной контент без навигации: от «Источник» до конца статьи. */
function extractBody(html) {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ');
  const start = cleaned.search(/Источник:<\/\w+>|<strong>Источник|<b>Источник/i);
  const slice = start >= 0 ? cleaned.slice(start) : cleaned;
  return slice;
}

/** Абзацы описания: без цитат, списков и оглавления. */
function extractParagraphs(body) {
  const withoutQuotes = body.replace(/<blockquote[\s\S]*?<\/blockquote>/gi, ' ');
  const paragraphs = [];
  const pRe = /<p[^>]*>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = pRe.exec(withoutQuotes)) !== null) {
    const text = collapse(stripTags(match[1]));
    if (text.length < 40) continue;
    if (/^Источник:/.test(text)) continue;
    if (/^[А-ЯЁ\s,.:«»()-]{0,40}$/.test(text)) continue;
    // Заглушка галереи — не текст черты, но попадала в описание.
    if (/на данный момент в галерее нет изображений/i.test(text)) continue;
    paragraphs.push(text);
    if (paragraphs.join(' ').length > 1400) break;
  }
  return paragraphs;
}

/**
 * Пункты списка без жирного начала: у черт «Книги игрока» преимущества идут
 * обычными <li> («• Вы получаете +5 к пассивной Внимательности»), а
 * extractTraits их пропускает — из-за этого половина черт приходила без
 * списка преимуществ и с обрывком вместо описания.
 */
function extractListItems(body, limit = 12) {
  const items = [];
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
  let match;
  while ((match = liRe.exec(body)) !== null) {
    const text = collapse(stripTags(match[1]));
    if (text.length < 12) continue;
    if (/на данный момент в галерее нет изображений/i.test(text)) continue;
    // «Бдительный — Черты Бдительный [Alert]PH14 PH24 Распечатать» — шапка
    // карточки, а не пункт преимуществ.
    if (/Распечатать/i.test(text)) continue;
    if (/—\s*Черты\b/i.test(text)) continue;
    if (items.includes(text)) continue;
    items.push(text);
    if (items.length >= limit) break;
  }
  return items;
}

/**
 * «Преимущество» черты. В свёрнутом тексте метки не отделены переводами строк,
 * поэтому старый readLabel тянул 140 символов прозы («м спасброски Телосложения
 * для поддержания концентрации…»). Настоящее преимущество — короткая строка,
 * которая начинается с заглавной: «Сила 13 или выше», «Использование
 * заклинаний». Всё остальное выбрасываем.
 */
function cleanPrerequisite(value) {
  const text = collapse(String(value ?? '')).replace(/^[\s:.,;-]+/, '');
  if (!text) return '';
  if (!/^[А-ЯЁA-Z0-9«"(]/.test(text)) return '';
  if (/на данный момент|галерее|Авторизуйтесь|\.\.\.|…/i.test(text)) return '';
  return truncate(text, 120);
}

/**
 * «Преимущество» из свёрнутого текста. Берём только короткое значение,
 * которое начинается с заглавной или цифры: иначе это обрывок прозы
 * («м спасброски Телосложения для поддержания концентрации…»).
 */
function readPrerequisiteFromText(text) {
  for (const hit of text.matchAll(/(?:Требование|Требования|Преимущество)\s*[:.]?\s*([^.;•]{2,90})/gi)) {
    const value = cleanPrerequisite(hit[1]);
    if (value) return value;
  }
  return '';
}

/** Строка «Преимущество: …» из своей же карточки, а не из прозы. */
function readPrerequisiteBlock(html) {
  const re = /<(p|li|div)[^>]*>\s*(?:<[^>]+>\s*)*(?:Требование|Требования|Преимущество)\s*:?\s*([\s\S]*?)<\/\1>/i;
  const hit = html.match(re);
  if (!hit) return '';
  return cleanPrerequisite(collapse(stripTags(hit[2])));
}

/** Пары «Название — текст» из <li>/<p> с жирным началом. */
function extractTraits(body, limit = 12) {
  const traits = [];
  const blockRe = /<(li|p)[^>]*>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = blockRe.exec(body)) !== null) {
    const inner = match[2];
    const strong = inner.match(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/i);
    if (!strong) continue;
    const name = collapse(stripTags(strong[2])).replace(/[.:;]$/, '').trim();
    if (!name || name.length > 90) continue;
    const text = collapse(stripTags(inner.replace(strong[0], ' ')))
      .replace(/^[.:;\s]+/, '')
      .trim();
    if (!text || text.length < 8) continue;
    if (traits.some((trait) => trait.name === name)) continue;
    traits.push({ name, text: truncate(text, 420) });
    if (traits.length >= limit) break;
  }
  return traits;
}

/** Строка метаданных: «Размер: Средний», «Тип: Чудесный предмет». */
function readLabel(text, labels, max = 70) {
  const others = LABEL_KEYS.filter((key) => !labels.includes(key)).join('|');
  for (const label of labels) {
    const re = new RegExp(`${label}\\s*[:.]?\\s*([^\\n]{2,140})`, 'gi');
    for (const hit of text.matchAll(re)) {
      let chunk = hit[1].split(new RegExp(`\\s(?:${others})\\s*[:.]`, 'i'))[0];
      chunk = chunk.split(/[·|]/)[0];
      chunk = chunk.split(/\.\s/)[0];
      const value = sanitizeValue(chunk, max);
      if (value) return value;
    }
  }
  return '';
}

/**
 * Картинка из галереи статьи: у dnd.su og:image — серая заглушка, а
 * настоящая иллюстрация лежит в блоке «Галерея» (/gallery/items/…).
 * Учитываем и обычный src, и ленивую загрузку (data-src), и ссылку <a>.
 */
function imageFromBody(html) {
  const candidates = [];
  const re = /<(?:img|a)\b[^>]*?(?:src|data-src|data-original|href)=["']([^"']+\/gallery\/[^"']+\.(?:jpe?g|png|webp|gif))["']/gi;
  let match;
  while ((match = re.exec(html)) !== null) candidates.push(match[1]);
  for (const candidate of candidates) {
    if (/\/(?:gallery\/)?(?:articles|items|races|backgrounds|bestiary)\//i.test(candidate)) {
      const image = normalizeImage(candidate);
      if (image) return image;
    }
  }
  return '';
}

function normalizeImage(url) {
  if (!url) return '';
  let clean = url.trim();
  if (clean.startsWith('//')) clean = `https:${clean}`;
  if (clean.startsWith('/')) clean = `${BASE}${clean}`;
  if (!/^https?:\/\//i.test(clean)) return '';
  if (!/\.(jpe?g|png|webp|gif)(\?|$)/i.test(clean)) return '';
  try {
    const parsed = new URL(clean);
    // Храним путь: клиент грузит картинку через same-origin прокси.
    if (/(^|\.)dnd\.su$/i.test(parsed.hostname)) {
      // /img/thumbnail.jpg — серая заглушка сайта, показываем вместо неё жетон.
      const pathname = `${parsed.pathname}${parsed.search}`;
      return /\/img\/thumbnail\./i.test(pathname) ? '' : pathname;
    }
    return clean;
  } catch {
    return '';
  }
}

/** Поле карточки: ищем в очищенном тексте статьи, затем во всей разметке. */
function readField(html, text, labels, max = 70) {
  const fromText = readLabel(text, labels, max);
  if (fromText) return fromText;
  return readLabel(collapse(stripTags(html)), labels, max);
}

const PROFICIENCY_LABELS = ['Доспехи', 'Оружие', 'Инструменты', 'Спасброски', 'Навыки'];

/**
 * Блок «Владение» класса: «Доспехи: …  Оружие: …  Инструменты: …  Спасброски: …  Навыки: …».
 * Берём только метки с двоеточием и только самое плотное их скопление: иначе
 * регулярка цепляет прозу из умений («… вот владения: лёгкие доспехи, бомбы»)
 * и в поле «Доспехи» приезжает «бомбы».
 */
function readProficiencyBlock(text, max = 140) {
  const re = new RegExp(`(${PROFICIENCY_LABELS.join('|')})\\s*:`, 'gi');
  const marks = [...text.matchAll(re)].map((hit) => ({
    label: hit[1].toLowerCase(),
    start: hit.index,
    valueStart: hit.index + hit[0].length,
  }));
  if (marks.length === 0) return {};

  let best = [];
  for (let i = 0; i < marks.length; i += 1) {
    const group = [marks[i]];
    for (let j = i + 1; j < marks.length; j += 1) {
      const prev = group[group.length - 1];
      if (group.some((item) => item.label === marks[j].label)) break;
      if (marks[j].start - prev.valueStart > 160) break;
      group.push(marks[j]);
    }
    if (group.length > best.length) best = group;
  }
  if (best.length < 2) return {};

  const block = {};
  best.forEach((mark, index) => {
    const end = index + 1 < best.length ? best[index + 1].start : mark.valueStart + 200;
    const value = collapse(text.slice(mark.valueStart, end))
      .replace(/^[\s:.\-–,;]+/, '')
      .replace(/[\s.,;:]+$/, '');
    if (value) block[mark.label] = truncate(value, max);
  });
  return block;
}

/** «Нет» в блоке владений — это отсутствие владения, а не значение. */
function cleanProficiency(value) {
  if (!value) return '';
  const trimmed = collapse(value);
  if (/^(нет|нет\.|—|-)$/i.test(trimmed)) return '';
  return trimmed;
}

/** Текст особенности по её названию («Размер» → «Ваш размер — Средний»). */
function traitValue(traits, names) {
  for (const name of names) {
    const needle = name.toLowerCase();
    const trait = traits.find((item) => item.name.toLowerCase().startsWith(needle));
    if (trait) return trait.text;
  }
  return '';
}

/** Редкость по классу q1…q6, если слова «легендарный» на странице нет. */
const QUALITY_CLASS = { q1: 'Обычный', q2: 'Необычный', q3: 'Редкий', q4: 'Очень редкий', q5: 'Легендарный', q6: 'Артефакт' };

function qualityFromClass(html) {
  const hits = html.match(/class=["'][^"']*\bq[1-6]\b[^"']*["']/gi) ?? [];
  for (const hit of hits) {
    const code = hit.match(/\bq([1-6])\b/i)?.[0]?.toLowerCase();
    if (code && QUALITY_CLASS[code]) return QUALITY_CLASS[code];
  }
  return '';
}

const SIZE_WORDS = [
  ['крошечн', 'Крошечный'],
  ['маленьк', 'Маленький'],
  ['средн', 'Средний'],
  ['больш', 'Большой'],
  ['огромн', 'Огромный'],
  ['исполин', 'Исполинский'],
];

async function loadEntry(link, kind) {
  const html = await fetchHtml(link.url);
  const meta = extractMeta(html);
  const body = extractBody(html);
  const headline = findHeadline(html) || (meta.title ?? '').split('/')[0] || link.slug;
  const parsedNames = splitNames(headline);
  // Имя из индекса точнее заголовка страницы: там же лежит и английское.
  const { name, nameEn } =
    link.indexName && kind !== 'artifact'
      ? { name: link.indexName, nameEn: link.indexNameEn || parsedNames.nameEn }
      : parsedNames;
  const text = collapse(stripTags(body));
  let sourceTitle =
    trustworthySource(findSource(html)) ||
    trustworthySource(readLabel(text, ['Источник'])) ||
    trustworthySource(link.sectionTitle) ||
    '';
  const paragraphs = extractParagraphs(body);
  const traits = extractTraits(body, kind === 'artifact' ? 8 : 12);
  const details = {};

  if (kind === 'artifact') {
    // На карточке предмета нет слов «Редкость»: строка свойств выглядит как
    // «Чудесный предмет, необычный» или «Оружие (любое), легендарный».
    const flat = text.slice(0, 900);
    const propHit = flat.match(
      /([А-ЯЁ][А-Яа-яёЁA-Za-z\s()\-–,]{2,60}?),\s*((?:очень\s+)?(?:обычн|необычн|редк|легендарн)\w*|артефакт\w*|вар(?:ьиру|ьир)\w*)/i
    );
    if (propHit) {
      details.type = collapse(propHit[1])
        .replace(/^.*?((?:Распечатать|[A-Z]{2,6}\d{0,2})\s*)+/i, '')
        .replace(/[,;\s]+$/, '')
        .trim();
      if (details.type) details.type = `${details.type[0].toUpperCase()}${details.type.slice(1)}`;
      details.rarity = normalizeRarity(propHit[2]);
    }
    if (!sourceTitle) {
      const sourceCode = flat.match(
        /\b(DMG|PHB|TCE|XGE|SCAG|VRGR|EGW|GGR|MOT|BGDIA|IDRotF|AI|SAS|FTD|BMT|SCC|DSotDQ|LLK|TYP|POTA|SKT|WDH|WDMM|CM|GotSF|PA|PS[A-Z]?|UA[A-Z]*|HoL|LLoK)\d{0,2}\b/
      );
      if (sourceCode) sourceTitle = sourceCode[1];
    }
    if (!details.rarity) {
      const rarity = normalizeRarity(
        readLabel(text, ['Редкость'], 30) || link.rarity || qualityFromClass(html) || ''
      );
      if (rarity) details.rarity = rarity;
    }
    if (link.attunement || /настройк/i.test(collapse(stripTags(body)).slice(0, 900))) {
      details.attunement = 'Да';
    }
  } else if (kind === 'race') {
    const sizeRaw = traitValue(traits, ['Размер']) || readField(html, text, ['Размер'], 40);
    const sizeHit = SIZE_WORDS.find(([stem]) => new RegExp(stem, 'i').test(sizeRaw));
    const size = sizeHit ? sizeHit[1] : sanitizeValue(sizeRaw, 24);
    if (size) details.size = size;
    const speedRaw = traitValue(traits, ['Скорость']) || readField(html, text, ['Скорость'], 40);
    const speedFeet = speedRaw.match(/(\d+)\s*фут/i)?.[0];
    if (speedFeet) details.speed = speedFeet;
  } else if (kind === 'feat') {
    const prerequisite = readPrerequisiteBlock(html) || readPrerequisiteFromText(text);
    if (prerequisite) details.prerequisite = prerequisite;
    details.section = link.section === 'homebrew' ? 'homebrew' : 'official';
    // Список преимуществ без жирных заголовков дописываем в описание.
    const paragraphText = paragraphs.join(' ');
    const bullets = extractListItems(body).filter((item) => {
      // Требование уже лежит в отдельном поле карточки.
      if (/^(?:Требование|Требования|Преимущество)\s*:/i.test(item)) return false;
      // Пункт повторяет абзац — второй раз в описании он не нужен.
      return !paragraphText.includes(item.slice(0, 60));
    });
    if (bullets.length > 0) details.bullets = bullets;
  } else {
    const skills = readField(html, text, ['Навыки']) || traitValue(traits, ['Навыки']);
    if (skills) details.skills = skills;
    const tools = readField(html, text, ['Инструменты']) || traitValue(traits, ['Инструменты']);
    if (tools) details.tools = tools;
    const languages = readField(html, text, ['Языки']) || traitValue(traits, ['Языки']);
    if (languages) details.languages = languages;
    const equipment = readField(html, text, ['Снаряжение']) || traitValue(traits, ['Снаряжение']);
    if (equipment) details.equipment = equipment;
  }

  if (REPORT.samples.length < 6) {
    REPORT.samples.push({
      url: link.url,
      kind,
      headline,
      sourceTitle,
      firstParagraph: paragraphs[0]?.slice(0, 160) ?? '',
      traitsFound: traits.length,
      labelProbe: collapse(stripTags(body)).slice(0, 400),
    });
  }

  // «DnD.su» — заголовок страницы не разобрался; настоящее имя есть в индексе.
  const indexName = collapse(link.indexText ?? '').replace(RARITY_CODES, '').trim();
  const fallbackName = /^dnd\.?su$/i.test(name ?? '') ? indexName : name;
  return {
    key: link.slug,
    name: fallbackName || indexName || link.slug,
    nameEn,
    ...(kind === 'feat'
      ? {
          prerequisite: details.prerequisite ?? '',
          section: details.section === 'homebrew' ? 'homebrew' : 'official',
        }
      : {}),
    // Код из индекса приоритетнее разбора страницы: он проставлен сайтом.
    source: link.sourceBadge || sourceBadge(sourceTitle),
    subtitle: details.rarity || details.size || details.skills || details.type || '',
    description: truncate(
      [
        paragraphs.join('\n\n') || meta.description || '',
        ...(details.bullets ?? []).map((item) => `• ${item}`),
      ]
        .filter(Boolean)
        .join('\n\n'),
      kind === 'artifact' ? 700 : 1800
    ),
    traits,
    details,
    image: normalizeImage(meta.ogImage) || imageFromBody(html),
    url: link.url,
    dndsuId: link.id,
  };
}

/* ------------------------------------------------------------------- runner */

async function mapLimit(items, limit, worker) {
  const results = [];
  let cursor = 0;
  let done = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await worker(items[index], index);
      } catch (err) {
        console.warn(`skip ${items[index].url}: ${err.message}`);
        if (REPORT.errors.length < 40) {
          REPORT.errors.push({
            stage: 'entry',
            url: items[index].url,
            message: String(err.message),
            stack: String(err.stack ?? '').split('\n').slice(0, 4).join(' | '),
          });
        }
        results[index] = null;
      }
      done += 1;
      if (done % 25 === 0) console.log(`  … ${done}/${items.length}`);
      await sleep(220);
    }
  });
  await Promise.all(runners);
  return results.filter(Boolean);
}

function dedupeKeys(entries) {
  const used = new Set();
  const out = [];
  for (const entry of entries) {
    let key = entry.key;
    if (used.has(key)) key = `${entry.key}-${entry.dndsuId}`;
    used.add(key);
    out.push({ ...entry, key });
  }
  return out;
}

function sortEntries(entries) {
  return entries.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

async function readIndex(url, matcher, label) {
  try {
    const html = await fetchHtml(url);
    const links = parseIndexLinks(html, matcher);
    const hints = indexSourceHints(html, matcher);
    for (const link of links) {
      const hint = hints.get(link.url);
      if (!hint) continue;
      link.sourceBadge = hint.badge;
      if (hint.name) link.indexName = hint.name;
      if (hint.nameEn) link.indexNameEn = hint.nameEn;
    }
    // Список черт сгруппирован по книгам: «Player's Handbook», «Tasha's…».
    // На самой странице черты источника часто нет, поэтому берём его из
    // ближайшего заголовка перед ссылкой.
    const headings = [...html.matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi)].map((hit) => ({
      index: hit.index ?? 0,
      text: collapse(stripTags(hit[1])),
    }));
    if (headings.length > 0) {
      for (const link of links) {
        let title = '';
        for (const heading of headings) {
          if (heading.index <= (link.at ?? 0)) title = heading.text;
          else break;
        }
        link.sectionTitle = title;
      }
    }
    const generic = (html.match(/href="[^"]*\/\d+-[a-z0-9-]+\/?"/gi) ?? []).length;
    const probeKey = label === 'items' ? 'items' : 'backgrounds';
    REPORT.indexes.push({
      label,
      url,
      htmlBytes: html.length,
      anchorsWithId: generic,
      links: links.length,
      firstLinks: links.slice(0, 3).map((link) => ({ url: link.url, text: link.indexText })),
      // Диагностика пустого индекса: что вообще есть в разметке по теме.
      hrefSample: Array.from(
        new Set(
          (html.match(/href=["'][^"']*(?:feat|race|background)[^"']*["']/gi) ?? []).slice(0, 12)
        )
      ),
      scripts: Array.from(html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi))
        .map((match) => match[1])
        .slice(0, 12),
      ajaxHints: Array.from(new Set((html.match(/[^"'\s]{0,40}(?:ajax|api|json)[^"'\s]{0,60}/gi) ?? []).slice(0, 10))),
      slugHits: Array.from(
        html.matchAll(new RegExp(`.{0,120}${probeKey}\\/\\d+-.{0,120}`, 'gi'))
      )
        .map((match) => collapse(match[0]))
        .slice(0, 5),
    });
    return links;
  } catch (err) {
    REPORT.errors.push({ stage: `index:${label}`, message: err.message });
    REPORT.indexes.push({ label, url, error: err.message });
    return [];
  }
}

/**
 * Список предметов: страница /items/ рисует список скриптом, поэтому URL
 * берём из sitemap.xml (там ~2000 карточек), а редкость читаем уже на
 * странице предмета и оставляем только артефакты и легендарные предметы.
 */
async function loadItemLinksFromSitemap() {
  const xml = await fetchHtml(`${BASE}/sitemap.xml`);
  const urls = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/gi)).map((match) => decodeEntities(match[1]));
  const links = [];
  const seen = new Set();
  for (const url of urls) {
    const path = url.replace(BASE, '');
    const parsed = itemMatcher(path);
    if (!parsed || parsed.section !== 'official') continue;
    if (seen.has(parsed.url)) continue;
    seen.add(parsed.url);
    links.push(parsed);
  }
  console.log(`  sitemap: предметов ${links.length}`);
  return links;
}

async function syncRaces() {
  console.log('→ расы: индекс /race/');
  const links = await readIndex(`${BASE}/race/`, raceMatcher, 'races');
  console.log(`  найдено ${links.length}`);
  const chosen = LIMIT ? links.slice(0, LIMIT) : links;
  const entries = await mapLimit(chosen, CONCURRENCY, (link) => loadEntry(link, 'race'));
  return sortEntries(dedupeKeys(entries));
}

async function syncBackgrounds() {
  console.log('→ предыстории: индекс /backgrounds/');
  const links = await readIndex(`${BASE}/backgrounds/`, backgroundMatcher, 'backgrounds');
  console.log(`  найдено ${links.length}`);
  const chosen = LIMIT ? links.slice(0, LIMIT) : links;
  const entries = await mapLimit(chosen, CONCURRENCY, (link) => loadEntry(link, 'background'));
  return sortEntries(dedupeKeys(entries));
}

async function syncFeats() {
  console.log('→ черты: /feats/ + /homebrew/feats/');
  const [official, homebrew] = await Promise.all([
    readIndex(`${BASE}/feats/`, featMatcher, 'feats'),
    readIndex(`${BASE}/homebrew/feats/`, featMatcher, 'homebrew-feats'),
  ]);
  REPORT.featHeads = [...(await (async () => {
    try {
      return await (await fetch(`${BASE}/feats/`)).text();
    } catch {
      return '';
    }
  })()).matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)]
    .map((hit) => collapse(stripTags(hit[1])))
    .slice(0, 40);
  if (official.length === 0 && homebrew.length === 0) {
    // Индекс не разобрался: кладём сырую разметку рядом с данными, чтобы
    // увидеть, чем отличаются ссылки раздела черт (отчёт в лог CI не попадает).
    for (const [name, url] of [
      ['feats', `${BASE}/feats/`],
      ['homebrew-feats', `${BASE}/homebrew/feats/`],
    ]) {
      try {
        const html = await fetchHtml(url);
        await writeFile(path.join(OUT_DIR, `_debug-${name}.html`), html.slice(0, 120000), 'utf8');
      } catch (err) {
        await writeFile(
          path.join(OUT_DIR, `_debug-${name}.html`),
          `FETCH ERROR: ${err.message}`,
          'utf8'
        );
      }
    }
  }
  // На индексе хоумбрю ссылки бывают без префикса `/homebrew/` — доопределяем.
  const links = [...official, ...homebrew.map((link) => ({ ...link, section: 'homebrew' }))];
  const seen = new Set();
  const unique = links.filter((link) => {
    if (seen.has(link.url)) return false;
    seen.add(link.url);
    return true;
  });
  console.log(`  найдено ${unique.length}`);
  const chosen = LIMIT ? unique.slice(0, LIMIT) : unique;
  const entries = await mapLimit(chosen, CONCURRENCY, (link) => loadEntry(link, 'feat'));
  return sortEntries(
    dedupeKeys(
      entries.filter(
        (entry) => entry.name && entry.description && !/^dnd\.?su$/i.test(entry.name.trim())
      )
    )
  );
}

async function syncArtifacts() {
  console.log('→ предметы: sitemap + страницы предметов');
  // Вкладка показывает все магические предметы, а не только легендарные:
  // обычный свиток или зелье — тоже предмет, и игрок ищет их там же.
  let all = (await readIndex(`${BASE}/items/`, itemMatcher, 'items')).filter(
    (link) => link.section === 'official'
  );
  if (all.length === 0) all = await loadItemLinksFromSitemap();
  const chosen = LIMIT ? all.slice(0, LIMIT) : all;
  console.log(`  к проверке: ${chosen.length}`);

  const rarityCount = {};
  const unknown = [];
  const entries = await mapLimit(chosen, CONCURRENCY, async (link) => {
    const entry = await loadEntry(link, 'artifact');
    const rarity = entry.details.rarity ?? '';
    rarityCount[rarity || '—'] = (rarityCount[rarity || '—'] ?? 0) + 1;
    if (!rarity) unknown.push(link.url);
    // Без редкости — это обычное снаряжение (верёвка, факел): не магия.
    return rarity ? entry : null;
  });
  console.log('  редкости:', JSON.stringify(rarityCount), 'без редкости:', unknown.length);
  if (unknown[0]) console.log('  пример без редкости:', unknown[0]);
  REPORT.artifactRarity = { checked: chosen.length, rarityCount, unknown: unknown.slice(0, 3) };
  if (unknown[0]) {
    try {
      const html = await fetchHtml(unknown[0]);
      const body = extractBody(html);
      REPORT.artifactPageProbe = {
        url: unknown[0],
        hasRarityWord: /Редкость/i.test(html),
        rarityIndex: html.search(/Редкость/i),
        aroundRarity: (() => {
          const idx = html.search(/Редкость/i);
          return idx >= 0 ? collapse(html.slice(Math.max(0, idx - 200), idx + 300)) : '';
        })(),
        bodyHead: collapse(stripTags(body)).slice(0, 500),
      };
    } catch (err) {
      REPORT.artifactPageProbe = { url: unknown[0], error: err.message };
    }
  }
  return sortEntries(dedupeKeys(entries));
}

async function probePages() {
  const urls = ['/race/81-human/', '/backgrounds/757-entertainer/', '/items/7-mace_of_smiting/', '/items/1-adamantine_armor/'];
  const out = {};
  for (const url of urls) {
    try {
      const html = await fetchHtml(`${BASE}${url}`);
      const meta = extractMeta(html);
      const body = extractBody(html);
      const text = collapse(stripTags(body));
      const around = (needle) => {
        const idx = text.search(new RegExp(needle, 'i'));
        return idx >= 0 ? text.slice(Math.max(0, idx - 60), idx + 140) : '';
      };
      out[url] = {
        ogImage: meta.ogImage,
        images: Array.from(html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi))
          .map((match) => match[1])
          .slice(0, 6),
        textHead: text.slice(0, 320),
        size: around('Размер'),
        skills: around('Навыки'),
        legendary: around('легендарн|артефакт'),
        hasRarityWord: /Редкость/i.test(text),
      };
    } catch (err) {
      out[url] = { error: err.message };
    }
  }
  REPORT.pageProbe = out;
  await writeFile(path.join(OUT_DIR, '_sync-report.json'), `${JSON.stringify(REPORT, null, 1)}\n`, 'utf8');
  console.log('probe written');
}

async function probeSitemap() {
  const out = {};
  for (const url of ['/sitemap.xml', '/sitemap_index.xml', '/robots.txt']) {
    try {
      const body = await fetchHtml(`${BASE}${url}`);
      const locs = Array.from(body.matchAll(/<loc>([^<]+)<\/loc>/gi)).map((match) => match[1]);
      const byPrefix = {};
      for (const loc of locs) {
        const key = loc.replace(BASE, '').split('/').slice(1, 3).join('/');
        byPrefix[key] = (byPrefix[key] ?? 0) + 1;
      }
      out[url] = {
        bytes: body.length,
        isIndex: /<sitemapindex/i.test(body),
        locs: locs.length,
        byPrefix: Object.fromEntries(Object.entries(byPrefix).sort((a, b) => b[1] - a[1]).slice(0, 12)),
        itemSamples: locs.filter((loc) => /\/items\//.test(loc)).slice(0, 5),
        itemCount: locs.filter((loc) => /\/items\//.test(loc)).length,
        head: collapse(body.slice(0, 200)),
      };
    } catch (err) {
      out[url] = { error: err.message };
    }
  }
  REPORT.sitemapProbe = out;
  await writeFile(path.join(OUT_DIR, '_sync-report.json'), `${JSON.stringify(REPORT, null, 1)}\n`, 'utf8');
  console.log(JSON.stringify(out, null, 1).slice(0, 4000));
}

/* ------------------------------------------------------- homebrew-классы */

/** Заголовки одного уровня: [{ title, body }] — тело до следующего такого же. */
function headingSections(html, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  const matches = [...html.matchAll(re)];
  return matches.map((match, index) => {
    const start = match.index + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : html.length;
    return { title: collapse(stripTags(match[1])), body: html.slice(start, end) };
  });
}

/** Уровень из пометки «3-й уровень, умение специализации». */
function levelFromBody(body) {
  const head = collapse(stripTags(body)).slice(0, 200);
  const match = head.match(/(\d{1,2})\s*[-–]?\s*[йя]\s*уровень/i);
  return match ? Number(match[1]) : null;
}

/** Таблица уровней класса: строки «1 | +2 | … | Бомбы, Естествоиспытатель». */
/** Строки основной таблицы класса: та, где больше всего уровней 1..20. */
function levelTableRows(html) {
  let best = [];
  for (const table of html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = [];
    for (const row of table[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) =>
        collapse(stripTags(cell[1]))
      );
      if (cells.length < 2) continue;
      const level = Number(cells[0]);
      if (!Number.isInteger(level) || level < 1 || level > 20) continue;
      rows.push({ level, cells });
    }
    if (rows.length > best.length) best = rows;
  }
  return best;
}

function parseLevelTable(html) {
  const rows = [];
  for (const row of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) =>
      collapse(stripTags(cell[1]))
    );
    if (cells.length < 2) continue;
    const level = Number(cells[0]);
    if (!Number.isInteger(level) || level < 1 || level > 20) continue;
    rows.push({ level, last: cells[cells.length - 1] });
  }
  return rows;
}

const SKILL_COUNT_WORDS = {
  один: 1, одну: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6,
};

/** Навыки: «Выберите три навыка из следующих: Восприятие, Выживание, …». */
function parseSkillChoice(text) {
  const hit = text.match(
    /Выберите\s+(один|одну|два|две|три|четыре|пять|шесть|\d+)\s+навык[а-я]*\s+из[^:]*:\s*([^.]{4,220})/i
  );
  if (!hit) return null;
  const count = Number(hit[1]) || SKILL_COUNT_WORDS[hit[1].toLowerCase()] || 2;
  const from = hit[2]
    .split(/(?:СНАРЯЖЕНИЕ|ВЛАДЕНИЕ|ХИТЫ|КЛАССОВЫЕ)/i)[0]
    .split(/,|\sи\s/)
    .map((item) => collapse(item))
    .filter((item) => item.length > 2 && item.length < 40);
  return from.length >= 2 ? { count, from } : null;
}

/** Ключ подкласса: латиница из английского названия либо порядковый номер. */
function subclassKey(base, name, index) {
  const ascii = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base}-${ascii || index + 1}`;
}

const HOMEBREW_ARCHETYPES = {
  395: ["Аморист", "Апотекарий", "Безумный бомбардир", "Динамо-инженер", "Иксолог", "Ксеноалхимик", "Метаморф", "Мутагенист", "Парфюмер", "Травник", "Ядовар"],
  853: ["Путь берсерка", "Путь грубой силы", "Путь звериного сердца", "Путь природы", "Путь фанатика", "Путь чародейства", "Путь чемпиона"],
  382: ["Витязь", "Кавалерист", "Колдовской клинок", "Командир", "Крестоносец", "Лучник леса", "Мастер битвы", "Мастер клинка", "Мастер меча", "Мастер щита", "Мистик", "Мистический рыцарь", "Морской пехотинец", "Партизан", "Полководец", "Рыцарь рун", "Рыцарь эхо", "Самурай", "Стрелок", "Танцор с мечами", "Фехтовальщик", "Хранитель пламени"],
  391: ["Путь астрального тела", "Путь восходящего дракона", "Путь Ву Чжень", "Путь долгой смерти", "Путь жнеца", "Путь инь и ян", "Путь кэнсэя", "Путь открытой ладони", "Путь пьяного мастера", "Путь света", "Путь тени"],
  857: ["Ассасин", "Вор", "Головорез", "Дуэлянт", "Искатель", "Каратель", "Комбинатор", "Кровавый клинок", "Лазутчик", "Мистический ловкач", "Скаут", "Сыщик", "Фантом", "Шут"],
  403: ["Академия благородства", "Академия интриг", "Академия отваги", "Академия поклонения", "Академия порядка", "Академия рыцарства", "Академия свирепости", "Академия тактики"],
  472: ["Орден Абсолюта", "Орден Еретиков", "Орден Кровопускателей", "Орден Мара", "Орден Сапёров", "Орден Спасения"],
  565: ["Трин Воды", "Трин Воздуха", "Трин Земли", "Трин Огня"],
  195: ["Орден ликантропов", "Орден мутантов", "Орден осквернённых душ", "Орден охотников на призраков"],
  277: ["Орден Демиургов", "Орден Затмения", "Орден Мистических лучников", "Орден Стражей", "Орден Танцоров Клинка", "Орден Чароборцев", "Орден Чешуи"],
  208: ["Орден аватаров", "Орден бессмертных", "Орден Ву Дзень", "Орден душевного клинка", "Орден кочевников", "Орден пробуждённых"],
  202: ["Духовный страж", "Зов полтергейста", "Сущность призрака"],
  401: ["Археолог", "Естествоиспытатель", "Врач", "Тактик", "Следователь", "Психолог", "Рунописец", "Философ"],
  419: ["Детек", "Йотунский", "Йохарический", "Инфернальный", "Небесный", "Гхукляк"],
  389: ["Воин духа", "Дикое сердце", "Знахарь", "Связующий проклятия"],
};

const SUBCLASS_HEADING_RE =
  /(?:^|\s)(?:специализаци|архетип|подкласс|традици|братств|домен|коллег|орден|школ|стихийн|течени|тотем|трин|созвезд|астеризм|дисциплин|академи|диалект)/i;

/** Слова, по которым узнаём умение, открывающее архетип. */
const SUBCLASS_INTRO_RE =
  /^(?:специализаци|архетип|подкласс|традици|братств|домен|круг(?:\s|$)|коллег|орден|школ|течени|путь(?:\s|$)|трин|созвезд|астеризм|тотем|дисциплин|дискурс|академи|культ|сущност|диалект)/i;

/** Сколько пометок «N-й уровень» внутри блока. */
function countLevelMarkers(body) {
  return (collapse(stripTags(body)).match(/\d{1,2}\s*[-–]?\s*[йя]\s*уровень/gi) ?? []).length;
}

/** Название архетипа мусорное: обрывок таблицы, КАПС или строка с уровнем. */
function isJunkArchetypeName(name) {
  const value = collapse(name);
  if (!value || value.length < 4 || value.length > 50) return true;
  if (/\d/.test(value)) return true;
  if (/уровень|уровн\.|таблиц/i.test(value)) return true;
  if (value === value.toUpperCase()) return true;
  return false;
}

/** Название особенности мусорное: обрывок таблицы, цифра или длинная фраза. */
function isJunkFeatureName(name) {
  const value = collapse(name);
  if (!value || value.length < 3 || value.length > 60) return true;
  if (/^\d/.test(value)) return true;
  if (/[×÷=]/.test(value)) return true;
  if (value.endsWith('.')) return true;
  return false;
}

/** Особенности класса из разделов с пометкой уровня («3-й уровень, умение …»). */
function collectLevelFeatures(body) {
  const collected = new Map();
  for (const tag of ['h3', 'h4']) {
    for (const section of headingSections(body, tag)) {
      const level = levelFromBody(section.body);
      if (!level || isJunkFeatureName(section.title)) continue;
      const plain = collapse(stripTags(section.body))
        .replace(/^\d{1,2}\s*[-–]?\s*[йя]\s*уровень[^.]*\.?\s*/i, '')
        .trim();
      if (plain.length < 20) continue;
      if (collected.has(section.title)) continue;
      collected.set(section.title, { level, name: section.title, text: truncate(plain, 700) });
    }
  }
  return [...collected.values()];
}

/** Название группы архетипов без служебных приписок и КАПСа. */
function cleanSubclassTitle(raw) {
  let value = collapse(String(raw ?? ''))
    .replace(/^опциональное правило\s*[:.\-–]\s*/i, '')
    .replace(/\s+(алхимика|класса|.*класса|.*архетипа)$/i, '')
    .trim();
  if (!value) return 'Подкласс';
  if (value === value.toUpperCase() && value.length > 3) {
    value = value.charAt(0) + value.slice(1).toLowerCase();
  }
  return truncate(value, 60);
}

/**
 * Уровень, с которого класс получает архетип. У homebrew он разный: у
 * звездочёта «Звёздный трин» с 1-го, у алхимика «Специализация» со 2-го,
 * у воина «Воинский архетип» с 3-го. Раньше всем подставляли 3.
 */
/** Уровни архетипов, сверенные по страницам dnd.su вручную. */
const HOMEBREW_SUBCLASS_LEVELS = {
  395: 2, // Алхимик — «Специализация» со 2-го
  382: 3, // Альтернативный Воин — «Воинский архетип» с 3-го
  565: 1, // Звездочёт — «Звёздный трин» с 1-го
  419: 2, // Хранитель рун — «Диалект хранителя» со 2-го
  208: 1, // Мистик — «Мистический орден» с 1-го
  389: 1, // Шаман — «Тотемы» с 1-го
};

function detectSubclassLevel(html, features, subclasses, subclassTitle, classId) {
  const verified = HOMEBREW_SUBCLASS_LEVELS[classId];
  if (verified) return verified;

  const title = collapse(subclassTitle).toLowerCase();
  const titleWords = title
    .split(/[^а-яёa-z0-9]+/)
    .filter((word) => word.length >= 6 && word !== 'подкласс');
  const titleStem = titleWords[0]?.slice(0, Math.max(4, (titleWords[0]?.length ?? 0) - 2)) ?? '';

  // 1) умение-открывашка среди классовых умений («Специализация», «Звёздный трин»)
  const intro = features
    .filter((feature) => {
      const name = feature.name.toLowerCase();
      if (/увеличение характеристик|боевой стиль|использование заклинаний/i.test(name)) return false;
      if (SUBCLASS_INTRO_RE.test(name)) return true;
      return titleWords.some((word) => name.split(/[^а-яёa-z0-9]+/).includes(word));
    })
    .filter((feature) => feature.level >= 1 && feature.level <= 5);
  if (intro.length > 0) return Math.min(...intro.map((feature) => feature.level));

  // 2) таблица уровней: строка, где упомянуто само название архетипа
  const rows = levelTableRows(html);
  if (titleStem.length >= 4) {
    const byTitle = rows.find((row) => row.cells.some((cell) => cell.toLowerCase().includes(titleStem)));
    if (byTitle) return byTitle.level;
  }

  // 3) таблица уровней: «Умение архетипа / специализации / диалекта»
  const byMarker = rows.find((row) =>
    row.cells.some((cell) =>
      /умение (?:архетипа|специализации|традиции|ордена|диалекта|трина|школы|домена)/i.test(cell)
    )
  );
  if (byMarker) return byMarker.level;

  // 4) самые ранние пометки уровней внутри разделов архетипов
  const levels = subclasses.flatMap((item) => item.features.map((feature) => feature.level));
  if (levels.length > 0) return Math.min(...levels);
  return 3;
}

/** Архетипы: всё, что идёт после раздела «Специализации/Архетипы/…». */
function collectSubclasses(body, slug) {
  const sections = headingSections(body, 'h3');
  const groupIndex = sections.findIndex((section) => SUBCLASS_HEADING_RE.test(section.title));
  if (groupIndex < 0) return { subclassTitle: 'Подкласс', subclasses: [] };
  const group = sections[groupIndex];
  const subclassTitle = cleanSubclassTitle(group.title);

  // Архетип — самостоятельный блок: внутри несколько особенностей с уровнями.
  // Одиночные «N-й уровень» встречаются у классовых умений, их не берём.
  const pool = [...sections.slice(groupIndex + 1), ...headingSections(group.body, 'h4')];
  const list = pool
    .filter((section) => !/комментар|галере|отзыв|таблиц/i.test(section.title))
    .filter((section) => countLevelMarkers(section.body) >= 2)
    .filter((section) => !isJunkArchetypeName(section.title))
    .slice(0, 30);

  const subclasses = list.map((section, index) => {
    const plain = collapse(stripTags(section.body));
    return {
      key: subclassKey(slug, section.title, index),
      name: section.title,
      nameEn: '',
      description: truncate(plain, 1200),
      features: collectLevelFeatures(section.body),
    };
  });
  return { subclassTitle, subclasses };
}

async function loadHomebrewClass(link) {
  const html = await fetchHtml(link.url);
  const body = extractBody(html);
  const text = collapse(stripTags(body));
  const headline = findHeadline(html) || '';
  const { name, nameEn } = splitNames(headline);
  const source = findSource(html) || 'Homebrew';
  const firstHeading = body.search(/<h[23][^>]*>/i);
  const introHtml = firstHeading > 0 ? body.slice(0, firstHeading) : body.slice(0, 4000);

  const hitDieMatch = text.match(/Кость Хитов:?\s*(?:1)?[кk](\d{1,2})/i);
  const hitDie = hitDieMatch ? Number(hitDieMatch[1]) : 8;

  const { subclassTitle, subclasses } = collectSubclasses(body, link.slug);
  let features = collectLevelFeatures(body);
  if (features.length === 0) {
    // Часть homebrew-классов оформлена только таблицей уровней.
    const byName = new Map(features.map((feature) => [feature.name, feature]));
    for (const row of parseLevelTable(html)) {
      if (!row.last || row.last === '—' || row.last === '-') continue;
      for (const raw of row.last.split(/,|;/)) {
        const featureName = collapse(raw);
        if (isJunkFeatureName(featureName)) continue;
        if (features.some((item) => item.name === featureName)) continue;
        features.push({ level: row.level, name: featureName, text: byName.get(featureName)?.text ?? '' });
      }
    }
  }
  features = features.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, 'ru'));

  const subclassLevel = detectSubclassLevel(html, features, subclasses, subclassTitle, link.id);

  const proficiencies = readProficiencyBlock(text);
  const savesRaw = cleanProficiency(proficiencies['спасброски']) || readField(html, text, ['Спасброски'], 60);
  const skillChoice = parseSkillChoice(text);

  // Названия архетипов из проверенного справочника LSS: разметка у авторов
  // homebrew разная, и часть архетипов из HTML не вытаскивается.
  const knownArchetypes = HOMEBREW_ARCHETYPES[link.id] ?? [];
  const present = new Set(subclasses.map((item) => item.name.toLowerCase()));
  knownArchetypes
    .filter((name) => !present.has(name.toLowerCase()))
    .forEach((name, index) => {
      subclasses.push({
        key: `${link.slug}-arch-${index + 1}`,
        name,
        nameEn: '',
        description: '',
        features: [],
      });
    });

  return {
    key: `hb-${link.slug}`,
    name: name || link.slug,
    nameEn: nameEn || '',
    source,
    homebrew: true,
    hitDie,
    primary: [],
    saves: savesRaw ? savesRaw.split(/,|\sи\s/).map((item) => collapse(item)).filter(Boolean) : [],
    armor: cleanProficiency(proficiencies['доспехи']),
    weapons: cleanProficiency(proficiencies['оружие']),
    tools: cleanProficiency(proficiencies['инструменты']),
    skills: skillChoice ?? { count: 2, from: [] },
    spellcasting: null,
    subclassLevel: Math.max(1, Math.min(20, subclassLevel)),
    subclassTitle,
    resources: [],
    features: features.slice(0, 40),
    subclasses,
    description: truncate(extractParagraphs(introHtml).slice(0, 2).join('\n\n'), 700),
    url: link.url,
    dndsuId: link.id,
  };
}

/** Официальные классы: ключ приложения → страница dnd.su. */
const OFFICIAL_CLASS_PAGES = {
  barbarian: '/class/87-barbarian/',
  bard: '/class/88-bard/',
  cleric: '/class/89-cleric/',
  druid: '/class/90-druid/',
  fighter: '/class/91-fighter/',
  monk: '/class/93-monk/',
  paladin: '/class/94-paladin/',
  ranger: '/class/97-ranger/',
  rogue: '/class/99-rogue/',
  sorcerer: '/class/101-sorcerer/',
  warlock: '/class/104-warlock/',
  wizard: '/class/105-wizard/',
  artificer: '/class/137-artificer/',
};

/**
 * Названия умений, которые заменяет опциональная особенность.
 * На dnd.su это фраза вида «Это умение заменяет умения «Избранный враг» и
 * «Исследователь природы»»; повелительное «Замените … на другой» заменой
 * не считается.
 */
function parseReplaces(text) {
  const names = [];
  const add = (raw) => {
    const value = collapse(String(raw ?? ''))
      .replace(/[«»"]/g, '')
      .replace(/[.,;:]+$/, '')
      .trim();
    if (value.length < 3 || value.length > 60) return;
    if (/^(его|её|ее|их|это|этот|эту|другой|другое|другую|иное|иной)$/i.test(value)) return;
    if (/^(умение|умения|умений|способность|особенность)$/i.test(value)) return;
    if (!names.some((item) => item.toLowerCase() === value.toLowerCase())) names.push(value);
  };

  for (const sentence of collapse(text).split(/(?<=[.!?])\s+/)) {
    if (!/заменя/i.test(sentence)) continue;
    const quoted = [...sentence.matchAll(/«([^»]{3,60})»/g)].map((hit) => hit[1]);
    if (quoted.length > 0) {
      quoted.forEach(add);
      continue;
    }
    const hit = sentence.match(
      /заменя[а-яё]*\s+(?:собой\s+)?(?:умени[ея]\s+|способност[ьи]\s+)?([А-ЯЁ][^.!?;:]{2,50})/
    );
    if (hit) add(hit[1]);
  }
  return names;
}

/**
 * Опциональные умения класса (Tasha): на dnd.su это разделы, у которых в
 * подписи уровня стоит «опциональное умение <класса>». Многие из них пишут,
 * какое умение заменяют, — это уходит в `replaces`.
 */
function collectOptionalFeatures(body) {
  const collected = new Map();
  for (const tag of ['h3', 'h4']) {
    for (const section of headingSections(body, tag)) {
      // Раздел h3 затягивает в себя следующие h4 — режем по первому вложенному
      // заголовку, иначе текст одного умения прилипает к другому.
      const scoped = String(section.body).split(/<h[34][^>]*>/i)[0];
      const headPlain = collapse(stripTags(scoped)).slice(0, 240);
      if (!/опциональн[а-яё]*\s+умени/i.test(headPlain)) continue;
      if (isJunkFeatureName(section.title)) continue;
      if (collected.has(section.title)) continue;

      // Подпись уровня («1-й уровень, опциональное умение следопыта,
      // заменяющее умение «Исследователь природы»») — отдельный абзац с
      // курсивом. Достаём её, а из тела текста выкидываем.
      const levelLine =
        scoped.match(/^\s*<p[^>]*>\s*<(?:em|i)>[\s\S]*?<\/(?:em|i)>\s*<\/p>/i)?.[0] ??
        scoped.match(/^\s*<(?:em|i)>[\s\S]*?<\/(?:em|i)>/i)?.[0] ??
        '';
      const bodyHtml = levelLine ? scoped.slice(scoped.indexOf(levelLine) + levelLine.length) : scoped;

      let text = collapse(stripTags(bodyHtml))
        .replace(/^\d{1,2}\s*[-–]?\s*[йя]\s*уровень[^.]{0,140}?\.\s*/i, '')
        // Остатки подписи в начале: «опциональное умение следопыта Вы можете…»
        .replace(/^.{0,80}?опциональн[а-яё]*\s+умени[а-яё]*(?:\s+[а-яё]+)?\s+(?=[А-ЯЁ«])/i, '')
        .trim();
      text = truncate(text, 900);
      if (text.length < 40) continue;

      const level = levelFromBody(scoped) ?? 1;
      const replaces = [
        ...parseReplaces(collapse(stripTags(levelLine))),
        ...parseReplaces(text),
      ].filter(
        (name, index, list) =>
          list.findIndex((item) => item.toLowerCase() === name.toLowerCase()) === index
      );

      collected.set(section.title, {
        name: section.title,
        level: Math.max(1, Math.min(20, level)),
        text,
        replaces,
      });
    }
  }
  return [...collected.values()];
}

async function syncOfficialOptionals() {
  console.log('→ опциональные умения классов (Tasha)');
  const entries = [];
  for (const [key, page] of Object.entries(OFFICIAL_CLASS_PAGES)) {
    try {
      const html = await fetchHtml(`${BASE}${page}`);
      const body = extractBody(html);
      const features = collectOptionalFeatures(body);
      console.log(`  ${key}: ${features.length}`);
      if (features.length > 0) entries.push({ key, name: key, features });
    } catch (err) {
      console.warn(`  ! ${key}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return entries;
}

async function syncHomebrewClasses() {
  console.log('→ homebrew-классы: индекс /homebrew/class/');
  const links = await readIndex(
    `${BASE}/homebrew/class/`,
    (href) => {
      const match = href.match(/^\/homebrew\/class\/(\d+)-([a-z0-9_-]+)\/?$/i);
      if (!match) return null;
      return {
        id: Number(match[1]),
        slug: match[2],
        url: `${BASE}/homebrew/class/${match[1]}-${match[2]}/`,
        section: 'homebrew',
      };
    },
    'homebrew-classes'
  );
  console.log(`  найдено ${links.length}`);
  const chosen = LIMIT ? links.slice(0, LIMIT) : links;
  const entries = await mapLimit(chosen, Math.max(2, CONCURRENCY - 1), (link) => loadHomebrewClass(link));
  return entries.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const probe = args.get('probe') ?? process.env.SYNC_PROBE ?? '';
  if (probe === 'pages') {
    await probePages();
    return;
  }
  if (probe) {
    await probeSitemap();
    return;
  }
  const tasks = [
    ['races.json', syncRaces],
    ['feats.json', syncFeats],
    ['backgrounds.json', syncBackgrounds],
    ['artifacts.json', syncArtifacts],
    ['homebrew-classes.json', syncHomebrewClasses],
    ['class-optionals.json', syncOfficialOptionals],
  ];
  const ALIASES = {
    optionals: 'class-optionals',
    'class-optionals': 'class-optionals',
    items: 'artifacts',
    item: 'artifacts',
    artifact: 'artifacts',
    race: 'races',
    background: 'backgrounds',
    feats: 'feats',
    feat: 'feats',
    classes: 'homebrew-classes',
    homebrew: 'homebrew-classes',
    'homebrew-classes': 'homebrew-classes',
  };
  const activeKeys = ONLY.map((key) => ALIASES[key] ?? key);
  const active =
    activeKeys.length > 0
      ? tasks.filter(([file]) => activeKeys.some((key) => file.startsWith(key)))
      : tasks;
  for (const [file, task] of active) {
    const entries = await task();
    const clean = entries.map(({ dndsuId, ...rest }) => ({ ...rest, dndsuId }));
    if (clean.length === 0) {
      // Пустой результат почти всегда значит «dnd.su не ответил»: не затираем
      // рабочий справочник, который уже лежит в репозитории.
      let existing = 0;
      try {
        existing = JSON.parse(await readFile(path.join(OUT_DIR, file), 'utf8')).length;
      } catch {
        existing = 0;
      }
      if (existing > 0) {
        console.warn(`! ${file}: пусто, оставляем прежние ${existing} записей`);
        REPORT.warnings = [...(REPORT.warnings ?? []), { file, kept: existing }];
        continue;
      }
    }
    const payload =
      file === 'homebrew-classes.json'
        ? { version: 1, classes: clean }
        : file === 'class-optionals.json'
          ? {
              version: 1,
              classes: Object.fromEntries(
                clean.map((entry) => [entry.key, entry.features ?? []])
              ),
            }
          : clean;
    await writeFile(path.join(OUT_DIR, file), `${JSON.stringify(payload, null, 1)}\n`, 'utf8');
    REPORT.totals = { ...(REPORT.totals ?? {}), [file]: clean.length };
    const withImages = clean.filter((entry) => entry.image).length;
    const withTraits = clean.filter((entry) => (entry.traits?.length ?? 0) > 0).length;
    console.log(`✓ ${file}: ${clean.length} записей, ${withImages} с картинкой, ${withTraits} с особенностями`);
    if (clean[0]) {
      const sample = { ...clean[0] };
      if (typeof sample.description === 'string') {
        sample.description = `${sample.description.slice(0, 120)}…`;
      }
      console.log(`  образец: ${JSON.stringify(sample)}`);
    }
  }
  REPORT.finishedAt = new Date().toISOString();
  await writeFile(path.join(OUT_DIR, '_sync-report.json'), `${JSON.stringify(REPORT, null, 1)}\n`, 'utf8');
  console.log('✓ отчёт: _sync-report.json');
}

main().catch(async (err) => {
  console.error(err);
  REPORT.errors.push({ stage: 'main', message: String(err?.stack ?? err) });
  try {
    await mkdir(OUT_DIR, { recursive: true });
    await writeFile(path.join(OUT_DIR, '_sync-report.json'), `${JSON.stringify(REPORT, null, 1)}\n`, 'utf8');
  } catch {
    // ничего не поделать
  }
  process.exitCode = 1;
});
