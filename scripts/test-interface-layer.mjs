/**
 * Проверка «слоя интерфейса»: модалки поверх страницы, шапка персонажа из
 * конструктора, литература в формате А4 и убранная плитка «Броски».
 *
 * Три вещи здесь ломались руками и потому закреплены:
 *   1. прокрутка страницы под открытым редактором/выбором черты;
 *   2. ручные поля класса в шапке, которые расходились с конструктором;
 *   3. «Броски» в квестах и голубое свечение картинок в литературе.
 *
 *   node scripts/test-interface-layer.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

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

// ---------------------------------------------------------------- прокрутка

console.log('\nПрокрутка страницы под модалкой');

const fakeStyle = () => ({ overflow: '', paddingRight: '' });
const htmlStyle = fakeStyle();
const bodyStyle = fakeStyle();
globalThis.document = {
  body: { style: bodyStyle },
  documentElement: { style: htmlStyle, clientWidth: 1000 },
  addEventListener() {},
  removeEventListener() {},
};
globalThis.window = { innerWidth: 1015 };

const { lockPageScroll } = await import(
  new URL('../src/hooks/usePageScrollLock.ts', import.meta.url).href
).catch(async () => {
  // Node без strip-types: собираем модуль esbuild-ом, как остальные проверки.
  const esbuild = await import('esbuild');
  const out = path.join(root, 'node_modules', '.test-interface-lock.mjs');
  await esbuild.build({
    entryPoints: [path.join(root, 'src/hooks/usePageScrollLock.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'error',
  });
  return import(`file://${out}?t=${Date.now()}`);
});

check('до блокировки прокрутка свободна', bodyStyle.overflow === '' && htmlStyle.overflow === '');
const unlock = lockPageScroll();
check('прокрутка body заблокирована', bodyStyle.overflow === 'hidden');
check('прокрутка html заблокирована', htmlStyle.overflow === 'hidden');
check(
  'исчезнувший скроллбар компенсирован',
  bodyStyle.paddingRight === '15px',
  bodyStyle.paddingRight
);
unlock();
check('после закрытия прокрутка вернулась', bodyStyle.overflow === '' && htmlStyle.overflow === '');
check('отступ тоже вернулся', bodyStyle.paddingRight === '');

// -------------------------------------------------------------- портал/слой

console.log('\nМодалки идут через портал');

const modalPortal = read('src/components/common/ModalPortal.tsx');
check('оверлей рендерится порталом в document.body', modalPortal.includes('createPortal'));
check('оверлей блокирует прокрутку', modalPortal.includes('usePageScrollLock'));
check('оверлей выше разделов листа', /zIndex = 120/.test(modalPortal));

const sheet = read('src/components/character/LssNativeSheet.tsx');
check(
  'редактор текста и шапка используют портал',
  (sheet.match(/<ModalPortal/g) ?? []).length >= 3,
  (sheet.match(/<ModalPortal/g) ?? []).length
);
check(
  'старых fixed-оверлеев z-50 в листе не осталось',
  !sheet.includes('fixed inset-0 z-50'),
  (sheet.match(/fixed inset-0 z-50/g) ?? []).length
);
const featPicker = read('src/components/character/FeatPickerModal.tsx');
check('выбор черты использует портал', featPicker.includes('<ModalPortal'));

// ------------------------------------------------------------------- шапка

console.log('\nШапка персонажа привязана к конструктору');

const builder = read('src/components/character/ClassBuilder.tsx');
check('у конструктора есть якорь class-origin', builder.includes('id="class-origin"'));
check(
  'в лист пишутся подклассы всех классов',
  builder.includes('subclassLineForSheet') && builder.includes("setLssField(info, 'charSubclass'")
);
check(
  'строка подклассов собирается по каждому классу',
  /subclassLineForSheet = \(sourceBuild[\s\S]{0,400}sourceBuild\.classes[\s\S]{0,200}findSubclass/.test(
    builder
  )
);
check(
  'шапка больше не правит класс и расу вручную',
  !/setLssField\(info, 'charClass', updates\.charClass\)/.test(sheet)
);
check('в шапке есть переход к конструктору', sheet.includes('onOpenBuilder'));
check('модалка шапки показывает поля только для чтения', /Из раздела «Класс и происхождение»/.test(sheet));

// ------------------------------------------------- владения и настройка плашки

console.log('\nВладения без отдельной панели, настройка на плашке');

check(
  'панель «Владения и языки» удалена',
  !existsSync(path.join(root, 'src/components/character/OriginChoicesPanel.tsx')) &&
    !existsSync(path.join(root, 'src/lib/originChoices.ts'))
);
check(
  'в конструкторе нет ссылок на старую панель',
  !builder.includes('OriginChoicesPanel') && !builder.includes('originChoices.ts')
);
check(
  'навыки класса стоят в блоке владений первого класса',
  /index === 0 && originModel\.classSkills/.test(builder)
);
check(
  'выборы расы и предыстории живут в их карточках',
  builder.includes('Выборы расы') && builder.includes('Выборы предыстории')
);
const choiceChips = read('src/components/character/ChoiceChips.tsx');
check('есть общий компонент выбора', choiceChips.includes('export const ChoiceChips'));
const originProfs = read('src/lib/originProfs.ts');
check(
  'размер, черта и выборочная особенность расы разбираются',
  originProfs.includes("kind: 'size'") &&
    originProfs.includes("kind: 'feat'") &&
    originProfs.includes("kind: 'feature'")
);
check(
  'у предыстории есть навыки, инструменты и языки',
  originProfs.includes("label: 'Владения навыками'") &&
    originProfs.includes("label: 'Владения инструментами'") &&
    originProfs.includes("label: 'Владения языками'")
);
check(
  'выбор пишется в лист сразу (skills.isProf)',
  originProfs.includes("ensureObj(sheet, 'skills')") && originProfs.includes('isProf = 1')
);
check(
  'есть настройка характеристики с владениями навыками',
  existsSync(path.join(root, 'src/components/character/AbilitySettingsModal.tsx')) &&
    sheet.includes('AbilitySettingsModal')
);
check(
  'шестерёнка на плашке открывает настройку',
  /onClick=\{\(\) => setAbilitySettings\(code\)\}/.test(sheet)
);

// ------------------------------------------------------------------ квесты

console.log('\nКвесты без плитки «Броски»');

const quests = read('src/pages/QuestsPage.tsx');
check('импорт плитки убран', !quests.includes('QuestDiceTile'));
check('файл плитки удалён', !existsSync(path.join(root, 'src/components/quests/QuestDiceTile.tsx')));
check('правая колонка освобождена под детали квеста', quests.includes('xl:col-span-9'));

// --------------------------------------------------------------- литература

console.log('\nЛитература: А4 и свечение по картинке');

const viewer = read('src/components/literature/LiteratureViewer.tsx');
const css = read('src/index.css');
check('документы ограничены шириной А4', viewer.includes('max-w-[210mm]'));
check(
  'страница держит высоту листа А4 (297 мм)',
  css.includes('.literature-a4') && /min-height:\s*min\(297mm/.test(css)
);
check('поля страницы в миллиметрах', /padding:\s*14mm 12mm/.test(css));
check('голубое свечение убрано', !viewer.includes('rgba(0,229,255'));
check(
  'свечение считается по цвету картинки',
  viewer.includes('pickGlowFromImage') && viewer.includes('getImageData')
);
check(
  'шапка стала компактной одной строкой',
  /<header className="flex h-11 shrink-0 items-center/.test(viewer)
);

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length > 0) process.exit(1);
console.log('ALL OK');
