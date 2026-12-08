import { readFileSync } from 'node:fs';
import { CHARACTERS } from '../characters/specs.js';
import { expertPlacement, isDarkScene, subtitleLines, subtitlePlacement, SUBTITLE } from './EpisodeVideo.js';
import { blockActive } from './Blocks.js';
import { linePhrases, phraseLines, EXPERT_SUB } from './phrases.js';
import { episodeDurationSec, Episode, type EpisodeT } from './schema.js';
import { SAFE } from '../style/tokens.js';
import { subtitleInk, zoneViolations } from './safeZones.js';
import { layoutCaption, layoutCounter } from './layout.js';
import { sampleNumber } from './sample.js';
import { formatNumber } from './EpisodeVideo.js';
import { inEmbeddedFont } from '../style/fonts.js';

/**
 * Проверка эпизода сверх схемы: длительность, субтитры (переносы, ≤ 3 строк),
 * безопасные зоны, плотность речи, наличие главного героя.
 */
export interface EpisodeCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  summary: string;
}

export const DURATION_RANGE = { min: 30, max: 45 } as const;
/** CF-07.1: допустимая длительность экспертного ролика 25–90 с; 45–60 с — рекомендация. */
export const EXPERT_DURATION_RANGE = { min: 25, max: 90 } as const;
export const EXPERT_DURATION_RECOMMENDED = { min: 45, max: 60 } as const;
/** Максимальный промежуток без нового визуального акцента в экспертном ролике, с. */
export const MAX_ACCENT_GAP = { warn: 3, error: 3.6 } as const;

export function durationRange(ep: Pick<EpisodeT, 'kind'>): { min: number; max: number } {
  return ep.kind === 'expert' ? EXPERT_DURATION_RANGE : DURATION_RANGE;
}

/** Моменты визуальных акцентов ролика (абсолютное время): смена сцены, плана, блоки и их элементы, ключи героев, предметы. */
export function accentTimes(ep: EpisodeT): number[] {
  const ts: number[] = [];
  let st = 0;
  for (const s of ep.scenes) {
    ts.push(st);
    const add = (t: number) => t >= 0 && t <= s.duration && ts.push(st + t);
    for (const c of s.camera) if (c.t > 0) add(c.t);
    for (const b of s.blocks) {
      add(b.t);
      for (const it of b.items) add(it.t);
      for (const it of b.items) if (it.done !== undefined) add(it.done);
      for (const h of b.highlight) add(h.t);
      if (b.type === 'bigNumber' || b.type === 'timer') add(b.t + b.dur);
    }
    for (const a of s.actors) for (const k of a.track) if (k.t > 0 && (k.emotion || k.pose || k.mark || k.pop || k.x !== undefined)) add(k.t);
    for (const p of s.props) if (p.appear.t > 0) add(p.appear.t);
    for (const c of s.captions) add(c.t);
    for (const e of s.effects) add(e.t);
    for (const sc of s.screens) {
      add(sc.t);
      for (const it of sc.items) add(it.t);
    }
    st += s.duration;
  }
  ts.push(st);
  return [...new Set(ts.map((x) => Math.round(x * 100) / 100))].sort((a, b) => a - b);
}

/**
 * В роликах не упоминаются название продукта, цена, покупка и платное обучение
 * (утверждённый стандарт CTA: «Напиши „КАК“ в комментариях, и я отправлю тебе материал»).
 */
export const FORBIDDEN_IN_VIDEO: Array<[RegExp, string]> = [
  [/ai[\s-]?career|mironovich/i, 'название продукта или сайта'],
  [/\d[\d\s\u2009\u00a0]*(₽|руб)|1[\s\u2009\u00a0]?993/i, 'цену'],
  [/купи|купа[йе]|покупк|оплат|прода[её]м|скидк|промокод/i, 'покупку'],
  [/платн\S*\s+(обучени|курс)|(курс|обучени)\S*\s+за\s+\d/i, 'платное обучение'],
];
/** Максимальная скорость субтитров для комфортного чтения, символов в секунду. */
export const MAX_CPS = 20;

export function checkEpisode(data: unknown, options: { deferDuration?: boolean } = {}): EpisodeCheck {
  const parsed = Episode.safeParse(data);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`), warnings: [], summary: '' };
  }
  const ep: EpisodeT = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  const dur = episodeDurationSec(ep);
  const range = durationRange(ep);
  if (!options.deferDuration && (dur < range.min || dur > range.max + 0.01)) errors.push(`длительность ${Math.round(dur * 10) / 10} с вне диапазона ${range.min}–${range.max} с`);
  if (!ep.cast.some((c) => c.character === 'gennady')) errors.push('в эпизоде нет Геннадия — главного героя');
  // Геннадий в кадре в первые N секунд (хук)
  const within = ep.strategy.gennadyWithinSec;
  const gIds = ep.cast.filter((c) => c.character === 'gennady').map((c) => c.id);
  const first = ep.scenes[0]!;
  const gActor = first.actors.find((a) => gIds.includes(a.ref));
  const visibleEarly =
    !!gActor &&
    Array.from({ length: Math.round(Math.min(within, first.duration) * 10) + 1 }, (_, i) => i / 10).some((tt) => {
      const x = sampleNumber(gActor.track, 'x', tt, 540);
      const op = sampleNumber(gActor.track, 'opacity', tt, 1);
      return op > 0.5 && x > SAFE.left && x < SAFE.right;
    });
  if (!visibleEarly) errors.push(`Геннадий не появляется в кадре в первые ${within} с`);
  // Цена продукта в роликах не указывается
  const texts = [
    ...ep.scenes.flatMap((s) => [
      ...s.lines.map((l) => l.text),
      ...s.captions.map((c) => c.text),
      ...s.props.map((p) => p.params.text ?? ''),
      ...s.screens.flatMap((sc) => [sc.header ?? '', ...sc.items.flatMap((i) => [i.text, i.from ?? ''])]),
      ...s.blocks.flatMap((b) => [b.title ?? '', b.text ?? '', b.prefix, b.suffix, ...b.items.flatMap((i) => [i.label ?? '', i.text ?? ''])]),
    ]),
    ...Object.values(ep.cta.overrides).map((o) => o?.text ?? ''),
  ];
  // Символы вне встроенного шрифта рисуются системным шрифтом — вид зависит от сервера
  const shown = [...texts, ...ep.scenes.flatMap((s) => s.counters.flatMap((c) => [c.prefix, c.suffix]))];
  const missing = new Set([...shown.join('')].filter((ch) => !inEmbeddedFont(ch)));
  if (missing.size) errors.push(`символы вне встроенного шрифта Montserrat: ${[...missing].map((c) => `«${c}» U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`).join(', ')}`);
  for (const tx of texts) {
    const hit = FORBIDDEN_IN_VIDEO.find(([re]) => re.test(tx));
    if (hit) errors.push(`в ролике нельзя упоминать ${hit[1]}: «${tx.slice(0, 40)}»`);
  }

  ep.scenes.forEach((s) => {
    for (const l of ep.subtitles.style === 'expert' ? [] : s.lines) {
      const lines = subtitleLines(l.text);
      if (lines.length > SUBTITLE.maxLines) errors.push(`${s.id}: субтитр «${l.text.slice(0, 24)}…» занимает ${lines.length} строк (максимум ${SUBTITLE.maxLines})`);
      if (lines.some((x) => [...x].length > SUBTITLE.maxChars + 4)) errors.push(`${s.id}: слишком длинное слово в субтитре «${l.text.slice(0, 24)}…»`);
      if (subtitlePlacement(ep, s, l).covers) errors.push(`${s.id}: субтитр «${l.text.slice(0, 24)}…» закрывает лицо персонажа и снизу, и сверху — измените кадр`);
      const cps = [...l.text].length / l.d;
      if (cps > MAX_CPS) warnings.push(`${s.id}: реплика читается быстро (${cps.toFixed(1)} симв./с > ${MAX_CPS})`);
    }
    if (ep.subtitles.style === 'expert') {
      for (const l of s.lines) {
        const ps = linePhrases(l);
        ps.forEach((p, i) => {
          const from = l.t + p.at;
          const to = i + 1 < ps.length ? l.t + ps[i + 1]!.at : l.t + l.d;
          if (phraseLines(p.text).length > EXPERT_SUB.maxLines) errors.push(`${s.id}: фраза субтитра «${p.text.slice(0, 24)}…» длиннее ${EXPERT_SUB.maxLines} строк`);
          if (s.blocks.some((b) => b.hideSubtitles && blockActive(b, from + 0.05, s.duration))) return;
          const placed = expertPlacement(ep, s, p.text, from, to, l.actor !== (ep.narrator ?? 'gennady'));
          // CF-07.3.2: фактические границы текста (шрифт, обводка, строки) — в безопасной зоне платформ
          const bad = zoneViolations(subtitleInk(p.text, placed.pos, l.actor !== (ep.narrator ?? 'gennady')));
          if (bad.length) errors.push(`${s.id}: субтитр «${p.text.slice(0, 24)}…» выходит за безопасную зону (${bad.map((v) => `${v.side} на ${v.px} px`).join(', ')})`);
          if (expertPlacement(ep, s, p.text, from, to, l.actor !== (ep.narrator ?? 'gennady')).covers) errors.push(`${s.id}: фраза «${p.text.slice(0, 24)}…» закрывает лицо или графику в любой позиции`);
          // заголовок не дублирует субтитр без необходимости
          const norm = (x: string) => x.toLowerCase().replace(/[^а-яёa-z0-9 ]/g, '').trim();
          const dup = s.blocks.find((b) => b.type === 'headline' && b.text && !b.hideSubtitles && blockActive(b, from + 0.05, s.duration) && norm(b.text) === norm(p.text));
          if (dup) warnings.push(`${s.id}: заголовок «${dup.text!.slice(0, 24)}» дублирует субтитр — включите hideSubtitles`);
        });
      }
      for (const b of s.blocks) {
        if (b.type === 'note' || b.type === 'stamp') continue;
        if (b.x - b.w / 2 < 30 || b.x + b.w / 2 > 1050 || b.y - b.h / 2 < 150 || b.y + b.h / 2 > SAFE.bottom + 20) errors.push(`${s.id}: блок ${b.id} выходит за безопасную зону кадра`);
      }
    }
    const sorted = [...s.lines].sort((a, b) => a.t - b.t);
    for (let i = 1; i < sorted.length; i++) if (sorted[i]!.t < sorted[i - 1]!.t + sorted[i - 1]!.d - 0.01) errors.push(`${s.id}: реплики перекрываются по времени`);
    for (const c of s.captions) {
      if (c.y < SAFE.top + 40 || c.y > SAFE.bottom) errors.push(`${s.id}: надпись «${c.text}» вне безопасной зоны (y=${c.y})`);
      const L = layoutCaption(c.text, c.style, c.x);
      if (!L.fits) errors.push(`${s.id}: надпись «${c.text}» обрезается по краю кадра (x ${Math.round(L.left)}…${Math.round(L.right)})`);
    }
    for (const c of s.counters) {
      const label = `${c.prefix}${formatNumber(c.to)}${c.suffix}`;
      if (!layoutCounter(label, c.x).fits) errors.push(`${s.id}: счётчик «${label}» обрезается по краю кадра`);
    }
    // GENNADY 3.1: гэги — в пределах сцены, привязка к персонажу этой сцены, не больше 3 одновременно
    for (const g of s.gags ?? []) {
      if (g.t >= s.duration) errors.push(`${s.id}: гэг ${g.type} начинается после конца сцены (${g.t} с)`);
      if (g.actor && !s.actors.some((a) => a.ref === g.actor)) errors.push(`${s.id}: гэг ${g.type} привязан к персонажу «${g.actor}», которого нет в сцене`);
      if (['inflateHead', 'shrink', 'jawDrop', 'steam', 'sweatRain'].includes(g.type) && !g.actor) errors.push(`${s.id}: гэг ${g.type} должен быть привязан к персонажу (actor)`);
    }
    if ((s.gags ?? []).length > 3) warnings.push(`${s.id}: больше трёх гэгов в одной сцене — перегруз`);
    for (const a of s.actors) {
      const spec = CHARACTERS[ep.cast.find((c) => c.id === a.ref)!.character]!;
      for (const k of a.track) if (k.scale !== undefined && k.scale * 1030 > 1500) warnings.push(`${s.id}: ${spec.name} слишком крупный (scale ${k.scale})`);
    }
  });
  if (ep.kind === 'expert') {
    const acc = accentTimes(ep);
    let worst = 0;
    let at = 0;
    for (let i = 1; i < acc.length; i++) if (acc[i]! - acc[i - 1]! > worst) [worst, at] = [acc[i]! - acc[i - 1]!, acc[i - 1]!];
    if (worst > MAX_ACCENT_GAP.error) errors.push(`статичный кадр ${worst.toFixed(1)} с с ${at.toFixed(1)} с — нужен визуальный акцент каждые 1,5–3 с`);
    else if (worst > MAX_ACCENT_GAP.warn) warnings.push(`промежуток без акцента ${worst.toFixed(1)} с с ${at.toFixed(1)} с`);
    const total = ep.scenes.reduce((a, s) => a + s.duration, 0);
    const story = ep.scenes.filter((s) => s.mode === 'story').reduce((a, s) => a + s.duration, 0);
    // финал с призывом (CF-03.3.3): один, последний, 4–7 с, с крупной надписью
    const ctaScenes = ep.scenes.filter((s) => s.mode === 'cta');
    if (ep.finale) {
      if (ctaScenes.length !== 1) errors.push(`финальных призывов ${ctaScenes.length} — нужен ровно один`);
      else {
        const c = ctaScenes[0]!;
        if (ep.scenes.at(-1) !== c) errors.push('призыв должен быть последней сценой');
        if (c.duration < 4 - 0.01 || c.duration > 7 + 0.01) errors.push(`финал с призывом ${c.duration.toFixed(1)} с — нужно 4–7 с`);
        const callout = c.blocks.filter((b) => b.type === 'callout');
        if (callout.length !== 1) errors.push('в финале нужна одна крупная надпись призыва');
        else if (callout[0]!.items.filter((i) => i.accent).length !== 1) errors.push('в надписи призыва должно быть ровно одно выделенное действие');
      }
    }
    if (story / total > 0.4) errors.push(`сюжетные сценки занимают ${Math.round((story / total) * 100)} % — ориентир 20–30 %`);
    const modes = new Set(ep.scenes.map((s) => s.mode).filter((m) => m && m !== 'cta'));
    if (modes.size < 4) errors.push(`режимов визуализации ${modes.size} — нужно не меньше 4`);
    const gIds = ep.cast.filter((c) => c.character === 'gennady').map((c) => c.id);
    if (!ep.scenes.some((s) => !s.actors.some((a) => gIds.includes(a.ref)))) warnings.push('Геннадий ни разу не исчезает из кадра');
    let switches = 0;
    for (let i = 1; i < ep.scenes.length; i++) if (isDarkScene(ep.scenes[i]!) !== isDarkScene(ep.scenes[i - 1]!)) switches++;
    if (switches < 2) warnings.push('светлые и тёмные фоны почти не чередуются');
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: `«${ep.title}», ${ep.scenes.length} сцен, ${dur} с (с финалом), ${ep.scenes.reduce((a, s) => a + s.lines.length, 0)} реплик`,
  };
}

export function validateEpisodeFile(file: string): EpisodeCheck {
  return checkEpisode(JSON.parse(readFileSync(file, 'utf8')));
}
