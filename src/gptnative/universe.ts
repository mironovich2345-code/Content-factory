import { GENNADY_PARTS, KIT_DOCS } from './prompts.js';
import { UniversePackSchema, universeFromPack } from './library.js';
import type { Materials } from './types.js';

/**
 * CF-09.5: описание мультвселенной клиента. Движок не привязан к Геннадию: роли, аудитория и документация набора
 * приходят из описания; код сцен может импортировать только '@cf/kit' (набор конкретной вселенной, подключается через реестр).
 * Новая вселенная = новый модуль набора (kitModule) + запись здесь; произвольный код клиента в реестр не попадает.
 */
export interface Universe {
  id: string;
  /** Версия вселенной (ресурсы принадлежат версии). */
  version: number;
  /** Кто и для кого делает мультфильмы — одна фраза для инструкций режиссёра. */
  brief: string;
  /** Короткое описание для критика. */
  criticBrief: string;
  /** Название компонента главного героя в наборе (для требований узнаваемости). */
  kitHero: string;
  /** Документация набора (единственный разрешённый API) — одинаковая во всех запросах (кеш входных токенов). */
  kitDocs: string;
  /** Модуль набора относительно корня проекта (подставляется как @cf/kit при рендере). */
  kitModule: string;
}

export const GENNADY_UNIVERSE: Universe = {
  id: 'gennady',
  version: 1,
  ...GENNADY_PARTS,
  kitDocs: KIT_DOCS,
  kitModule: 'src/gptnative/kit.tsx',
};

/** Реестр вселенных. Добавление клиентской вселенной — осознанное изменение репозитория, а не данные из чата. */
export const UNIVERSES: Record<string, Universe> = { [GENNADY_UNIVERSE.id]: GENNADY_UNIVERSE };

export function universeFor(id: string | undefined): Universe {
  const u = UNIVERSES[id ?? 'gennady'];
  if (!u) throw new Error(`неизвестная мультвселенная «${id}» (не зарегистрирована)`);
  return u;
}

/** CF-09.6: вселенная материалов: если в материалах есть библиотека клиента (cf-universe/1) — она; иначе реестр. */
export function universeOf(m: Pick<Materials, 'universe' | 'library'>): Universe {
  if (m.library !== undefined) return universeFromPack(UniversePackSchema.parse(m.library));
  return universeFor(m.universe);
}
