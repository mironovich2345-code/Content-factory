import { copyFileSync, cpSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { OpenAiAdapter } from '../adapters/openai.js';
import { modelFor } from '../adapters/openaiModels.js';
import type { SpeechKitAdapter } from '../adapters/speechkit/speechkit.js';
import type { BotStore } from '../bot/store.js';
import { esc, type Messenger } from '../bot/telegram.js';
import type { TgCallbackQuery } from '../bot/telegram.js';
import { PROJECT_ROOT, type Env } from '../config/env.js';
import { BudgetGuard } from '../core/budget.js';
import { Ledger } from '../core/ledger.js';
import { ExperimentBudget, capRub, reserveFor, type Tier } from './budget.js';
import { estimateFor, planLines } from './estimate.js';
import { exportMaterials } from './export.js';
import type { ExecExchange } from './exchange.js';
import { AttemptQuota, afterStep } from './loop.js';
import { RemoteFlow, resumeBlocker, summarize, type StepResult } from './remote.js';
import { runExperiment, type Llm, type RenderPort } from './pipeline.js';
import { renderStills, renderVideoFile } from './render.js';
import { sandboxAvailable } from './sandbox.js';
import { MaterialsSchema, type Materials } from './types.js';

const run = promisify(execFile);
const ID = /^p\d+(?:-luna|-astra)?$/;

export interface Cf09Deps {
  env: Env;
  store: BotStore;
  messenger: Messenger;
  speechkit: Pick<SpeechKitAdapter, 'synthesize' | 'cacheKeyFor' | 'cache'>;
  ownerChatId: number;
  /** Подмена для тестов: клиент OpenAI/рендер/проверка изоляции. В production не задаётся. */
  llm?: Llm;
  render?: RenderPort;
  sandbox?: () => Promise<{ ok: boolean; reason?: string }>;
  listModels?: () => Promise<string[]>;
  /** CF-09.6: автоматический обмен с исполнителем. Не задан или выключен — прежний ручной обмен через Telegram. */
  exchange?: ExecExchange;
  log?: (l: string) => void;
}

/**
 * CF-09.3: команды владельца /cf09check, /cf09prepare, /cf09run. Работает ТОЛЬКО в отдельном каталоге <данные>/cf09,
 * со своим журналом и потолком ≤100 ₽; производственная очередь, лимиты, секреты и публикация не затрагиваются.
 * Изоляция не отключается и привилегии не повышаются: если unshare недоступен, платный запуск не стартует,
 * а пакет «сценарий + оплаченная озвучка» отправляется владельцу для рендера вне Railway.
 */
export class Cf09Desk {
  private running = false;
  constructor(private readonly d: Cf09Deps) {
    // результат исполнителя приходит без участия человека: тот же приём, что и у присланного архива
    d.exchange?.onResult(async ({ id, resultFile }) => { await this.ingestFile(id, resultFile, 'автоматически от исполнителя', true); });
    d.exchange?.onFailed(async ({ id, reason }) => { await this.say(`⛔ ${id}: задание исполнителя завершилось неудачей — ${reason}. Расходы GPT сохранены, повторной оплаты не будет.`); });
    if (d.exchange) {
      // восстановление после перезапуска/сбоя и периодическая уборка; таймер не удерживает процесс
      void d.exchange.sweep().catch(() => undefined);
      // однократное уведомление владельца при появлении/изменении тревог исполнителя (офлайн, диск, неудачные задания)
      let lastAlerts = '';
      setInterval(() => void d.exchange!.sweep().then(async () => {
        const a = d.exchange!.status().alerts.join('; ');
        if (a && a !== lastAlerts) await this.say(`⚠️ Исполнитель CF-09: ${a}`);
        lastAlerts = a;
      }).catch(() => undefined), 60_000).unref();
    }
  }

  private quota(): AttemptQuota { return new AttemptQuota(path.join(this.base, 'quota'), 'owner'); }

  /** /cf09exec — состояние исполнителя и очереди обмена (бесплатно). */
  async execStatus(): Promise<void> {
    const x = this.d.exchange;
    if (!x) return void (await this.say('Обмен с исполнителем выключен (CF09_EXEC_ENABLED не задан). Работает ручной режим.'));
    const st = x.status();
    const u = this.quota().usage();
    await this.say([`🛰 Исполнитель: ${st.executorOnline ? 'на связи' : 'НЕ на связи'}; очередь: ждут ${st.queued}, в работе ${st.leased}, результатов к обработке ${st.awaitingProcessing}, выполнено ${st.done}, неудач ${st.failed}; диск обмена ${st.diskMb}/${st.maxMb} МБ.`,
      `Месяц: попыток ${u.attempts}/40, готовых роликов ${u.ready}; GPT ${u.gptRub.toFixed(2)} ₽, прочее ${u.otherRub.toFixed(2)} ₽.`, ...st.alerts.map((a) => `⚠️ ${a}`), ...x.failures().slice(-3).map((f) => `❌ ${f.jobId}: ${f.reason.slice(0, 400)}`)].join('\n'));
  }

  private get base(): string { return path.join(path.resolve(PROJECT_ROOT, this.d.env.CF_DATA_DIR), 'cf09'); }
  private dir(id: string): string { return path.join(this.base, id); }
  // сообщения и подписи уходят с parse_mode=HTML: любой текст экранируется (иначе «<каталог>» даёт HTTP 400)
  private say(text: string) { return this.d.messenger.send(this.d.ownerChatId, esc(text)); }
  private model(id: string): string { return id.endsWith('-astra') ? 'Astra' : 'Luna'; }
  private async sendPackage(id: string, file: string, retry = false): Promise<void> {
    if (this.d.exchange?.enabled) {
      if (retry) this.d.exchange.retry(file); else this.d.exchange.enqueue(file);
      await this.say(`📦 ${id}: пакет ${path.basename(file)} поставлен в очередь исполнителя. Результат придёт автоматически; ручная передача не нужна.`);
      return;
    }
    await this.d.messenger.sendFile(this.d.ownerChatId, { method: 'sendDocument', field: 'document', file, caption: esc(`CF-09 ${id}: ${path.basename(file)}. Рендер: sh scripts/cf09-render.sh ${path.basename(file)} — результат (cf09-frames-….tgz) пришлите сюда.`) });
  }
  private sandbox() { return (this.d.sandbox ?? sandboxAvailable)(); }
  private materials(id: string): Materials | undefined {
    const f = path.join(this.dir(id), 'materials.json');
    return existsSync(f) ? MaterialsSchema.parse(JSON.parse(readFileSync(f, 'utf8'))) : undefined;
  }
  private adapter(id: string, allowPaid: boolean, cap: number): OpenAiAdapter {
    mkdirSync(this.dir(id), { recursive: true });
    const ledger = Ledger.inDataDir(this.dir(id));
    return new OpenAiAdapter(this.d.env, ledger, new BudgetGuard({ paidAllowed: allowPaid, perOperationRub: cap, dailyRub: cap, monthlyRub: cap, persistentLedger: true }, ledger));
  }

  /** /cf09check — бесплатно: настройки (без значений), доступность моделей, изоляция, смета (по p34, если подготовлен). */
  async check(id = 'p34'): Promise<void> {
    const env = this.d.env;
    const L: string[] = ['🧪 CF-09: бесплатная проверка (платных запросов нет)'];
    L.push(`Настройки: OPENAI_API_KEY ${env.OPENAI_API_KEY ? 'задан' : 'НЕ задан'}, USD_RUB_RATE ${env.USD_RUB_RATE ?? 'НЕ задан'}, QC_IMAGE_INPUT_TOKENS ${env.QC_IMAGE_INPUT_TOKENS ?? 'НЕ задан'}`);
    L.push(`Модели: анимация ${modelFor(env, 'native')} (reasoning ${env.CF09_REASONING_EFFORT ?? 'low'}), проверка ${modelFor(env, 'native_aux')}, озвучка — Яндекс из кеша. Потолок ${capRub(env)} ₽ на всё, включая исправления.`);
    if (env.OPENAI_API_KEY) {
      try {
        const ids = await (this.d.listModels ?? (() => this.adapter(id, false, 0).listModels()))();
        for (const m of [modelFor(env, 'native'), modelFor(env, 'native_aux')]) L.push(`Модель ${m}: ${ids.includes(m) ? 'доступна аккаунту' : 'НЕ найдена в списке аккаунта (автоподмены нет — остановка)'}`);
      } catch (e) { L.push(`Список моделей не получен: ${(e as Error).message.slice(0, 160)}`); }
    } else L.push('Доступность моделей не проверена: нет ключа.');
    const sb = await this.sandbox();
    L.push(`Изоляция (unshare): ${sb.ok ? 'доступна' : `НЕДОСТУПНА — ${sb.reason ?? ''}`.slice(0, 220)}`);
    if (!sb.ok) L.push('→ Платный запуск здесь не стартует. /cf09prepare подготовит пакет для рендера вне Railway.');
    const m = this.materials(id);
    if (m) {
      const plan = estimateFor(env, m);
      L.push(`Смета по реальным материалам ${id} (${m.totalSec} с, ${m.lines.length} реплик):`, ...planLines(plan));
    } else L.push(`Материалы ${id} не подготовлены — итоговая смета после /cf09prepare ${id}.`);
    await this.say(L.join('\n'));
  }

  /** /cf09prepare p34 — копия сценария и оплаченной озвучки из кеша в отдельный каталог. Новых оплат нет. */
  async prepare(id: string): Promise<void> {
    if (!ID.test(id)) return void (await this.say('Формат: /cf09prepare p34'));
    const project = this.d.store.snapshot().projects[id];
    if (!project) return void (await this.say(`⛔ Проект ${id} не найден.`));
    const out = this.dir(id);
    try {
      const m = await exportMaterials({ env: this.d.env, project, speechkit: this.d.speechkit, dataDir: this.d.env.CF_DATA_DIR, outDir: out });
      const plan = estimateFor(this.d.env, m);
      writeFileSync(path.join(out, 'estimate.json'), JSON.stringify(plan, null, 2));
      const L = [`✅ ${id} подготовлен: «${m.title}», ${m.lines.length} реплик, ${m.totalSec} с. Озвучка из кеша, новых оплат нет.`, ...planLines(plan)];
      const sb = await this.sandbox();
      if (!sb.ok) {
        const pkg = path.join(out, `${id}-package.tgz`);
        await run('tar', ['-czf', pkg, '-C', out, 'materials.json', 'audio']);
        await this.say([...L, 'Изоляция на этом сервере недоступна — шлю пакет (сценарий + озвучка) для рендера вне Railway.'].join('\n'));
        await this.d.messenger.sendFile(this.d.ownerChatId, { method: 'sendDocument', field: 'document', file: pkg, caption: esc(`CF-09 ${id}: пакет материалов (без секретов)`) });
        return;
      }
      await this.say([...L, `Дальше: /cf09run ${id}`].join('\n'));
    } catch (e) {
      await this.say(`⛔ Подготовка ${id} не выполнена: ${(e as Error).message.slice(0, 300)}`);
    }
  }

  /** /cf09run p34 — проверки и смета; платный запуск только после нажатия кнопки подтверждения. */
  async runRequest(id: string, again = false): Promise<void> {
    if (!ID.test(id)) return void (await this.say('Формат: /cf09run p34'));
    const env = this.d.env;
    const m = this.materials(id);
    if (!m) return void (await this.say(`⛔ Сначала /cf09prepare ${id}.`));
    if (existsSync(path.join(this.dir(id), 'report.json')) && !again) return void (await this.say(`⛔ Эксперимент ${id} уже запускался (отчёт сохранён). Повтор — только осознанно: /cf09run ${id} again.`));
    if (this.running) return void (await this.say('⛔ Эксперимент уже выполняется.'));
    const block = await this.blockers(m);
    if (block) return void (await this.say(`⛔ Платный запуск не начат: ${block}`));
    const plan = estimateFor(env, m);
    const token = Math.ceil(plan.worstTotalRub * 100);
    await this.d.messenger.send(this.d.ownerChatId, [`💳 Смета ${id}`, ...planLines(plan), `Жёсткий потолок ${capRub(env)} ₽ включает исправления; сверх него запросы не отправляются.`].join('\n'),
      { inline_keyboard: [[{ text: `✅ Подтверждаю, до ${capRub(env)} ₽`, callback_data: `c9|go|${id}|${token}${again ? '|a' : ''}` }, { text: 'Отмена', callback_data: 'c9|no' }]] });
  }

  // ------------------------------------------------------------------ CF-09.4: генерация на Railway, рендер снаружи
  private tierOf(id: string, m: Materials): Tier | undefined { return this.flow(id, m).load()?.tier; }
  private flow(id: string, m: Materials, tier?: Tier): RemoteFlow {
    const llm: Llm = this.d.llm ?? { generate: (c) => this.adapter(id, true, capRub(this.d.env)).generate({ instructions: c.instructions, input: c.input, images: c.images, jsonSchema: c.jsonSchema, maxOutputTokens: c.maxOutputTokens, operation: c.operation, task: c.task, allowPaid: true, videoId: `cf09-${id}` }) };
    return new RemoteFlow({ env: this.d.env, llm, dir: this.dir(id), materials: m, materialsDir: this.dir(id), director: id.endsWith('-astra') ? 'native' : 'native_aux', ...(tier ? { tier } : {}), log: this.d.log });
  }

  private planFor(id: string, m: Materials, tier?: Tier) { return estimateFor(this.d.env, m, id.endsWith('-astra') ? undefined : 'B', tier); }

  private keyBlockers(m: Materials, id = 'p0', tier?: Tier): string | undefined {
    const env = this.d.env;
    if (!env.OPENAI_API_KEY) return 'нет OPENAI_API_KEY';
    if (env.USD_RUB_RATE === undefined) return 'нет USD_RUB_RATE';
    if (env.QC_IMAGE_INPUT_TOKENS === undefined) return 'нет QC_IMAGE_INPUT_TOKENS';
    const plan = this.planFor(id, m, tier);
    if (!plan.fits || !Number.isFinite(plan.worstTotalRub)) return (id.endsWith('-astra') ? 'Astra не укладывается в потолок или цена неизвестна.' : 'Luna не укладывается в потолок или цена неизвестна.');
    return undefined;
  }

  /** /cf09generate p34 — смета и кнопка. Код GPT на Railway не исполняется. */
  async generateRequest(base: string, astra = false, tierArg?: Tier): Promise<void> {
    // CF-09.6: Luna по умолчанию работает в коммерческом потолке попытки (Standard 15 ₽ = GPT 9 + прочее 6; Pro 25 ₽ = GPT 18 + прочее 7); Astra — прежний потолок, только по явной команде
    const tier: Tier | undefined = astra ? undefined : (tierArg ?? 'standard');
    if (!/^p\d+$/.test(base)) return void (await this.say('Формат: /cf09generate p34 [astra] (по умолчанию Luna; Astra — только по явной команде)'));
    const id = astra ? `${base}-astra` : `${base}-luna`;
    // сравнительный эксперимент: те же материалы (сценарий и озвучка из кеша), отдельный каталог и отдельный бюджет 100 ₽; Luna-режиссёр — только по этой явной команде
    if (!this.materials(id) && this.materials(base)) {
      mkdirSync(this.dir(id), { recursive: true });
      cpSync(path.join(this.dir(base), 'audio'), path.join(this.dir(id), 'audio'), { recursive: true });
      copyFileSync(path.join(this.dir(base), 'materials.json'), path.join(this.dir(id), 'materials.json'));
    }
    const m = this.materials(id);
    if (!m) return void (await this.say(`⛔ Сначала /cf09prepare ${id}.`));
    if (this.running) return void (await this.say('⛔ Платный этап уже выполняется.'));
    const st = this.flow(id, m).load();
    if (st) return void (await this.say(`⛔ Эксперимент ${id} уже начат (v${st.version}, ${st.status}, потрачено ${st.spentRub.toFixed(2)} ₽). Бюджет общий и не сбрасывается. Дальше — пришлите архив кадров cf09-frames-….tgz.`));
    const block = this.keyBlockers(m, id, tier);
    if (block) return void (await this.say(`⛔ Генерация не начата: ${block}`));
    const plan = this.planFor(id, m, tier);
    await this.d.messenger.send(this.d.ownerChatId, [`💳 Смета ${id} (генерация на Railway, рендер снаружи)`, ...planLines(plan), `Единый бюджет на ВСЕ этапы: ${tier ? `тариф ${tier === 'pro' ? 'Pro: 25 ₽ на попытку = GPT 18 + прочее 7' : 'Standard: 15 ₽ на попытку = GPT 9 + прочее 6'} → GPT-потолок ${capRub(this.d.env, tier)} ₽` : `потолок ${capRub(this.d.env)} ₽`}, неприкосновенный резерв ${reserveFor(tier)} ₽ (планируется ≤ ${capRub(this.d.env, tier) - reserveFor(tier)} ₽). Расходы суммируются между генерацией, проверками и исправлениями.`].join('\n'),
      { inline_keyboard: [[{ text: `✅ Подтверждаю, вызвать ${this.model(id)}`, callback_data: `c9|gen|${id}|${Math.ceil(plan.worstTotalRub * 100)}${tier ? `|${tier === 'pro' ? 'p' : 's'}` : ''}` }, { text: 'Отмена', callback_data: 'c9|no' }]] });
  }

  /** /cf09resume p29 [astra] — продолжить остановленный из-за некорректного ответа GPT эксперимент. Платно, поэтому только после кнопки. Бюджет, история и тариф сохраняются; новой попыткой не считается. */
  async resumeRequest(base: string, astra = false): Promise<void> {
    if (!/^p\d+$/.test(base)) return void (await this.say('Формат: /cf09resume p29 [astra]'));
    const id = astra ? `${base}-astra` : `${base}-luna`;
    const m = this.materials(id);
    const st = m ? this.flow(id, m).load() : undefined;
    if (!m || !st) return void (await this.say(`⛔ ${id}: эксперимент не начат.`));
    const no = resumeBlocker(st);
    if (no) return void (await this.say(`⛔ ${id}: продолжение невозможно — ${no}.`));
    if (this.running) return void (await this.say('⛔ Платный этап уже выполняется.'));
    const cap = capRub(this.d.env, st.tier);
    await this.d.messenger.send(this.d.ownerChatId, [
      `♻️ Продолжение ${id} (${this.model(id)})`,
      `Причина остановки: ${(st.stoppedBecause ?? '').slice(0, 300)}`,
      `Сохранено: режиссёрский план${st.draft?.valid.length ? `, принятых сцен ${st.draft.valid.length}` : ''}, история и тариф${st.tier ? ` (${st.tier === 'pro' ? 'Pro' : 'Standard'})` : ''}.`,
      `Уже потрачено ${st.spentRub.toFixed(2)} ₽ из ${cap} ₽ — этот расход НЕ сбрасывается; резерв ${reserveFor(st.tier)} ₽ неприкосновенен. Продолжение не считается новой попыткой месяца.`,
      'Будет не более двух исправляющих запросов, только в пределах остатка бюджета; запрос, который не помещается в бюджет, не отправляется.',
    ].join('\n'), { inline_keyboard: [[{ text: '✅ Подтверждаю продолжение', callback_data: `c9|res|${id}|${Math.round(st.spentRub * 100)}` }, { text: 'Отмена', callback_data: 'c9|no' }]] });
  }

  /** /cf09resend p34 [luna] — повторная отправка уже созданного пакета текущей версии. GPT не вызывается, состояние и расходы не меняются. */
  async resend(base: string, astra = false, diag = false): Promise<void> {
    if (!/^p\d+$/.test(base)) return void (await this.say('Формат: /cf09resend p29 [diag] (повтор рендера тем же пакетом; diag — без платного QC)'));
    const id = astra ? `${base}-astra` : `${base}-luna`;
    const m = this.materials(id);
    const flow = m ? this.flow(id, m) : undefined;
    const st = flow?.load();
    if (!m || !flow || !st) return void (await this.say(`⛔ ${id}: эксперимент не начат.`));
    if (st.status !== 'awaiting_render') return void (await this.say(`⛔ ${id}: статус «${st.status}», ожидающего пакета нет.`));
    try {
      const spent0 = st.spentRub; const calls0 = st.calls.length;
      // CF-09.8.1: пакет сцен тот же (GPT не вызывается), бюджет и квота не меняются; неудачное задание возвращается в очередь исполнителя
      flow.prepareResend(diag);
      const file = path.join(this.dir(id), 'remote', `cf09-scenes-${id}-v${st.version}-${st.want}.tgz`);
      await this.sendPackage(id, existsSync(file) ? file : await flow.buildPackage(flow.load()!), true);
      const after = flow.load()!;
      await this.say(`📦 ${id}: пакет v${st.version} (${st.want === 'final' ? 'итоговое видео' : 'контрольные кадры'}) отправлен ${diag ? 'на ДИАГНОСТИЧЕСКИЙ рендер (QC не вызывается)' : 'повторно'}. Повтор #${after.resends}. GPT не вызывался: ${after.spentRub.toFixed(2)} ₽ (было ${spent0.toFixed(2)} ₽, записей расхода ${calls0}→${after.calls.length}); квота попыток не менялась.`);
    } catch (e) { await this.say(`⛔ ${id}: отправка не удалась: ${(e as Error).message.slice(0, 300)}`); }
  }

  /** /cf09final p34 [astra] — экспериментальный итоговый рендер лучшей версии без QC (бесплатно, публикация запрещена). */
  async final(base: string, astra = false): Promise<void> {
    if (!/^p\d+$/.test(base)) return void (await this.say('Формат: /cf09final p34 [astra]'));
    const id = astra ? `${base}-astra` : `${base}-luna`;
    const m = this.materials(id);
    if (!m) return void (await this.say(`⛔ ${id}: эксперимент не начат.`));
    if (this.running) return void (await this.say('⛔ Платный этап уже выполняется.'));
    await this.step(id, (f) => f.requestFinal(), m);
  }

  /** /cf09compare p34 — метрики Astra и Luna на одинаковых материалах. */
  async compare(base: string): Promise<void> {
    if (!/^p\d+$/.test(base)) return void (await this.say('Формат: /cf09compare p34'));
    const parts = [`${base}-luna`, `${base}-astra`].map((id) => { const m = this.materials(id); const st = m ? this.flow(id, m).load() : undefined; return st ? summarize(st) : `${id}: не запускался`; });
    await this.say(parts.join('\n\n'));
  }

  private async step(id: string, work: (f: RemoteFlow) => Promise<StepResult>, m: Materials, tier?: Tier, rethrow = false): Promise<void> {
    this.running = true;
    try {
      const flow = this.flow(id, m, tier);
      const r = await work(flow);
      const st = this.flow(id, m).load();
      await this.say(st && st.status !== 'awaiting_render' ? `${r.message}\n\n${summarize(st)}` : r.message);
      await afterStep({
        autoExperimental: !!this.d.exchange?.enabled, quota: this.quota(),
        sendPackage: (i, f) => this.sendPackage(i, f), notify: (t) => this.say(t).then(() => undefined),
        deliver: (file, caption) => this.d.messenger.sendFile(this.d.ownerChatId, { method: 'sendVideo', field: 'video', file, caption: esc(caption) }).then(() => undefined),
      }, id, this.flow(id, m), r);
    } catch (e) {
      await this.say(`⛔ ${id}: ${(e as Error).message.slice(0, 300)}`);
      if (rethrow) throw e;
    } finally { this.running = false; }
  }

  /** Архив кадров от внешнего исполнителя (документ cf09-frames-*.tgz) → QC → исправления. */
  async ingestDocument(doc: { file_id: string; file_name?: string; file_size?: number }): Promise<void> {
    const mm = /^cf09-frames-(p\d+(?:-luna|-astra)?)-v\d+-(?:stills|final)\.tgz$/.exec(doc.file_name ?? '');
    if (!mm) return void (await this.say('⛔ Имя файла должно быть cf09-frames-p34-v1-stills.tgz (как выдал исполнитель).'));
    const id = mm[1]!;
    const m = this.materials(id);
    if (!m) return void (await this.say(`⛔ Материалы ${id} не подготовлены.`));
    if (this.running) return void (await this.say('⛔ Платный этап уже выполняется.'));
    const block = this.keyBlockers(m, id, this.tierOf(id, m));
    if (block) return void (await this.say(`⛔ ${block}`));
    const tr = this.d.messenger.transport;
    if (!tr.download) return void (await this.say('⛔ Приём файлов недоступен.'));
    let buf: Buffer;
    try { buf = await tr.download(doc.file_id, 20 * 1024 * 1024); } catch (e) { return void (await this.say(`⛔ Файл не получен: ${(e as Error).message.slice(0, 200)}`)); }
    const file = path.join(this.dir(id), 'remote', `upload-${Date.now()}.tgz`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, buf);
    await this.ingestFile(id, file, `получены (${(buf.length / 1024).toFixed(0)} КБ)`);
  }

  private async ingestFile(id: string, file: string, how: string, rethrow = false): Promise<void> {
    const m = this.materials(id);
    if (!m) return void (await this.say(`⛔ Материалы ${id} не подготовлены.`));
    if (this.running) { if (rethrow) throw new Error('платный этап уже выполняется — результат будет обработан повторно'); return void (await this.say('⛔ Платный этап уже выполняется; результат сохранён, повторите приём.')); }
    await this.say(`📥 Кадры ${id} ${how}. QC выполняется — платный вызов Luna в пределах общего бюджета.`);
    await this.step(id, (f) => f.ingest(file), m, undefined, rethrow);
  }

  private async blockers(m: Materials): Promise<string | undefined> {
    const env = this.d.env;
    if (!env.OPENAI_API_KEY) return 'нет OPENAI_API_KEY';
    if (env.USD_RUB_RATE === undefined) return 'нет USD_RUB_RATE';
    if (env.QC_IMAGE_INPUT_TOKENS === undefined) return 'нет QC_IMAGE_INPUT_TOKENS';
    const sb = await this.sandbox();
    if (!sb.ok) return `безопасная изоляция недоступна (${sb.reason ?? ''}). Изоляцию не отключаю. Пакет для внешнего рендера — /cf09prepare.`.slice(0, 300);
    const plan = estimateFor(env, m);
    if (!plan.fits || !Number.isFinite(plan.worstTotalRub)) return 'Astra не укладывается в потолок или цена неизвестна. Переход на Luna режиссёром — только по вашему решению.';
    return undefined;
  }

  /** Кнопка подтверждения сметы. Токен привязан к сумме худшего случая: изменилась смета — нужно подтвердить заново. */
  async onCallback(q: TgCallbackQuery, args: string[]): Promise<void> {
    const [act, id = '', token = '', again] = args;
    const tier: Tier | undefined = act === 'gen' ? (again === 'p' ? 'pro' : again === 's' ? 'standard' : undefined) : undefined;
    if (act === 'gen') {
      if (q.message) await this.d.messenger.clearButtons(q.message.chat.id, q.message.message_id);
      const mg = this.materials(id);
      if (!mg || !ID.test(id)) return void (await this.d.messenger.answerCallback(q.id, 'Материалы не найдены'));
      const block = this.keyBlockers(mg, id, tier);
      if (block) { await this.d.messenger.answerCallback(q.id, 'Заблокировано'); return void (await this.say(`⛔ ${block}`)); }
      if (String(Math.ceil(this.planFor(id, mg, tier).worstTotalRub * 100)) !== token) { await this.d.messenger.answerCallback(q.id, 'Смета изменилась'); return void (await this.say('⛔ Смета изменилась — повторите /cf09generate.')); }
      if (this.running) return void (await this.d.messenger.answerCallback(q.id, 'Уже выполняется'));
      const qt = this.quota().canStart();
      if (!qt.ok) { await this.d.messenger.answerCallback(q.id, 'Лимит попыток'); return void (await this.say(`⛔ ${qt.reason}`)); }
      this.quota().recordStart(id);
      await this.d.messenger.answerCallback(q.id, 'Запускаю');
      await this.say(`▶️ ${id}: ${this.model(id)} создаёт сцены (код не исполняется на Railway).`);
      void this.step(id, (f) => f.generate(), mg, tier);
      return;
    }
    if (act === 'res') {
      if (q.message) await this.d.messenger.clearButtons(q.message.chat.id, q.message.message_id);
      const mr = this.materials(id);
      const st = mr && ID.test(id) ? this.flow(id, mr).load() : undefined;
      if (!mr || !st) return void (await this.d.messenger.answerCallback(q.id, 'Эксперимент не найден'));
      if (String(Math.round(st.spentRub * 100)) !== token) { await this.d.messenger.answerCallback(q.id, 'Состояние изменилось'); return void (await this.say('⛔ Состояние изменилось — повторите /cf09resume.')); }
      const no = resumeBlocker(st);
      if (no) { await this.d.messenger.answerCallback(q.id, 'Недоступно'); return void (await this.say(`⛔ ${id}: продолжение невозможно — ${no}.`)); }
      if (this.running) return void (await this.d.messenger.answerCallback(q.id, 'Уже выполняется'));
      await this.d.messenger.answerCallback(q.id, 'Продолжаю');
      await this.say(`▶️ ${id}: продолжение после некорректного ответа GPT (новой попыткой не считается).`);
      void this.step(id, (f) => f.resume(), mr, st.tier);
      return;
    }
    if (act !== 'go') { await this.d.messenger.answerCallback(q.id, 'Отменено'); if (q.message) await this.d.messenger.clearButtons(q.message.chat.id, q.message.message_id); return; }
    if (q.message) await this.d.messenger.clearButtons(q.message.chat.id, q.message.message_id);
    const m = this.materials(id);
    if (!m || !ID.test(id)) return void (await this.d.messenger.answerCallback(q.id, 'Материалы не найдены'));
    const block = await this.blockers(m);
    if (block) { await this.d.messenger.answerCallback(q.id, 'Запуск заблокирован'); return void (await this.say(`⛔ ${block}`)); }
    if (String(Math.ceil(estimateFor(this.d.env, m).worstTotalRub * 100)) !== token) { await this.d.messenger.answerCallback(q.id, 'Смета изменилась'); return void (await this.say('⛔ Смета изменилась после показа — повторите /cf09run.')); }
    if (this.running) return void (await this.d.messenger.answerCallback(q.id, 'Уже выполняется'));
    this.running = true;
    await this.d.messenger.answerCallback(q.id, 'Запускаю');
    void this.execute(id, m, again === 'a').finally(() => { this.running = false; });
  }

  private async execute(id: string, m: Materials, _again: boolean): Promise<void> {
    const env = this.d.env;
    const out = path.join(this.dir(id), 'run');
    mkdirSync(out, { recursive: true });
    const cap = capRub(env);
    await this.say(`▶️ ${id}: эксперимент запущен, потолок ${cap} ₽. Сообщу об итоге.`);
    try {
      const adapter = this.adapter(id, true, cap);
      const llm: Llm = this.d.llm ?? { generate: (c) => adapter.generate({ instructions: c.instructions, input: c.input, images: c.images, jsonSchema: c.jsonSchema, maxOutputTokens: c.maxOutputTokens, operation: c.operation, task: c.task, allowPaid: true, videoId: `cf09-${id}` }) };
      const renderEnv = { hideDirs: [path.resolve(PROJECT_ROOT, env.CF_DATA_DIR)], hideFiles: [path.join(PROJECT_ROOT, '.env')].filter(existsSync), workDir: path.join(out, 'sandbox'), browser: process.env.REMOTION_BROWSER_EXECUTABLE };
      const render: RenderPort = this.d.render ?? { stills: (mm, s, f) => renderStills(renderEnv, mm, s, f), video: (mm, s, f) => renderVideoFile(renderEnv, mm, s, f) };
      const result = await runExperiment({ env, materials: m, llm, render, outDir: out, budget: new ExperimentBudget(cap), materialsDir: this.dir(id), log: (l) => this.d.log?.(`[cf09] ${l}`) });
      writeFileSync(path.join(this.dir(id), 'report.json'), JSON.stringify(result, null, 2));
      const best = result.best;
      await this.say([`🏁 ${id}: ${result.verdict === 'accepted' ? 'допущено QC' : result.verdict === 'not_accepted' ? 'НЕ допущено QC (версия только для сравнения)' : 'результата нет'}`, `Потрачено ${result.spentRub.toFixed(2)} ₽ из ${result.capRub} ₽`, ...(best ? [`Лучшая версия v${best.v}, оценка ${best.score}`] : []), ...(result.stoppedBecause ? [`Остановка: ${result.stoppedBecause}`] : [])].join('\n'));
      if (best?.file && existsSync(best.file)) await this.d.messenger.sendFile(this.d.ownerChatId, { method: 'sendVideo', field: 'video', file: best.file, caption: esc(`CF-09 ${id}: v${best.v}, ${best.score}${result.accepted ? '' : ' — не допущено QC, только для сравнения'}`) });
    } catch (e) {
      await this.say(`⛔ ${id}: эксперимент прерван: ${(e as Error).message.slice(0, 300)}`);
    }
  }
}
