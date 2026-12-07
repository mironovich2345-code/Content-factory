import { z } from 'zod';
import type { GenerateOptions } from '../adapters/openai.js';
import { CTA_TYPES, checkCtaSpec, type CtaSpecT } from '../expert/cta.js';
import { MODES, ROLES, splitSentences } from '../expert/script.js';
import { STORY_CAST, STORY_LOCATIONS, VISUAL_KINDS } from '../expert/plan.js';
import { fitString } from '../generator/sanitize.js';
import { checkDescriptions } from '../editorial/descriptions.js';
import type { Env } from '../config/env.js';
import { GAG_TYPES, ICONS } from '../video/engine/schema.js';
import type { Reason } from './normalize.js';
import { ImportStoryboardZ, type ImportStoryboard } from './schema.js';

/**
 * CF-07: техническая адаптация обычного текста к движку анимации.
 *
 * Модель НЕ пишет и не переписывает текст озвучки. Ей передаются пронумерованные предложения исходного текста;
 * она возвращает только разметку: какие предложения образуют фрагмент, роль, режим, графику, эмоцию, призыв и
 * описания. Текст фрагментов собирается кодом из исходных предложений дословно — изменить слова невозможно.
 * Если разметка непригодна, раскладка строится детерминированно без модели.
 */

const SEG_ROLES = ROLES.filter((r) => r !== 'cta') as [string, ...string[]];
const SEG_MODES = MODES.filter((m) => m !== 'cta') as [string, ...string[]];
const EMO = ['neutral', 'confident', 'tired', 'sarcastic', 'pleased', 'thoughtful', 'surprised', 'annoyed', 'despair', 'suspicious', 'embarrassed'] as const;

const Item = z.object({ text: z.string().nullable(), label: z.string().nullable(), icon: z.enum(ICONS).nullable(), value: z.number().nullable(), accent: z.boolean() });
const Fragment = z.object({
  from: z.number().int(),
  to: z.number().int(),
  role: z.enum(SEG_ROLES),
  mode: z.enum(SEG_MODES),
  visual: z.object({
    kind: z.enum(VISUAL_KINDS),
    headline: z.string().nullable(),
    items: z.array(Item).max(6),
    location: z.enum(STORY_LOCATIONS).nullable(),
    cast: z.array(z.enum(STORY_CAST)).max(1),
    emotion: z.enum(EMO),
  }),
  gag: z.object({ type: z.enum(GAG_TYPES), text: z.string().nullable() }).nullable(),
});
const Platform = z.object({ title: z.string(), description: z.string(), hashtags: z.array(z.string()) });
export const AdaptZ = z.object({
  topic: z.string(),
  takeaway: z.string(),
  fragments: z.array(Fragment).min(1).max(14),
  cta: z.object({ type: z.enum(CTA_TYPES.filter((t) => t !== 'keyword') as [string, ...string[]]), say: z.string(), headline: z.array(z.string()).min(1).max(3) }),
  descriptions: z.object({ youtube: Platform, instagram: Platform }),
});
export type Adapted = z.infer<typeof AdaptZ>;

const schema = z.toJSONSchema(AdaptZ, { reused: 'inline' }) as Record<string, unknown>;
delete schema.$schema;
export const ADAPT_JSON_SCHEMA = schema;

export const ADAPT_INSTRUCTIONS = `Ты — технический режиссёр анимации GENNADY (серый кот-эксперт в чёрном костюме, офисные короткие ролики 25–90 с, обычно 45–60 с).
Тебе дан ГОТОВЫЙ текст озвучки, разбитый на пронумерованные предложения. Ты НЕ редактор: не переписывай, не сокращай и не дополняй текст,
не меняй порядок предложений. Твоя задача — только техническая разметка для движка.
1. Разбей предложения подряд на 6–12 смысловых фрагментов (поля from и to — номера первого и последнего предложения фрагмента включительно,
   фрагменты идут по порядку без пропусков и перекрытий и вместе покрывают все предложения).
2. Для каждого фрагмента задай role (hook — хук в начале, problem, cause, practice, conclusion, joke), mode (presenter, infographic, demonstration,
   instruction, story, typography) и графику visual: kind (headline, icons, flow, bars, beforeAfter, bigNumber, timer, steps, checklist, aiChat, card, scene),
   короткий headline (до 40 символов), items (до 6 коротких подписей до 60 символов, смысл берётся из текста фрагмента), эмоцию Геннадия.
   Используй не меньше 4 разных режимов. Графика иллюстрирует смысл речи; новых фактов, цифр и исследований не выдумывай.
3. Придумай ОДИН призыв к действию под тему (subscribe, comment или save): say — 35–110 символов, headline — 1–3 коротких строки; без обещаний, цен и названия продукта.
4. Напиши описания публикаций для youtube и instagram (заголовок, описание по теме, 3–5 хештегов вида #офис) на основе текста.
Верни только JSON по схеме.`;

export interface AdaptRequest {
  generate: (o: GenerateOptions) => Promise<{ text: string; costRub: number }>;
  title: string;
  text: string;
  descriptions?: ImportStoryboard['descriptions'];
  env?: Env;
  requestId: string;
}

/** Детерминированная раскладка без модели: 1–2 предложения на фрагмент, режимы по кругу. */
export function fallbackFragments(n: number): Adapted['fragments'] {
  const target = Math.min(12, Math.max(6, Math.round(n / 1.5)));
  const out: Adapted['fragments'] = [];
  const modes = ['presenter', 'infographic', 'instruction', 'demonstration', 'typography', 'infographic'];
  let from = 0;
  for (let k = 0; k < target; k++) {
    const left = n - from;
    const size = Math.max(1, Math.round(left / (target - k)));
    const role = k === 0 ? 'hook' : k === 1 ? 'problem' : k === target - 1 ? 'conclusion' : k >= target - 3 ? 'practice' : 'cause';
    out.push({ from, to: Math.min(n - 1, from + size - 1), role, mode: modes[k % modes.length]!, visual: { kind: 'headline', headline: null, items: [], location: null, cast: [], emotion: 'neutral' }, gag: null });
    from += size;
    if (from >= n) break;
  }
  return out;
}

const FALLBACK_CTA = { type: 'subscribe', say: 'Подпишись, чтобы не пропустить следующие рабочие разборы с ИИ.', headline: ['Подпишись', 'на разборы'] };

/** Собирает сценарий для нормализатора: текст фрагментов — только из исходных предложений. */
export function assemble(o: { title: string; text: string; adapted?: Adapted; descriptions?: ImportStoryboard['descriptions']; env?: Env }): { storyboard: ImportStoryboard; notes: string[] } {
  const sentences = splitSentences(o.text.replace(/\s+/g, ' ').trim());
  const notes: string[] = [];
  let frags = o.adapted?.fragments ?? [];
  const covers = () => {
    let next = 0;
    for (const f of frags) {
      if (f.from !== next || f.to < f.from || f.to >= sentences.length) return false;
      next = f.to + 1;
    }
    return next === sentences.length;
  };
  if (!frags.length || !covers()) {
    notes.push(o.adapted ? 'разметка модели не покрыла все предложения по порядку — раскладка построена детерминированно' : 'раскладка построена детерминированно');
    frags = fallbackFragments(sentences.length);
  }
  // призыв придумывает модель (его нет в тексте автора): негодный — заменяется стандартным, сценарий из-за него не отклоняется
  const cand = o.adapted?.cta;
  const ctaOk = !!cand && cand.say.length >= 35 && cand.say.length <= 110 && checkCtaSpec({ type: cand.type as CtaSpecT['type'], say: cand.say, headline: cand.headline.map((t, i) => ({ text: t, accent: i === 0 })) }, 'cta').length === 0;
  const cta = ctaOk ? cand! : (notes.push('призыв модели не подошёл (длина, тип или запрещённые обороты) — использован стандартный'), FALLBACK_CTA);
  const fb = (t: string, pre = '') => ({ title: o.title.slice(0, 120), description: fitString(`${pre}${t}`, 600), hashtags: ['#офис', '#ИИ', '#работа'] });
  const base = sentences.slice(0, 2).join(' ');
  const engineDesc = { youtube: fb(base), instagram: fb(base, 'Узнаёшь ситуацию? ') };
  // описания придумывает модель (если автор их не дал): негодные заменяются описаниями движка, сценарий не отклоняется
  let md = o.adapted?.descriptions;
  if (!o.descriptions && md && o.env) {
    const asSet = (d: typeof md) => ({ youtube: { ...d!.youtube, takeaway: fitString(d!.youtube.description, 300) }, instagram: { ...d!.instagram, takeaway: fitString(d!.instagram.description, 300) } });
    if (!checkDescriptions(o.env, asSet(md) as never).ok) {
      notes.push('описания модели не прошли проверку — использованы описания движка');
      md = undefined;
    }
  }
  const dm = o.descriptions ?? md ?? engineDesc;
  const segments = frags.map((f) => ({
    role: f.role,
    mode: f.mode,
    text: sentences.slice(f.from, f.to + 1).join(' '),
    visual: { kind: f.visual.kind, headline: f.visual.headline, items: f.visual.items, location: f.visual.location, cast: f.visual.cast, emotion: f.visual.emotion },
    gag: f.gag ? { type: f.gag.type, cue: null, text: f.gag.text } : null,
  }));
  return {
    notes,
    storyboard: ImportStoryboardZ.parse({
      format: 'storyboard',
      title: o.title,
      topic: o.adapted?.topic || o.title,
      takeaway: o.adapted?.takeaway || undefined,
      segments,
      cta: { primary: { type: cta.type, say: cta.say, headline: cta.headline }, fallback: null },
      descriptions: dm,
    }),
  };
}

/** Один платный запрос; результат проверяется кодом. Возвращает собранный сценарий и стоимость. */
export async function adaptText(r: AdaptRequest): Promise<{ storyboard: ImportStoryboard; costRub: number; notes: string[] } | { error: Reason; costRub: number }> {
  const sentences = splitSentences(r.text.replace(/\s+/g, ' ').trim());
  const out = await r.generate({
      instructions: ADAPT_INSTRUCTIONS,
      input: JSON.stringify({ title: r.title, sentences: sentences.map((text, i) => ({ i, text })) }),
      allowPaid: true,
      jsonSchema: { name: 'cf_adapt', schema: ADAPT_JSON_SCHEMA },
      maxOutputTokens: 3000,
      operation: 'queue.adapt',
      task: 'scripts',
      videoId: r.requestId,
  });
  let adapted: Adapted | undefined;
  try {
    const p = AdaptZ.safeParse(JSON.parse(out.text));
    adapted = p.success ? p.data : undefined;
  } catch {
    adapted = undefined;
  }
  const a = assemble({ title: r.title, text: r.text, adapted, descriptions: r.descriptions, env: r.env });
  if (!adapted) a.notes.push('ответ модели не разобран — использована детерминированная раскладка');
  return { storyboard: a.storyboard, costRub: Number.isFinite(out.costRub) ? out.costRub : 0, notes: a.notes };
}
