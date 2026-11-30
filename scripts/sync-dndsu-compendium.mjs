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
  ['Plane Shift: Amonkhet', 'PS:A'],
  ['Plane Shift: Innistrad', 'PS:In'],
];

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
    links.push({ ...parsed, indexText: text });
  }
  return links;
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
    paragraphs.push(text);
    if (paragraphs.join(' ').length > 1400) break;
  }
  return paragraphs;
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
  const { name, nameEn } = splitNames(headline);
  const text = collapse(stripTags(body));
  let sourceTitle = findSource(html) || readLabel(text, ['Источник']) || '';
  const paragraphs = extractParagraphs(body);
  const traits = extractTraits(body);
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

  return {
    key: link.slug,
    name: name || link.slug,
    nameEn,
    source: sourceBadge(sourceTitle),
    subtitle: details.rarity || details.size || details.skills || details.type || '',
    description: truncate(paragraphs.join('\n\n') || meta.description || '', 1200),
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
    const generic = (html.match(/href="[^"]*\/\d+-[a-z0-9-]+\/?"/gi) ?? []).length;
    const probeKey = label === 'items' ? 'items' : 'backgrounds';
    REPORT.indexes.push({
      label,
      url,
      htmlBytes: html.length,
      anchorsWithId: generic,
      links: links.length,
      firstLinks: links.slice(0, 3).map((link) => ({ url: link.url, text: link.indexText })),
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

async function syncArtifacts() {
  console.log('→ артефакты: sitemap + страницы предметов');
  let all = await readIndex(`${BASE}/items/`, itemMatcher, 'items');
  if (all.length === 0) all = await loadItemLinksFromSitemap();
  const chosen = LIMIT ? all.slice(0, LIMIT) : all;
  console.log(`  к проверке: ${chosen.length}`);

  const rarityCount = {};
  const unknown = [];
  const entries = await mapLimit(chosen, Math.max(2, CONCURRENCY - 1), async (link) => {
    const entry = await loadEntry(link, 'artifact');
    const rarity = entry.details.rarity ?? '';
    rarityCount[rarity || '—'] = (rarityCount[rarity || '—'] ?? 0) + 1;
    if (!rarity) unknown.push(link.url);
    if (rarity === 'Артефакт' || rarity === 'Легендарный') return entry;
    return null;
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
    ['backgrounds.json', syncBackgrounds],
    ['artifacts.json', syncArtifacts],
  ];
  const ALIASES = { items: 'artifacts', item: 'artifacts', artifact: 'artifacts', race: 'races', background: 'backgrounds' };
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
    await writeFile(path.join(OUT_DIR, file), `${JSON.stringify(clean, null, 1)}\n`, 'utf8');
    REPORT.totals = { ...(REPORT.totals ?? {}), [file]: clean.length };
    const withImages = clean.filter((entry) => entry.image).length;
    const withTraits = clean.filter((entry) => entry.traits.length > 0).length;
    console.log(`✓ ${file}: ${clean.length} записей, ${withImages} с картинкой, ${withTraits} с особенностями`);
    if (clean[0]) {
      console.log(`  образец: ${JSON.stringify({ ...clean[0], description: `${clean[0].description.slice(0, 120)}…` })}`);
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
