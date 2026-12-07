import { z } from 'zod';
import { CTA_TYPES } from '../expert/cta.js';
import { MODES, ROLES } from '../expert/script.js';
import { ICONS, GAG_TYPES } from '../video/engine/schema.js';
import { STORY_CAST, STORY_LOCATIONS, VISUAL_KINDS } from '../expert/plan.js';

/**
 * CF-07: формат пакета сценариев, которые готовятся внешне (ChatGPT) и загружаются в Content Factory.
 *
 * Принцип: автор описывает СМЫСЛ — текст озвучки, режим и роль фрагмента, экранный текст, тип графики, действия
 * и эмоции персонажей, призыв и описания публикаций. Координаты, размеры, тайминги, камеру, фоны и переходы
 * рассчитывает движок (проверенные шаблоны со свободными зонами). Поэтому почти все поля необязательны:
 * недостающие технические детали движок достраивает детерминированно, не меняя произносимый текст.
 *
 * Ограничения длины для НЕпроизносимых полей (заголовки графики, подписи) устраняются автоматически;
 * произносимый текст (text, say) автоматически не сокращается.
 */

const EMOTIONS = ['neutral', 'confident', 'tired', 'sarcastic', 'pleased', 'thoughtful', 'surprised', 'annoyed', 'despair', 'suspicious', 'embarrassed'] as const;
const SEG_ROLES = ROLES.filter((r) => r !== 'cta') as [string, ...string[]];
const SEG_MODES = MODES.filter((m) => m !== 'cta') as [string, ...string[]];

const Item = z.object({
  text: z.string().nullish().describe('Короткая подпись элемента (до 90 символов), например шаг или причина'),
  label: z.string().nullish().describe('Метка до 30 символов: у aiChat «Ты» (запрос) или «ИИ» (ответ), у столбцов — подпись'),
  icon: z.enum(ICONS).nullish().describe('Иконка из списка'),
  value: z.number().nullish().describe('Число для столбцов (bars)'),
  cue: z.string().nullish().describe('Слова из text этого фрагмента, на которых элемент появляется. Можно не указывать — движок разложит элементы по речи сам'),
  accent: z.boolean().nullish().describe('Выделить элемент красным'),
});

const Visual = z.object({
  kind: z.enum(VISUAL_KINDS).optional().describe('Тип графики; по умолчанию выбирается по режиму: headline, icons, flow (причина → следствие), bars, beforeAfter, bigNumber, timer, steps, checklist, aiChat, card, scene'),
  headline: z.string().nullish().describe('Крупный заголовок графики, до 40 символов'),
  items: z.array(Item).optional().describe('Элементы графики, до 6 штук'),
  number: z.object({ from: z.number(), to: z.number(), prefix: z.string().optional(), suffix: z.string().optional(), label: z.string().optional() }).nullish().describe('Для bigNumber и timer: счётчик от from до to'),
  location: z.enum(STORY_LOCATIONS).nullish().describe('Для mode=story: место действия'),
  cast: z.array(z.enum(STORY_CAST)).optional().describe('Для mode=story: второй персонаж (не больше одного)'),
  emotion: z.enum(EMOTIONS).optional().describe('Эмоция Геннадия во фрагменте'),
});

const Gag = z.object({
  type: z.enum(GAG_TYPES).describe('Гипербола: giantDrop, giantStack, giantClock, inflateHead, shrink, jawDrop, steam, sweatRain, shockLines, wingedMoney, brainGears, weight, brokenLadder, bigBulb'),
  cue: z.string().nullish().describe('Слова из text, на которых гипербола срабатывает'),
  text: z.string().nullish().describe('1–2 слова заглавными для giantDrop, giantStack, weight, brokenLadder'),
});

export const ImportSegmentZ = z.object({
  role: z.enum(SEG_ROLES).optional().describe('Роль фрагмента: hook (хук), problem, cause, practice, conclusion, joke. Если не указана, движок назначит по порядку'),
  mode: z.enum(SEG_MODES).optional().describe('Режим: presenter (Геннадий и графика), infographic, demonstration (интерфейс ИИ), instruction (шаги), story (сценка), typography (крупная мысль). В ролике нужно не меньше 4 разных; если мало — движок разнообразит сам'),
  text: z.string().describe('ТЕКСТ ОЗВУЧКИ фрагмента: его произнесёт Василий дословно. Движок его не меняет; 20–260 символов, длиннее — будет разбит по предложениям'),
  scene: z.string().optional().describe('Описание сцены словами (для владельца и предпросмотра; движок не читает)'),
  action: z.string().optional().describe('Что делают персонажи (для владельца и предпросмотра); эмоцию задавайте полем visual.emotion'),
  accents: z.array(z.string()).optional().describe('Слова из text, подсвечиваемые в субтитрах (до 4)'),
  pauseBefore: z.number().min(0).max(1.5).nullish().describe('Пауза перед фрагментом, секунды'),
  visual: Visual.optional().describe('Экранный текст и графика'),
  gag: Gag.nullish().describe('Не больше одной гиперболы на фрагмент; в ролике их 2–4'),
});

const Cta = z.object({
  type: z.enum(CTA_TYPES).describe('subscribe, comment, save или keyword («КАК» — только с утверждённой фразой и запасным призывом)'),
  say: z.string().describe('Что говорит Геннадий в финале, 35–110 символов, по теме ролика. Не меняется автоматически'),
  headline: z.array(z.union([z.string(), z.object({ text: z.string(), cue: z.string().optional(), accent: z.boolean().optional() })])).describe('Крупная надпись финала: 1–3 строки до 28 символов; ключевое действие движок выделит само'),
});

const Platform = z.object({
  title: z.string().describe('Заголовок публикации'),
  description: z.string().describe('Описание по теме, полезный вывод'),
  takeaway: z.string().optional(),
  hashtags: z.array(z.string()).optional().describe('3–5 хештегов вида #офис'),
});

export const ImportStoryboardZ = z.object({
  format: z.literal('storyboard').optional().describe('storyboard — готовая раскадровка (по умолчанию)'),
  id: z.string().optional().describe('Ваш внешний идентификатор (для защиты от повторов и ссылок)'),
  title: z.string().describe('Название ролика, 3–80 символов'),
  topic: z.string().optional().describe('Тема в одном предложении'),
  takeaway: z.string().optional().describe('Главный вывод для зрителя'),
  triggers: z.array(z.string()).optional().describe('Рабочие триггеры аудитории (1–5)'),
  facts: z.array(z.object({ claim: z.string(), kind: z.enum(['illustrative', 'sourced']), source: z.string().nullish() })).optional().describe('Цифры и утверждения: illustrative — условный пример, sourced — только с реальной ссылкой source'),
  segments: z.array(ImportSegmentZ).describe('6–12 смысловых фрагментов озвучки (хук → проблема → причина → практика → вывод). Ролик 25–90 с по фактической речи (рекомендуется 45–60 с, примерно 100–130 слов)'),
  cta: z.object({ primary: Cta, fallback: Cta.nullish() }).or(Cta).describe('Один основной призыв (допустимо указать объект призыва сразу)'),
  descriptions: z.object({ youtube: Platform, instagram: Platform }).describe('Описания публикаций для YouTube и Instagram'),
});

export const ImportTextZ = z.object({
  format: z.literal('text'),
  id: z.string().optional(),
  title: z.string().describe('Название ролика'),
  text: z.string().describe('Обычный текст сценария: то, что должен сказать Геннадий (без призыва). Смысл и слова сохраняются; движок только разбивает на фрагменты и подбирает графику'),
  descriptions: z.object({ youtube: Platform, instagram: Platform }).optional(),
});

export const ImportScriptZ = z.union([ImportTextZ, ImportStoryboardZ]);
export type ImportScript = z.infer<typeof ImportScriptZ>;
export type ImportStoryboard = z.infer<typeof ImportStoryboardZ>;
export type ImportText = z.infer<typeof ImportTextZ>;

export const MAX_BATCH = 100;
export const PACKAGE_ID = 'cf-script-package-1';

export const ImportPackageZ = z.object({
  schema: z.literal(PACKAGE_ID).optional(),
  scripts: z.array(z.unknown()).describe(`Сценарии пакета (до ${MAX_BATCH}); каждый проверяется отдельно, ошибка одного не мешает остальным`),
});

/** Документированная JSON Schema пакета (для ChatGPT и валидации на стороне автора). */
export function packageJsonSchema(): Record<string, unknown> {
  const json = z.toJSONSchema(z.object({ schema: z.literal(PACKAGE_ID), scripts: z.array(ImportScriptZ).min(1).max(MAX_BATCH) }), { reused: 'inline', io: 'input' }) as Record<string, unknown>;
  return { ...json, title: 'Content Factory — пакет сценариев (cf-script-package-1)', description: 'Пакет сценариев GENNADY для загрузки в Telegram-бота или Mini App. Координаты и тайминги не указываются — их рассчитывает движок.' };
}
