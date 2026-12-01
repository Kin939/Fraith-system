/**
 * E2E-проверка компендиума: «Артефакты», «Рассы», «Предыстории» +
 * конструктор персонажа.
 *
 * Запуск:
 *   1) npx wrangler dev --ip 0.0.0.0 --port 8788
 *   2) node scripts/e2e-compendium.mjs
 *
 * Тест создаёт свои записи и в конце удаляет их.
 */
const BASE = 'http://127.0.0.1:8788';

let passed = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${extra !== undefined ? ` → ${JSON.stringify(extra)}` : ''}`);
  }
}

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, cookie, body };
}

function api(cookie) {
  return async (path, init = {}) => {
    const headers = { cookie, ...(init.headers ?? {}) };
    if (init.body !== undefined && !(init.body instanceof FormData)) {
      headers['content-type'] = headers['content-type'] ?? 'application/json';
    }
    const res = await fetch(`${BASE}/api${path}`, { ...init, headers });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  };
}

async function asset(path) {
  const res = await fetch(`${BASE}${path}`);
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

const DM = { username: 'dm', password: 'Kin939' };
const P1 = { username: 'player1', password: 'Hero1-7394-Blade' };
const P2 = { username: 'player2', password: 'Hero2-5821-Runes' };

const main = async () => {
  console.log('\n== авторизация ==');
  const dm = await login(DM.username, DM.password);
  const p1 = await login(P1.username, P1.password);
  const p2 = await login(P2.username, P2.password);
  check('dm вошёл', dm.ok, dm.body);
  check('player1 вошёл', p1.ok, p1.body);
  check('player2 вошёл', p2.ok, p2.body);
  if (!dm.ok || !p1.ok || !p2.ok) return;

  const asDm = api(dm.cookie);
  const asP1 = api(p1.cookie);
  const asP2 = api(p2.cookie);

  console.log('\n== статические справочники ==');
  const artifacts = await asset('/data/compendium/artifacts.json');
  const races = await asset('/data/compendium/races.json');
  const backgrounds = await asset('/data/compendium/backgrounds.json');
  const classes = await asset('/data/compendium/classes.json');
  check('artifacts.json доступен', artifacts.status === 200 && Array.isArray(artifacts.json));
  check('артефактов ≥ 100', (artifacts.json?.length ?? 0) >= 100, artifacts.json?.length);
  const rarities = new Set(
    (artifacts.json ?? []).map((entry) => String(entry?.details?.rarity ?? '')).filter(Boolean)
  );
  check('у артефактов есть редкость', rarities.size >= 2, [...rarities].join(', '));
  check(
    'в артефактах есть артефакты и легендарные',
    rarities.has('Артефакт') && rarities.has('Легендарный'),
    [...rarities].join(', ')
  );
  check(
    'у артефактов есть описания',
    (artifacts.json ?? []).filter((entry) => (entry?.description ?? '').length > 80).length >= 80
  );
  check('races.json доступен', races.status === 200 && Array.isArray(races.json));
  check('расс ≥ 100', (races.json?.length ?? 0) >= 100, races.json?.length);
  const raceImages = (races.json ?? []).filter((entry) => (entry?.image ?? '').length > 4).length;
  check('расы с картинками ≥ 40', raceImages >= 40, raceImages);
  check(
    'картинки расс — пути dnd.su',
    (races.json ?? [])
      .filter((entry) => (entry?.image ?? '').length > 0)
      .every((entry) => String(entry.image).startsWith('/') || /^https?:/.test(entry.image))
  );
  check(
    'у расс есть особенности',
    (races.json ?? []).filter((entry) => (entry?.traits ?? []).length > 0).length >= 100
  );
  check('backgrounds.json доступен', backgrounds.status === 200 && Array.isArray(backgrounds.json));
  check('предысторий ≥ 60', (backgrounds.json?.length ?? 0) >= 60, backgrounds.json?.length);
  check(
    'у предысторий есть черты',
    (backgrounds.json ?? []).filter((entry) => (entry?.traits ?? []).length > 0).length >= 50
  );
  check('classes.json доступен', classes.status === 200 && Array.isArray(classes.json?.classes));
  check('классов ≥ 13', (classes.json?.classes?.length ?? 0) >= 13, classes.json?.classes?.length);

  const optionals = await asset('/data/compendium/class-optionals.json');
  const optionalClasses = optionals.json?.classes ?? {};
  check('class-optionals.json доступен', optionals.status === 200 && typeof optionalClasses === 'object');
  const fighterOptionals = optionalClasses.fighter ?? [];
  check(
    'у воина есть опциональные умения Tasha',
    fighterOptionals.length >= 1 && fighterOptionals.every((row) => row.name && row.level >= 1),
    fighterOptionals.map((row) => row.name)
  );

  const homebrew = await asset('/data/compendium/homebrew-classes.json');
  check(
    'homebrew-classes.json доступен',
    homebrew.status === 200 && Array.isArray(homebrew.json?.classes)
  );
  check(
    'homebrew-классов ≥ 10',
    (homebrew.json?.classes?.length ?? 0) >= 10,
    homebrew.json?.classes?.length
  );
  const hbClasses = homebrew.json?.classes ?? [];
  check(
    'у homebrew-классов есть кость хитов и спасброски',
    hbClasses.filter((cls) => cls.hitDie >= 6 && (cls.saves ?? []).length > 0).length >= 10
  );
  check(
    'у homebrew-классов есть особенности',
    hbClasses.filter((cls) => (cls.features ?? []).length > 5).length >= 8,
    hbClasses.map((cls) => (cls.features ?? []).length)
  );
  check(
    'у homebrew-классов есть архетипы',
    hbClasses.filter((cls) => (cls.subclasses ?? []).length > 0).length >= 8,
    hbClasses.map((cls) => (cls.subclasses ?? []).length)
  );
  check(
    'homebrew-классы помечены флагом homebrew',
    hbClasses.every((cls) => cls.homebrew === true)
  );
  const fighter = classes.json?.classes?.find((c) => c.key === 'fighter');
  check('у воина есть подклассы', (fighter?.subclasses?.length ?? 0) >= 3);
  check('у воина есть выбор боевого стиля', fighter?.features?.some((f) => f.choice?.pool === 'fightingStyles'));
  check('пул приёмов ≥ 16', (classes.json?.pools?.maneuvers?.length ?? 0) >= 16);
  const artisan = classes.json?.classes?.find((c) => c.key === 'artificer');
  check('изобретатель есть', Boolean(artisan));
  check('у изобретателя есть инфузии', artisan?.features?.some((f) => f.choice?.pool === 'infusions'));

  console.log('\n== прокси картинок dnd.su ==');
  const badMedia = await fetch(`${BASE}/api/media/dndsu/..%2F..%2Fetc%2Fpasswd.png`);
  check('неверный путь картинки отклонён', badMedia.status === 400, badMedia.status);
  const goodMedia = await fetch(`${BASE}/api/media/dndsu/gallery/articles/92_1_1522771732_s.jpg`);
  check(
    'путь галереи принимается прокси',
    [200, 404, 502].includes(goodMedia.status),
    goodMedia.status
  );

  console.log('\n== доступ к компендиуму ==');
  const initial = await asP1('/compendium');
  check('игрок читает компендиум', initial.status === 200 && Array.isArray(initial.body.custom));
  check('в ответе есть выбор игроков (builds)', Array.isArray(initial.body.builds));
  const playerCreate = await asP1('/dm/compendium', {
    method: 'POST',
    body: JSON.stringify({ kind: 'artifact', name: 'Нельзя' }),
  });
  check('игрок не создаёт записи (403)', playerCreate.status === 403, playerCreate.status);

  console.log('\n== записи Мастера ==');
  const createdArtifact = await asDm('/dm/compendium', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'artifact',
      name: 'E2E Сфера',
      nameEn: 'E2E Orb',
      subtitle: 'Легендарный',
      description: 'Тестовый артефакт',
      traits: [{ name: 'Свойство', text: 'Работает в тесте' }],
    }),
  });
  check('артефакт создан', createdArtifact.status === 200 && createdArtifact.body.entry?.id > 0);
  const artifactId = createdArtifact.body?.entry?.id;

  const createdRace = await asDm('/dm/compendium', {
    method: 'POST',
    body: JSON.stringify({ kind: 'race', name: 'E2E Народ', subtitle: 'Средний' }),
  });
  check('раса создана', createdRace.status === 200 && createdRace.body.entry?.id > 0);
  const raceId = createdRace.body?.entry?.id;

  const createdBackground = await asDm('/dm/compendium', {
    method: 'POST',
    body: JSON.stringify({ kind: 'background', name: 'E2E Прошлое', subtitle: 'История' }),
  });
  check('предыстория создана', createdBackground.status === 200 && createdBackground.body.entry?.id > 0);
  const backgroundId = createdBackground.body?.entry?.id;

  check(
    'все три вида в выдаче',
    ['artifact', 'race', 'background'].every((kind) =>
      createdBackground.body.custom.some((row) => row.kind === kind)
    )
  );

  const emptyName = await asDm('/dm/compendium', {
    method: 'POST',
    body: JSON.stringify({ kind: 'artifact', name: '   ' }),
  });
  check('пустое имя отклонено (400)', emptyName.status === 400, emptyName.status);

  const badKind = await asDm('/dm/compendium', {
    method: 'POST',
    body: JSON.stringify({ kind: 'spell', name: 'Не вид' }),
  });
  check('неизвестный вид отклонён (400)', badKind.status === 400, badKind.status);

  const updated = await asDm(`/dm/compendium/${artifactId}`, {
    method: 'PUT',
    body: JSON.stringify({ kind: 'artifact', name: 'E2E Сфера II', description: 'Обновлено' }),
  });
  check('запись обновлена', updated.status === 200 && updated.body.entry?.name === 'E2E Сфера II');

  console.log('\n== статус «получено» ==');
  const playerToggle = await asP1('/compendium/obtained', {
    method: 'PATCH',
    body: JSON.stringify({ kind: 'artifact', entryKey: `custom:${artifactId}`, obtained: true }),
  });
  check('игрок не меняет статус (403)', playerToggle.status === 403, playerToggle.status);

  const dmToggle = await asDm('/compendium/obtained', {
    method: 'PATCH',
    body: JSON.stringify({ kind: 'artifact', entryKey: `custom:${artifactId}`, obtained: true }),
  });
  check('Мастер ставит «получено»', dmToggle.status === 200 && dmToggle.body.row?.obtained === true);
  check(
    'статус попал в общий список',
    dmToggle.body.obtained?.some(
      (row) => row.kind === 'artifact' && row.entryKey === `custom:${artifactId}` && row.obtained
    )
  );

  const dmToggleStatic = await asDm('/compendium/obtained', {
    method: 'PATCH',
    body: JSON.stringify({ kind: 'artifact', entryKey: 'static:orb-of-dragonkind', obtained: true }),
  });
  check('статус справочной записи', dmToggleStatic.status === 200 && dmToggleStatic.body.row?.obtained === true);

  const dmUntoggle = await asDm('/compendium/obtained', {
    method: 'PATCH',
    body: JSON.stringify({ kind: 'artifact', entryKey: `custom:${artifactId}`, obtained: false }),
  });
  check('статус снимается', dmUntoggle.status === 200 && dmUntoggle.body.row?.obtained === false);

  const badToggle = await asDm('/compendium/obtained', {
    method: 'PATCH',
    body: JSON.stringify({ kind: 'artifact', entryKey: '', obtained: true }),
  });
  check('пустой ключ отклонён (400)', badToggle.status === 400, badToggle.status);

  const raceToggle = await asDm('/compendium/obtained', {
    method: 'PATCH',
    body: JSON.stringify({ kind: 'race', entryKey: `custom:${raceId}`, obtained: true }),
  });
  check('у расс нет статуса «получено» (400)', raceToggle.status === 400, raceToggle.status);

  const backgroundToggle = await asDm('/compendium/obtained', {
    method: 'PATCH',
    body: JSON.stringify({ kind: 'background', entryKey: 'static:acolyte', obtained: true }),
  });
  check('у предысторий нет статуса «получено» (400)', backgroundToggle.status === 400, backgroundToggle.status);

  console.log('\n== конструктор персонажа ==');
  const buildP1 = await asP1('/builds/1');
  check('игрок читает свой конструктор', buildP1.status === 200 && buildP1.body.build?.level >= 1);

  const foreign = await asP2('/builds/1');
  check('чужой конструктор закрыт (403)', foreign.status === 403, foreign.status);

  const foreignWrite = await asP2('/builds/1', {
    method: 'PUT',
    body: JSON.stringify({ classKey: 'wizard', level: 20 }),
  });
  check('чужой конструктор не пишется (403)', foreignWrite.status === 403, foreignWrite.status);

  const save = await asP1('/builds/1', {
    method: 'PUT',
    body: JSON.stringify({
      classKey: 'fighter',
      subclassKey: 'battle-master',
      level: 5,
      raceKey: 'static:human',
      backgroundKey: 'static:soldier',
      choices: { 'Боевой стиль|fightingStyles': ['dueling'], 'Приёмы|maneuvers': ['trip', 'riposte', 'parry'] },
    }),
  });
  check(
    'конструктор сохранён',
    save.status === 200 &&
      save.body.build?.classKey === 'fighter' &&
      save.body.build?.subclassKey === 'battle-master' &&
      save.body.build?.level === 5
  );
  check('выборы опций сохранены', (save.body.build?.choices?.['Приёмы|maneuvers'] ?? []).length === 3);

  const reread = await asP1('/builds/1');
  check('конструктор читается после записи', reread.body.build?.raceKey === 'static:human');

  const afterSave = await asP1('/compendium');
  const p1Selection = (afterSave.body.builds ?? []).find((row) => row.playerId === 1);
  check('выбор расы виден в компендиуме', p1Selection?.raceKey === 'static:human', p1Selection);
  check(
    'выбор предыстории виден в компендиуме',
    p1Selection?.backgroundKey === 'static:soldier',
    p1Selection
  );

  const clamped = await asP1('/builds/1', {
    method: 'PUT',
    body: JSON.stringify({ classKey: 'fighter', level: 99 }),
  });
  check('уровень ограничен 20', clamped.body.build?.level === 20, clamped.body.build?.level);

  console.log('\n== мультикласс ==');
  const multiclass = await asP1('/builds/1', {
    method: 'PUT',
    body: JSON.stringify({
      classes: [
        { classKey: 'fighter', subclassKey: 'battle-master', level: 5 },
        { classKey: 'rogue', subclassKey: null, level: 2 },
      ],
      raceKey: 'static:human',
      backgroundKey: 'static:soldier',
      choices: {},
    }),
  });
  check(
    'мультикласс сохранён (2 класса, суммарный уровень 7)',
    multiclass.body.build?.classes?.length === 2 && multiclass.body.build?.level === 7,
    multiclass.body.build?.classes
  );
  check(
    'первый класс зеркалится в плоские поля листа',
    multiclass.body.build?.classKey === 'fighter' && multiclass.body.build?.subclassKey === 'battle-master'
  );

  const multiclassReread = await asP1('/builds/1');
  check(
    'мультикласс читается с сервера',
    multiclassReread.body.build?.classes?.[1]?.classKey === 'rogue' &&
      multiclassReread.body.build?.classes?.[1]?.level === 2
  );

  const overflow = await asP1('/builds/1', {
    method: 'PUT',
    body: JSON.stringify({
      classes: [
        { classKey: 'fighter', level: 18 },
        { classKey: 'rogue', level: 7 },
      ],
    }),
  });
  check('суммарный уровень ограничен 20', overflow.body.build?.level === 20, overflow.body.build?.level);

  const duplicates = await asP1('/builds/1', {
    method: 'PUT',
    body: JSON.stringify({
      classes: [
        { classKey: 'fighter', level: 3 },
        { classKey: 'fighter', level: 4 },
      ],
    }),
  });
  check('дубли классов схлопываются', duplicates.body.build?.classes?.length === 1, duplicates.body.build?.classes);

  const dmSave = await asDm('/builds/2', {
    method: 'PUT',
    body: JSON.stringify({ classKey: 'wizard', subclassKey: 'evocation', level: 3 }),
  });
  check('Мастер правит чужой конструктор', dmSave.status === 200 && dmSave.body.build?.classKey === 'wizard');

  const reset = await asP1('/builds/1', {
    method: 'PUT',
    body: JSON.stringify({
      classes: [],
      classKey: null,
      subclassKey: null,
      level: 1,
      raceKey: null,
      backgroundKey: null,
      choices: {},
    }),
  });
  check('конструктор очищается', reset.status === 200 && reset.body.build?.classKey === null);

  const afterReset = await asP1('/compendium');
  const clearedSelection = (afterReset.body.builds ?? []).find((row) => row.playerId === 1);
  check(
    'после очистки выбора расы нет',
    !clearedSelection?.raceKey && !clearedSelection?.backgroundKey,
    clearedSelection
  );

  console.log('\n== уборка ==');
  for (const id of [artifactId, raceId, backgroundId]) {
    if (!id) continue;
    const del = await asDm(`/dm/compendium/${id}`, { method: 'DELETE' });
    check(`запись ${id} удалена`, del.status === 200, del.status);
  }
  const afterCleanup = await asDm('/compendium');
  check(
    'записей E2E не осталось',
    !afterCleanup.body.custom?.some((row) => (row.name ?? '').startsWith('E2E '))
  );

  console.log(`\nИтого: ${passed} ok, ${failures.length} fail`);
  if (failures.length > 0) {
    console.log(`Провалы: ${failures.join(' | ')}`);
    process.exitCode = 1;
  }
};

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
