import { readFileSync } from 'node:fs';
import { CHARACTERS } from '../characters/specs.js';
import { subtitleLines, SUBTITLE } from './EpisodeVideo.js';
import { episodeDurationSec, Episode, type EpisodeT } from './schema.js';
import { SAFE } from '../style/tokens.js';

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
  ep.scenes.forEach((s) => {
    for (const l of s.lines) {
      const lines = subtitleLines(l.text);
      if (lines.length > SUBTITLE.maxLines) errors.push(`${s.id}: субтитр «${l.text.slice(0, 24)}…» занимает ${lines.length} строк (максимум ${SUBTITLE.maxLines})`);
      if (lines.some((x) => [...x].length > SUBTITLE.maxChars + 4)) errors.push(`${s.id}: слишком длинное слово в субтитре «${l.text.slice(0, 24)}…»`);
      const cps = [...l.text].length / l.d;
      if (cps > MAX_CPS) warnings.push(`${s.id}: реплика читается быстро (${cps.toFixed(1)} симв./с > ${MAX_CPS})`);
    }
    const sorted = [...s.lines].sort((a, b) => a.t - b.t);
    for (let i = 1; i < sorted.length; i++) if (sorted[i]!.t < sorted[i - 1]!.t + sorted[i - 1]!.d - 0.01) errors.push(`${s.id}: реплики перекрываются по времени`);
    for (const c of s.captions) {
      if (c.y < SAFE.top + 40 || c.y > SAFE.bottom) errors.push(`${s.id}: надпись «${c.text}» вне безопасной зоны (y=${c.y})`);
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
