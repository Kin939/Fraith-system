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
    `export * from '${path.join(root, 'src/lib/originChoices.ts')}';`,
    `export { parseFullLssSheet, unwrapLssJsonMutable, packLssStructures } from '${path.join(root, 'src/lib/lssSheetParser.ts')}';`,
    // Панели рендерим тем же React, что и в приложении: проверка ловит падение
    // компонента, а не только арифметику прибавок.
    `export { renderAbilityIncreasePanel, renderOriginChoicesPanel, renderAbilityBuilder } from '${path.join(root, 'scripts/sheet-render-probe.tsx')}';`,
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

console.log('\nВладения от класса и предыстории');
const criminal = backgrounds.find((bg) => bg.name === 'Преступник');
const originSheet = lib.unwrapLssJsonMutable(null);
const originChoices = lib.buildOriginChoices(
  { key: warlock.key, name: warlock.name, skills: warlock.skills, tools: warlock.tools },
  criminal ? { key: criminal.key, name: criminal.name, traits: criminal.traits, details: criminal.details } : null,
  null
);
const skillChoice = originChoices.find((choice) => choice.kind === 'skill');
check('у колдуна есть выбор двух навыков', Boolean(skillChoice) && skillChoice.count === 2, originChoices.map((c) => c.id));
check(
  'в выборе только навыки класса',
  skillChoice.skills.every((skill) =>
    warlock.skills.from.map((name) => name.toLowerCase()).includes(skill.label.toLowerCase())
  ),
  skillChoice.skills.map((skill) => skill.label)
);
check(
  'предыстория даёт навыки без выбора',
  lib.backgroundFixedSkills(criminal ? { traits: criminal.traits, details: criminal.details } : null).length >= 1,
  lib.backgroundFixedSkills(criminal ? { traits: criminal.traits, details: criminal.details } : null)
);

const firstSkill = skillChoice.skills[0].key;
lib.applyOriginSelections(
  originSheet.sheet,
  originChoices,
  { [skillChoice.id]: [firstSkill] },
  { cls: { armor: warlock.armor, weapons: warlock.weapons }, background: criminal ? { traits: criminal.traits, details: criminal.details } : null }
);
const originParsed = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(originSheet)));
check(
  'выбранный навык стал профильным в листе',
  originParsed.skills.some((skill) => skill.key === firstSkill && skill.profLevel === 1),
  originParsed.skills.filter((skill) => skill.profLevel > 0).map((skill) => skill.key)
);
check(
  'доспехи класса попали в флаги владений',
  originParsed.profFlags.includes('Лёгкие доспехи'),
  originParsed.profFlags
);

lib.applyOriginSelections(
  originSheet.sheet,
  originChoices,
  { [skillChoice.id]: [] },
  { cls: null, background: null }
);
const cleared = lib.parseFullLssSheet(JSON.stringify(lib.packLssStructures(originSheet)));
check(
  'снятый выбор убирает владение',
  cleared.skills.find((skill) => skill.key === firstSkill)?.profLevel === 0,
  cleared.skills.filter((skill) => skill.profLevel > 0).map((skill) => skill.key)
);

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

const originHtml = lib.renderOriginChoicesPanel({
  choices: originChoices,
  selections: {},
  fixedSkills: lib
    .backgroundFixedSkills(criminal ? { traits: criminal.traits, details: criminal.details } : null)
    .map((key) => ({ key, label: key })),
  canEdit: true,
  onChange: () => {},
});
check('панель владений показывает счётчик навыков', originHtml.includes('0/2'), originHtml.slice(0, 200));
check('панель владений предлагает навыки класса', originHtml.includes('Навыки класса'), '');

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
