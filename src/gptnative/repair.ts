import { SceneItemSchema, SCENE_COMPONENT_MAX, SCENE_COMPONENT_MIN, SCENE_COUNT_MAX, type Materials, type Plan, type SceneDef } from './types.js';
import { directorInput } from './prompts.js';

/** CF-09.8: максимум дополнительных (исправляющих) запросов на один некорректный ответ. */
export const MAX_REPAIRS = 2;

export interface Inspection {
  /** Принятые сцены: ранее принятые + валидные из ответа. Их повторно не генерируем. */
  valid: SceneDef[];
  /** Понятные модели ошибки структуры (по сценам и по покрытию ролика). */
  problems: string[];
  /** Ответ не разобран целиком (повреждённый JSON / нет массива scenes). */
  fatal?: string;
  /** Сцены, которые нужно вернуть заново. */
  badIds: string[];
}
export const isComplete = (i: Inspection): boolean => !i.fatal && !i.problems.length && i.valid.length >= 1;

const GAP_SEC = 1.0;

/** Покрытие ролика сценами: допускается неточность таймингов (их нормализует система), но не отсутствующая сцена внутри ролика. */
export function coverageProblems(m: Materials, scenes: SceneDef[]): string[] {
  if (!scenes.length) return [];
  const s = [...scenes].sort((a, b) => a.startSec - b.startSec);
  const out: string[] = [];
  if (s[0]!.startSec > GAP_SEC) out.push(`отсутствует сцена на отрезке 0.00–${s[0]!.startSec.toFixed(2)} с`);
  for (let i = 1; i < s.length; i++) {
    const prevEnd = s[i - 1]!.startSec + s[i - 1]!.durationSec;
    if (s[i]!.startSec - prevEnd > GAP_SEC) out.push(`отсутствует сцена на отрезке ${prevEnd.toFixed(2)}–${s[i]!.startSec.toFixed(2)} с`);
  }
  // хвост ролика не проверяется: последнюю сцену система растягивает до конца (normalizeScenes), как и раньше
  return out;
}

/** Разбор ответа режиссёра/редактора по сценам: валидные сохраняются, у остальных — конкретные ошибки. Ничего не выбрасывает. */
export function inspectScenes(m: Materials, text: string, keep: SceneDef[] = [], opts: { coverage?: boolean } = {}): Inspection {
  const kept = new Map(keep.map((s) => [s.id, s]));
  let data: unknown;
  try { data = JSON.parse(text); } catch (e) { return { valid: [...kept.values()], problems: [], fatal: `ответ не является корректным JSON (${(e as Error).message.slice(0, 80)})`, badIds: [] }; }
  const arr = (data as { scenes?: unknown } | null)?.scenes;
  if (!Array.isArray(arr)) return { valid: [...kept.values()], problems: [], fatal: 'в ответе нет массива scenes', badIds: [] };
  const problems: string[] = []; const badIds: string[] = [];
  const seen = new Set<string>();
  arr.slice(0, SCENE_COUNT_MAX * 2).forEach((raw, i) => {
    const r = SceneItemSchema.safeParse(raw);
    const rawId = typeof (raw as { id?: unknown } | null)?.id === 'string' ? (raw as { id: string }).id : `#${i + 1}`;
    if (!r.success) {
      problems.push(`scenes[${i}] (${rawId}): ${r.error.issues.slice(0, 3).map((x) => `${x.path.join('.') || 'сцена'} — ${x.message}`).join('; ')}`);
      badIds.push(rawId); return;
    }
    if (seen.has(r.data.id)) { problems.push(`scenes[${i}]: повторяющийся id ${r.data.id}`); return; }
    seen.add(r.data.id);
    if (!kept.has(r.data.id)) kept.set(r.data.id, r.data); // уже принятые сцены не перезаписываются
  });
  if (kept.size > SCENE_COUNT_MAX) problems.push(`сцен больше ${SCENE_COUNT_MAX}`);
  const valid = [...kept.values()];
  if (opts.coverage !== false) problems.push(...coverageProblems(m, valid));
  return { valid, problems, badIds };
}

export const describeInspection = (i: Inspection): string => [i.fatal, ...i.problems].filter(Boolean).join('; ').slice(0, 900);

/** Вход для повторного запроса: исходное задание и план, принятые сцены не возвращать, конкретные ошибки. */
export function repairInput(m: Materials, plan: Plan | undefined, i: Inspection): string {
  const accepted = i.valid.map((s) => `${s.id} [${s.startSec.toFixed(2)}–${(s.startSec + s.durationSec).toFixed(2)}]`);
  return [
    directorInput(m, undefined, plan),
    '',
    'ИСПРАВЛЕНИЕ: предыдущий ответ не прошёл проверку структуры.',
    `Ошибки: ${describeInspection(i)}`,
    accepted.length ? `Уже приняты и НЕ должны возвращаться: ${accepted.join(', ')}. Верни ТОЛЬКО недостающие и исправленные сцены, с теми же правилами и таймингами.` : 'Принятых сцен нет — верни полный пакет сцен.',
    `Требования: каждый component — полный TSX от ${SCENE_COMPONENT_MIN} до ${SCENE_COMPONENT_MAX} символов (один export default function Scene()); сцены вместе покрывают весь ролик; ответ — один валидный JSON.`,
  ].join('\n');
}
