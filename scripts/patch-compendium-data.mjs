#!/usr/bin/env node
/**
 * Чистка справочников компендиума после краулера dnd.su.
 *
 * Краулер идёт по живой разметке сайта, и когда на странице нет блока
 * «Источник», `findSource` цепляет первый попавшийся обрывок текста
 * («ов Авторизуйтесь, чтоб…», «и, откуда они произошл…»). В карточке такой
 * обрывок выглядит как настоящее происхождение, поэтому:
 *
 *   1) оставляем только те источники, которые похожи на код книги или на
 *      известное название («PH14», «XGE», «Ghosts of Saltmarsh»);
 *   2) ядру «Книги игрока» проставляем PH14 — иначе сортировка «сначала
 *      ванильное D&D» не может отличить базу от хоумбрю;
 *   3) выбрасываем записи, у которых даже названия нет (краулер снял
 *      заголовок «DnD.su»), и статьи-адаптации вместо предысторий;
 *   4) один раз добавляем предысторию «Мудрец» — её страница потерялась
 *      при разборе, а без неё в наборе нет базовой PHB-предыстории.
 *
 * Скрипт идемпотентный: повторный запуск ничего не меняет.
 *   node scripts/patch-compendium-data.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const OUT_DIR = 'public/data/compendium';

/** Название книги → короткий код (тот же набор, что в SOURCE_BADGES краулера). */
const SOURCE_TITLES = {
  "player's handbook": 'PH14',
  'player’s handbook': 'PH14',
  "dungeon master's guide": 'DMG',
  'dungeon master’s guide': 'DMG',
  'monster manual': 'MM',
  "xanathar's guide to everything": 'XGE',
  'xanathar’s guide to everything': 'XGE',
  "tasha's cauldron of everything": 'TCE',
  'tasha’s cauldron of everything': 'TCE',
  "volo's guide to monsters": 'VGM',
  'volo’s guide to monsters': 'VGM',
  "mordenkainen's tome of foes": 'MTF',
  'mordenkainen’s tome of foes': 'MTF',
  'mordenkainen presents: monsters of the multiverse': 'MPMM',
  'eberron: rising from the last war': 'RLW',
  "guildmasters' guide to ravnica": 'GGR',
  'guildmasters’ guide to ravnica': 'GGR',
  'mythic odysseys of theros': 'MOT',
  'spelljammer: adventures in space': 'SAS',
  "van richten's guide to ravenloft": 'VRGR',
  'van richten’s guide to ravenloft': 'VRGR',
  'acquisition incorporated': 'AI',
  'dragonlance: shadow of the dragon queen': 'SDQ',
  'princes of the apocalypse': 'POA',
  'strixhaven: a curriculum of chaos': 'SCC',
  'the wild beyond the witchlight': 'WBW',
  'locathah rising': 'LR',
  'one grung above': 'OGA',
  'the tortle package': 'TP',
  'unearthed arcana': 'UA',
  "sword coast adventurer's guide": 'SCAG',
  'sword coast adventurer’s guide': 'SCAG',
  "explorer's guide to wildemount": 'EGW',
  'explorer’s guide to wildemount': 'EGW',
  'plane shift: amonkhet': 'PS:Amo',
  'plane shift: innistrad': 'PS:Inn',
  'plane shift: ixalan': 'PS:Ix',
  'plane shift: zendikar': 'PS:Zen',
  'plane shift: dominaria': 'PS:Dom',
  'plane shift: kaladesh': 'PS:Kal',
  'bigby presents: glory of the giants': 'BPGG',
  'the book of many things': 'BMT',
  "baldur's gate: descent into avernus": 'BGDIA',
  'baldur’s gate: descent into avernus': 'BGDIA',
  'tales from the yawning portal': 'TYP',
  'ghosts of saltmarsh': 'GoS',
  'tomb of annihilation': 'ToA',
  'curse of strahd': 'CoS',
  'storm king’s thunder': "SKT",
  "storm king's thunder": 'SKT',
  'out of the abyss': 'OotA',
  'hoard of the dragon queen': 'HotDQ',
  'the rise of tiamat': 'RoT',
  'waterdeep: dragon heist': 'WDH',
  'waterdeep: dragon heist: forgotten realms': 'WDH',
  'waterdeep: dungeon of the mad mage': 'WDMM',
  'critical role: call of the netherdeep': 'CRCotN',
  'journeys through the radiant citadel': 'JttRC',
  'keys from the golden vault': 'KftGV',
  'infernal machine rebuild': 'IMR',
  'lost laboratory of kwalish': 'LLoK',
  'the lost city': 'TLC',
  'homebrew': 'HB',
};

/** Источники, которые считаем ванильными для сортировки «сначала D&D». */
const CORE_RACE_KEYS = [
  'dwarf',
  'elf',
  'halfling',
  'human',
  'dragonborn',
  'gnome',
  'half-elf',
  'half-orc',
  'tiefling',
];

const CORE_BACKGROUND_KEYS = [
  'acolyte',
  'charlatan',
  'criminal',
  'entertainer',
  'folk-hero',
  'guild-artisan',
  'hermit',
  'noble',
  'outlander',
  'sage',
  'sailor',
  'soldier',
  'urchin',
];

/** «Мудрец» из PHB: страница предыстории не разобралась, текст восстанавливаем вручную. */
const SAGE_ENTRY = {
  key: 'sage',
  name: 'Мудрец',
  nameEn: 'Sage',
  source: 'PH14',
  subtitle: 'История, Магия',
  description:
    'Вы провели много лет в поисках знаний. Вы ходили в древние библиотеки и читали пыльные фолианты, слушали речи мудрецов и обсуждали с ними теории о природе мира. Возможно, вы изучали древние рукописи, расшифровывали полустёртые записи на стенах подземелий или просто повторяли мудрости, услышанные от старших.\n\nВы знаете, что такое «истинное знание» — оно требует труда и времени. Вы умеете задавать правильные вопросы и находить источники, поэтому в незнакомом месте первым делом ищете библиотеку, храм или архив.',
  traits: [
    {
      name: 'Владение навыками',
      text: 'История, Магия. Ваша задача — найти ответ; назовите тему, и вы вспомните, где такое могли записать.',
    },
    {
      name: 'Языки',
      text: 'Два языка на ваш выбор.',
    },
    {
      name: 'Снаряжение',
      text: 'Бутылочка чёрных чернил, перо, небольшой нож, письмо от мёртвого коллеги с вопросом, на который вы пока не ответили, комплект обычной одежды и кошель с 10 зм.',
    },
    {
      name: 'Особенность: Доступ к знаниям',
      text: 'Если вам нужны сведения, которых у вас нет, вы обычно знаете, где их можно найти: в библиотеке, у писца, в архиве храма или у другого мудреца. Мастер решает, сколько это стоит и сколько времени займёт.',
    },
  ],
  details: { skills: 'История, Магия', languages: 'Два на ваш выбор' },
};

function normalizeCode(value) {
  const clean = String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/…+$/, '')
    .trim();
  if (!clean) return '';
  const lc = clean.toLowerCase();
  for (const [title, code] of Object.entries(SOURCE_TITLES)) {
    if (lc === title || lc.startsWith(`${title}:`)) return code;
  }
  // Уже короткий код книги: PH14, XGE, PS:A, DMG, MPMM.
  if (/^[A-Z][A-Za-z]{1,4}(?::[A-Za-z]{1,4})?$/.test(clean)) return clean;
  // Обрывок прозы: начинается со строчной, содержит многоточие или знаки
  // препинания посреди «названия» — это точно не источник.
  return '';
}

function cleanEntry(entry) {
  const next = { ...entry };
  const code = normalizeCode(entry.source);
  if (code) next.source = code;
  else delete next.source;
  return next;
}

function dedupeName(entries) {
  const seen = new Map();
  const out = [];
  for (const entry of entries) {
    const sig = `${entry.name}|${(entry.description ?? '').slice(0, 120)}`;
    if (seen.has(sig)) continue;
    seen.set(sig, true);
    out.push(entry);
  }
  return out;
}

async function load(file) {
  try {
    return JSON.parse(await readFile(path.join(OUT_DIR, file), 'utf8'));
  } catch {
    return null;
  }
}

async function save(file, rows) {
  await writeFile(path.join(OUT_DIR, file), `${JSON.stringify(rows, null, 1)}\n`, 'utf8');
}

async function patchRaces() {
  const rows = await load('races.json');
  if (!Array.isArray(rows)) return;
  let out = rows
    // Статья «Адаптация предысторий» — не раса: у неё нет ни названия, ни статов.
    .filter((entry) => !String(entry.key ?? '').startsWith('adaptaciia-'))
    .filter((entry) => !/^dnd\.?su$/i.test(String(entry.name ?? '').trim()))
    .map(cleanEntry);
  const core = new Set(CORE_RACE_KEYS);
  // Ядро PHB — всегда PH14: краулер иногда цепляет чужую книгу на странице
  // базовой расы, и «Гном» уезжал в Princes of the Apocalypse.
  out = out.map((entry) => (core.has(entry.key) ? { ...entry, source: 'PH14' } : entry));
  // «Своё происхождение» пришло из Tasha's Cauldron of Everything.
  out = out.map((entry) =>
    entry.key === 'custom-lineage' ? { ...entry, source: 'TCE' } : entry
  );
  await save('races.json', dedupeName(out));
  console.log(`✓ races.json: ${rows.length} → ${out.length}`);
}

async function patchBackgrounds() {
  const rows = await load('backgrounds.json');
  if (!Array.isArray(rows)) return;
  let out = rows
    .filter((entry) => !String(entry.key ?? '').startsWith('adaptaciia-'))
    // Запись «DnD.su» без описания — заголовок не разобрался, контента нет.
    .filter((entry) => !/^dnd\.?su$/i.test(String(entry.name ?? '').trim()) || (entry.description ?? '').length > 200)
    .map(cleanEntry);
  const core = new Set(CORE_BACKGROUND_KEYS);
  out = out.map((entry) => (core.has(entry.key) ? { ...entry, source: 'PH14' } : entry));
  if (!out.some((entry) => entry.key === 'sage' && (entry.description ?? '').length > 100)) {
    out = out.filter((entry) => entry.key !== 'sage');
    out.push({ ...SAGE_ENTRY });
  }
  await save('backgrounds.json', dedupeName(out));
  console.log(`✓ backgrounds.json: ${rows.length} → ${out.length}`);
}

/**
 * Имя-слаг (`_1_mithral_half_plate`) — заголовок страницы не разобрался.
 * Читаемое имя из слага лучше, чем подчёркивания в карточке.
 */
function prettifySlugName(name) {
  if (!/^_?\d*_?[a-z0-9_]+$/.test(name)) return name;
  const words = name
    .replace(/^_+/, '')
    .replace(/^\d+_?/, '')
    .replace(/_[0-9]+_?/g, ' ')
    .replace(/_/g, ' ')
    .trim();
  if (!words) return name;
  return words
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

async function patchArtifacts() {
  const rows = await load('artifacts.json');
  if (!Array.isArray(rows)) return;
  const renamed = rows.map((row) => {
    let name = prettifySlugName(String(row.name ?? ''));
    // Служебный префикс слаг-ключа (_1_…) уже убран, но если имя успело
    // сохраниться с цифрой — снимаем и её.
    if (!/[А-ЯЁа-яё]/.test(name)) name = name.replace(/^\d+\s+/, '');
    return { ...row, name };
  });
  const out = dedupeName(renamed.map(cleanEntry));
  await save('artifacts.json', out);
  console.log(`✓ artifacts.json: ${rows.length} → ${out.length}`);
}

async function main() {
  await patchRaces();
  await patchBackgrounds();
  await patchArtifacts();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
