import { applyShot, chooseShots, directCta } from './director.js';
import { z } from 'zod';
import { CHARACTER_IDS } from '../video/characters/specs.js';
import { STYLE_ID } from '../video/style/tokens.js';
import { EPISODE_SCHEMA_VERSION, type EpisodeT, parseEpisode } from '../video/engine/schema.js';
import { EXPERT_DURATION_RANGE, EXPERT_DURATION_RECOMMENDED, FORBIDDEN_IN_VIDEO } from '../video/engine/validate.js';
import { CTA_ICON, checkExpertCta, type CtaContext, type CtaSpecT, ExpertCta, resolveExpertCta, SAFE_CTA_CONTEXT } from './cta.js';

/**
 * Экспертный сценарий GENNADY 3.0 (формат expert-1).
 *
 * Порядок производства: экспертный текст → редакторская проверка (checkExpertScript) → смысловые фрагменты (segments)
 * → режим визуализации каждого фрагмента → раскадровка (compileExpert → Episode) → озвучка и выравнивание → рендер →
 * проверка качества → доставка.
 *
 * Визуальные инструкции привязываются к словам рассказчика: вместо секунд пишется `cue: "три часа"` — элемент
 * появляется в момент, когда звучат эти слова. После озвучки время пересчитывается по фактической речи, поэтому
 * графика остаётся синхронной с голосом при любом темпе.
 */

export const MODES = ['presenter', 'infographic', 'demonstration', 'instruction', 'story', 'typography', 'cta'] as const;
export const ROLES = ['hook', 'problem', 'cause', 'practice', 'conclusion', 'joke', 'cta'] as const;

export const ExpertLine = z.object({
  actor: z.string().optional(),
  text: z.string().min(1).max(250),
  pauseBefore: z.number().min(0).max(2).optional(),
  accents: z.array(z.string()).max(6).optional(),
});

export const Fact = z.object({
  claim: z.string().min(3),
  /** illustrative — условный пример (в кадре помечается), sourced — подтверждённый факт с источником. */
  kind: z.enum(['illustrative', 'sourced']),
  source: z.string().url().optional(),
});

export const Segment = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  role: z.enum(ROLES),
  mode: z.enum(MODES),
  /** Текст рассказчика (делится на предложения) или явные реплики lines. */
  text: z.string().optional(),
  lines: z.array(ExpertLine).optional(),
  accents: z.array(z.string()).default([]),
  /** Визуальные инструкции: поля сцены движка, времена — через cue (слова речи) или t (с от начала фрагмента). */
  visual: z.record(z.string(), z.unknown()).default({}),
  /** Действие без слов после речи фрагмента (реакция, штамп), с. */
  extra: z.number().min(0).max(4).default(0),
});

export const ExpertScript = z.object({
  schema: z.literal('expert-1'),
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(3).max(120),
  topic: z.string().min(3),
  audience: z.literal('employees').default('employees'),
  narrator: z.string().default('gennady'),
  cast: z.array(z.object({ id: z.string(), character: z.enum(CHARACTER_IDS as [string, ...string[]]) })).min(1),
  facts: z.array(Fact).default([]),
  triggers: z.array(z.string()).default([]),
  segments: z.array(Segment).min(4),
  /** Один основной призыв в финале (CF-03.3.3), тематический; «КАК» — только с запасным призывом. */
  cta: ExpertCta,
});

export type ExpertScriptT = z.infer<typeof ExpertScript>;
export type SegmentT = z.infer<typeof Segment>;

/**
 * Оценочная скорость речи при раскадровке (до озвучки), символов в секунду: темп Василия (≈ 14 симв./с)
 * с мягким ускорением до ×1,18, которое производство применяет, если текст не помещается в 60 с.
 * После озвучки все времена пересчитываются по фактической речи.
 */
export const DRAFT_CPS = 16.5;
const GAP = 0.16;
const LEAD = 0.06;
const TAIL = 0.15;

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function segmentLines(seg: SegmentT, narrator: string): { actor: string; text: string; pauseBefore?: number; accents?: string[] }[] {
  const base: z.infer<typeof ExpertLine>[] = seg.lines ?? splitSentences(seg.text ?? '').map((text) => ({ text }));
  return base.map((l) => {
    const acc = [...(l.accents ?? []), ...seg.accents].filter((a) => l.text.toLowerCase().includes(a.toLowerCase()));
    return { actor: l.actor ?? narrator, text: l.text, ...(l.pauseBefore ? { pauseBefore: l.pauseBefore } : {}), ...(acc.length ? { accents: [...new Set(acc)] } : {}) };
  });
}

export function wordCount(script: ExpertScriptT): number {
  return script.segments.flatMap((s) => segmentLines(s, script.narrator)).reduce((a, l) => a + l.text.split(/\s+/).filter((w) => /[a-zа-яё0-9]/i.test(w)).length, 0);
}

interface Laid {
  lines: { actor: string; text: string; t: number; d: number; pauseBefore?: number; accents?: string[] }[];
  duration: number;
}

function layout(seg: SegmentT, narrator: string): Laid {
  let cur = LEAD;
  const lines = segmentLines(seg, narrator).map((l, i) => {
    if (i > 0) cur += GAP;
    if (l.pauseBefore) cur += l.pauseBefore;
    const d = Math.max(0.6, [...l.text].length / DRAFT_CPS);
    const out = { ...l, t: Math.round(cur * 1000) / 1000, d: Math.round(d * 1000) / 1000 };
    cur += d;
    return out;
  });
  return { lines, duration: Math.round((cur + TAIL + seg.extra) * 1000) / 1000 };
}

/** Время слова речи внутри фрагмента: начало реплики + доля символов до слова. */
export function cueTime(laid: Laid, cue: string, segId: string): number {
  if (cue === '@start') return 0;
  if (cue === '@end') return laid.duration;
  // @cN — позиция символа в речи фрагмента (якоря ритма режиссёра)
  const pos = /^@c(\d+)$/.exec(cue);
  if (pos) {
    let n = Number(pos[1]);
    for (const l of laid.lines) {
      const len = [...l.text].length + 1;
      if (n < len) return Math.round((l.t + (n / len) * l.d) * 1000) / 1000;
      n -= len;
    }
    return laid.duration;
  }
  const [word, offRaw] = cue.split('+');
  const off = offRaw ? Number(offRaw) : 0;
  const needle = word!.trim().toLowerCase();
  for (const l of laid.lines) {
    const idx = l.text.toLowerCase().indexOf(needle);
    if (idx >= 0) return Math.round((l.t + (idx / Math.max(1, [...l.text].length)) * l.d + off) * 1000) / 1000;
  }
  // CF-07.1: привязка, пересекающая границу предложений (реплик), — технический дефект: ищем по сплошному тексту фрагмента,
  // а если и там нет, привязываемся к первому найденному слову привязки; время берётся по реплике, где слово звучит
  const at = (n: string): number | undefined => {
    let base = 0;
    const joined = laid.lines.map((l) => l.text).join(' ').toLowerCase();
    const i = joined.indexOf(n);
    if (i < 0) return undefined;
    for (const l of laid.lines) {
      const len = [...l.text].length;
      if (i < base + len + 1) return Math.round((l.t + (Math.max(0, i - base) / Math.max(1, len)) * l.d + off) * 1000) / 1000;
      base += len + 1;
    }
    return undefined;
  };
  const direct = at(needle.replace(/\s+/g, ' '));
  if (direct !== undefined) return direct;
  for (const w of needle.split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 2)) {
    const t = at(w);
    if (t !== undefined) return t;
  }
  throw new Error(`фрагмент ${segId}: в речи нет слов «${word}» для визуальной привязки`);
}

/** Рекурсивно заменяет { cue } на { t } (и { cueEnd } на { d }) во всех визуальных инструкциях. */
function resolveCues(v: unknown, laid: Laid, segId: string): unknown {
  if (Array.isArray(v)) return v.map((x) => resolveCues(x, laid, segId));
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) if (k !== 'cue' && k !== 'cueEnd' && k !== 'doneCue') o[k] = resolveCues(val, laid, segId);
    const src = v as Record<string, unknown>;
    if (typeof src.cue === 'string') o.t = Math.min(laid.duration, cueTime(laid, src.cue, segId));
    if (typeof src.doneCue === 'string') o.done = Math.min(laid.duration, cueTime(laid, src.doneCue, segId));
    if (typeof src.cueEnd === 'string') o.d = Math.max(0.2, cueTime(laid, src.cueEnd, segId) - (o.t as number));
    return o;
  }
  return v;
}

/** Минимум и максимум финала с призывом, с. */
export const CTA_SCENE = { min: 4, max: 7, hold: 1.1 } as const;

/**
 * Финальная сцена с призывом: Геннадий обращается к зрителю, рядом — крупная надпись; строки появляются на словах
 * речи, ключевое действие красным. Фон контрастирует с предыдущей сценой. Субтитры скрыты — надпись и есть текст.
 */
export function ctaSegment(spec: CtaSpecT, prevDark: boolean): SegmentT {
  const speech = [...spec.say].length / DRAFT_CPS;
  const extra = Math.max(CTA_SCENE.hold, CTA_SCENE.min + 0.2 - speech - LEAD - TAIL);
  const accentCue = spec.headline.find((h) => h.accent)!;
  return Segment.parse({
    id: 'cta',
    role: 'cta',
    mode: 'cta',
    text: spec.say,
    extra: Math.min(extra, 4),
    visual: {
      location: prevDark ? 'studio' : 'studioDark',
      transitionIn: 'zoom',
      camera: [{ t: 0, zoom: 1 }, { cue: accentCue.cue ?? accentCue.text, zoom: 1.04, x: 560 }],
      actors: [
        {
          ref: 'gennady',
          track: [
            { t: 0, x: 250, y: 1720, scale: 0.64, emotion: 'confident', pose: 'explain', lookX: 0, headTurn: 0 },
            { cue: accentCue.cue ?? accentCue.text, pose: 'point', emotion: 'pleased', pop: true },
            // после последней строки — ухмылка в камеру: акцент, пока зритель дочитывает надпись
            { cue: `${(spec.headline.at(-1)!.cue ?? spec.headline.at(-1)!.text)}+1.2`, emotion: 'sarcastic', pose: 'explain' },
          ],
        },
      ],
      blocks: [
        {
          id: 'cta',
          type: 'callout',
          t: 0,
          x: 540,
          y: 700,
          w: 960,
          h: 760,
          hideSubtitles: true,
          items: spec.headline.map((h, i) => ({ cue: h.cue ?? h.text, text: h.text, accent: h.accent, ...(i === 0 ? { icon: CTA_ICON[spec.type] } : {}) })),
        },
      ],
    },
  });
}

/**
 * CF-06.2: отдельная безопасная зона субтитров. Камера в сценах с героями сдвигается так, что ступни стоят на y≈1330 экрана,
 * а полоса 1370–1540 (над интерфейсом Reels/Shorts) свободна: субтитры лежат на полу и не закрывают тело героя.
 * Героям при этом уменьшается масштаб, чтобы голова не уходила под верхние плашки. Применяется один раз, при раскадровке.
 */
export const STAGE_SHIFT = 270;
export const STAGE_SCALE = 0.88;

type Track = Record<string, unknown>[];
export function applyStage(visual: Record<string, unknown>): Record<string, unknown> {
  const actors = visual.actors as { track?: Track }[] | undefined;
  if (!actors?.length) return visual;
  // сцена, где субтитры скрыты (призыв, крупная надпись), полосы не требует: герой стоит под графикой
  if ((visual.blocks as { hideSubtitles?: boolean }[] | undefined)?.some((b) => b.hideSubtitles)) return visual;
  const cam = ((visual.camera as Track | undefined)?.length ? (visual.camera as Track) : [{ t: 0, zoom: 1 }]).map((c) => ({ ...c, y: (typeof c.y === 'number' ? c.y : 960) + STAGE_SHIFT }));
  return {
    ...visual,
    camera: cam,
    actors: actors.map((a) => ({ ...a, track: a.track?.map((k) => (typeof k.scale === 'number' ? { ...k, scale: Math.round(k.scale * STAGE_SCALE * 1000) / 1000 } : k)) })),
  };
}

/** Раскадровка: экспертный сценарий → эпизод движка (одна сцена на смысловой фрагмент + финал с призывом). */
/** direct=true — режиссёр кадров CF-07.3 (ведущий крупно, графика рядом, реакции); без него — прежняя раскладка (старые сценарии и эталоны). */
export function compileExpert(script: ExpertScriptT, ctx: CtaContext = SAFE_CTA_CONTEXT, opts: { direct?: boolean } = {}): EpisodeT {
  const cta = resolveExpertCta(script.cta, ctx);
  const lastVisual = script.segments.at(-1)!.visual as { location?: string; lighting?: string };
  const prevDark = lastVisual.location === 'studioDark' || lastVisual.lighting === 'night';
  const segments = [...script.segments, ctaSegment(cta.spec, prevDark)];
  const shots = chooseShots(segments.map((s) => s.mode));
  const direct = opts.direct === true;
  const first = script.cast[0];
  const lead = typeof first === 'string' ? first : (first?.id ?? 'gennady');
  const scenes = segments.map((seg, i) => {
    const laid = layout(seg, script.narrator);
    const visual = resolveCues(seg.visual, laid, seg.id) as Record<string, unknown>;
    const hidden = (visual.blocks as { hideSubtitles?: boolean }[] | undefined)?.some((b) => b.hideSubtitles);
    const base = { duration: laid.duration, location: 'studio', camera: [{ t: 0, zoom: 1, x: 540, y: 960 }], ...visual };
    const staged = direct && hidden && seg.mode === 'cta' ? directCta(visual) : !direct || hidden || shots[i] === 'story' ? applyStage(visual) : applyShot(base as never, shots[i]!, lead);
    return {
      id: `${String(i + 1).padStart(2, '0')}-${seg.id}`,
      duration: laid.duration,
      location: 'studio',
      camera: [{ t: 0, zoom: 1, x: 540, y: 960 }],
      ...staged,
      mode: seg.mode,
      lines: laid.lines,
    };
  });
  return parseEpisode({
    schemaVersion: EPISODE_SCHEMA_VERSION,
    style: STYLE_ID,
    id: script.id,
    title: script.title,
    version: 'v1',
    kind: 'expert',
    narrator: script.narrator,
    cast: script.cast,
    subtitles: { enabled: true, style: 'expert' },
    strategy: { audience: 'employees', triggers: script.triggers, gennadyWithinSec: 3 },
    scenes,
    // призыв — озвученная сцена, отдельная плашка финала не нужна
    cta: { enabled: false },
    finale: { type: cta.spec.type, usedFallback: cta.usedFallback, ...(cta.reason ? { reason: cta.reason } : {}) },
  });
}

export interface ExpertCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  words: number;
  chars: number;
  estimatedSec: number;
  modeShare: Record<string, number>;
}

// границы слов вручную: \b в JS не работает с кириллицей («Попроси» не должно совпадать с «опрос»)
const RESEARCH = /(?<![а-яё])(исследовани|статистик|по данным|учён(ые|ых|ым|ыми)(?![а-яё])|доказан|опрос(?!и)|согласно отчёт)/i;
/** Обещания, которые нельзя давать: рост зарплаты, повышение, сохранение работы. Отрицание «не гарантирует» допустимо. */
const PROMISE = /(?<!не\s)(гарантир\S*|обеспеч\S*|точно получишь|обязательно получишь)\s+(\S+\s+)?(повышени|рост|прибав|зарплат|сохранени|должност)/i;

/** Редакторская проверка экспертного текста до раскадровки и озвучки. */
export function checkExpertScript(script: ExpertScriptT, cps = 14, ctaContext = SAFE_CTA_CONTEXT): ExpertCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const lines = script.segments.flatMap((s) => segmentLines(s, script.narrator));
  const text = lines.map((l) => l.text).join(' ');
  const words = wordCount(script);
  const chars = [...text].length;
  // CF-07.1: допустимость определяет длительность (25–90 с), а не число слов; слова — только защита от пустого текста
  if (words < 25) errors.push(`${words} слов — слишком мало для связного ролика`);
  const estimatedSec = chars / cps + lines.length * GAP + lines.reduce((a, l) => a + (l.pauseBefore ?? 0), 0) + script.segments.length * (LEAD + 0.1);
  for (const [re, what] of FORBIDDEN_IN_VIDEO) if (re.test(text)) errors.push(`в тексте нельзя упоминать ${what}`);
  if (PROMISE.test(text)) errors.push('в тексте обещание роста зарплаты, повышения или сохранения работы');
  if (RESEARCH.test(text) && !script.facts.some((f) => f.kind === 'sourced' && f.source)) errors.push('ссылка на исследование или статистику без подтверждённого источника (facts.kind = sourced, source)');
  if (script.facts.some((f) => f.kind === 'illustrative')) {
    const hasNote = script.segments.some((s) => JSON.stringify(s.visual).match(/"type":"note"[^}]*услов/));
    if (!hasNote) errors.push('условные цифры не помечены в кадре (блок note «цифры условные»)');
  }
  if (script.segments[0]!.role !== 'hook') errors.push('первый фрагмент должен быть хуком');
  if (script.segments.some((s) => s.role === 'cta' || s.mode === 'cta')) errors.push('призыв задаётся в поле cta, а не отдельным фрагментом (в ролике один призыв)');
  errors.push(...checkExpertCta(script.cta));
  const activeCta = resolveExpertCta(script.cta, ctaContext).spec;
  const ctaChars = [...(activeCta ?? script.cta.primary).say].length;
  const ctaSec = Math.max(CTA_SCENE.min, ctaChars / cps + CTA_SCENE.hold + LEAD + TAIL);
  if (ctaSec > CTA_SCENE.max) errors.push(`финал с призывом ≈ ${ctaSec.toFixed(1)} с — нужно 4–7 с`);
  const speechSec = chars / cps;
  const fixedSec = estimatedSec - speechSec + ctaSec;
  const totalSec = speechSec + fixedSec;
  // речь можно мягко ускорить до ×1,18 только если иначе не помещается в предел формата; ради формальной длительности речь не меняется
  if (totalSec < EXPERT_DURATION_RANGE.min - 0.5) errors.push(`ролик ≈ ${totalSec.toFixed(1)} с — короче допустимых ${EXPERT_DURATION_RANGE.min} с`);
  else if (speechSec / 1.18 + fixedSec > EXPERT_DURATION_RANGE.max) errors.push(`текст с финалом ≈ ${totalSec.toFixed(0)} с не помещается в ${EXPERT_DURATION_RANGE.max} с даже с ускорением ×1,18 — сократите речь минимум на ${Math.ceil((speechSec / 1.18 + fixedSec - EXPERT_DURATION_RANGE.max) * cps * 1.18)} символов`);
  else if (totalSec > EXPERT_DURATION_RANGE.max) warnings.push(`по расчётному темпу ${cps} симв./с ролик ≈ ${totalSec.toFixed(0)} с — понадобится ускорение речи ×${(speechSec / (EXPERT_DURATION_RANGE.max - fixedSec)).toFixed(2)}`);
  if (totalSec >= EXPERT_DURATION_RANGE.min - 0.5 && (totalSec < EXPERT_DURATION_RECOMMENDED.min || totalSec > EXPERT_DURATION_RECOMMENDED.max)) warnings.push(`ролик ≈ ${totalSec.toFixed(0)} с — вне рекомендуемых ${EXPERT_DURATION_RECOMMENDED.min}–${EXPERT_DURATION_RECOMMENDED.max} с (допустимо ${EXPERT_DURATION_RANGE.min}–${EXPERT_DURATION_RANGE.max})`);
  for (const r of ['problem', 'practice', 'conclusion'] as const) if (!script.segments.some((s) => s.role === r)) errors.push(`нет фрагмента «${r}»`);
  // доля режимов по оценке длительности
  const dur: Record<string, number> = {};
  let total = 0;
  for (const s of script.segments) {
    const d = segmentLines(s, script.narrator).reduce((a, l) => a + [...l.text].length / cps, 0) + s.extra;
    dur[s.mode] = (dur[s.mode] ?? 0) + d;
    total += d;
  }
  const modeShare = Object.fromEntries(Object.entries(dur).map(([k, v]) => [k, Math.round((v / total) * 100)]));
  if (Object.keys(dur).length < 4) errors.push(`используется ${Object.keys(dur).length} режима визуализации — нужно не меньше 4`);
  if ((modeShare.story ?? 0) > 35) warnings.push(`сюжетные сценки ≈ ${modeShare.story} % — ориентир 20–30 %`);
  const narr = script.cast.find((c) => c.id === script.narrator);
  if (!narr || narr.character !== 'gennady') errors.push('рассказчик — Геннадий');
  // визуальные привязки должны ссылаться на звучащие слова
  for (const s of script.segments) {
    try {
      resolveCues(s.visual, layout(s, script.narrator), s.id);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return { ok: errors.length === 0, errors, warnings, words, chars, estimatedSec: Math.round(totalSec * 10) / 10, modeShare };
}
