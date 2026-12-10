/**
 * Лист персонажа: боевые заклинания, спойлеры особенностей и набор характеристик.
 *
 * Проверяем не «нарисовалось ли», а сами правила, на которых держится лист:
 *   • описание заклинания превращается в строку атаки с уроном;
 *   • «Мучительный взрыв» добавляет Харизму к каждому лучу Мистического заряда;
 *   • заговоры растут на 5/11/17 уровнях, а обычные заклинания — нет;
 *   • ручной флаг из листа может и спрятать, и показать строку;
 *   • очки характеристик считаются по PHB, 4к6 отбрасывает меньший куб;
 *   • особенности класса пишутся спойлерами и читаются обратно без потерь.
 *
 * Запуск: node scripts/test-sheet-combat.mjs
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const failures = [];
let passed = 0;
const check = (name, ok, extra) => {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${extra === undefined ? '' : ` — ${JSON.stringify(extra)}`}`);
  }
};

const root = process.cwd();
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

// Временная папка внутри node_modules: бандл импортирует react, а из /tmp
// относительный поиск пакетов не работает.
const dir = mkdtempSync(path.join(root, 'node_modules', '.test-sheet-'));
const bundle = path.join(dir, 'sheet.mjs');
const entry = path.join(dir, 'entry.ts');
writeFileSync(
  entry,
  [
    `export * from '${path.join(root, 'src/lib/spellCombat.ts')}';`,
    `export * from '${path.join(root, 'src/lib/abilityScores.ts')}';`,
    `export * from '${path.join(root, 'src/lib/lssSheetParser.ts')}';`,
    // Панель набора характеристик рендерим тем же React, что и в приложении:
    // так проверка ловит падение компонента, а не только логику расчёта.
    `export { renderAbilityBuilder } from '${path.join(root, 'scripts/sheet-render-probe.tsx')}';`,
  ].join('\n')
);

const esbuild = await import('esbuild');
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  // node, а не neutral: проверка рендерит панель через react-dom/server.
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/server', 'lucide-react'],
  outfile: bundle,
  logLevel: 'error',
});

const lib = await import(pathToFileURL(bundle).href);
const spellsRaw = JSON.parse(read('public/data/dndsu-spells-official.json'));
const spellByName = (name) => {
  const found = spellsRaw.find((s) => s.name === name);
  if (!found) throw new Error(`В справочнике нет заклинания «${name}»`);
  return found;
};

const mods = { str: 0, dex: 1, con: 2, int: 0, wis: 1, cha: 3 };
const collect = (params) =>
  lib.collectSpellCombatRows({
    characterLevel: 1,
    attackBonus: 6,
    saveDc: 14,
    abilityMods: mods,
    invocationKeys: [],
    manualFlags: {},
    ...params,
  });

console.log('\nАтакующие заклинания в таблице оружия');

const blast = spellByName('Мистический заряд');
const blastProfile = lib.extractSpellCombat(blast, 1);
check(
  'Мистический заряд распознан как атака с уроном 1к10 силовым полем',
  blastProfile?.kind === 'attack' &&
    blastProfile.dice === '1к10' &&
    blastProfile.damageType === 'силовое поле',
  blastProfile
);
check(
  'Мистический заряд помечен как многолучевой заговор',
  blastProfile?.multipleBeams === true && blastProfile.scalesWithLevel === true,
  blastProfile
);

const blastRowL1 = collect({
  spells: [{ key: 'cat-1', spell: blast }],
  characterLevel: 1,
})[0];
check(
  'строка заговора берёт бонус атаки заклинанием',
  blastRowL1?.attackBonus === 6 && blastRowL1.damage === '1к10',
  blastRowL1
);

const blastRowL11 = collect({
  spells: [{ key: 'cat-1', spell: blast }],
  characterLevel: 11,
})[0];
check(
  'на 11 уровне у заговора три кости урона',
  blastRowL11?.damage === '3к10',
  blastRowL11?.damage
);
check(
  'в заметке видно число лучей',
  blastRowL11?.notes.includes('3 луча'),
  blastRowL11?.notes
);

const blazing = collect({
  spells: [{ key: 'cat-1', spell: blast }],
  characterLevel: 11,
  invocationKeys: ['agonizing-blast'],
})[0];
check(
  'Мучительный взрыв добавляет Харизму к урону каждого луча',
  blazing?.damage === '3к10+3',
  blazing?.damage
);
check(
  'в заметке объяснено, что бонус на луч, а не на сумму',
  blazing?.notes.includes('+ХАР к каждому лучу'),
  blazing?.notes
);

const noCha = collect({
  spells: [{ key: 'cat-1', spell: blast }],
  characterLevel: 11,
  invocationKeys: ['agonizing-blast'],
  abilityMods: { ...mods, cha: 0 },
})[0];
check('при нулевой Харизме урон без приписки', noCha?.damage === '3к10', noCha?.damage);

const fireBolt = spellByName('Огненный снаряд');
const fireL1 = collect({ spells: [{ key: 'cat-2', spell: fireBolt }], characterLevel: 1 })[0];
const fireL5 = collect({ spells: [{ key: 'cat-2', spell: fireBolt }], characterLevel: 5 })[0];
check(
  'Огненный снаряд: 1к10 огнём на 1 уровне и 2к10 на 5-м',
  fireL1?.damage === '1к10' && fireL1.damageType === 'огонь' && fireL5?.damage === '2к10',
  { l1: fireL1?.damage, type: fireL1?.damageType, l5: fireL5?.damage }
);

const sacredFlame = spellByName('Священное пламя');
const sacredRow = collect({ spells: [{ key: 'cat-3', spell: sacredFlame }], characterLevel: 1 })[0];
check(
  'Священное пламя идёт через спасбросок Ловкости, а не атаку',
  sacredRow?.attackBonus === null && sacredRow.saveAbilityRu === 'ЛОВ' && sacredRow.damage === '1к8',
  sacredRow
);

const lightSpell = spellByName('Свет');
const nonCombat = collect({ spells: [{ key: 'cat-4', spell: lightSpell }], characterLevel: 1 });
check('заклинание без атаки и урона в таблицу не попадает', nonCombat.length === 0, nonCombat.length);

const magicMissile = spellByName('Волшебная стрела');
check(
  'Волшебная стрела сама в таблицу не идёт',
  collect({ spells: [{ key: 'cat-5', spell: magicMissile }], characterLevel: 1 }).length === 0
);
const forced = collect({
  spells: [{ key: 'cat-5', spell: magicMissile }],
  characterLevel: 1,
  manualFlags: { 'cat-5': true },
});
check(
  'ручной флаг показывает заклинание без броска атаки',
  forced.length === 1 && forced[0].manualFlag === true,
  forced
);
const hidden = collect({
  spells: [{ key: 'cat-1', spell: blast }],
  characterLevel: 1,
  manualFlags: { 'cat-1': false },
});
check('ручной флаг скрывает строку из таблицы', hidden.length === 0, hidden.length);

console.log('\nНабор характеристик');

check(
  'стоимость по PHB: 13 — пять очков, 14 — семь, 15 — девять',
  lib.POINT_BUY_COST[13] === 5 && lib.POINT_BUY_COST[14] === 7 && lib.POINT_BUY_COST[15] === 9
);
const maxed = { str: 15, dex: 15, con: 15, int: 8, wis: 8, cha: 8 };
check('15/15/15/8/8/8 ровно 27 очков', lib.pointBuySpent(maxed) === 27, lib.pointBuySpent(maxed));
check('на бюджет 27 ничего не остаётся', lib.pointBuyRemaining(maxed, 27) === 0);
check(
  'значения вне 8–15 считаются по краю шкалы',
  lib.pointBuySpent({ str: 20, dex: 8, con: 8, int: 8, wis: 8, cha: 8 }) === 9
);
check(
  'правила point buy описаны диапазоном 8–15',
  lib.isPointBuyValue(8) && lib.isPointBuyValue(15) && !lib.isPointBuyValue(7) && !lib.isPointBuyValue(16)
);

const sequence = (values) => {
  let i = 0;
  return () => values[i++ % values.length];
};
check(
  '4к6 с отбросом меньшего: 6,6,6,1 → 18',
  lib.roll4d6DropLowest(sequence([5 / 6, 5 / 6, 5 / 6, 0])) === 18,
  lib.roll4d6DropLowest(sequence([5 / 6, 5 / 6, 5 / 6, 0]))
);
check(
  '4к6 с отбросом меньшего: 1,2,3,4 → 9',
  lib.roll4d6DropLowest(sequence([0, 1 / 6, 2 / 6, 3 / 6])) === 9,
  lib.roll4d6DropLowest(sequence([0, 1 / 6, 2 / 6, 3 / 6]))
);

console.log('\nОсобенности класса — спойлерами');

const featureText = [
  '# Колдун (Warlock), 3 ур.',
  '## Подкласс: Исчадие (The Fiend)',
  '::: Мучительный взрыв · 2 ур.',
  '+Харизма к урону Мистического заряда.',
  '',
  'Взято: Мучительный взрыв',
  ':::',
  '::: Тёмное благословение · 1 ур. · подкласс',
  'Получаете временные хиты.',
  ':::',
].join('\n');

const doc = lib.plainTextToLssDoc(featureText);
const spoilers = (doc.data.content || []).filter((node) => node.type === 'spoiler');
check('каждая особенность стала отдельным спойлером', spoilers.length === 2, spoilers.length);
const summary = spoilers[0]?.content?.[0];
check(
  'заголовок спойлера — название особенности с уровнем',
  summary?.type === 'spoilerSummary' && summary.content?.[0]?.text === 'Мучительный взрыв · 2 ур.',
  summary
);
check(
  'внутри спойлера сохранился текст и список взятого',
  JSON.stringify(spoilers[0]).includes('+Харизма') &&
    JSON.stringify(spoilers[0]).includes('Взято'),
  JSON.stringify(spoilers[0]).slice(0, 200)
);

// Второй круг: пишем спойлеры в лист и читаем его так же, как это делает UI.
const sheetBundle = lib.unwrapLssJsonMutable(null);
lib.setLssField(sheetBundle.sheet.text, 'features', doc);
const parsedSheet = lib.parseLssSheetFromObjects(sheetBundle.sheet, sheetBundle.root);
const featureNodes = parsedSheet.textByKey.features?.nodes ?? [];
const parsedSpoilers = featureNodes.filter((node) => node.kind === 'spoiler');
check(
  'лист читает особенности как спойлеры с заголовком',
  parsedSpoilers.length === 2 &&
    parsedSpoilers[0].title === 'Мучительный взрыв · 2 ур.' &&
    parsedSpoilers[0].text.includes('+Харизма'),
  parsedSpoilers.map((n) => n.title)
);
check(
  'подкласс (покровитель) попадает в лист отдельной строкой',
  featureNodes.some((node) => node.kind === 'paragraph' && node.text.includes('Исчадие')),
  featureNodes.map((n) => n.kind)
);
const roundTrip = lib.nodesToPlainText([
  { kind: 'spoiler', title: 'Переговорщик · 2 ур.', text: 'Текст особенности.' },
]);
check(
  'спойлер сериализуется обратно тем же синтаксисом',
  roundTrip.startsWith('::: Переговорщик · 2 ур.') && roundTrip.trim().endsWith(':::'),
  roundTrip
);
check(
  'двойных звёздочек в тексте особенностей больше нет',
  !read('src/components/character/ClassBuilder.tsx').includes('`**${feature.name}**'),
);
check(
  'конструктор пишет спойлеры, а не простыню',
  read('src/components/character/ClassBuilder.tsx').includes('`::: ${titleParts.join(')
);

console.log('\nПанель набора характеристик рендерится');

const html = lib.renderAbilityBuilder({
  meta: null,
  baseScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  canEdit: true,
  onCommit: () => {},
});
check(
  'панель предлагает оба режима',
  html.includes('Обычные условия (очки)') && html.includes('Наши броски (4к6)'),
  html.slice(0, 120)
);
check(
  'панель показывает потраченные и остаток очков (шесть десяток = 12 из 27)',
  html.includes('12 / 27') && html.includes('осталось 15'),
  html.slice(0, 200)
);
check(
  'в режиме очков есть шаг по характеристикам и стоимость',
  html.includes('очк.') && html.includes('мод'),
  html.slice(0, 200)
);

console.log('\nОкно LSS убрано');

const embed = read('src/components/character/LssSheetEmbed.tsx');
check('в компоненте листа больше нет iframe', !embed.includes('<iframe') && !embed.includes('iframeSrc'));
check('кнопки «Окно LSS» больше нет', !embed.includes('Окно LSS'));
check('импорт и экспорт .json остались', embed.includes('Импорт JSON') && embed.includes('Экспорт'));

console.log('\nЛист не требует броска для ручных правок');

const sheetSource = read('src/components/character/LssNativeSheet.tsx');
check(
  'кость хитов тратится и без броска',
  sheetSource.includes('handleSpendHitDieManual') && sheetSource.includes('handleRestoreHitDie')
);
check(
  'успехи и провалы смерти правятся кнопками ±',
  sheetSource.includes('adjustDeathSave') && sheetSource.includes("adjustDeathSave(row.kind, -1)")
);
check(
  'набор характеристик встроен в первый экран листа',
  sheetSource.includes('<AbilityScoreBuilder') && sheetSource.includes('abilityBuilder')
);
check(
  'лист спрашивает конструктор ради воззваний',
  sheetSource.includes('fetchCharacterBuildCached') && sheetSource.includes('collectSpellCombatRows')
);

rmSync(dir, { recursive: true, force: true });

console.log(
  failures.length === 0
    ? `\nALL OK — ${passed} проверок`
    : `\n${passed} ok / ${failures.length} fail: ${failures.join('; ')}`
);
process.exit(failures.length === 0 ? 0 : 1);
