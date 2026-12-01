import { type AngleId, type KbFile, type KbTopic, type Pillar, PILLARS, type ReserveEvent, type TopicAngle } from '../autopilot/types.js';
import { checkHonesty } from './facts.js';
import { ANGLES, PILLAR_ANGLES, PILLAR_CATEGORY } from './matrix.js';
import { SEED_TOPICS } from './seed.js';
import { nearest, TOPIC_REPEAT } from './semantic.js';

/**
 * Резерв тем (CF-05.1): самостоятельный запас сюжетов, не зависящий от внешних трендов. Хранится в базе знаний
 * (kb.topics с origin=reserve) с историей использованных, отклонённых и запланированных тем (kb.reserveHistory).
 *
 * Состояния темы: candidate — неиспользована; selected — запланирована в цикле; produced — по ней выпущен сценарий
 * (остальные углы можно использовать позже, по кулдауну); rejected — отклонена (повтор, проверка, провал сценария).
 * «Неиспользованная» тема — candidate без единого использованного угла: именно их считает порог пополнения.
 */
export const RESERVE_MIN_UNUSED = 10;

export const isReserve = (t: KbTopic) => t.origin === 'reserve';
export const topicText = (t: Pick<KbTopic, 'title' | 'situation' | 'takeaway'>) => `${t.title}. ${t.situation ?? ''}. ${t.takeaway ?? ''}`;

const anglesUsed = (t: KbTopic) => (t.angles ?? []).some((a) => a.status === 'used');

export function reserveTopics(kb: KbFile): KbTopic[] {
  return Object.values(kb.topics).filter(isReserve);
}

export function isUnused(t: KbTopic): boolean {
  return isReserve(t) && t.status === 'candidate' && !anglesUsed(t) && (t.angles ?? []).every((a) => a.status === 'unused');
}

export function unusedCount(kb: KbFile): number {
  return reserveTopics(kb).filter(isUnused).length;
}

export function needsRefill(kb: KbFile, min = RESERVE_MIN_UNUSED): boolean {
  return unusedCount(kb) < min;
}

export function reserveStats(kb: KbFile): { total: number; unused: number; planned: number; used: number; rejected: number; byPillar: Record<Pillar, number> } {
  const all = reserveTopics(kb);
  const byPillar = Object.fromEntries(PILLARS.map((p) => [p, all.filter((t) => t.pillar === p && isUnused(t)).length])) as Record<Pillar, number>;
  return {
    total: all.length,
    unused: all.filter(isUnused).length,
    planned: all.filter((t) => t.status === 'selected').length,
    used: all.filter((t) => t.status === 'produced').length,
    rejected: all.filter((t) => t.status === 'rejected').length,
    byPillar,
  };
}

export function logEvent(kb: KbFile, e: Omit<ReserveEvent, 'at'>, now: string): void {
  (kb.reserveHistory ??= []).push({ at: now, ...e });
  // история не растёт бесконечно: последние 2000 записей
  if (kb.reserveHistory.length > 2000) kb.reserveHistory.splice(0, kb.reserveHistory.length - 2000);
}

export interface NewTopic {
  pillar: Pillar;
  title: string;
  situation: string;
  takeaway: string;
  refs?: string[];
  angles?: AngleId[];
  /** Исходная оценка потенциала 0–100 (по умолчанию 60: резерв выпускается ровно, без «звёзд»). */
  potential?: number;
}

export interface AddResult {
  added: string[];
  rejected: { title: string; reason: string }[];
}

/** Тема допустима: поля заполнены, ничего не выдумано, нет смыслового повтора среди всех известных тем. */
export function validateTopic(kb: KbFile, c: NewTopic, extra: { id: string; text: string }[] = []): string | undefined {
  if (!PILLARS.includes(c.pillar)) return 'неизвестный столп матрицы';
  if (c.title.trim().length < 8 || c.title.length > 100) return 'заголовок должен быть от 8 до 100 знаков';
  if (c.situation.trim().length < 20) return 'не описана рабочая ситуация';
  if (c.takeaway.trim().length < 20) return 'не назван практический вывод';
  const bad = checkHonesty(topicText(c));
  if (bad.length) return bad[0];
  const hit = nearest(topicText(c), [...Object.values(kb.topics).map((t) => ({ id: t.id, text: topicText(t) })), ...extra], TOPIC_REPEAT);
  if (hit) return `повтор по смыслу темы ${hit.id} (сходство ${hit.score})`;
  return undefined;
}

export function anglesFor(pillar: Pillar, wanted?: AngleId[]): TopicAngle[] {
  const ids = (wanted?.length ? wanted.filter((a) => a in ANGLES) : []).slice(0, 4);
  return (ids.length >= 2 ? ids : PILLAR_ANGLES[pillar]).map((id) => ({ id, brief: ANGLES[id].brief, status: 'unused' as const }));
}

/** Добавляет темы в резерв: каждая проходит проверки; отклонённые возвращаются с причиной и попадают в историю. */
export function addTopics(kb: KbFile, cands: NewTopic[], now: string, nextId: (kb: KbFile) => string, opts: { strategyVersion?: number } = {}): AddResult {
  const res: AddResult = { added: [], rejected: [] };
  const batch: { id: string; text: string }[] = [];
  for (const c of cands) {
    const why = validateTopic(kb, c, batch);
    if (why) {
      res.rejected.push({ title: c.title, reason: why });
      continue;
    }
    const id = nextId(kb);
    kb.topics[id] = {
      id,
      title: c.title.trim(),
      category: PILLAR_CATEGORY[c.pillar],
      direction: 'pains',
      audience: 'сотрудники компаний',
      hook: '',
      hookType: 'claim',
      format: 'экспертный ролик GENNADY 3.0',
      arguments: ['тема из собственного резерва: рабочая ситуация и практический вывод'],
      potential: Math.max(0, Math.min(100, Math.round(c.potential ?? 60))),
      facts: [],
      hypotheses: [],
      sources: [],
      productLink: 'навыки применения ИИ в рабочих задачах',
      trendSignals: [],
      status: 'candidate',
      origin: 'reserve',
      pillar: c.pillar,
      situation: c.situation.trim(),
      takeaway: c.takeaway.trim(),
      angles: anglesFor(c.pillar, c.angles),
      knowledgeRefs: (c.refs ?? []).slice(0, 5),
      strategyVersion: opts.strategyVersion ?? kb.strategy.version,
      createdAt: now,
      updatedAt: now,
    };
    batch.push({ id, text: topicText(c) });
    res.added.push(id);
    logEvent(kb, { topicId: id, event: 'created' }, now);
  }
  for (const r of res.rejected) logEvent(kb, { topicId: '-', event: 'rejected', note: `${r.title.slice(0, 60)}: ${r.reason}`.slice(0, 160) }, now);
  return res;
}

/** Начальный резерв из 50 тем матрицы. Идемпотентно: если резерв уже есть, ничего не добавляется. */
export function seedReserve(kb: KbFile, now: string, nextId: (kb: KbFile) => string): AddResult {
  if (reserveTopics(kb).length) return { added: [], rejected: [] };
  return addTopics(kb, SEED_TOPICS.map((s) => ({ pillar: s.pillar, title: s.title, situation: s.situation, takeaway: s.takeaway, refs: s.refs })), now, nextId);
}

export const nextAngle = (t: KbTopic): TopicAngle | undefined => t.angles?.find((a) => a.status === 'unused');

/** Темы, у которых есть неиспользованные углы после кулдауна (разные сценарии на основе одной проблемы). */
export function reusable(kb: KbFile, now: Date, cooldownDays: number): KbTopic[] {
  return reserveTopics(kb).filter((t) => t.status === 'produced' && nextAngle(t) && t.lastUsedAt && now.getTime() - Date.parse(t.lastUsedAt) >= cooldownDays * 86_400_000);
}

/** Тема запланирована в цикле: угол помечается «запланирован», тема — «выбрана». */
export function planAngle(kb: KbFile, topicId: string, angle: AngleId, runId: string, now: string): void {
  const t = kb.topics[topicId];
  const a = t?.angles?.find((x) => x.id === angle);
  if (!t || !a) return;
  a.status = 'planned';
  t.status = 'selected';
  t.updatedAt = now;
  logEvent(kb, { topicId, event: 'planned', runId, angle }, now);
}

export function markUsed(kb: KbFile, topicId: string, angle: AngleId, scriptId: string, runId: string, now: string): void {
  const t = kb.topics[topicId];
  const a = t?.angles?.find((x) => x.id === angle);
  if (!t || !a) return;
  a.status = 'used';
  a.scriptId = scriptId;
  a.usedAt = now;
  t.status = 'produced';
  t.lastUsedAt = now;
  t.updatedAt = now;
  logEvent(kb, { topicId, event: 'used', runId, angle, note: scriptId }, now);
}

/**
 * Угол не использован: возвращается в резерв (reject=false) или отклоняется (reject=true — повтор по смыслу, проверка
 * не пройдена). Если отклонены все углы — тема отклоняется целиком.
 */
export function releaseAngle(kb: KbFile, topicId: string, angle: AngleId, runId: string, now: string, reject: { reason: string } | false): void {
  const t = kb.topics[topicId];
  const a = t?.angles?.find((x) => x.id === angle);
  if (!t || !a) return;
  a.status = reject ? 'rejected' : 'unused';
  if (reject) a.note = reject.reason.slice(0, 160);
  const live = (t.angles ?? []).some((x) => x.status === 'unused' || x.status === 'planned');
  t.status = !live && !anglesUsed(t) ? 'rejected' : anglesUsed(t) ? 'produced' : 'candidate';
  t.updatedAt = now;
  logEvent(kb, { topicId, event: reject ? 'angle_rejected' : 'released', runId, angle, note: reject ? reject.reason.slice(0, 160) : undefined }, now);
  if (t.status === 'rejected') logEvent(kb, { topicId, event: 'rejected', runId, note: 'отклонены все углы' }, now);
}
