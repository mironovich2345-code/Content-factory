/**
 * CF-06.4: режимы автономности. Новые автоматические режимы ВЫКЛЮЧЕНЫ по умолчанию; владелец включает их один раз
 * (Mini App) с явным согласием на лимиты. После этого ежедневный запуск идёт без подтверждения каждой цены — но только
 * в пределах согласованного потолка цикла и глобальных лимитов (они не меняются и не обходятся).
 */
export const AUTONOMY_POLICY_VERSION = 1;

export type AutonomyMode = 'manual' | 'auto_produce' | 'auto_publish';
export const AUTONOMY_MODES: readonly AutonomyMode[] = ['manual', 'auto_produce', 'auto_publish'];
export const AUTONOMY_LABEL: Record<AutonomyMode, string> = {
  manual: 'Ручной: цикл запускает и подтверждает владелец',
  auto_produce: 'Автоматическое производство, публикация вручную',
  auto_publish: 'Полностью автоматическое производство и публикация',
};

/** Согласие владельца: фиксируется при включении и сверяется при каждом автоматическом запуске. */
export interface AutonomyApproval {
  at: string;
  by: number;
  policyVersion: number;
  /** Роликов в цикле и потолок стоимости одного цикла, ₽ (согласованные при включении). */
  videos: number;
  maxRunRub: number;
}

export interface AutonomyState {
  mode: AutonomyMode;
  /** Выключатель: аварийная остановка ставит false, не стирая согласие. */
  enabled: boolean;
  approval?: AutonomyApproval;
  /** Пропущенные дни — без догоняющих запусков. */
  skipped: { date: string; reason: string }[];
  /** Последнее решение планировщика (для Mini App). */
  last?: { date: string; at: string; outcome: 'started' | 'skipped' | 'blocked'; reason?: string; runId?: string };
  stoppedAt?: string;
}

export const emptyAutonomy = (): AutonomyState => ({ mode: 'manual', enabled: false, skipped: [] });

export interface ActivateInput {
  mode: unknown;
  videos: unknown;
  maxRunRub: unknown;
  /** Явное согласие: true только если владелец отметил подтверждение лимитов и политики. */
  ack: unknown;
}

export interface Limits {
  perOperationRub: number;
  dailyRub: number;
  monthlyRub: number;
}

/** Проверка согласия: лимиты не обходятся — потолок цикла не может превышать дневной лимит. */
export function validateActivation(i: ActivateInput, lim: Limits): { ok: true; mode: AutonomyMode; videos: number; maxRunRub: number } | { error: string } {
  if (!AUTONOMY_MODES.includes(i.mode as AutonomyMode)) return { error: 'Неизвестный режим автономности' };
  const mode = i.mode as AutonomyMode;
  if (mode === 'manual') return { ok: true, mode, videos: 0, maxRunRub: 0 };
  if (i.ack !== true) return { error: 'Нужно явное согласие с лимитами и политикой автономного режима' };
  if (!Number.isInteger(i.videos) || (i.videos as number) < 1 || (i.videos as number) > 10) return { error: 'Роликов в цикле: целое число от 1 до 10' };
  if (typeof i.maxRunRub !== 'number' || !Number.isFinite(i.maxRunRub) || i.maxRunRub <= 0) return { error: 'Потолок стоимости цикла: положительное число ₽' };
  if (i.maxRunRub > lim.dailyRub) return { error: `Потолок цикла не может превышать дневной лимит ${lim.dailyRub} ₽ (лимиты не меняются)` };
  return { ok: true, mode, videos: i.videos as number, maxRunRub: Math.round(i.maxRunRub * 100) / 100 };
}

export interface PreflightInput {
  /** Не хватает настроек/тарифов для прогноза. */
  unknown: string[];
  /** Причина, по которой лимиты не позволяют цикл (precheckTotal). */
  budgetBlock?: string;
  /** Ожидаемый максимум цикла, ₽. */
  totalRub: number;
  freeMb?: number;
  minFreeMb: number;
  /** Неиспользованных тем в резерве и сколько нужно роликов. */
  unusedTopics: number;
  videos: number;
  refillPossible: boolean;
  activeRun: boolean;
  approval?: AutonomyApproval;
}

/** Предпроверки ежедневного запуска: любая причина блокирует запуск (без частичных запусков). */
export function preflight(i: PreflightInput): string[] {
  const why: string[] = [];
  if (i.activeRun) why.push('предыдущий цикл ещё идёт');
  if (!i.approval) why.push('нет согласования владельца');
  if (i.unknown.length) why.push(`не настроено: ${i.unknown.join(', ')}`);
  if (i.budgetBlock) why.push(`бюджет: ${i.budgetBlock}`);
  if (i.approval && i.totalRub > i.approval.maxRunRub + 1e-9) why.push(`стоимость цикла ${i.totalRub.toFixed(2)} ₽ выше согласованного потолка ${i.approval.maxRunRub} ₽`);
  if (i.freeMb !== undefined && i.freeMb < i.minFreeMb) why.push(`на диске свободно ${i.freeMb} МБ (нужно не меньше ${i.minFreeMb} МБ) — новые циклы остановлены`);
  if (i.unusedTopics < i.videos && !i.refillPossible) why.push(`в резерве ${i.unusedTopics} тем из ${i.videos} нужных, пополнение недоступно`);
  return why;
}

/**
 * Решение планировщика на текущий момент. Один запуск в сутки: дата фиксируется ДО работы (повторный тик и перезапуск
 * ничего не запускают), пропущенный день не догоняется, а запуск позже окна опоздания пропускается.
 */
export function scheduleDecision(o: { now: { date: string; hhmm: string }; at: string; lastDate?: string; lateWindowMin: number }): 'wait' | 'run' | 'skip-late' | 'done' {
  if (o.lastDate === o.now.date) return 'done';
  if (o.now.hhmm < o.at) return 'wait';
  const mins = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3));
  return mins(o.now.hhmm) - mins(o.at) > o.lateWindowMin ? 'skip-late' : 'run';
}
