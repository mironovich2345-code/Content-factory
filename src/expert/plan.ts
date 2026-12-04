import { z } from 'zod';
import { GAG_TYPES, ICONS } from '../video/engine/schema.js';
import type { Storyboard } from '../editorial/storyboard.js';
import { CTA_TYPES, KEYWORD_CTA_TEXT } from './cta.js';
import { type ExpertScriptT, ExpertScript, MODES, ROLES } from './script.js';

/**
 * Еженедельная генерация сценариев в формате GENNADY 3.0 (подготовка перевода, CF-03.3.3).
 *
 * OpenAI возвращает не координаты, а редакторский план: текст рассказчика по смысловым фрагментам, режим каждого
 * фрагмента, тип графики и её элементы с привязкой к словам речи, факты с источниками, ОДИН тематический призыв
 * и описания для площадок. «Режиссёр» (planToScript) раскладывает план по проверенным шаблонам режимов —
 * позиции, фоны, ведущий, камера — так же, как в эталоне. Дальше обычный путь: проверка → раскадровка → озвучка.
 * Включается флагом EDITORIAL_FORMAT=expert (по умолчанию story — без изменений до согласования эталона).
 */

const SCENE_MODES = MODES.filter((m) => m !== 'cta') as Exclude<(typeof MODES)[number], 'cta'>[];
const SEG_ROLES = ROLES.filter((r) => r !== 'cta') as Exclude<(typeof ROLES)[number], 'cta'>[];
export const VISUAL_KINDS = ['headline', 'icons', 'flow', 'bars', 'beforeAfter', 'bigNumber', 'timer', 'steps', 'checklist', 'aiChat', 'card', 'scene'] as const;
export const STORY_LOCATIONS = ['cabinet', 'openOffice', 'meetingRoom', 'salesDept', 'bossOffice', 'homeOffice'] as const;
export const STORY_CAST = ['boss', 'employee', 'sales', 'client', 'ai'] as const;
const EMO = ['neutral', 'confident', 'tired', 'sarcastic', 'pleased', 'thoughtful', 'surprised', 'annoyed', 'despair', 'suspicious', 'embarrassed'] as const;

const PlanItem = z.object({
  text: z.string().max(90).nullable(),
  label: z.string().max(30).nullable(),
  icon: z.enum(ICONS).nullable(),
  value: z.number().nullable(),
  /** Слова из текста фрагмента, на которых элемент появляется. */
  cue: z.string().min(1).max(60),
  accent: z.boolean(),
});

const PlanSegment = z.object({
  role: z.enum(SEG_ROLES as [string, ...string[]]),
  mode: z.enum(SCENE_MODES as [string, ...string[]]),
  text: z.string().min(3).max(260),
  accents: z.array(z.string().max(40)).max(4),
  pauseBefore: z.number().min(0).max(1.5).nullable(),
  visual: z.object({
    kind: z.enum(VISUAL_KINDS),
    headline: z.string().max(40).nullable(),
    items: z.array(PlanItem).max(6),
    number: z.object({ from: z.number(), to: z.number(), prefix: z.string().max(10), suffix: z.string().max(12), label: z.string().max(40) }).nullable(),
    location: z.enum(STORY_LOCATIONS).nullable(),
    cast: z.array(z.enum(STORY_CAST)).max(1),
    emotion: z.enum(EMO),
  }),
  /** GENNADY 3.1: гипербола фрагмента (не больше одной; в ролике — 2–4). */
  gag: z.object({ type: z.enum(GAG_TYPES), cue: z.string().min(1).max(60), text: z.string().max(24).nullable() }).nullable().optional(),
});

const PlanCta = z.object({
  type: z.enum(CTA_TYPES),
  say: z.string().min(35).max(110),
  headline: z.array(z.object({ text: z.string().min(1).max(28), cue: z.string().max(40), accent: z.boolean() })).min(1).max(3),
});

const PlatformDescription = z.object({ title: z.string().min(3).max(120), description: z.string().min(10).max(1500), takeaway: z.string().min(5).max(300), hashtags: z.array(z.string()).min(1).max(8) });

export const ExpertPlanZ = z.object({
  title: z.string().min(3).max(80),
  topic: z.string().min(3).max(200),
  takeaway: z.string().min(5).max(300),
  triggers: z.array(z.string()).min(1).max(5),
  facts: z.array(z.object({ claim: z.string().min(3), kind: z.enum(['illustrative', 'sourced']), source: z.string().nullable() })).max(6),
  segments: z.array(PlanSegment).min(6).max(12),
  cta: z.object({ primary: PlanCta, fallback: PlanCta.nullable() }),
  descriptions: z.object({ youtube: PlatformDescription, instagram: PlatformDescription }),
});
export type ExpertPlan = z.infer<typeof ExpertPlanZ>;
type PlanSegmentT = ExpertPlan['segments'][number];

// API strict требует обязательные ключи; для сохранённых планов gag остаётся необязательным.
const WireSegment = PlanSegment.extend({ gag: PlanSegment.shape.gag.unwrap() });
const WirePlan = ExpertPlanZ.extend({ segments: z.array(WireSegment).min(6).max(12) });

function responseSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { reused: 'inline' });
  delete json.$schema;
  return json;
}

export const EXPERT_PLAN_JSON_SCHEMA = responseSchema(WirePlan);
export const EXPERT_LIBRARY_JSON_SCHEMA = responseSchema(z.object({ scripts: z.array(WirePlan) }));

export const EXPERT_SCRIPT_INSTRUCTIONS = `Ты — автор экспертных коротких вертикальных роликов (45–60 с) с анимированным ведущим Геннадием:
серый кот в чёрном костюме, белой рубашке и красном галстуке, ироничный офисный эксперт. Аудитория — наёмные сотрудники,
специалисты, менеджеры, офисные работники (не предприниматели). Цель — объяснить рабочую проблему и дать практическое
применение ИИ; Геннадий — эксперт, которому доверяют.
Структура (ориентир, не шаблон): хук 0–3 с → проблема → причины → практический пример или инструкция → вывод и шутка.
Объём речи рассказчика — 100–130 слов (без призыва). Сюжетные сценки (mode=story) — 20–30 % текста, остальное —
объяснение и польза. Не начинай все ролики одинаково, меняй порядок режимов и тип финальной шутки.
Режимы фрагментов: presenter (Геннадий обращается к зрителю, рядом графика), infographic (графики, цифры, схемы),
demonstration (условный интерфейс ИИ: запрос и ответ, документ, таблица), instruction (шаги, чек-лист, примеры формулировок),
story (короткая комедийная сценка в офисе), typography (крупная ключевая мысль). Используй не меньше 4 режимов.
Графика (visual.kind) объясняет смысл речи: headline, icons, flow (причина → следствие), bars, beforeAfter, bigNumber, timer,
steps, checklist, aiChat (items: label «Ты» — запрос, «ИИ» — ответ), card, scene (для story).
У каждого элемента графики cue — точные слова из text этого фрагмента, когда элемент появляется; акцент раз в 1,5–3 с.
Факты: не выдумывай исследования, статистику и возможности инструментов. Условные цифры — facts.kind=illustrative;
утверждения из источников — kind=sourced и ссылка source. Не упоминай продукт, сайт, цену, покупку, платное обучение;
не обещай повышения, зарплаты, сохранения работы; ИИ показывай конкретным действием, без морали.
Только символы русского текста, цифры и знаки . , ! ? : ; — « » % + −; без «→».
Призыв (cta) — ОДИН основной, озвучивается Геннадием и пишется крупно (headline: 1–3 строки, ровно одна accent —
ключевое действие, cue каждой строки — её слова в say). Тип выбери под тему: subscribe (подписка: продолжение темы),
comment (вопрос к зрителю по теме), save (практическая польза — сохранить на потом). Текст say — 35–110 символов,
под тему ролика, без обещаний бесплатного. Если тема подходит для материала — primary.type=keyword и say ровно
«${KEYWORD_CTA_TEXT}», тогда fallback — тематический subscribe/comment/save; иначе fallback=null.
Гиперболы (gag, GENNADY 3.1) — комедийное усиление 2–4 фрагментов ролика (остальным gag=null), cue — слова фрагмента:
giantDrop (огромный предмет падает: «отчёт», «задача»), giantStack (башня задач растёт до потолка), giantClock (часы
бешено крутятся: время, дедлайн), inflateHead (голова раздувается от гордости или идей), shrink (Геннадий сжимается
от неловкости), jawDrop (челюсть упала), steam (пар из ушей от злости), sweatRain (фонтан пота от стресса),
shockLines (шок), wingedMoney (деньги улетают), brainGears (мозг кипит), weight (гиря на голову, text — «ДЕДЛАЙН»,
«ПЛАН»), brokenLadder (карьерная лестница без ступенек, text — «КАРЬЕРА»), bigBulb (огромная лампа-идея).
text — 1–2 слова заглавными для giantDrop, giantStack, weight, brokenLadder, иначе null. Гипербола иллюстрирует смысл речи.
descriptions: отдельные тексты для youtube и instagram (описание по теме, полезный вывод, 3–5 хештегов вида #офис);
призывы «КАК» в описания не пиши — их добавит система.
Если у проблемы есть editorDirective — это указание редактора по подаче (тип хука, формат, степень новизны): выполни его, не нарушая остальных правил.
Не копируй чужие ролики и тексты конкурентов: используй только собственные идею и формулировки.
Верни {"scripts": [...]} — по одному сценарию на каждую переданную проблему, в том же порядке.`;

// ---------- режиссёр: план → сценарий с визуальными инструкциями ----------

const G = 'gennady';

/** Якоря микросмены плана: позиция символа примерно каждые ~30 символов речи — акцент каждые 1,5–2,5 с. */
function rhythmCues(text: string, everyChars = 30): string[] {
  const n = [...text].length;
  const out: string[] = [];
  for (let c = everyChars; c < n - 8; c += everyChars) out.push(`@c${c}`);
  return out;
}

const items = (s: PlanSegmentT) => s.visual.items.map((it) => ({ cue: it.cue, ...(it.text ? { text: it.text } : {}), ...(it.label ? { label: it.label } : {}), ...(it.icon ? { icon: it.icon } : {}), ...(it.value !== null ? { value: it.value } : {}), ...(it.accent ? { accent: true } : {}) }));

function mainBlock(s: PlanSegmentT, area: { x: number; y: number; w: number; h: number }): Record<string, unknown>[] {
  const v = s.visual;
  const first = v.items[0]?.cue;
  const base = { id: 'main', ...area, ...(first ? { cue: first } : { t: 0 }) };
  switch (v.kind) {
    case 'flow':
    case 'icons':
    case 'bars':
    case 'beforeAfter':
    case 'checklist':
    case 'aiChat':
      return [{ ...base, type: v.kind, ...(v.headline && v.kind !== 'aiChat' ? { title: v.headline } : {}), items: v.kind === 'checklist' ? items(s).map((it) => ({ ...it, doneCue: it.cue })) : items(s) }];
    case 'steps':
      return [{ ...base, type: 'steps', items: items(s), highlight: v.items.map((it, i) => ({ cue: it.cue, index: i })) }];
    case 'bigNumber':
    case 'timer':
      return v.number ? [{ ...base, type: v.kind, from: v.number.from, to: v.number.to, prefix: v.number.prefix, suffix: v.number.suffix, title: v.number.label, dur: 1.2 }] : [];
    case 'card':
      return [{ ...base, type: 'card', t: 0, title: v.headline ?? 'Совет', text: v.items[0]?.text ?? s.text.slice(0, 120), accents: s.accents }];
    default:
      return [];
  }
}

/** Раскладка одного фрагмента по шаблону режима. dark — фон фрагмента (чередуется режиссёром). */
function directSegment(s: PlanSegmentT, i: number, dark: boolean, note: string | null): Record<string, unknown> {
  const v = s.visual;
  let base = { zoom: 1, x: 540, y: 960 };
  const loc = dark ? 'studioDark' : 'studio';
  const blocks: Record<string, unknown>[] = [];
  const actors: Record<string, unknown>[] = [];
  const props: Record<string, unknown>[] = [];
  let location = loc;
  const accentCue = v.items.find((it) => it.accent)?.cue;
  switch (s.mode) {
    case 'typography': {
      const head = v.headline ?? s.text.split(/[.!?]/)[0]!.slice(0, 40);
      const dup = head.toLowerCase().replace(/[^а-яё0-9 ]/g, '') === s.text.toLowerCase().replace(/[^а-яё0-9 ]/g, '');
      const extra = v.items.length > 0 || (v.number !== null && (v.kind === 'bigNumber' || v.kind === 'timer'));
      blocks.push({ id: 'h', type: 'headline', t: 0, x: 540, y: extra ? 520 : 760, w: 920, h: 360, text: head, accents: s.accents, ...(dup ? { hideSubtitles: true } : {}) });
      if (extra) blocks.push(...mainBlock({ ...s, visual: { ...v, kind: v.kind === 'headline' ? 'icons' : v.kind } }, { x: 540, y: 1010, w: 760, h: 320 }));
      break;
    }
    case 'presenter':
      actors.push({ ref: G, track: [{ t: 0, x: 255, y: 1650, scale: 0.62, emotion: v.emotion, pose: 'explain' }, ...(accentCue ? [{ cue: accentCue, pose: 'point', pop: true }] : [])] });
      blocks.push(...mainBlock({ ...s, visual: { ...v, kind: v.kind === 'headline' || v.kind === 'scene' ? 'card' : v.kind } }, { x: 715, y: 780, w: 620, h: 620 }));
      break;
    case 'infographic':
      if (v.headline) blocks.push({ id: 'title', type: 'headline', t: 0, x: 540, y: 330, w: 900, h: 160, text: v.headline, accents: s.accents });
      blocks.push(...mainBlock({ ...s, visual: { ...v, headline: null } }, { x: 540, y: 860, w: 900, h: 760 }));
      break;
    case 'demonstration':
      if (v.headline) blocks.push({ id: 'badge', type: 'card', t: 0, x: 540, y: 320, w: 900, h: 130, title: 'Пример', text: v.headline, accents: s.accents });
      blocks.push(...mainBlock({ ...s, visual: { ...v, kind: v.kind === 'aiChat' || v.kind === 'card' ? v.kind : 'aiChat' } }, { x: 540, y: 850, w: 960, h: 660 }));
      break;
    case 'instruction':
      blocks.push(...mainBlock({ ...s, visual: { ...v, kind: v.kind === 'checklist' ? 'checklist' : 'steps' } }, { x: 540, y: 640, w: 960, h: 680 }));
      if (v.number) blocks.push({ id: 'num', type: 'bigNumber', t: 0, x: 540, y: 1150, w: 640, h: 260, from: v.number.from, to: v.number.to, prefix: v.number.prefix, suffix: v.number.suffix, title: v.number.label, dur: 1.2 });
      break;
    case 'story': {
      location = v.location ?? 'cabinet';
      const atDesk = location === 'cabinet' || location === 'homeOffice';
      const other = v.cast[0];
      actors.push({ ref: G, track: [{ t: 0, x: other ? 300 : 540, y: 1600, scale: other ? 0.72 : 0.78, emotion: v.emotion, pose: atDesk && !other ? 'computer' : 'stand' }, ...v.items.filter((it) => it.accent).map((it) => ({ cue: it.cue, pop: true, emotion: 'surprised' }))] });
      if (other) actors.push({ ref: other, track: [{ t: 0, x: 790, y: 1600, scale: 0.74, facing: -1, emotion: 'pleased', pose: 'explain' }] });
      if (atDesk && !other) props.push({ id: 'desk', type: 'desk', x: 540, y: 1660, scale: 1.05, layer: 'front' }, { id: 'laptop', type: 'laptop', x: 560, y: 1395, scale: 0.9, layer: 'front' });
      base = { zoom: other ? 1.1 : 1.25, x: 540, y: other ? 1000 : 1150 };
      if (v.items.length) blocks.push(...mainBlock({ ...s, visual: { ...v, kind: v.kind === 'beforeAfter' ? 'beforeAfter' : 'icons' } }, { x: 540, y: 470, w: 900, h: 300 }));
      break;
    }
  }
  // микросмена плана на словах-якорях: камера «дышит», акцент каждые 1,5–2,5 с
  const camera = [{ t: 0, ...base }, ...rhythmCues(s.text).map((cue, k) => ({ cue, ...base, zoom: Math.round(base.zoom * (k % 2 ? 1 : 1.03) * 1000) / 1000 }))];
  // правило хука: Геннадий в кадре в первые 3 с — если хук без ведущего, он стоит сбоку, графика сдвигается влево
  if (i === 0 && !actors.length) {
    actors.push({ ref: G, track: [{ t: 0, x: 860, y: 1580, scale: 0.5, facing: -1, emotion: v.emotion, pose: 'explain' }, ...(accentCue ? [{ cue: accentCue, pop: true }] : [])] });
    for (const b of blocks) if ((b.y as number) > 700) Object.assign(b, { x: 400, w: Math.min(b.w as number, 600) });
  }
  if (note) blocks.push({ id: 'note', type: 'note', t: 0, x: 540, y: 280, w: 600, h: 40, text: note });
  return {
    location,
    transitionIn: i === 0 ? 'cut' : (['cut', 'wipe', 'cut', 'zoom'] as const)[i % 4],
    camera,
    ...(actors.length ? { actors } : {}),
    ...(props.length ? { props } : {}),
    blocks,
  };
}

/** Режиссёр: план OpenAI → экспертный сценарий expert-1 с визуальными инструкциями. */
export function planToScript(plan: ExpertPlan, id: string): ExpertScriptT {
  const illustrative = plan.facts.some((f) => f.kind === 'illustrative');
  let noteDone = false;
  let dark = true;
  const segments = plan.segments.map((s, i) => {
    // фоны чередуются: тёмный хук, дальше светлый/тёмный; сюжетные сцены — в своих локациях
    if (s.mode !== 'story') dark = i === 0 ? true : !dark;
    const hasNumbers = /\d|(?<![а-яё])(одн|два|две|три|четыр|пят|шест|сем|восем|девят|десят|двадцат|тридцат|сорок|сто|двест|трист|час|минут)/i.test(s.text + JSON.stringify(s.visual.items) + JSON.stringify(s.visual.number));
    const note = illustrative && !noteDone && hasNumbers ? 'Цифры в примере условные' : null;
    if (note) noteDone = true;
    return {
      id: `s${i + 1}-${s.role}`,
      role: s.role,
      mode: s.mode,
      ...(s.pauseBefore ? { lines: [{ text: s.text, pauseBefore: s.pauseBefore }] } : { text: s.text }),
      accents: s.accents,
      visual: withGag(directSegment(s, i, dark, note), s, i),
    };
  });
  const toSpec = (c: ExpertPlan['cta']['primary']) => ({ type: c.type, say: c.say, headline: c.headline.map((h) => ({ text: h.text, cue: h.cue || h.text, accent: h.accent })) });
  return ExpertScript.parse({
    schema: 'expert-1',
    id,
    title: plan.title,
    topic: plan.topic,
    narrator: G,
    cast: [{ id: G, character: 'gennady' }, ...[...new Set(plan.segments.flatMap((s) => s.visual.cast))].map((c) => ({ id: c, character: c }))],
    facts: plan.facts.map((f) => ({ claim: f.claim, kind: f.kind, ...(f.source ? { source: f.source } : {}) })),
    triggers: plan.triggers,
    segments,
    cta: { primary: toSpec(plan.cta.primary), ...(plan.cta.fallback ? { fallback: toSpec(plan.cta.fallback) } : {}) },
  });
}

const OBJECT_GAGS = new Set(['giantDrop', 'giantStack', 'giantClock', 'brokenLadder']);

/**
 * GENNADY 3.1: гипербола фрагмента → гэг сцены. Предметные гэги — справа от ведущего, реакции и метафоры —
 * над головой первого персонажа сцены. После удара «огромного предмета» следующий фрагмент входит резким переходом.
 */
export function withGag(visual: Record<string, unknown>, s: PlanSegmentT, i: number): Record<string, unknown> {
  const g = s.gag;
  if (!g) return visual;
  const actors = (visual.actors as { ref: string; track: { x?: number }[] }[] | undefined) ?? [];
  const lead = actors.find((a) => a.ref === G) ?? actors[0];
  const object = OBJECT_GAGS.has(g.type);
  if (!object && !lead) return visual;
  const leadX = lead?.track[0]?.x ?? 300;
  const gag = {
    type: g.type,
    cue: g.cue,
    d: g.type === 'giantStack' || g.type === 'brokenLadder' ? 2.2 : 1.6,
    ...(object ? { x: leadX < 540 ? 790 : 290, y: g.type === 'giantClock' ? 1350 : 1700, scale: g.type === 'giantClock' ? 0.7 : 0.85 } : { actor: lead!.ref }),
    ...(g.text ? { text: g.text.toUpperCase().slice(0, 24) } : {}),
  };
  return { ...visual, gags: [...((visual.gags as unknown[] | undefined) ?? []), gag], ...(i > 0 && (g.type === 'giantDrop' || g.type === 'weight') && !visual.transitionIn ? { transitionIn: 'smash' } : {}) };
}

/**
 * Краткое описание сценария в прежнем формате карточки редакции (заголовок, хук, финал, описания) — чтобы
 * дайджест, утверждение и правка описаний работали без изменений. Раскадровка строится из плана, не отсюда.
 */
export function planMeta(plan: ExpertPlan): Storyboard {
  const by = (r: string) => plan.segments.filter((s) => s.role === r).map((s) => s.text).join(' ');
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t) || '—';
  return {
    title: plan.title,
    hook: cut(by('hook'), 300),
    conflict: cut(by('problem'), 400),
    plot: cut([by('cause'), by('practice')].join(' '), 800),
    twist: cut(by('joke') || by('cause'), 400),
    ending: cut(by('conclusion') || plan.takeaway, 400),
    takeaway: plan.takeaway,
    triggers: plan.triggers,
    scenes: plan.segments.slice(0, 6).map((s) => ({
      location: s.mode === 'story' ? (s.visual.location ?? 'cabinet') : 'studio',
      transition: 'cut',
      cast: ['gennady', ...s.visual.cast],
      beats: [{ speaker: 'gennady', text: cut(s.text, 120), emotion: s.visual.emotion, pose: 'explain', camera: 'wide', reactor: null, reactorEmotion: null, caption: null, counter: null }],
    })) as Storyboard['scenes'],
    descriptions: plan.descriptions,
  };
}
