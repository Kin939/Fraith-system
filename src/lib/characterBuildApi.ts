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

export async function saveCharacterBuild(build: CharacterBuild): Promise<CharacterBuild> {
  const res = await apiFetch<{ build: CharacterBuild }>(`/api/builds/${build.playerId}`, {
    method: 'PUT',
    body: JSON.stringify(toBuildInput(build)),
  });
  return normalizeBuild(res.build, build.playerId);
}
