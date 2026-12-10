/**
 * Проверка черт: данные справочника и запись черты в блок «Черты (Feats)» листа.
 *
 * Раньше блок заполнялся пустым документом (контент лежал в `value.data`,
 * а код писал в `value.content`), и черта «добавлялась», ничего не добавляя.
 * Тест держит этот путь под контролем.
 *
 *   node scripts/test-feats.mjs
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

const dir = mkdtempSync(path.join(root, 'node_modules', '.test-feats-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'feats.mjs');
writeFileSync(
  entry,
  [
    `export * from '${path.join(root, 'src/lib/feats.ts')}';`,
    `export { parseFullLssSheet } from '${path.join(root, 'src/lib/lssSheetParser.ts')}';`,
  ].join('\n')
);

const esbuild = await import('esbuild');
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react-dom', 'lucide-react'],
  outfile: bundle,
  logLevel: 'error',
});

const lib = await import(pathToFileURL(bundle).href);
const feats = JSON.parse(read('public/data/compendium/feats.json'));

check('справочник черт не пустой', feats.length > 100, feats.length);
check(
  'у каждой черты есть имя и описание',
  feats.every((feat) => feat.name && feat.description)
);
check(
  'у каждой черты есть источник',
  feats.every((feat) => Boolean(feat.source)),
  feats.filter((feat) => !feat.source).slice(0, 3).map((feat) => feat.name)
);
check(
  'источники — коды книг, а не заголовки разделов',
  feats.every((feat) => !/^черты$/i.test(feat.source)),
  feats.filter((feat) => /^черты$/i.test(feat.source)).slice(0, 3).map((feat) => feat.name)
);
check(
  'есть базовая книга (PH14)',
  feats.some((feat) => feat.source === 'PH14')
);
check(
  'есть хоумбрю',
  feats.some((feat) => feat.section === 'homebrew')
);

// Панель фильтров: у каждого пункта должны быть совпадения, иначе фильтр
// выглядит рабочим, но всегда даёт пусто.
const facets = await (async () => {
  const dir2 = mkdtempSync(path.join(root, 'node_modules', '.test-facets-'));
  const entry2 = path.join(dir2, 'entry.ts');
  const bundle2 = path.join(dir2, 'facets.mjs');
  writeFileSync(entry2, `export * from '${path.join(root, 'src/lib/featFacets.ts')}';`);
  await esbuild.build({
    entryPoints: [entry2],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: bundle2,
    logLevel: 'error',
  });
  const mod = await import(pathToFileURL(bundle2).href);
  rmSync(dir2, { recursive: true, force: true });
  return mod;
})();

for (const [key, order] of [
  ['abilities', facets.ABILITY_LABELS],
  ['proficiencies', facets.PROFICIENCY_LABELS],
  ['requirements', facets.REQUIREMENT_LABELS],
  ['skills', facets.SKILL_LABELS],
  ['other', facets.OTHER_LABELS],
]) {
  const options = facets.facetOptions(feats, key, order);
  const matched = options.filter((option) =>
    feats.some((feat) => facets.matchesFacets(feat, { [key]: option }))
  );
  check(`фильтр «${key}»: у каждого варианта есть черты`, options.length > 0 && matched.length === options.length, { options, matched });
}

const alert = feats.find((feat) => feat.key === 'alert');
const tough = feats.find((feat) => feat.key === 'tough');
check('в справочнике есть «Бдительный»', Boolean(alert));
check('в справочнике есть «Крепкий»', Boolean(tough));

if (alert && tough) {
  let raw = lib.appendFeatToRawLss(null, alert);
  raw = lib.appendFeatToRawLss(JSON.stringify(raw), tough);
  const serialized = JSON.stringify(raw);
  const names = lib.featsFromRawLss(serialized);
  check('обе черты попали в блок «Черты»', names.has(alert.name.toLowerCase()) && names.has(tough.name.toLowerCase()), [...names]);
  const parsed = lib.parseFullLssSheet(serialized);
  const text = parsed?.textByKey?.feats?.plainText ?? '';
  check('блок читается как спойлеры', text.includes(':::') && text.includes(alert.name), text.slice(0, 80));
  const withPrereq = feats.find((feat) => (feat.prerequisite ?? '').trim());
  check('в справочнике есть черты с требованием', Boolean(withPrereq));
  if (withPrereq) {
    const preText =
      lib.parseFullLssSheet(JSON.stringify(lib.appendFeatToRawLss(null, withPrereq)))?.textByKey
        ?.feats?.plainText ?? '';
    check(
      'требование черты сохраняется в листе',
      preText.includes('Преимущество') && preText.includes(withPrereq.prerequisite.slice(0, 20)),
      preText.slice(0, 120)
    );
  }
  check('лист персонажа не ломается', Boolean(parsed?.name), parsed?.name);

  // Повторное добавление не теряет ранее записанное.
  const again = lib.appendFeatToRawLss(serialized, alert);
  const namesAgain = lib.featsFromRawLss(JSON.stringify(again));
  check('повторная запись не стирает прежние черты', namesAgain.size >= 2, [...namesAgain]);
}

rmSync(dir, { recursive: true, force: true });

console.log(
  failures.length === 0 ? `\nALL OK — ${passed} проверок` : `\n${failures.length} FAIL / ${passed} ok`
);
if (failures.length > 0) process.exit(1);
