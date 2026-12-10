/**
 * Клиентские запросы конструктора персонажа.
 *
 * Вынесено из `characterBuild.ts`, чтобы общие типы и нормализацию можно было
 * импортировать в Worker без клиентского `fetch`-слоя.
 */

import { apiFetch } from './api';
import {
  normalizeBuild,
  toBuildInput,
  type CharacterBuild,
} from './characterBuild';
import type { PlayerId } from './types';

export async function fetchCharacterBuild(playerId: PlayerId): Promise<CharacterBuild> {
  const res = await apiFetch<{ build: CharacterBuild }>(`/api/builds/${playerId}`);
  return normalizeBuild(res.build, playerId);
}

/**
 * Кеш конструктора на время сессии.
 *
 * Лист персонажа и конструктор открываются на одной вкладке и нужны друг другу:
 * листу — взятые воззвания (Мучительный взрыв), конструктору — те же классы.
 * Без кеша это два одинаковых запроса на каждое открытие вкладки.
 */
const buildCache = new Map<PlayerId, Promise<CharacterBuild>>();

export function fetchCharacterBuildCached(playerId: PlayerId): Promise<CharacterBuild> {
  const cached = buildCache.get(playerId);
  if (cached) return cached;
  const request = fetchCharacterBuild(playerId).catch((err) => {
    buildCache.delete(playerId);
    throw err;
  });
  buildCache.set(playerId, request);
  return request;
}

/** Сбрасывает кеш: после сохранения конструктора лист должен увидеть новое. */
export function invalidateCharacterBuildCache(playerId?: PlayerId): void {
  if (playerId === undefined) buildCache.clear();
  else buildCache.delete(playerId);
}

export async function saveCharacterBuild(build: CharacterBuild): Promise<CharacterBuild> {
  const res = await apiFetch<{ build: CharacterBuild }>(`/api/builds/${build.playerId}`, {
    method: 'PUT',
    body: JSON.stringify(toBuildInput(build)),
  });
  const saved = normalizeBuild(res.build, build.playerId);
  buildCache.set(build.playerId, Promise.resolve(saved));
  return saved;
}
