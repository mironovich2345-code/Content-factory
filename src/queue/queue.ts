import { createHash } from 'node:crypto';
import type { BotStore } from '../bot/store.js';
import type { BotState } from '../bot/types.js';
import type { Env } from '../config/env.js';
import { nearest, SCRIPT_REPEAT } from '../generator/semantic.js';
import { planText } from '../generator/quality.js';
import { splitSentences } from '../expert/script.js';
import { classify, estimateTextSec, normalizeStoryboard, spokenFingerprint, spokenWords, type Reason } from './normalize.js';
import { ImportScriptZ, ImportStoryboardZ, ImportTextZ, MAX_BATCH } from './schema.js';
import { emptyQueue, type ImportReport, type QueueItem, type QueueStatus, type ScriptQueueState } from './types.js';

/** Предел размера одного файла/текста импорта. */
export const MAX_IMPORT_BYTES = 2_000_000;
const state = (s: BotState): ScriptQueueState => (s.scriptQueue ??= emptyQueue());
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const issueText = (path: (string | number)[], message: string) => `${path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${p}`)).join('').replace(/^\./, '') || 'сценарий'}: ${message}`;

/**
 * CF-07: постоянная очередь внешних сценариев. Ничего не удаляется: «снятый» сценарий остаётся в состоянии
 * (status=removed), готовые видео и ранее созданные сценарии редакции не затрагиваются.
 */
export class ScriptQueue {
  constructor(
    private readonly d: { env: Env; store: BotStore; now?: () => Date },
  ) {}
  private now() {
    return (this.d.now ?? (() => new Date()))();
  }

  // ------------------------------------------------------------ импорт

  /** Известные тексты для защиты от смысловых повторов: очередь + ранее созданные сценарии редакции. */
  private known(st: BotState): { id: string; text: string }[] {
    const q = Object.values(st.scriptQueue?.items ?? {}).filter((i) => i.status !== 'removed').map((i) => ({ id: i.id, text: i.plan ? planText(i.plan) : i.sourceText ?? '' }));
    const ed = Object.values(st.editorial?.scripts ?? {}).filter((s) => !s.demo && s.status !== 'invalid' && s.status !== 'rejected').map((s) => {
      const v = s.versions.at(-1);
      return { id: s.id, text: v?.expertPlan ? planText(v.expertPlan) : v ? `${v.storyboard.title}. ${v.storyboard.hook}` : '' };
    });
    return [...q, ...ed].filter((x) => x.text);
  }

  /** Разбор содержимого: JSON-пакет, массив, один объект или обычный текст одного сценария. */
  private parseInput(raw: string): { scripts: unknown[] } | { fatal: string } {
    const t = raw.trim();
    if (!t) return { fatal: 'пустой файл или текст' };
    if (Buffer.byteLength(t) > MAX_IMPORT_BYTES) return { fatal: `слишком большой файл (больше ${MAX_IMPORT_BYTES / 1_000_000} МБ)` };
    if (/^[[{]/.test(t)) {
      let j: unknown;
      try {
        j = JSON.parse(t);
      } catch (e) {
        return { fatal: `это не корректный JSON: ${(e as Error).message.slice(0, 120)}` };
      }
      if (Array.isArray(j)) return { scripts: j };
      if (j && typeof j === 'object' && Array.isArray((j as { scripts?: unknown }).scripts)) return { scripts: (j as { scripts: unknown[] }).scripts };
      if (j && typeof j === 'object') return { scripts: [j] };
      return { fatal: 'ожидается объект пакета {"scripts": [...]}, массив или один сценарий' };
    }
    // обычный текст: первая строка — название, остальное — текст озвучки
    const lines = t.split(/\r?\n/);
    const title = lines[0]!.trim().slice(0, 80);
    const body = lines.slice(1).join('\n').trim();
    if (!body) return { fatal: 'для обычного текста: первая строка — название, дальше текст озвучки' };
    return { scripts: [{ format: 'text', title, text: body }] };
  }

  async importRaw(raw: string, source: 'telegram' | 'miniapp', fileName?: string): Promise<ImportReport> {
    const parsed = this.parseInput(raw);
    const empty: ImportReport = { ok: false, total: 0, accepted: [], rejected: [], duplicates: [] };
    if ('fatal' in parsed) return { ...empty, fatal: parsed.fatal };
    if (parsed.scripts.length === 0) return { ...empty, fatal: 'в пакете нет сценариев' };
    if (parsed.scripts.length > MAX_BATCH) return { ...empty, total: parsed.scripts.length, fatal: `в пакете ${parsed.scripts.length} сценариев — максимум ${MAX_BATCH} за один импорт` };
    const hash = sha(raw.trim());
    const prior = Object.values(this.d.store.snapshot().scriptQueue?.batches ?? {}).find((b) => b.hash === hash);
    if (prior) return { ...empty, total: parsed.scripts.length, fatal: `этот файл уже импортирован (${prior.at.slice(0, 16).replace('T', ' ')}): принято ${prior.accepted}, отклонено ${prior.rejected}. Повторный импорт не выполнен` };

    const at = this.now().toISOString();
    return this.d.store.tx((s) => {
      const q = state(s);
      const batchId = `b${Object.keys(q.batches).length + 1}`;
      const report: ImportReport = { ok: true, batchId, total: parsed.scripts.length, accepted: [], rejected: [], duplicates: [] };
      const known = this.known(s);
      const live = () => Object.values(q.items).filter((i) => i.status !== 'removed');
      parsed.scripts.forEach((rawScript, index) => {
        const reject = (reasons: Reason[], title?: string) => {
          report.rejected.push({ index: index + 1, title, reasons });
          q.rejections.push({ id: `r${q.rejections.length + 1}`, batchId, index: index + 1, title, at, reasons });
        };
        const sc = ImportScriptZ.safeParse(rawScript);
        const titleOf = rawScript && typeof rawScript === 'object' ? String((rawScript as { title?: unknown }).title ?? '').slice(0, 80) || undefined : undefined;
        if (!sc.success) {
          // понятные причины по тому формату, который выбран автором
          const isText = (rawScript as { format?: unknown } | null)?.format === 'text';
          const again = (isText ? ImportTextZ : ImportStoryboardZ).safeParse(rawScript);
          const issues = again.success ? sc.error.issues : again.error.issues;
          return reject(issues.slice(0, 5).map((i) => ({ code: 'schema' as const, where: i.path.join('.'), message: issueText(i.path as (string | number)[], i.message), hint: 'Сверьтесь с JSON Schema пакета (docs/cf07/script-package.schema.json)' })), titleOf);
        }
        const data = sc.data;
        const ext = data.id?.trim() || undefined;
        if (ext) {
          const same = live().find((i) => i.externalId === ext);
          if (same) return void report.duplicates.push({ index: index + 1, title: data.title, of: same.id, reason: `внешний id «${ext}» уже есть в очереди (${same.id})` });
        }
        let item: Omit<QueueItem, 'id' | 'order' | 'history' | 'batchId' | 'importedAt'> & { text: string };
        if (data.format === 'text') {
          const text = data.text.replace(/\s+/g, ' ').trim();
          const words = spokenWords(text).length;
          const reasons: Reason[] = [];
          if (data.title.trim().length < 3 || data.title.trim().length > 80) reasons.push({ code: 'content', where: 'title', message: 'название: 3–80 символов' });
          const est = estimateTextSec(text);
          if (est.total < 24 || est.minWithTempo > 90) reasons.push({ code: 'duration', where: 'text', message: `${words} слов ≈ ${Math.round(est.total)} с — допустимо 25–90 с (рекомендуется 45–60)`, hint: 'Текст автоматически не сокращается и не дописывается' });
          if (splitSentences(text).length < 6) reasons.push({ code: 'structure', where: 'text', message: 'в тексте меньше шести предложений — не из чего собрать 6 смысловых фрагментов' });
          if (reasons.length) return reject(reasons, data.title);
          item = { status: 'imported', format: 'text', title: data.title.trim(), sourceText: text, descriptions: data.descriptions as never, fingerprint: sha(spokenWords(text).join(' ')), externalId: ext, repairs: [], warnings: ['обычный текст: перед производством выполняется техническая адаптация к движку (один платный запрос OpenAI); слова текста не меняются'], words, durationSec: 0, text };
        } else {
          const n = normalizeStoryboard(this.d.env, data);
          if (!n.ok) return reject(n.reasons, data.title);
          item = { status: 'ready_to_produce', format: 'storyboard', title: n.plan.title, plan: n.plan, descriptions: n.plan.descriptions, fingerprint: n.fingerprint, externalId: ext, repairs: n.repairs, warnings: n.warnings, words: n.words, durationSec: n.durationSec, text: planText(n.plan) };
        }
        const dupFp = live().find((i) => i.fingerprint === item.fingerprint) ?? undefined;
        if (dupFp) return void report.duplicates.push({ index: index + 1, title: item.title, of: dupFp.id, reason: `тот же текст озвучки уже есть в очереди (${dupFp.id} «${dupFp.title.slice(0, 40)}»)` });
        const hit = nearest(item.text, known, SCRIPT_REPEAT);
        if (hit) return reject([{ code: 'duplicate', message: `повторяет по смыслу уже имеющийся сценарий ${hit.id} (сходство ${hit.score})`, hint: 'Нужна другая тема или другой угол; ранее созданные сценарии и видео не удаляются' }], item.title);
        q.seq += 1;
        q.orderSeq += 1;
        const id = `q${q.seq}`;
        const { text, ...rest } = item;
        void text;
        q.items[id] = { ...rest, id, order: q.orderSeq, batchId, importedAt: at, history: [{ at, event: 'imported', detail: `пакет ${batchId}` }] };
        known.push({ id, text: item.text });
        report.accepted.push({ id, title: item.title, format: item.format, repairs: item.repairs.length, warnings: item.warnings.length });
      });
      q.batches[batchId] = { id: batchId, hash, at, source, fileName, total: report.total, accepted: report.accepted.length, rejected: report.rejected.length, duplicates: report.duplicates.length };
      report.ok = report.accepted.length > 0;
      return report;
    });
  }

  // ------------------------------------------------------------ чтение

  get(id: string): QueueItem | undefined {
    return this.d.store.snapshot().scriptQueue?.items[id];
  }

  /** Статус для владельца: базовый + производство (проект, цикл, QC, публикация). */
  statusOf(st: BotState, it: QueueItem): QueueStatus {
    if (it.status === 'imported' || it.status === 'ready_to_produce' || it.status === 'blocked') return it.status;
    if (it.status === 'removed') return 'blocked';
    const pid = it.projectId;
    if (!pid) return 'producing';
    if (Object.values(st.publications ?? {}).some((p) => p.projectId === pid && p.status === 'published')) return 'published';
    const rit = it.runId ? st.autopilot?.runs[it.runId]?.items[pid] : undefined;
    const p = st.projects[pid];
    if (!rit) return p?.video ? 'done' : 'producing';
    if (rit.state === 'ready') return 'done';
    if (rit.state === 'blocked' || rit.state === 'failed') return 'blocked';
    if (rit.reworks > 0) return 'reworking';
    if (rit.state === 'rendering' && p?.video && !p.autopilot?.released) return 'checking';
    return 'producing';
  }

  list(): (QueueItem & { view: QueueStatus; removed: boolean; qc?: { verdict?: string; score?: number; critical?: number }; blockedReason?: string })[] {
    const st = this.d.store.snapshot();
    return Object.values(st.scriptQueue?.items ?? {})
      .sort((a, b) => a.order - b.order)
      .map((it) => {
        const view = this.statusOf(st, it);
        const p = it.projectId ? st.projects[it.projectId] : undefined;
        const rit = it.runId && it.projectId ? st.autopilot?.runs[it.runId]?.items[it.projectId] : undefined;
        const qc = p?.video?.qc;
        const blockedReason = view === 'blocked' ? it.reasons?.[0]?.message ?? rit?.note ?? p?.autopilot?.blocked?.reason : undefined;
        return { ...it, view, removed: it.status === 'removed', ...(qc ? { qc: { verdict: qc.verdict, score: qc.score, critical: qc.critical } } : {}), ...(blockedReason ? { blockedReason } : {}) };
      });
  }

  counts(): Record<QueueStatus | 'total' | 'removed', number> {
    const out = { imported: 0, ready_to_produce: 0, producing: 0, checking: 0, reworking: 0, done: 0, blocked: 0, published: 0, total: 0, removed: 0 } as Record<QueueStatus | 'total' | 'removed', number>;
    for (const it of this.list()) {
      if (it.removed) out.removed++;
      else {
        out[it.view]++;
        out.total++;
      }
    }
    return out;
  }

  /** Сценарии, которые можно взять в производство, в порядке очереди (или выбранные владельцем). */
  pick(count: number, ids?: string[]): QueueItem[] {
    const st = this.d.store.snapshot();
    const ok = (i: QueueItem) => (i.status === 'ready_to_produce' || i.status === 'imported') && !i.projectId;
    const items = Object.values(st.scriptQueue?.items ?? {}).filter(ok).sort((a, b) => a.order - b.order);
    if (ids?.length) return ids.map((id) => items.find((i) => i.id === id)).filter((i): i is QueueItem => !!i).slice(0, count);
    return items.slice(0, count);
  }

  readyCount(): number {
    return this.pick(Number.MAX_SAFE_INTEGER).length;
  }

  /** Запас контента в днях при заданном числе роликов в день. */
  daysOfContent(perDay: number): number {
    return perDay > 0 ? Math.floor(this.readyCount() / perDay) : 0;
  }

  preview(id: string) {
    const it = this.get(id);
    if (!it) return undefined;
    const plan = it.plan;
    return {
      id: it.id,
      title: it.title,
      format: it.format,
      status: this.statusOf(this.d.store.snapshot(), it),
      words: it.words,
      durationSec: it.durationSec,
      repairs: it.repairs,
      warnings: it.warnings,
      reasons: it.reasons ?? [],
      sourceText: it.sourceText,
      narration: plan?.segments.map((s, i) => ({ n: i + 1, role: s.role, mode: s.mode, text: s.text, kind: s.visual.kind, headline: s.visual.headline, items: s.visual.items.map((x) => x.text ?? x.label ?? '').filter(Boolean), emotion: s.visual.emotion, gag: s.gag?.type })),
      cta: plan ? { type: plan.cta.primary.type, say: plan.cta.primary.say, headline: plan.cta.primary.headline.map((h) => h.text) } : undefined,
      descriptions: it.descriptions,
      history: it.history,
    };
  }

  // ------------------------------------------------------------ управление (ничего не удаляется)

  private async mutate(id: string, fn: (it: QueueItem, q: ScriptQueueState) => string | undefined): Promise<{ ok: true } | { error: string }> {
    const at = this.now().toISOString();
    return this.d.store.tx((s) => {
      const q = state(s);
      const it = q.items[id];
      if (!it) return { error: 'Сценарий не найден' };
      const err = fn(it, q);
      if (err) return { error: err };
      return { ok: true as const };
    }).then((r) => {
      void at;
      return r;
    });
  }

  private editable(it: QueueItem): string | undefined {
    return it.projectId ? 'Сценарий уже в производстве — править нельзя (видео и проект сохраняются)' : undefined;
  }

  async move(id: string, dir: 'up' | 'down' | 'top'): Promise<{ ok: true } | { error: string }> {
    return this.mutate(id, (it, q) => {
      const order = Object.values(q.items).filter((i) => i.status !== 'removed' && !i.projectId).sort((a, b) => a.order - b.order);
      const idx = order.findIndex((i) => i.id === it.id);
      if (idx < 0) return 'Сценарий не стоит в очереди';
      if (dir === 'top') {
        it.order = (order[0]?.order ?? it.order) - 1;
      } else {
        const j = dir === 'up' ? idx - 1 : idx + 1;
        const other = order[j];
        if (!other) return undefined;
        [it.order, other.order] = [other.order, it.order];
      }
      it.history.push({ at: this.now().toISOString(), event: 'moved', detail: dir });
      return undefined;
    });
  }

  async setTitle(id: string, title: string): Promise<{ ok: true } | { error: string }> {
    const t = title.trim();
    if (t.length < 3 || t.length > 80) return { error: 'Название: 3–80 символов' };
    return this.mutate(id, (it) => {
      const e = this.editable(it);
      if (e) return e;
      it.title = t;
      if (it.plan) it.plan = { ...it.plan, title: t };
      it.history.push({ at: this.now().toISOString(), event: 'edited', detail: 'название' });
      return undefined;
    });
  }

  /** Полная замена сценария (после правки владельцем): проходит тот же разбор и проверки; текст озвучки меняет только владелец. */
  async replace(id: string, raw: unknown): Promise<{ ok: true; warnings: string[]; repairs: string[] } | { error: string; reasons?: Reason[] }> {
    const it = this.get(id);
    if (!it) return { error: 'Сценарий не найден' };
    const e = this.editable(it);
    if (e) return { error: e };
    const sc = ImportScriptZ.safeParse(raw);
    if (!sc.success) return { error: 'Сценарий не прошёл разбор', reasons: sc.error.issues.slice(0, 5).map((i) => ({ code: 'schema' as const, message: issueText(i.path as (string | number)[], i.message) })) };
    if (sc.data.format === 'text') {
      const text = sc.data.text.replace(/\s+/g, ' ').trim();
      const words = spokenWords(text).length;
      const est = estimateTextSec(text);
      if (est.total < 24 || est.minWithTempo > 90) return { error: `${words} слов ≈ ${Math.round(est.total)} с — допустимо 25–90 с`, reasons: [classify(`ролик ≈ ${Math.round(est.total)} с — короче допустимых 25 с или длиннее 90 с`)] };
      await this.mutate(id, (x) => {
        x.format = 'text';
        x.sourceText = text;
        delete x.plan;
        x.title = sc.data.title.trim();
        x.status = 'imported';
        delete x.reasons;
        x.fingerprint = sha(spokenWords(text).join(' '));
        x.words = words;
        x.history.push({ at: this.now().toISOString(), event: 'edited', detail: 'текст заменён' });
        return undefined;
      });
      return { ok: true, warnings: [], repairs: [] };
    }
    const n = normalizeStoryboard(this.d.env, sc.data);
    if (!n.ok) return { error: 'Сценарий не принят', reasons: n.reasons };
    const other = Object.values(this.d.store.snapshot().scriptQueue!.items).find((i) => i.id !== id && i.status !== 'removed' && i.fingerprint === n.fingerprint);
    if (other) return { error: `Тот же текст озвучки уже есть в очереди (${other.id})` };
    await this.mutate(id, (x) => {
      x.format = 'storyboard';
      x.plan = n.plan;
      delete x.sourceText;
      x.title = n.plan.title;
      x.descriptions = n.plan.descriptions;
      x.fingerprint = n.fingerprint;
      x.repairs = n.repairs;
      x.warnings = n.warnings;
      x.words = n.words;
      x.durationSec = n.durationSec;
      x.status = 'ready_to_produce';
      delete x.reasons;
      x.history.push({ at: this.now().toISOString(), event: 'edited', detail: 'сценарий заменён и перепроверен' });
      return undefined;
    });
    return { ok: true, warnings: n.warnings, repairs: n.repairs };
  }

  /** Снять с очереди (запись остаётся) или вернуть. */
  async setRemoved(id: string, removed: boolean): Promise<{ ok: true } | { error: string }> {
    return this.mutate(id, (it) => {
      const e = this.editable(it);
      if (e) return e;
      it.status = removed ? 'removed' : it.format === 'text' && !it.plan ? 'imported' : 'ready_to_produce';
      it.history.push({ at: this.now().toISOString(), event: removed ? 'removed' : 'restored' });
      return undefined;
    });
  }

  /** Вернуть заблокированный (до производства) сценарий в очередь после правки или решения владельца. */
  async unblock(id: string): Promise<{ ok: true } | { error: string }> {
    return this.mutate(id, (it) => {
      if (it.status !== 'blocked') return 'Сценарий не заблокирован';
      if (it.projectId) return 'Ролик уже собирался — доработка выполняется автоматически или через проект';
      it.status = it.format === 'text' && !it.plan ? 'imported' : 'ready_to_produce';
      delete it.reasons;
      it.history.push({ at: this.now().toISOString(), event: 'unblocked' });
      return undefined;
    });
  }

  // ------------------------------------------------------------ вызывается производством

  async attach(id: string, patch: Partial<Pick<QueueItem, 'plan' | 'descriptions' | 'adapted' | 'words' | 'durationSec' | 'repairs' | 'warnings'>> & { projectId?: string; runId?: string }, event: string, detail?: string): Promise<void> {
    await this.mutate(id, (it) => {
      Object.assign(it, patch);
      if (patch.projectId) it.status = 'in_production';
      it.history.push({ at: this.now().toISOString(), event, ...(detail ? { detail } : {}) });
      return undefined;
    });
  }

  async block(id: string, reasons: Reason[]): Promise<void> {
    await this.mutate(id, (it) => {
      it.status = 'blocked';
      it.reasons = reasons;
      it.history.push({ at: this.now().toISOString(), event: 'blocked', detail: reasons[0]?.message.slice(0, 200) });
      return undefined;
    });
  }

  /** Сценарий вернулся в очередь (цикл отменён до производства). */
  async release(id: string): Promise<void> {
    await this.mutate(id, (it) => {
      if (it.status === 'in_production' && !it.projectId) {
        it.status = it.plan ? 'ready_to_produce' : 'imported';
        delete it.runId;
        it.history.push({ at: this.now().toISOString(), event: 'released' });
      }
      return undefined;
    });
  }

  fingerprintOf(plan: Parameters<typeof spokenFingerprint>[0]): string {
    return spokenFingerprint(plan);
  }
}
