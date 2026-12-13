import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MAX_ATTEMPTS_PER_MONTH } from './budget.js';
import type { RemoteFlow, StepResult } from './remote.js';

/**
 * CF-09.7: оркестрация автоматического цикла после каждого шага RemoteFlow.
 * Пользователь не участвует в промежуточных операциях: следующий пакет сразу уходит исполнителю, при недопуске QC бесплатно
 * строится экспериментальный MP4, готовое видео доставляется получателю. Публикация здесь не выполняется и не включается.
 */
export interface LoopDeps {
  /** Поставить пакет в очередь исполнителя (или отправить вручную при выключенном обмене). */
  sendPackage(id: string, file: string): Promise<void>;
  notify(text: string): Promise<void>;
  /** Доставить готовый MP4 получателю (не публикация). */
  deliver(file: string, caption: string): Promise<void>;
  /** Автоматически строить экспериментальный итог при недопуске QC (нужен автоматический обмен). */
  autoExperimental: boolean;
  /** Учёт расходов и попыток клиента за месяц. */
  quota?: AttemptQuota;
}

export async function afterStep(d: LoopDeps, id: string, flow: RemoteFlow, r: StepResult): Promise<void> {
  let st = flow.load();
  if (!st) return;
  let pkg = r.packagePath ?? (await flow.currentPackage()); // после сбоя/дедупликации пакет текущей версии ставится в очередь повторно (идемпотентно)
  // недопуск QC / остановка: не теряем работу — бесплатный экспериментальный итог лучшей версии
  if (st.status === 'stopped' && st.scenes.length && !st.video && d.autoExperimental) {
    try {
      const x = await flow.requestFinal();
      await d.notify(x.message);
      pkg = x.packagePath;
      st = flow.load()!;
    } catch (e) { await d.notify(`⛔ ${id}: экспериментальный итог не построен: ${(e as Error).message.slice(0, 200)}`); }
  }
  if (pkg && (st.status === 'awaiting_render' || st.status === 'experimental')) await d.sendPackage(id, pkg);
  if ((st.status === 'accepted' || st.status === 'experimental_ready') && st.video && !st.delivered) {
    const v = st.video;
    const mb = (v.bytes / 1048576).toFixed(1);
    const sha = `SHA-256 ${v.sha256.slice(0, 16)}…`;
    const caption = v.experimental
      ? `🧪 ЭКСПЕРИМЕНТАЛЬНЫЙ ролик ${id} v${v.v}: QC не пройден, только для ручной оценки. Публикация запрещена. ${mb} МБ, ${sha}.`
      : `✅ Ролик ${id} v${v.v} допущен QC (оценка ${v.qcScore}, результат привязан к файлу: ${sha}). ${mb} МБ${v.lufs !== undefined ? `, ${v.lufs.toFixed(1)} LUFS` : ''}. Публикация выключена.`;
    await d.deliver(v.file, caption);
    flow.markDelivered();
    d.quota?.recordSpent(id, st.spentRub, st.infraRub ?? 0, st.status === 'accepted');
  }
  if (st.status === 'stopped' && !st.scenes.length) d.quota?.recordSpent(id, st.spentRub, st.infraRub ?? 0, false);
}

/** Месячный учёт попыток клиента: не более 40 попыток на 30 готовых роликов; расходы неудачных попыток считаются. */
export class AttemptQuota {
  constructor(private readonly dir: string, private readonly client: string, private readonly now: () => Date = () => new Date()) {}
  private get file() { return path.join(this.dir, `${this.client}-${this.now().toISOString().slice(0, 7)}.json`); }
  private read(): { attempts: number; ids: string[]; gptRub: number; otherRub: number; ready: number; rec?: Record<string, { g: number; o: number; r: boolean }> } {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : { attempts: 0, ids: [], gptRub: 0, otherRub: 0, ready: 0 };
  }
  private save(x: ReturnType<AttemptQuota['read']>) { mkdirSync(this.dir, { recursive: true }); writeFileSync(this.file, JSON.stringify(x)); }
  usage() { return this.read(); }
  canStart(): { ok: boolean; reason?: string } {
    const u = this.read();
    return u.attempts >= MAX_ATTEMPTS_PER_MONTH ? { ok: false, reason: `исчерпан лимит ${MAX_ATTEMPTS_PER_MONTH} попыток в месяц (готовых роликов ${u.ready})` } : { ok: true };
  }
  recordStart(id: string): void { const u = this.read(); if (!u.ids.includes(id)) { u.ids.push(id); u.attempts++; this.save(u); } }
  /** Фиксирует итог попытки; повторный вызов (например, после /cf09resume) добавляет только прирост расходов, попытку второй раз не считает. */
  recordSpent(id: string, gptRub: number, otherRub: number, ready: boolean): void {
    const u = this.read();
    const key = `done:${id}`;
    const rec = (u.rec ??= {});
    const prev = rec[id];
    if (u.ids.includes(key) && !prev) return; // запись прежнего формата без разбивки — не дублируем
    if (!u.ids.includes(id)) { u.ids.push(id); u.attempts++; }
    if (!u.ids.includes(key)) u.ids.push(key);
    u.gptRub += gptRub - (prev?.g ?? 0); u.otherRub += otherRub - (prev?.o ?? 0);
    if (ready && !prev?.r) u.ready++;
    rec[id] = { g: gptRub, o: otherRub, r: ready || !!prev?.r };
    this.save(u);
  }
}
