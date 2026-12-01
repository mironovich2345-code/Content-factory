import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../config/env.js';
import { type EpisodeT, parseEpisode } from '../video/engine/schema.js';
import { compileExpert, ExpertScript } from '../expert/script.js';
import type { CtaContext } from '../expert/cta.js';

/**
 * Каталог утверждённых концепций (docs/CONCEPTS-CF02.md) в порядке производства, утверждённом владельцем.
 * Если для концепции уже написан сценарий (JSON эпизода), его можно запустить бесплатно — без OpenAI.
 * Остальные концепции превратятся в сценарии через OpenAI на этапе CF-03.2.
 */
export interface Concept {
  priority: number;
  id: string;
  title: string;
  triggers: string[];
  hook: string;
  /** id JSON-эпизода в src/video/episodes, если сценарий уже готов. */
  episodeId?: string;
}

export const CONCEPTS: readonly Concept[] = [
  {
    priority: 1,
    id: 'tasks-200',
    title: 'Задач +200%, зарплата +0%',
    triggers: ['больше зарабатывать', 'несправедливое руководство', 'усталость от рутины'],
    hook: 'Геннадий между счётчиками «Задачи +200%» и «Зарплата +0%»; поворот — ИИ-график сэкономленных часов.',
    episodeId: 'tasks-200',
  },
  {
    priority: 2,
    id: 'wrong-promotion',
    title: 'Повышение получил не тот',
    triggers: ['повышение', 'конкуренция с коллегами', 'несправедливое руководство'],
    hook: 'Отчёты делает Геннадий, а показывает их шефу Лис; внизу слайда — «Подготовил: Геннадий».',
  },
  {
    priority: 3,
    id: 'newbie-ai',
    title: 'Новенький с ИИ',
    triggers: ['страх потерять работу', 'конкуренция', 'стать незаменимым'],
    hook: 'Новичок с ИИ быстрее всех, но ИИ выдумал клиента — ошибку находит опытный Геннадий.',
  },
  {
    priority: 4,
    id: 'meeting-email',
    title: 'Совещание, которое могло быть письмом',
    triggers: ['бессмысленные задачи', 'усталость от рутины', 'работать быстрее'],
    hook: 'Совещание 2 ч 40 мин; ИИ за 10 секунд выдаёт протокол: «Решений: 0».',
  },
  {
    priority: 5,
    id: 'urgent-2347',
    title: 'Срочно. 23:47',
    triggers: ['несправедливое руководство', 'усталость', 'работать быстрее'],
    hook: 'Ночные «СРОЧНО!!!» от шефа; ИИ отвечает в 23:48 — шеф начинает писать в 23:46.',
    episodeId: 'urgent-2347',
  },
];

/** Готовые сценарии, которые можно запустить бесплатно (без OpenAI). */
export const READY_SCRIPTS: readonly { id: string; title: string; note: string }[] = [
  { id: 'ai-more-work', title: 'ИИ: больше работы, а не денег', note: 'эталон GENNADY 3.0 — экспертный формат, на приёмку' },
  { id: 'urgent-2347', title: 'Срочно. 23:47', note: 'эталон Visual 2.0 — на художественную приёмку' },
  { id: 'tasks-200', title: 'Задач +200%, зарплата +0%', note: 'концепция №1 контент-плана' },
  { id: 'ai-replacement', title: 'С понедельника всех заменят ИИ', note: 'демо CF-02.1' },
];

export function episodeFile(id: string): string {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('недопустимый id эпизода');
  return path.join(PROJECT_ROOT, 'src', 'video', 'episodes', `${id}.json`);
}

/** Экспертный сценарий GENNADY 3.0 (раскадровка собирается из него при загрузке). */
export function expertFile(id: string): string {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('недопустимый id эпизода');
  return path.join(PROJECT_ROOT, 'src', 'video', 'expert', `${id}.json`);
}

export function loadExpertScript(id: string) {
  return ExpertScript.parse(JSON.parse(readFileSync(expertFile(id), 'utf8')));
}

/** ctx — правила призыва площадки (по умолчанию безопасные: без «КАК»). */
export function loadEpisode(id: string, ctx?: CtaContext): EpisodeT {
  if (existsSync(expertFile(id))) return compileExpert(loadExpertScript(id), ctx);
  return parseEpisode(JSON.parse(readFileSync(episodeFile(id), 'utf8')));
}

export function isReadyScript(id: string): boolean {
  return READY_SCRIPTS.some((s) => s.id === id) && (existsSync(episodeFile(id)) || existsSync(expertFile(id)));
}
