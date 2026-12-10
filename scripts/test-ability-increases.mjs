/**
 * Проверка «натуральное значение + прибавки»: разбор правил dnd.su, запись
 * прибавок в лист и чтение итогов.
 *
 * Скрипт держит под контролем три вещи, которые легко сломать незаметно:
 *   1) разбор русских формулировок («Значение вашей Силы увеличивается на 2,
 *      а значение Телосложения — на 1», «Увеличьте две характеристики по
 *      вашему выбору на 1», варианты «(а)/(б)»);
 *   2) прибавки пишутся в родные `bonuses` листа и НЕ трогают чужие записи;
 *   3) лист считает текущее значение как натуральное + прибавки.
 *
 *   node scripts/test-ability-increases.mjs
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
const failures = [];
const check = (name, cond, extra) => {
  if (cond) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${extra === undefined ? '' : ` — ${JSON.stringify(extra)}`}`);
  }
};

const dir = mkdtempSync(path.join(root, 'node_modules', '.test-ability-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'ability.mjs');
writeFileSync(
  entry,
  [
    `export * from '${path.join(root, 'src/lib/abilityIncreases.ts')}';`,
    `export * from '${path.join(root, 'src/lib/originProfs.ts')}';`,
    `export { parseFullLssSheet, unwrapLssJsonMutable, packLssStructures } from '${path.join(root, 'src/lib/lssSheetParser.ts')}';`,
    // Панели рендерим тем же React, что и в приложении: проверка ловит падение
    // компонента, а не только арифметику прибавок.
    `export { renderAbilityIncreasePanel, renderChoiceChips, renderAbilityBuilder } from '${path.join(root, 'scripts/sheet-render-probe.tsx')}';`,
  ].join('\n')
);

const esbuild = await import('esbuild');
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/server', 'lucide-react'],
  outfile: bundle,
  logLevel: 'error',
});

const lib = await import(pathToFileURL(bundle).href);
const races = JSON.parse(read('public/data/compendium/races.json'));
const feats = JSON.parse(read('public/data/compendium/feats.json'));
const classes = JSON.parse(read('public/data/compendium/classes.json')).classes;
const backgrounds = JSON.parse(read('public/data/compendium/backgrounds.json'));

const fmt = (parts) =>
  parts.map((p) => `${p.allowed.length === 1 ? p.allowed[0] : p.allowed.join('/')}${p.amount >= 0 ? '+' : ''}${p.amount}`).join(', ');

console.log('\nРазбор правил рас');
const asiTraits = [];
for (const race of races) {
  for (const trait of race.traits ?? []) {
    if (!/увеличение характеристик/i.test(trait.name)) continue;
    asiTraits.push({ race: race.key, text: trait.text });
  }
}
const unparsed = asiTraits.filter((item) => !lib.parseAbilityText(item.text));
check('все «Увеличения характеристик» разбираются', unparsed.length === 0, unparsed.slice(0, 3).map((i) => i.race));
check('правил нашлось больше полусотни', asiTraits.length > 50, asiTraits.length);

const dwarf = races.find((race) => race.key === 'dwarf-432') ?? races.find((race) => race.key === 'dwarf');
const dwarfParts = lib.parseAbilityText(
  (dwarf.traits.find((t) => /увеличение характеристик/i.test(t.name)) ?? {}).text ?? ''
);
check('дварф: Телосложение +2', fmt(dwarfParts.parts) === 'con+2', fmt(dwarfParts.parts));

const aarakocra = lib.parseAbilityText('Значение вашей Ловкости увеличивается на 2, а значение Мудрости увеличивается на 1.');
check('ааракокра: Ловкость +2, Мудрость +1', fmt(aarakocra.parts) === 'dex+2, wis+1', fmt(aarakocra.parts));

const choice = lib.parseAbilityText('Увеличьте две характеристики по вашему выбору на 1.');
check(
  'две характеристики на выбор — две отдельные прибавки',
  choice.parts.length === 2 && choice.parts.every((p) => p.allowed.length === 6 && p.amount === 1),
  fmt(choice.parts)
);

const either = lib.parseAbilityText('Увеличьте значение Мудрости или Харизмы на 1 при максимуме 20.');
check(
  '«Мудрость или Харизма» — один выбор из двух',
  either.parts.length === 1 && either.parts[0].allowed.join('/') === 'wis/cha',
  fmt(either.parts)
);

const penalty = lib.parseAbilityText(
  'Значение вашей Ловкости увеличивается на 2, Интеллекта на 1, но значение Силы уменьшается на 2.'
);
check('штраф разбирается со знаком минус', fmt(penalty.parts).includes('str-2'), fmt(penalty.parts));

const variants = lib.parseAbilityText(
  'Выберите одно из: (а) Значение одной характеристики по вашему выбору увеличивается на 2, а другой — на 1; (б) Значение трёх различных характеристик по вашему выбору увеличивается на 1.'
);
check('варианты «(а)/(б)» дают два набора', Boolean(variants.variants) && variants.variants.length === 2, variants.variants?.map((v) => v.key));
check(
  'вариант «а» — +2 и +1',
  variants.variants?.[0]?.parts.length === 2 && variants.variants[0].parts.map((p) => p.amount).join(',') === '2,1',
  variants.variants?.[0]?.parts.map((p) => p.amount)
);
check(
  'вариант «б» — три по +1',
  variants.variants?.[1]?.parts.length === 3 && variants.variants[1].parts.every((p) => p.amount === 1)
);

console.log('\nПрибавки черт и класса');
const athlete = feats.find((feat) => feat.name === 'Атлетичный');
const athleteIncrease = athlete ? lib.featIncreases(athlete) : [];
check(
  '«Атлетичный» даёт +1 к Силе или Ловкости',
  athleteIncrease.length === 1 && athleteIncrease[0].parts[0].allowed.join('/') === 'str/dex',
  athleteIncrease[0] && fmt(athleteIncrease[0].parts)
);
const featsWithBonus = feats.filter((feat) => lib.featIncreases(feat).length > 0);
check('черт с прибавкой к характеристике больше сорока', featsWithBonus.length > 40, featsWithBonus.length);

const fighter = classes.find((cls) => cls.key === 'fighter');
const fighterAsi = lib.classIncreases(fighter, 12);
check('у воина 12 уровня четыре повышения (4/6/8/12)', fighterAsi.length === 4, fighterAsi.map((i) => i.id));
const warlock = classes.find((cls) => cls.key === 'warlock');
check('у колдуна 12 уровня три повышения (4/8/12)', lib.classIncreases(warlock, 12).length === 3);
check(
  'повышение даёт выбор «+2 / +1+1 / черта»',
  lib.classIncreases(warlock, 4)[0].variants.map((v) => v.key).join(',') === 'plus2,plus1x2,feat'
);

console.log('\nЗапись прибавок в лист');
const bundleObj = lib.unwrapLssJsonMutable(null);
// чужая прибавка (например от предмета) должна выжить
bundleObj.sheet.bonuses = [
  { id: 'item-cloak', target: 'save.all', mode: 'add', value: 1, source: { kind: 'manual' } },
];
const dwarfIncrease = { ...lib.raceIncreases({ key: dwarf.key, name: dwarf.name, traits: dwarf.traits })[0] };
const increases = [dwarfIncrease];
lib.applyIncreasesToSheet(bundleObj.sheet, increases, {});
const autoFilled = lib.autoFillSelections(increases, {});
check('фиксированная прибавка подставилась сама', JSON.stringify(autoFilled[dwarfIncrease.id]) === '["con"]', autoFilled);

lib.applyIncreasesToSheet(bundleObj.sheet, increases, autoFilled);
const rawJson = JSON.stringify(lib.packLssStructures(bundleObj));
const parsed = lib.parseFullLssSheet(rawJson);
check('натуральное значение осталось 10', parsed.abilities.con.baseScore === 10, parsed.abilities.con.baseScore);
check('текущее значение = 12', parsed.abilities.con.score === 12, parsed.abilities.con.score);
check('модификатор посчитан от текущего', parsed.abilities.con.mod === 1, parsed.abilities.con.mod);
check(
  'чужая прибавка не потерялась',
  (bundleObj.sheet.bonuses ?? []).some((entry) => entry.id === 'item-cloak'),
  bundleObj.sheet.bonuses
);
check(
  'наша прибавка записана один раз',
  (bundleObj.sheet.bonuses ?? []).filter((entry) => String(entry.id).startsWith(lib.BONUS_PREFIX)).length === 1
);

// Повторная запись не должна плодить дубли.
lib.applyIncreasesToSheet(bundleObj.sheet, increases, autoFilled);
check(
  'повторная запись не дублирует прибавки',
  (bundleObj.sheet.bonuses ?? []).filter((entry) => String(entry.id).startsWith(lib.BONUS_PREFIX)).length === 1
);

const manual = lib.withChoice(increases[0], autoFilled[increases[0].id], 0, 'str');
lib.applyIncreasesToSheet(bundleObj.sheet, increases, { [dwarfIncrease.id]: manual });
const reparsed = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(bundleObj)));
check('смена характеристики переносит прибавку', reparsed.abilities.str.score === 12 && reparsed.abilities.con.score === 10);

console.log('\nВладения: класс, раса, предыстория');

const criminal = backgrounds.find((bg) => bg.name === 'Преступник');
const halfElf = races.find((race) => race.key === 'half-elf');
const aasimarVariant = races.find((race) => race.key === 'aasimar-280');

const model = lib.buildOriginModel(
  { key: warlock.key, name: warlock.name, armor: warlock.armor, weapons: warlock.weapons, skills: warlock.skills },
  { key: criminal.key, name: criminal.name, traits: criminal.traits, details: criminal.details },
  { key: halfElf.key, name: halfElf.name, traits: halfElf.traits, details: halfElf.details }
);

const classSkills = model.classSkills;
check('у колдуна есть выбор двух навыков', Boolean(classSkills) && classSkills.count === 2, classSkills?.count);
check(
  'в выборе только навыки класса',
  classSkills.options.every((option) =>
    warlock.skills.from.map((name) => name.toLowerCase()).includes(option.label.toLowerCase())
  ),
  classSkills.options.map((option) => option.label)
);
check(
  'у навыков класса отдельный ключ выбора',
  /^class:.+:skills$/.test(classSkills.id),
  classSkills.id
);

const bgSkills = model.background.find((spec) => spec.kind === 'skill');
check('предыстория предлагает выбор навыков', Boolean(bgSkills) && bgSkills.count >= 2, bgSkills && bgSkills.count);
check(
  'навыки предыстории подставляются по тексту (Обман, Скрытность)',
  model.backgroundFixedSkills.includes('deception') && model.backgroundFixedSkills.includes('stealth'),
  model.backgroundFixedSkills
);

const raceLanguages = model.race.find((spec) => spec.kind === 'language');
check('полуэльф выбирает ещё один язык', Boolean(raceLanguages) && raceLanguages.count === 1, raceLanguages && raceLanguages.count);
check(
  'языки, данные без выбора, распознаны',
  model.raceFixedLanguages.includes('Общий') && model.raceFixedLanguages.includes('Эльфийский'),
  model.raceFixedLanguages
);

const aasimarModel = lib.buildOriginModel(null, null, {
  key: aasimarVariant.key,
  name: aasimarVariant.name,
  traits: aasimarVariant.traits,
  details: aasimarVariant.details,
});
const sizeSpec = aasimarModel.race.find((spec) => spec.kind === 'size');
check(
  'размер с выбором даёт два варианта',
  Boolean(sizeSpec) && sizeSpec.options.map((option) => option.value).join('/') === 'Маленький/Средний',
  sizeSpec?.options.map((option) => option.value)
);

const defaults = lib.defaultSelections(model);
check(
  'по умолчанию подставлены навыки предыстории',
  (defaults[bgSkills.id] ?? []).includes('deception'),
  defaults[bgSkills.id]
);

const originSheet = lib.unwrapLssJsonMutable(null);
const firstSkill = classSkills.options[0].value;
const selections = {
  ...defaults,
  [classSkills.id]: [firstSkill],
  [raceLanguages.id]: ['Драконий'],
};
lib.applyOriginChoices(originSheet.sheet, model, selections);
const originParsed = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(originSheet)));

check(
  'выбранный навык класса стал профильным в листе',
  originParsed.skills.some((skill) => skill.key === firstSkill && skill.profLevel === 1),
  originParsed.skills.filter((skill) => skill.profLevel > 0).map((skill) => skill.key)
);
check(
  'навыки предыстории тоже стали профильными',
  originParsed.skills.find((skill) => skill.key === 'stealth')?.profLevel === 1,
  originParsed.skills.filter((skill) => skill.profLevel > 0).map((skill) => skill.key)
);
check(
  'выбранный навык попал под свою характеристику',
  ['str', 'dex', 'con', 'int', 'wis', 'cha'].includes(
    originParsed.skills.find((skill) => skill.key === firstSkill)?.stat ?? ''
  ),
  originParsed.skills.find((skill) => skill.key === firstSkill)?.stat
);
check(
  'доспехи класса попали в флаги владений',
  originParsed.profFlags.includes('Лёгкие доспехи'),
  originParsed.profFlags
);
const profText = originParsed.textByKey?.prof?.plainText ?? '';
check('язык расы записан в блок владений', profText.includes('Драконий'), profText);
const sage = backgrounds.find((bg) => bg.name === 'Мудрец');
const sageModel = lib.buildOriginModel(
  null,
  { key: sage.key, name: sage.name, traits: sage.traits, details: sage.details },
  null
);
const sageLanguages = sageModel.background.find((spec) => spec.kind === 'language');
const sageLanguagesId = sageLanguages.id;
check(
  'предыстория предлагает два языка на выбор',
  Boolean(sageLanguages) && sageLanguages.count === 2,
  sageLanguages && { count: sageLanguages.count, hint: sageLanguages.hint }
);
const sageSheet = lib.unwrapLssJsonMutable(null);
lib.applyOriginChoices(sageSheet.sheet, sageModel, { [sageLanguagesId]: ['Гномий', 'Сильван'] });
const sageParsed = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(sageSheet)));
const sageProf = sageParsed.textByKey?.prof?.plainText ?? '';
check('языки предыстории записаны в блок владений', sageProf.includes('Гномий') && sageProf.includes('Сильван'), sageProf);
check('данные без выбора тоже записаны', profText.includes('Общий'), profText);

lib.applyOriginChoices(originSheet.sheet, model, selections);
const twice = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(originSheet)));
const twiceLines = (twice.textByKey?.prof?.plainText ?? '').split('\n').filter(Boolean);
check(
  'повторная запись не дублирует строки владений',
  twiceLines.length === (profText.split('\n').filter(Boolean)).length,
  twiceLines
);

lib.applyOriginChoices(originSheet.sheet, model, { ...selections, [classSkills.id]: [] });
const cleared = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(originSheet)));
check(
  'снятый выбор убирает владение',
  cleared.skills.find((skill) => skill.key === firstSkill)?.profLevel === 0,
  cleared.skills.filter((skill) => skill.profLevel > 0).map((skill) => skill.key)
);

// Инструменты предыстории — когда умение говорит «один вид ремесленных инструментов»
const runeCarver = backgrounds.find((bg) => bg.key === 'rune-carver');
if (runeCarver) {
  const runeModel = lib.buildOriginModel(
    null,
    { key: runeCarver.key, name: runeCarver.name, traits: runeCarver.traits, details: runeCarver.details },
    null
  );
  check(
    'предыстория с инструментами в умении даёт выбор',
    runeModel.background.some((spec) => spec.kind === 'tool'),
    runeModel.background.map((spec) => spec.id)
  );
  const runeSheet = lib.unwrapLssJsonMutable(null);
  const runeTools = runeModel.background.find((spec) => spec.kind === 'tool');
  lib.applyOriginChoices(runeSheet.sheet, runeModel, { [runeTools.id]: ['Кузнечные инструменты'] });
  const runeParsed = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(runeSheet)));
  check(
    'инструмент записан в блок владений',
    (runeParsed.textByKey?.prof?.plainText ?? '').includes('Кузнечные инструменты'),
    runeParsed.textByKey?.prof?.plainText
  );
}

// Размер без выбора тоже пишется в лист
const gnome = races.find((race) => (race.details?.size ?? '').toLowerCase().includes('малень'));
if (gnome) {
  const gnomeModel = lib.buildOriginModel(null, null, {
    key: gnome.key,
    name: gnome.name,
    traits: gnome.traits,
    details: gnome.details,
  });
  const gnomeSheet = lib.unwrapLssJsonMutable(null);
  lib.applyOriginChoices(gnomeSheet.sheet, gnomeModel, {});
  const gnomeParsed = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(gnomeSheet)));
  check('фиксированный размер расы пишется в лист', gnomeParsed.size === 'Маленький', gnomeParsed.size);
}

// Размер расы пишется в info.size
const sizeSheet = lib.unwrapLssJsonMutable(null);
const aasimarSizeSpec = aasimarModel.race.find((spec) => spec.kind === 'size');
lib.applyOriginChoices(sizeSheet.sheet, aasimarModel, { [aasimarSizeSpec.id]: ['Маленький'] });
const sizeParsed = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(sizeSheet)));
check('размер расы записан в лист', sizeParsed.size === 'Маленький', sizeParsed.size);

console.log('\nПанели рендерятся');
const panelHtml = lib.renderAbilityIncreasePanel({
  increases,
  selections: autoFilled,
  natural: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  totals: lib.bonusTotals(increases, autoFilled),
  canEdit: true,
  onChange: () => {},
});
check('панель прибавок показывает источники', panelHtml.includes('Раса'), panelHtml.slice(0, 200));
check(
  'панель прибавок различает натуральное и текущее',
  panelHtml.includes('натуральное') && panelHtml.includes('текущее'),
  panelHtml.slice(0, 200)
);
check('панель прибавок показывает итог дварфа (12)', panelHtml.includes('12'), '');

const chipsHtml = lib.renderChoiceChips({
  spec: classSkills,
  value: [],
  canEdit: true,
  onChange: () => {},
});
check('выбор навыков класса рендерится со счётчиком', chipsHtml.includes('0/2'), chipsHtml.slice(0, 200));
check(
  'в выборе есть чипы навыков',
  chipsHtml.includes(classSkills.options[0].label),
  classSkills.options[0].label
);

const languageChipsHtml = lib.renderChoiceChips({
  spec: raceLanguages,
  value: [],
  canEdit: true,
  onChange: () => {},
});
check(
  'выбор языка предлагает подсказки',
  languageChipsHtml.includes('Эльфийский'),
  languageChipsHtml.slice(0, 200)
);

const builderHtml = lib.renderAbilityBuilder({
  meta: null,
  baseScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  canEdit: true,
  currentScores: { str: 10, dex: 10, con: 12, int: 10, wis: 10, cha: 10 },
  onCommit: () => {},
});
check(
  'набор характеристик подписывает натуральные значения',
  builderHtml.includes('натуральное'),
  builderHtml.slice(0, 200)
);
check('набор характеристик показывает текущее значение', builderHtml.includes('текущее'), '');

rmSync(dir, { recursive: true, force: true });

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length > 0) process.exit(1);
console.log('ALL OK');
