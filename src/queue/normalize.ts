import { createHash } from 'node:crypto';
import type { Env } from '../config/env.js';
import { validateExpert } from '../editorial/library.js';
import { ExpertPlanZ, type ExpertPlan } from '../expert/plan.js';
import { splitSentences } from '../expert/script.js';
import { clampToSchema, fitString, SPOKEN_KEYS } from '../generator/sanitize.js';
import { scriptQuality } from '../generator/quality.js';
import type { ImportStoryboard } from './schema.js';

/**
 * CF-07: приведение внешнего сценария к плану движка.
 *
 * Два класса проблем разделены явно:
 *  - ТЕХНИЧЕСКАЯ КОМПОНОВКА (метки ролей и режимов, привязки к словам, элементы графики, длины подписей, число и размер
 *    фрагментов) — исправляется детерминированно и записывается в «правки»; сценарий из-за неё не отклоняется;
 *  - СОДЕРЖАНИЕ (текст озвучки, объём и длительность, призыв, достоверность, контентная политика) — автоматически не
 *    меняется; при нарушении сценарий не принимается, причина названа точно (что, где и как исправить).
 * Произносимый текст (text, say) не изменяется никогда: допускается только разбиение/склейка соседних фрагментов по
 * границам предложений — слова и порядок слов сохраняются.
 */

export interface Reason {
  code: 'schema' | 'structure' | 'content' | 'policy' | 'cta' | 'duration' | 'honesty' | 'duplicate' | 'adaptation' | 'technical';
  message: string;
  where?: string;
  hint?: string;
}

export interface Normalized {
  plan: ExpertPlan;
  /** Автоматические технические правки (текст озвучки не затронут). */
  repairs: string[];
  /** Замечания, не блокирующие производство (редакторские рекомендации). */
  warnings: string[];
  fingerprint: string;
  words: number;
  durationSec: number;
}

export type NormalizeResult = ({ ok: true } & Normalized) | { ok: false; reasons: Reason[]; repairs: string[] };

type Seg = {
  role?: string;
  mode?: string;
  text: string;
  accents: string[];
  pauseBefore: number | null;
  visual: { kind?: string; headline: string | null; items: Item[]; number: { from: number; to: number; prefix: string; suffix: string; label: string } | null; location: string | null; cast: string[]; emotion: string };
  gag: { type: string; cue: string | null; text: string | null } | null;
};
type Item = { text: string | null; label: string | null; icon: string | null; value: number | null; cue: string | null; accent: boolean };

const KIND_MODE: Record<string, string> = { headline: 'typography', icons: 'infographic', flow: 'infographic', bars: 'infographic', beforeAfter: 'infographic', bigNumber: 'infographic', timer: 'infographic', steps: 'instruction', checklist: 'instruction', aiChat: 'demonstration', card: 'presenter', scene: 'story' };
const ROLE_MODE: Record<string, string> = { hook: 'presenter', problem: 'infographic', cause: 'infographic', practice: 'instruction', conclusion: 'typography', joke: 'story' };
const MODE_KIND: Record<string, string> = { presenter: 'card', infographic: 'icons', demonstration: 'aiChat', instruction: 'steps', story: 'scene', typography: 'headline' };
const NEEDS_ITEMS = new Set(['flow', 'icons', 'beforeAfter', 'checklist', 'aiChat', 'steps']);
const ROTATION = ['infographic', 'instruction', 'demonstration', 'typography', 'presenter'];

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
/** Отпечаток для защиты от повторов: только слова озвучки (регистр, пунктуация и разбиение на фрагменты не влияют). */
export function spokenFingerprint(plan: ExpertPlan): string {
  return createHash('sha256').update(norm(plan.segments.map((s) => s.text).join(' ') + ' ' + plan.cta.primary.say)).digest('hex');
}
export function spokenWords(text: string): string[] {
  return norm(text).split(' ').filter(Boolean);
}

function pack(sentences: string[], max: number): string[] | undefined {
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if ([...s].length > max) return undefined;
    if (!cur) cur = s;
    else if ([...cur].length + 1 + [...s].length <= max) cur += ` ${s}`;
    else {
      out.push(cur);
      cur = s;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const cutPhrase = (t: string, n: number) => fitString(t.replace(/[.!?…]+$/, ''), n);

function deriveItems(kind: string, text: string): Item[] {
  const sents = splitSentences(text);
  const parts = (sents.length >= 2 ? sents : text.split(/[,;:—]\s+/)).map((s) => s.trim()).filter((s) => s.length > 2).slice(0, kind === 'aiChat' ? 2 : 4);
  if (kind === 'aiChat') {
    const [q, a] = parts.length >= 2 ? parts : [parts[0] ?? text, parts[0] ?? text];
    return [
      { text: cutPhrase(q!, 90), label: 'Ты', icon: null, value: null, cue: null, accent: false },
      { text: cutPhrase(a!, 90), label: 'ИИ', icon: null, value: null, cue: null, accent: true },
    ];
  }
  const list = parts.length ? parts : [text];
  return list.map((p, i) => ({ text: cutPhrase(p, kind === 'steps' || kind === 'checklist' ? 60 : 36), label: null, icon: null, value: null, cue: null, accent: i === list.length - 1 && kind === 'flow' }));
}

/** Привязка к речи: слово из текста, если оно есть, иначе якорь по позиции символа (всегда разрешается движком). */
function anchor(text: string, cue: string | null | undefined, i: number, k: number): string {
  if (cue && text.toLowerCase().includes(cue.trim().toLowerCase()) && cue.trim().length > 0) return cue.trim();
  const len = [...text].length;
  return `@c${Math.max(0, Math.min(len - 1, Math.floor((len * (i + 0.4)) / Math.max(1, k))))}`;
}

function toSeg(s: ImportStoryboard['segments'][number]): Seg {
  const v = s.visual ?? {};
  return {
    role: s.role,
    mode: s.mode,
    text: s.text.replace(/\s+/g, ' ').trim(),
    accents: s.accents ?? [],
    pauseBefore: s.pauseBefore ?? null,
    visual: {
      kind: v.kind,
      headline: v.headline ?? null,
      items: (v.items ?? []).map((it) => ({ text: it.text ?? null, label: it.label ?? null, icon: it.icon ?? null, value: it.value ?? null, cue: it.cue ?? null, accent: !!it.accent })),
      number: v.number ? { from: v.number.from, to: v.number.to, prefix: v.number.prefix ?? '', suffix: v.number.suffix ?? '', label: v.number.label ?? '' } : null,
      location: v.location ?? null,
      cast: (v.cast ?? []).slice(0, 1),
      emotion: v.emotion ?? 'neutral',
    },
    gag: s.gag ? { type: s.gag.type, cue: s.gag.cue ?? null, text: s.gag.text ?? null } : null,
  };
}

export function normalizeStoryboard(env: Env, raw: ImportStoryboard): NormalizeResult {
  const repairs: string[] = [];
  const reasons: Reason[] = [];
  let segs = raw.segments.map(toSeg);
  segs.forEach((s, i) => {
    if (s.text.length < 3) reasons.push({ code: 'content', where: `segments[${i}].text`, message: `фрагмент ${i + 1}: пустой или слишком короткий текст озвучки`, hint: 'Укажите текст, который произнесёт Геннадий' });
  });
  if (reasons.length) return { ok: false, reasons, repairs };

  // --- размер фрагментов: длинный делится по предложениям (слова не меняются)
  const split: Seg[] = [];
  segs.forEach((s, i) => {
    if ([...s.text].length <= 260) return void split.push(s);
    const parts = pack(splitSentences(s.text), 260);
    if (!parts) {
      reasons.push({ code: 'structure', where: `segments[${i}].text`, message: `фрагмент ${i + 1}: одно предложение длиннее 260 символов — его нельзя разбить автоматически, не меняя текст`, hint: 'Разделите предложение точкой, запятой не обойтись: движку нужны границы предложений' });
      return;
    }
    repairs.push(`фрагмент ${i + 1} длиннее 260 символов разбит на ${parts.length} по границам предложений`);
    parts.forEach((p, k) => split.push(k === 0 ? { ...s, text: p } : { ...s, text: p, role: s.role === 'hook' ? 'problem' : s.role, mode: undefined, accents: [], gag: null, visual: { ...s.visual, kind: undefined, headline: null, items: [], number: null }, pauseBefore: null }));
  });
  if (reasons.length) return { ok: false, reasons, repairs };
  segs = split;

  // --- число фрагментов: 6–12
  while (segs.length > 12) {
    let best = -1;
    let bestLen = Infinity;
    for (let i = 1; i < segs.length; i++) {
      const len = [...segs[i - 1]!.text].length + 1 + [...segs[i]!.text].length;
      if (len <= 260 && len < bestLen && segs[i]!.role !== 'hook') {
        best = i;
        bestLen = len;
      }
    }
    if (best < 0) break;
    const a = segs[best - 1]!;
    const b = segs[best]!;
    repairs.push(`соседние фрагменты ${best} и ${best + 1} объединены (в пакете больше 12 фрагментов)`);
    segs.splice(best - 1, 2, { ...a, text: `${a.text} ${b.text}`, accents: [...a.accents, ...b.accents].slice(0, 4), gag: a.gag ?? b.gag, visual: { ...a.visual, items: [...a.visual.items, ...b.visual.items].slice(0, 6) } });
  }
  while (segs.length < 6) {
    let idx = -1;
    let most = 1;
    segs.forEach((s, i) => {
      const n = splitSentences(s.text).length;
      if (n > most) {
        most = n;
        idx = i;
      }
    });
    if (idx < 0) break;
    const s = segs[idx]!;
    const sents = splitSentences(s.text);
    const half = Math.ceil(sents.length / 2);
    repairs.push(`фрагмент ${idx + 1} разделён на два по границе предложений (нужно не меньше 6 фрагментов)`);
    segs.splice(idx, 1, { ...s, text: sents.slice(0, half).join(' ') }, { ...s, text: sents.slice(half).join(' '), role: undefined, mode: undefined, accents: [], gag: null, visual: { ...s.visual, kind: undefined, headline: null, items: [], number: null }, pauseBefore: null });
  }
  if (segs.length < 6 || segs.length > 12) {
    return { ok: false, repairs, reasons: [{ code: 'structure', message: `нужно 6–12 смысловых фрагментов озвучки, получилось ${segs.length}`, hint: segs.length < 6 ? 'Добавьте фрагменты или предложения: один фрагмент — одна мысль в 1–3 предложения' : 'Объедините близкие по смыслу фрагменты' }] };
  }

  // --- роли: недостающие назначаются по порядку (метки, текст не меняется)
  const n = segs.length;
  const hasRole = (r: string) => segs.some((s) => s.role === r);
  const auto = (i: number): string => (i === 0 ? 'hook' : i === 1 ? 'problem' : i === n - 1 ? 'conclusion' : i >= n - 3 ? 'practice' : 'cause');
  let relabeled = 0;
  segs.forEach((s, i) => {
    if (!s.role) {
      s.role = auto(i);
      relabeled++;
    }
  });
  if (segs[0]!.role !== 'hook') {
    segs[0]!.role = 'hook';
    relabeled++;
  }
  for (const [r, at] of [['problem', 1], ['practice', n - 2], ['conclusion', n - 1]] as const) {
    if (!hasRole(r)) {
      segs[at]!.role = r;
      relabeled++;
    }
  }
  if (relabeled) repairs.push(`роли фрагментов назначены автоматически по порядку (${relabeled})`);

  // --- режимы и графика
  segs.forEach((s) => {
    const v = s.visual;
    if (!s.mode) s.mode = v.kind ? KIND_MODE[v.kind] ?? ROLE_MODE[s.role!] : ROLE_MODE[s.role!] ?? 'presenter';
    if (!v.kind) v.kind = MODE_KIND[s.mode!] ?? 'card';
  });
  const distinct = () => new Set(segs.map((s) => s.mode)).size;
  if (distinct() < 4) {
    const counts = new Map<string, number>();
    segs.forEach((s) => counts.set(s.mode!, (counts.get(s.mode!) ?? 0) + 1));
    let r = 0;
    for (let i = 1; i < segs.length - 1 && distinct() < 4; i++) {
      const s = segs[i]!;
      if ((counts.get(s.mode!) ?? 0) < 2 || s.mode === 'story') continue;
      const have = new Set(segs.map((x) => x.mode));
      const next = ROTATION.filter((m) => !have.has(m))[r % Math.max(1, ROTATION.filter((m) => !have.has(m)).length)];
      if (!next) break;
      counts.set(s.mode!, (counts.get(s.mode!) ?? 1) - 1);
      s.mode = next;
      s.visual.kind = MODE_KIND[next];
      s.visual.items = [];
      s.visual.number = null;
      r++;
    }
    repairs.push('режимы визуализации разнообразены автоматически (нужно не меньше 4 разных)');
  }
  segs.forEach((s, i) => {
    const v = s.visual;
    // графика, которой нечем наполнить, заменяется ближайшей безопасной без потери смысла
    if ((v.kind === 'bigNumber' || v.kind === 'timer') && !v.number) {
      v.kind = MODE_KIND[s.mode!] ?? 'card';
      repairs.push(`фрагмент ${i + 1}: графика «${v.kind}» без числа заменена шаблоном по режиму`);
    }
    if (v.kind === 'bars' && !v.items.some((it) => it.value !== null)) v.kind = 'icons';
    // режимы с жёсткими шаблонами: допустимый вид графики подбирается автоматически
    if (s.mode === 'instruction' && v.kind !== 'steps' && v.kind !== 'checklist') v.kind = 'steps';
    if (s.mode === 'demonstration' && v.kind !== 'aiChat' && v.kind !== 'card') v.kind = 'aiChat';
    if (s.mode === 'infographic' && (v.kind === 'headline' || v.kind === 'scene' || v.kind === 'card')) v.kind = 'icons';
    if (NEEDS_ITEMS.has(v.kind!) && !v.items.length) {
      v.items = deriveItems(v.kind!, s.text);
      repairs.push(`фрагмент ${i + 1}: элементы графики «${v.kind}» подобраны из текста озвучки`);
    }
    if (s.mode === 'story' && !v.location) v.location = 'cabinet';
    v.items = v.items.slice(0, 6);
    // привязки к словам: недостающие и ненайденные заменяются якорями по позиции в речи
    let fixed = 0;
    v.items.forEach((it, k) => {
      const c = anchor(s.text, it.cue, k, v.items.length);
      if (c !== it.cue) fixed++;
      it.cue = c;
    });
    if (s.gag) {
      const c = anchor(s.text, s.gag.cue, 1, 2);
      if (c !== s.gag.cue) fixed++;
      s.gag.cue = c;
    }
    if (fixed) repairs.push(`фрагмент ${i + 1}: привязки к словам речи расставлены автоматически (${fixed})`);
    const low = s.text.toLowerCase();
    s.accents = s.accents.filter((a) => a && low.includes(a.toLowerCase())).slice(0, 4);
  });
  // гэги: в ролике их 2–4; лишние снимаются с конца (это украшение, не содержание)
  let gags = 0;
  segs.forEach((s) => {
    if (s.gag && ++gags > 4) {
      s.gag = null;
      if (gags === 5) repairs.push('гипербол больше четырёх — лишние сняты');
    }
  });

  // --- призыв: текст не меняется; технические поля достраиваются
  const ctaIn = 'primary' in raw.cta ? raw.cta : { primary: raw.cta, fallback: null };
  const ctaOne = (c: NonNullable<typeof ctaIn.primary>) => {
    const lines = c.headline.map((h) => (typeof h === 'string' ? { text: h, cue: '', accent: false } : { text: h.text, cue: h.cue ?? '', accent: !!h.accent }));
    const say = c.say.replace(/\s+/g, ' ').trim();
    const sayLow = say.toLowerCase();
    const len = [...say].length;
    let prev = -10;
    // привязки надписей к речи: слово из текста, если оно стоит в первой половине и после предыдущей строки; иначе позиция по доле речи
    // (так надписи не сбиваются в конец ролика и между акцентами нет «мёртвых» пауз)
    const out = lines.slice(0, 3).map((l, k) => {
      const text = fitString(l.text, 28);
      const w = norm(text).split(' ').find((x) => x.length > 2);
      const pos = (word: string | undefined) => (word ? sayLow.indexOf(word.toLowerCase()) : -1);
      const ok = (p: number) => p >= 0 && p <= len * 0.5 && p > prev + 6;
      const byCue = l.cue && ok(pos(l.cue)) ? l.cue : undefined;
      const byWord = !byCue && w && ok(pos(w)) ? w : undefined;
      // слово речи около нужной доли текста (привязка надписей к словам обязательна: к позиции символа она не допускается)
      const target = Math.max(prev + 8, Math.round(len * [0.02, 0.28, 0.5][k]!));
      const near = [...say.matchAll(/[\p{L}\p{N}-]{3,}/gu)].find((m) => m.index! >= target);
      const found = byCue ?? byWord ?? near?.[0] ?? [...say.matchAll(/[\p{L}\p{N}-]{3,}/gu)].at(-1)?.[0] ?? say.slice(0, 5);
      prev = pos(found);
      return { text, cue: found, accent: l.accent };
    });
    const first = out.findIndex((l) => l.accent);
    out.forEach((l, i) => (l.accent = first >= 0 ? i === first : i === out.length - 1));
    return { type: c.type, say, headline: out };
  };
  const cta = { primary: ctaOne(ctaIn.primary), fallback: ctaIn.fallback ? ctaOne(ctaIn.fallback) : null };

  // --- описания, метаданные
  const desc = (p: ImportStoryboard['descriptions']['youtube']) => ({ title: p.title, description: p.description, takeaway: p.takeaway ?? fitString(p.description, 300), hashtags: p.hashtags?.length ? p.hashtags : ['#офис', '#ИИ', '#работа'] });
  if (!raw.descriptions.youtube.hashtags?.length || !raw.descriptions.instagram.hashtags?.length) repairs.push('хештеги по умолчанию добавлены (#офис #ИИ #работа)');
  const concl = segs.find((s) => s.role === 'conclusion')!.text;
  const candidate = {
    title: raw.title.trim(),
    topic: raw.topic?.trim() || raw.title.trim(),
    takeaway: raw.takeaway?.trim() || fitString(concl, 300),
    triggers: raw.triggers?.length ? raw.triggers : [raw.topic?.trim() || raw.title.trim()],
    facts: (raw.facts ?? []).map((f) => ({ claim: f.claim, kind: f.kind, source: f.source ?? null })),
    segments: segs.map((s) => ({ role: s.role, mode: s.mode, text: s.text, accents: s.accents, pauseBefore: s.pauseBefore, visual: { ...s.visual, kind: s.visual.kind }, gag: s.gag })),
    cta,
    descriptions: { youtube: desc(raw.descriptions.youtube), instagram: desc(raw.descriptions.instagram) },
  };

  // --- ограничения длины непроизносимых полей (подписи, заголовки графики) — без потери цифр; текст озвучки не трогается
  const clamped = clampToSchema(ExpertPlanZ, candidate, '', [], SPOKEN_KEYS);
  if (clamped.repairs.length) repairs.push(`подписи и заголовки графики сокращены по лимитам (${clamped.repairs.length})`);
  const parsed = ExpertPlanZ.safeParse(clamped.value);
  if (!parsed.success) {
    return { ok: false, repairs, reasons: parsed.error.issues.slice(0, 6).map((i) => issueReason(i.path.join('.'), i.message)) };
  }
  const plan = parsed.data;
  const v = validateExpert(env, plan, 'import', 1);
  const errors = v.errors ?? [];
  if (errors.length) return { ok: false, repairs, reasons: errors.map(classify) };
  // содержательные ворота: достоверность и политика блокируют; редакторские рекомендации — замечания
  const q = scriptQuality(plan, { durationAlreadyChecked: true });
  const SOFT = /слабый хук|хук длиннее|хук пуст|проблема названа слишком общо|практическое решение не конкретно/;
  const hard = q.filter((m) => !SOFT.test(m));
  if (hard.length) return { ok: false, repairs, reasons: hard.map(classify) };
  const warnings = [...q.filter((m) => SOFT.test(m)), ...(v.version?.validation.warnings ?? [])];
  const words = plan.segments.reduce((a, s) => a + spokenWords(s.text).length, 0);
  const estimated = v.version?.episode ? episodeSeconds(v.version.episode) : 0;
  return { ok: true, plan, repairs, warnings, fingerprint: spokenFingerprint(plan), words, durationSec: estimated };
}

function episodeSeconds(ep: { scenes: { duration: number }[]; cta?: { enabled: boolean; duration: number } }): number {
  const d = ep.scenes.reduce((a, s) => a + s.duration, 0) + (ep.cta?.enabled ? ep.cta.duration : 0);
  return Math.round(d * 10) / 10;
}

function issueReason(path: string, message: string): Reason {
  return { code: 'schema', where: path, message: `${path || 'сценарий'}: ${message}`, hint: 'Проверьте поле по JSON Schema пакета' };
}

export function classify(message: string): Reason {
  if (/нельзя упоминать|обещание|ссылка на исследование|источник|цифры не помечены|условные цифры/i.test(message)) {
    return { code: /источник|исследование/.test(message) ? 'honesty' : 'policy', message, hint: 'Уберите обещание/упоминание или добавьте проверяемый источник (facts.kind=sourced, source=https://…); условные цифры помечаются kind=illustrative' };
  }
  if (/слов — вне допустимых/.test(message)) return { code: 'duration', message, hint: 'Текст слишком короткий для связного ролика; дословный текст автоматически не меняется' };
  if (/короче допустимых|не помещается в 90|финал с призывом|длиннее 90|короче 25/.test(message)) return { code: 'duration', message, hint: 'Скорректируйте объём текста озвучки: ролик должен укладываться в 25–90 секунд (рекомендуется 45–60)' };
  if (/CTA|призыв/.test(message)) return { code: 'cta', message, hint: 'Призыв: say 35–110 символов по теме; «КАК» — только с утверждённой фразой и запасным subscribe/comment/save' };
  if (/повторяет/.test(message)) return { code: 'duplicate', message };
  if (/описани/.test(message)) return { code: 'content', message, hint: 'Описания должны быть по теме ролика, без названия продукта, цены и обещаний' };
  if (/нет фрагмента|первый фрагмент|режима визуализации/.test(message)) return { code: 'structure', message };
  return { code: 'technical', message };
}

/** CF-07.1: оценка длительности ролика из обычного текста (речь ≈ 14 симв./с, паузы между фразами, финал с призывом ≈ 4,5 с). */
export function estimateTextSec(text: string): { total: number; minWithTempo: number } {
  const chars = [...text.replace(/\s+/g, ' ').trim()].length;
  const fixed = 6 + splitSentences(text).length * 0.3;
  return { total: chars / 14 + fixed, minWithTempo: chars / 14 / 1.18 + fixed };
}
