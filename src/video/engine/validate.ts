import { readFileSync } from 'node:fs';
import { CHARACTERS } from '../characters/specs.js';
import { subtitleLines, subtitlePlacement, SUBTITLE } from './EpisodeVideo.js';
import { episodeDurationSec, Episode, type EpisodeT } from './schema.js';
import { SAFE } from '../style/tokens.js';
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

export function checkEpisode(data: unknown): EpisodeCheck {
  const parsed = Episode.safeParse(data);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`), warnings: [], summary: '' };
  }
  const ep: EpisodeT = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  const dur = episodeDurationSec(ep);
  if (dur < DURATION_RANGE.min || dur > DURATION_RANGE.max) errors.push(`длительность ${dur} с вне диапазона ${DURATION_RANGE.min}–${DURATION_RANGE.max} с`);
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
    for (const l of s.lines) {
      const lines = subtitleLines(l.text);
      if (lines.length > SUBTITLE.maxLines) errors.push(`${s.id}: субтитр «${l.text.slice(0, 24)}…» занимает ${lines.length} строк (максимум ${SUBTITLE.maxLines})`);
      if (lines.some((x) => [...x].length > SUBTITLE.maxChars + 4)) errors.push(`${s.id}: слишком длинное слово в субтитре «${l.text.slice(0, 24)}…»`);
      if (subtitlePlacement(ep, s, l).covers) errors.push(`${s.id}: субтитр «${l.text.slice(0, 24)}…» закрывает лицо персонажа и снизу, и сверху — измените кадр`);
      const cps = [...l.text].length / l.d;
      if (cps > MAX_CPS) warnings.push(`${s.id}: реплика читается быстро (${cps.toFixed(1)} симв./с > ${MAX_CPS})`);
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
    for (const a of s.actors) {
      const spec = CHARACTERS[ep.cast.find((c) => c.id === a.ref)!.character]!;
      for (const k of a.track) if (k.scale !== undefined && k.scale * 1030 > 1500) warnings.push(`${s.id}: ${spec.name} слишком крупный (scale ${k.scale})`);
    }
  });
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
