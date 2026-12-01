import { z } from 'zod';
import { CHARACTER_IDS } from '../video/characters/specs.js';
import { STYLE_ID } from '../video/style/tokens.js';
import { EPISODE_SCHEMA_VERSION, type EpisodeT, parseEpisode } from '../video/engine/schema.js';
import { FORBIDDEN_IN_VIDEO } from '../video/engine/validate.js';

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

export const MODES = ['presenter', 'infographic', 'demonstration', 'instruction', 'story', 'typography'] as const;
export const ROLES = ['hook', 'problem', 'cause', 'practice', 'conclusion', 'joke'] as const;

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
  cta: z.record(z.string(), z.unknown()).default({}),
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
  const [word, offRaw] = cue.split('+');
  const off = offRaw ? Number(offRaw) : 0;
  const needle = word!.trim().toLowerCase();
  for (const l of laid.lines) {
    const idx = l.text.toLowerCase().indexOf(needle);
    if (idx >= 0) return Math.round((l.t + (idx / Math.max(1, [...l.text].length)) * l.d + off) * 1000) / 1000;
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

/** Раскадровка: экспертный сценарий → эпизод движка (одна сцена на смысловой фрагмент). */
export function compileExpert(script: ExpertScriptT): EpisodeT {
  const scenes = script.segments.map((seg, i) => {
    const laid = layout(seg, script.narrator);
    const visual = resolveCues(seg.visual, laid, seg.id) as Record<string, unknown>;
    return {
      id: `${String(i + 1).padStart(2, '0')}-${seg.id}`,
      duration: laid.duration,
      location: 'studio',
      camera: [{ t: 0, zoom: 1, x: 540, y: 960 }],
      ...visual,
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
    cta: { layout: 'overlay', duration: 2, ...script.cta },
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

const RESEARCH = /исследовани|статистик|по данным|учён|доказан|опрос|согласно отчёт/i;
/** Обещания, которые нельзя давать: рост зарплаты, повышение, сохранение работы. Отрицание «не гарантирует» допустимо. */
const PROMISE = /(?<!не\s)(гарантир\S*|обеспеч\S*|точно получишь|обязательно получишь)\s+(\S+\s+)?(повышени|рост|прибав|зарплат|сохранени|должност)/i;

/** Редакторская проверка экспертного текста до раскадровки и озвучки. */
export function checkExpertScript(script: ExpertScriptT, cps = 14): ExpertCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const lines = script.segments.flatMap((s) => segmentLines(s, script.narrator));
  const text = lines.map((l) => l.text).join(' ');
  const words = wordCount(script);
  const chars = [...text].length;
  if (words < 80 || words > 160) errors.push(`${words} слов — вне допустимых 80–160`);
  else if (words < 100 || words > 130) warnings.push(`${words} слов — ориентир 100–130`);
  const estimatedSec = chars / cps + lines.length * GAP + lines.reduce((a, l) => a + (l.pauseBefore ?? 0), 0) + script.segments.length * (LEAD + 0.1);
  for (const [re, what] of FORBIDDEN_IN_VIDEO) if (re.test(text)) errors.push(`в тексте нельзя упоминать ${what}`);
  if (PROMISE.test(text)) errors.push('в тексте обещание роста зарплаты, повышения или сохранения работы');
  if (RESEARCH.test(text) && !script.facts.some((f) => f.kind === 'sourced' && f.source)) errors.push('ссылка на исследование или статистику без подтверждённого источника (facts.kind = sourced, source)');
  if (script.facts.some((f) => f.kind === 'illustrative')) {
    const hasNote = script.segments.some((s) => JSON.stringify(s.visual).match(/"type":"note"[^}]*услов/));
    if (!hasNote) errors.push('условные цифры не помечены в кадре (блок note «цифры условные»)');
  }
  if (script.segments[0]!.role !== 'hook') errors.push('первый фрагмент должен быть хуком');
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
  return { ok: errors.length === 0, errors, warnings, words, chars, estimatedSec: Math.round(estimatedSec * 10) / 10, modeShare };
}
