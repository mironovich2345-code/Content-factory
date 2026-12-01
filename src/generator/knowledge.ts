import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Pillar } from '../autopilot/types.js';

/**
 * Экспертные знания Геннадия (CF-05.1): карточки знаний из образовательных материалов AI Career
 * (репозиторий mironovich.pro: статьи KB-*, практические сценарии SC-*, уроки). Материалы приватные и платные, поэтому:
 *  - в репозиторий проекта они НЕ копируются — загрузчик читает JSON-файлы из каталога на Volume
 *    (по умолчанию $CF_DATA_DIR/knowledge/ai-career; наполняется `scripts/import-ai-career.ts`);
 *  - из них берутся идеи, приёмы и типичные ошибки как основа советов Геннадия, а не текст для дословного пересказа;
 *  - без каталога работает встроенный набор общих принципов (собственные формулировки, не из материалов).
 * Продукт, его название и цена в роликах не упоминаются (правило проекта).
 */
export interface KnowledgeCard {
  id: string;
  kind: 'article' | 'scenario' | 'lesson' | 'builtin';
  title: string;
  summary: string;
  tags: string[];
  /** Типичные ошибки и риски — основа для «разбора ошибки» и «мифа». */
  pitfalls: string[];
  /** Практические шаги и приёмы — основа для «инструкции». */
  practice: string[];
  problem?: string;
  source: 'ai-career' | 'builtin';
}

const clip = (s: unknown, n = 170): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const strs = (v: unknown, n = 5): string[] => (Array.isArray(v) ? v.map((x) => clip(typeof x === 'string' ? x : '')).filter(Boolean).slice(0, n) : []);

interface RawSection {
  heading?: string;
  text?: string[];
  list?: string[];
}
const PITFALL = /(ошиб|риск|типичн|выдуман|опасн|не делайте|чего не)/i;

/** Извлекает карточку из JSON-материала AI Career (статья, сценарий или урок). Неизвестный формат — undefined. */
export function cardFromMaterial(raw: unknown): KnowledgeCard | undefined {
  const d = raw as Record<string, unknown> | null;
  if (!d || typeof d.id !== 'string' || typeof d.title !== 'string') return undefined;
  if (d.status && !['published', 'approved'].includes(String(d.status))) return undefined;
  const tags = strs(d.tags, 6);
  if (Array.isArray(d.sections)) {
    const secs = d.sections as RawSection[];
    const pit: string[] = [];
    const prac: string[] = [];
    for (const s of secs) {
      if (PITFALL.test(s.heading ?? '')) pit.push(...(s.heading ? [clip(s.heading)] : []), ...strs([...(s.list ?? []), ...(s.text ?? [])], 3));
      else prac.push(...strs(s.list ?? [], 4));
    }
    return { id: String(d.id), kind: 'article', title: clip(d.title, 120), summary: clip(d.summary ?? d.lead, 260), tags, pitfalls: [...new Set(pit)].slice(0, 6), practice: [...new Set(prac)].slice(0, 6), source: 'ai-career' };
  }
  if (typeof d.problem === 'string') {
    return { id: String(d.id), kind: 'scenario', title: clip(d.title, 120), summary: clip(d.summary, 260), tags, pitfalls: strs(d.risks, 4), practice: strs(d.steps, 6), problem: clip(d.problem, 260), source: 'ai-career' };
  }
  if (Array.isArray(d.objectives)) {
    return { id: String(d.id), kind: 'lesson', title: clip(d.title, 140), summary: clip(d.summary, 260), tags, pitfalls: [], practice: strs(d.objectives, 4), source: 'ai-career' };
  }
  return undefined;
}

/** Читает все JSON-материалы из каталога (рекурсивно, в глубину до 3). Повреждённые файлы пропускаются и перечисляются. */
export function loadAiCareer(dir: string): { cards: KnowledgeCard[]; skipped: string[] } {
  const cards: KnowledgeCard[] = [];
  const skipped: string[] = [];
  const walk = (d: string, depth: number) => {
    if (!existsSync(d) || depth > 3) return;
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.endsWith('.json')) {
        try {
          const c = cardFromMaterial(JSON.parse(readFileSync(p, 'utf8')));
          if (c) cards.push(c);
          else skipped.push(`${e.name}: не материал или не опубликован`);
        } catch {
          skipped.push(`${e.name}: повреждённый JSON`);
        }
      }
    }
  };
  walk(dir, 0);
  return { cards, skipped };
}

/** Встроенные общие принципы работы с ИИ (собственные формулировки; основа, пока материалы AI Career не загружены). */
export const BUILTIN_CARDS: KnowledgeCard[] = [
  { id: 'BI-01', kind: 'builtin', title: 'ИИ готовит черновик, решение принимает человек', summary: 'Нейросеть быстро собирает первую версию, но отвечает за итог тот, кто отправляет результат дальше.', tags: ['черновик', 'ответственность'], pitfalls: ['отправить ответ ИИ без чтения'], practice: ['сначала черновик от ИИ, потом ваша правка', 'в конце проверить имена, числа, даты'], source: 'builtin' },
  { id: 'BI-02', kind: 'builtin', title: 'Проверка ответа ИИ за три минуты', summary: 'Любой факт, число и ссылка в ответе нейросети проверяются до использования.', tags: ['проверка', 'факты', 'ошибки'], pitfalls: ['ИИ уверенно пишет несуществующие факты', 'неверные числа и даты выглядят правдоподобно'], practice: ['выписать все числа и имена', 'сверить с первоисточником', 'пометить то, что не удалось проверить'], source: 'builtin' },
  { id: 'BI-03', kind: 'builtin', title: 'Какие данные нельзя вставлять в чат', summary: 'Персональные данные, коммерческие тайны и пароли не передаются в сторонние сервисы без правил компании.', tags: ['безопасность', 'данные'], pitfalls: ['вставить письмо клиента с фамилиями', 'удалить фамилию и считать запись безымянной'], practice: ['заменить реальные данные выдуманными с той же структурой', 'уточнить правила компании до первого запроса'], source: 'builtin' },
  { id: 'BI-04', kind: 'builtin', title: 'Хороший запрос: роль, задача, материал, формат', summary: 'Чем яснее задача и материал, тем меньше переделок.', tags: ['запрос', 'промпт'], pitfalls: ['расплывчатое «сделай красиво»', 'нет исходного материала — ИИ додумывает'], practice: ['назвать роль и цель', 'приложить исходный текст', 'указать формат и длину ответа'], source: 'builtin' },
  { id: 'BI-05', kind: 'builtin', title: 'Сначала процесс шагами, потом инструмент', summary: 'Автоматизировать можно то, что описано по шагам; неописанный хаос автоматизация только ускорит.', tags: ['автоматизация', 'процесс'], pitfalls: ['автоматизировать процесс, который никто не описал', 'ИИ там, где хватило бы простого правила'], practice: ['записать процесс в виде «действие — результат»', 'найти повторяющиеся шаги', 'начать с одного недорогого в ошибке шага'], source: 'builtin' },
  { id: 'BI-06', kind: 'builtin', title: 'Правила против ИИ: что чему', summary: 'Одинаковые повторяющиеся шаги — правилами, работа со смыслом текста — ИИ с проверкой, решения и отправка — человеку.', tags: ['автоматизация', 'правила', 'ИИ'], pitfalls: ['доверить ИИ отправку без проверки'], practice: ['разложить задачу на три части: правила, ИИ-черновик, решение человека'], source: 'builtin' },
  { id: 'BI-07', kind: 'builtin', title: 'Первый эксперимент с ИИ', summary: 'Выбирайте частую задачу с недорогой ошибкой и измеряйте результат до и после.', tags: ['пилот', 'эксперимент', 'польза'], pitfalls: ['начать с самой важной и рискованной задачи', 'не замерить время до ИИ'], practice: ['замерить время на задачу сейчас', 'сделать то же с ИИ на выдуманных данных', 'сравнить время и число правок'], source: 'builtin' },
  { id: 'BI-08', kind: 'builtin', title: 'Честный расчёт экономии времени', summary: 'Экономия — это время минус проверка и правки, а не скорость первого черновика.', tags: ['расчёт', 'польза'], pitfalls: ['считать только скорость черновика', 'забыть время на проверку'], practice: ['записать время вручную, с ИИ и на проверку', 'показывать руководителю разницу, а не впечатление'], source: 'builtin' },
  { id: 'BI-09', kind: 'builtin', title: 'Как показать пользу от ИИ руководителю', summary: 'Руководителю важен измеримый результат и контроль рисков, а не восторг от инструмента.', tags: ['карьера', 'руководитель', 'результат'], pitfalls: ['рассказывать про инструмент вместо результата'], practice: ['принести цифры до и после на одной задаче', 'назвать, как проверяется качество', 'предложить следующую задачу'], source: 'builtin' },
  { id: 'BI-10', kind: 'builtin', title: 'Профессия рядом с ИИ', summary: 'Ценность растёт у тех, кто умеет ставить задачу, проверять результат и отвечать за него.', tags: ['карьера', 'навыки'], pitfalls: ['ждать, что навык придёт сам', 'прятать использование ИИ от команды'], practice: ['каждую неделю брать одну рабочую задачу и пробовать с ИИ', 'вести заметки: что сработало, что нет'], source: 'builtin' },
  { id: 'BI-11', kind: 'builtin', title: 'Документы и таблицы: ИИ помощник, не бухгалтер', summary: 'Нейросеть удобно просить объяснить, сверить структуру и найти пропуски, но расчёты нужно перепроверять.', tags: ['документы', 'таблицы', 'проверка'], pitfalls: ['доверять итоговым суммам', 'пропущенные условия в пересказе документа'], practice: ['просить ИИ найти пропуски и противоречия', 'пересчитать итоги в таблице самому'], source: 'builtin' },
  { id: 'BI-12', kind: 'builtin', title: 'Помнит ли ИИ ваш разговор', summary: 'В длинном диалоге нейросеть теряет начало; важное нужно повторять и держать задачи раздельно.', tags: ['контекст', 'диалог'], pitfalls: ['один бесконечный чат на все задачи'], practice: ['начинать новую задачу в новом диалоге', 'повторять ключевые условия в запросе'], source: 'builtin' },
];

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

const PILLAR_TAGS: Record<Pillar, string[]> = {
  employee_problems: ['рутина', 'отчёт', 'письм', 'совещани', 'документ', 'время', 'нагрузк'],
  work_situations: ['звонок', 'клиент', 'руководител', 'протокол', 'встреч', 'обратн', 'разговор'],
  practical_ai: ['запрос', 'промпт', 'черновик', 'проверк', 'документ', 'таблиц', 'контекст'],
  career_advice: ['карьер', 'навык', 'развитие', 'польза', 'результат', 'руководител'],
  automation_mistakes: ['автоматизац', 'процесс', 'правил', 'интеграц', 'пилот', 'затрат', 'ошибк'],
};

/** Карточки, подходящие столпу и ключевым словам (для контекста запроса к ИИ). Детерминированно. */
export function selectCards(cards: KnowledgeCard[], q: { pillar?: Pillar; keywords?: string[]; n?: number }): KnowledgeCard[] {
  const keys = [...(q.pillar ? PILLAR_TAGS[q.pillar] : []), ...(q.keywords ?? []).map(norm)];
  const scored = cards.map((c) => {
    const hay = norm(`${c.title} ${c.summary} ${c.tags.join(' ')}`);
    return { c, s: keys.reduce((a, k) => a + (hay.includes(k) ? 1 : 0), 0) + (c.source === 'ai-career' ? 0.25 : 0) };
  });
  return scored
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.c.id.localeCompare(b.c.id))
    .slice(0, q.n ?? 4)
    .map((x) => x.c);
}

/** Компактное описание карточек для запроса к ИИ (идеи и приёмы, а не текст для пересказа). */
export function cardsDigest(cards: KnowledgeCard[]): string[] {
  return cards.map((c) => `[${c.id}] ${c.title}: ${c.summary}${c.pitfalls.length ? ` Ошибки: ${c.pitfalls.slice(0, 2).join('; ')}.` : ''}${c.practice.length ? ` Приёмы: ${c.practice.slice(0, 2).join('; ')}.` : ''}`);
}

/** Все карточки: материалы AI Career (если каталог есть) + встроенные принципы. */
export function loadKnowledge(dir?: string): { cards: KnowledgeCard[]; fromAiCareer: number; skipped: string[] } {
  const ai = dir ? loadAiCareer(dir) : { cards: [], skipped: [] as string[] };
  return { cards: [...ai.cards, ...BUILTIN_CARDS], fromAiCareer: ai.cards.length, skipped: ai.skipped };
}
