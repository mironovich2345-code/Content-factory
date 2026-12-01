import type { Env } from '../config/env.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import type { Ledger } from '../core/ledger.js';
import { redact } from '../core/redact.js';
import type { GenerateOptions } from '../adapters/openai.js';
import type { TavilyResult, TavilySearchOptions } from '../adapters/tavily.js';
import type { BotStore } from '../bot/store.js';
import { newToken } from '../bot/store.js';
import { esc, type InlineKeyboard, type Messenger, splitMessage, type TgCallbackQuery } from '../bot/telegram.js';
import type { BotState } from '../bot/types.js';
import { applyOwnerEdit, checkDescriptions, type PublishPlatform } from './descriptions.js';
import { currentVersion, digestText, scriptFullText, selectForDigest } from './digest.js';
import { fakeProblems, fakeStoryboard } from './fixtures.js';
import { batchCostEstimate, generateBatch, libraryCostEstimate, planLibrary, type PlanItem, productionForecastRub, revalidate, validateExpert, validateScript } from './library.js';
import { mergeProblems, RESEARCH_QUERIES, researchCostEstimate, runResearch } from './research.js';
import { isDue, isoWeek, validHhmm, zoned } from './schedule.js';
import { type DigestPackage, type EditorialState, emptyEditorial, isDemoOrigin, type JobBudget, type LibraryScript, type PaidProposal, type PendingEditorialInput } from './types.js';
import { cleanupTemp, volumeUsage } from './volume.js';
import { voicingForecast, type VoicingDeps } from '../production/voicing.js';
import { BudgetCeilingError, BudgetMeter, newJobBudget, remainingRub } from './meter.js';
import { estimateOpenAiRub, estimateTavilyRub } from '../adapters/pricing.js';
import { modelFor } from '../adapters/openaiModels.js';

/**
 * Редакция CF-03.2 в Telegram: недельное исследование, пул проблем, библиотека сценариев, утреннее согласование.
 *
 * Платные операции (Tavily, OpenAI) запускаются только кнопкой «Запустить за ≈ X ₽» после показа оценки.
 * Кнопка привязана к конкретному предложению и токену: повторное нажатие не повторяет оплату.
 * Неизвестный тариф = блокировка (NaN), а не 0 ₽. Лимиты 5 / 50 / 300 ₽ проверяет BudgetGuard на каждом запросе.
 */

export interface EditorialDeps {
  /** Озвучка (CF-03.3): прогноз расходов с учётом кеша. */
  speechkit?: VoicingDeps['speechkit'];
  env: Env;
  store: BotStore;
  messenger: Messenger;
  ledger: Ledger;
  ownerChatId: number;
  search?: (o: TavilySearchOptions) => Promise<TavilyResult[]>;
  generate?: (o: GenerateOptions) => Promise<{ text: string; costRub: number }>;
  /** Поставлен рендер (предварительный, бесплатный) — разбудить воркер. */
  onRenderQueued?: () => void;
  log?: (l: string) => void;
  now?: () => Date;
}

type Reply = { text: string; keyboard?: InlineKeyboard };
const rub = (v: number) => (Number.isFinite(v) ? `${v.toFixed(2).replace('.', ',')} ₽` : 'не рассчитано');
const ed = (s: BotState): EditorialState => (s.editorial ??= emptyEditorial());

export class EditorialController {
  private readonly log: (l: string) => void;
  private readonly now: () => Date;
  private running: Promise<void> | undefined;

  constructor(private readonly d: EditorialDeps) {
    this.log = d.log ?? (() => {});
    this.now = d.now ?? (() => new Date());
  }

  private get env(): Env {
    return this.d.env;
  }
  private snap(): EditorialState {
    return this.d.store.snapshot().editorial ?? emptyEditorial();
  }
  private today() {
    return zoned(this.now(), this.env.EDITORIAL_TIMEZONE);
  }
  private guard(): BudgetGuard {
    return new BudgetGuard(limitsFromEnv(this.env), this.d.ledger, this.now);
  }
  private send(text: string, keyboard?: InlineKeyboard) {
    return this.d.messenger.send(this.d.ownerChatId, text, keyboard?.length ? { inline_keyboard: keyboard } : undefined);
  }
  private async sendLong(text: string, keyboard?: InlineKeyboard) {
    const parts = splitMessage(text);
    for (let i = 0; i < parts.length; i++) await this.send(parts[i]!, i === parts.length - 1 ? keyboard : undefined);
  }

  // ======================================================== экраны

  ideasScreen(): Reply {
    const e = this.snap();
    const allActive = Object.values(e.problems).filter((p) => p.status === 'new' || p.status === 'scripted').sort((a, b) => b.score - a.score);
    const active = allActive.filter((p) => !isDemoOrigin(p));
    const demoCount = allActive.length - active.length;
    const week = isoWeek(this.today().date);
    const scripts = Object.values(e.scripts);
    const ready = scripts.filter((s) => s.status === 'ready' && !s.demo).length;
    const lastRun = Object.values(e.research).sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
    const r = researchCostEstimate(this.env);
    const plan = planLibrary(e, week, this.env.LIBRARY_TARGET, this.env.RESEARCH_POOL_SIZE);
    const lib = libraryCostEstimate(this.env, plan.length);
    const text = [
      '💡 <b>Идеи: пул проблем и библиотека сценариев</b>',
      '',
      `Пул: <b>${active.length} из ${this.env.RESEARCH_POOL_SIZE}</b> подтверждённых проблем${active.length < this.env.RESEARCH_POOL_SIZE ? ' (неполный)' : ''} · неделя ${week}${lastRun ? ` · исследование ${lastRun.finishedAt?.slice(0, 10) ?? lastRun.status}` : ' · исследований ещё не было'}`,
      demoCount ? `🧪 Демо: ${demoCount} проблем и ${scripts.filter((s) => s.demo).length} сценариев — не входят в пул, расписание и публикацию.` : '',
      ...active.slice(0, 10).map((p, i) => `${i + 1}. <b>${esc(p.title)}</b> — ${p.score}/100, юмор ${p.humorPotential}/5`),
      active.length > 10 ? `…и ещё ${active.length - 10}` : '',
      '',
      `Библиотека: ${scripts.filter((s) => !s.demo).length} реальных сценариев, готовы к пакету ${ready}; на неделю нужно ещё ${plan.length}.`,
      '',
      `🔎 Недельное исследование: ≈ ${rub(r.totalRub)} (Tavily ${rub(r.tavilyRub)}, OpenAI ${rub(r.openaiRub)})`,
      `📚 Библиотека (${plan.length} сцен.): ≈ ${rub(lib.totalRub)} — ${lib.batches} запрос(ов) по ≈ ${rub(lib.perBatchRub)}, описания публикаций — в тех же запросах`,
      'Платные операции запускаются только вашей кнопкой после оценки. Trendsee — не подключён (по согласованию).',
    ]
      .filter((x) => x !== '')
      .join('\n');
    const kb: InlineKeyboard = [
      [{ text: '🔎 Исследование недели', callback_data: 'eR' }, { text: '📚 Сценарии на неделю', callback_data: 'eL' }],
      [{ text: '☀️ Пакет на сегодня', callback_data: 'eT' }],
    ];
    if (!scripts.some((s) => s.demo)) kb.push([{ text: '🧪 Заполнить демо-данными (бесплатно)', callback_data: 'eM' }]);
    else kb.push([{ text: '🧹 Удалить демо-данные', callback_data: 'eX' }]);
    return { text, keyboard: kb };
  }

  planScreen(): Reply {
    const e = this.snap();
    const scripts = Object.values(e.scripts).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const label: Record<LibraryScript['status'], string> = { ready: '📝 готов', invalid: '⛔ не прошёл проверку', in_package: '📦 в пакете', approved: '✅ утверждён', rejected: '🗑 отклонён', postponed: '⏸ отложен' };
    const pk = Object.values(e.packages).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 3);
    return {
      text: [
        '🗓 <b>Контент-план</b>',
        '',
        `Утреннее согласование: ${this.env.MORNING_DIGEST_TIME} (${this.env.EDITORIAL_TIMEZONE}), ${this.env.DIGEST_SIZE} сценария в пакете.`,
        ...pk.map((p) => `📦 ${p.date}: ${p.scriptIds.length} сцен., ${p.status}${Object.keys(p.approvals).length ? `, утверждено ${Object.keys(p.approvals).length}` : ''}`),
        '',
        '<b>Библиотека</b>',
        ...(scripts.length ? scripts.slice(0, 15).map((s) => `<code>${s.id}</code> ${esc(currentVersion(s).storyboard.title)} · v${s.current} · ${label[s.status]}`) : ['пусто — начните с «💡 Предложить идеи»']),
        '',
        'Производство (озвучка, синхронизация) — CF-03.3, проверка качества — CF-03.4, публикация по расписанию — CF-05.',
      ].join('\n'),
      keyboard: scripts.slice(0, 6).map((s) => [{ text: `📄 ${currentVersion(s).storyboard.title.slice(0, 40)}`, callback_data: `eS|${s.id}` }]),
    };
  }

  // ======================================================== кнопки

  /** Возвращает true, если кнопка относится к редакции и обработана. */
  async onCallback(q: TgCallbackQuery, action: string, args: string[]): Promise<boolean> {
    const answer = (t?: string) => this.d.messenger.answerCallback(q.id, t);
    switch (action) {
      case 'eR':
        await answer();
        await this.propose('research', {});
        return true;
      case 'eL':
        await answer();
        await this.propose('library', {});
        return true;
      case 'eT':
        await answer();
        await this.sendDigest({ force: true });
        return true;
      case 'eM':
        await answer('Демо-данные');
        await this.fillDemo();
        return true;
      case 'eX':
        await answer('Демо-данные удалены');
        await this.clearDemo();
        return true;
      case 'eS': {
        await answer();
        const s = this.snap().scripts[args[0] ?? ''];
        if (s) await this.sendLong(scriptFullText(this.env, this.snap(), s), this.scriptButtons(s));
        return true;
      }
      case 'eP':
      case 'eD':
        await this.onProposal(q, action === 'eP', args[0] ?? '', args[1] ?? '');
        return true;
      case 'pa':
      case 'pf':
      case 'ps':
      case 'pr':
      case 'px':
      case 'pp':
      case 'pv':
        await this.onPackage(q, action, args);
        return true;
      case 'de': {
        const [sid = '', pl = '', v = ''] = args;
        const s = this.snap().scripts[sid];
        if (!s || String(s.current) !== v) {
          await answer('Версия сценария изменилась');
          return true;
        }
        const platform: PublishPlatform = pl === 'i' ? 'instagram' : 'youtube';
        await this.d.store.tx((st) => {
          st.pending = { kind: 'description_edit', scriptId: sid, version: s.current, platform, token: newToken(), at: this.d.store.nowIso() } satisfies PendingEditorialInput;
        });
        await answer();
        await this.send(
          `✏️ Описание ${platform === 'youtube' ? 'YouTube Shorts' : 'Instagram Reels'} для «${esc(currentVersion(s).storyboard.title)}».\nОтправьте текст. Можно по полям:\n<code>Заголовок: …\nОписание: …\nВывод: …\nХештеги: #офис #карьера #ИИ</code>\nТекст без меток заменит описание. /cancel — отмена.`,
        );
        return true;
      }
      default:
        return false;
    }
  }

  scriptButtons(s: LibraryScript): InlineKeyboard {
    return [[
      { text: '✏️ Описание YouTube', callback_data: `de|${s.id}|y|${s.current}` },
      { text: '✏️ Описание Instagram', callback_data: `de|${s.id}|i|${s.current}` },
    ]];
  }

  // ======================================================== согласование платных операций

  /** Предложение платной операции с оценкой и кнопкой. Без цены (NaN) кнопка не показывается. */
  async propose(kind: PaidProposal['kind'], params: Record<string, string | number>, note = ''): Promise<PaidProposal | undefined> {
    const e = this.snap();
    let estimate: number;
    let what: string;
    if (kind === 'research') {
      const r = researchCostEstimate(this.env);
      estimate = r.totalRub;
      what = `🔎 <b>Недельное исследование</b>: ${this.envQueries()} поисковых запросов Tavily (за неделю) + анализ OpenAI, отбор ${this.env.RESEARCH_POOL_SIZE} проблем.\nTavily ${rub(r.tavilyRub)} · OpenAI ${rub(r.openaiRub)}`;
    } else if (kind === 'library') {
      const plan = planLibrary(e, isoWeek(this.today().date), this.env.LIBRARY_TARGET, this.env.RESEARCH_POOL_SIZE);
      if (!plan.length) {
        await this.send(Object.keys(e.problems).length ? '📚 Библиотека на неделю уже собрана.' : '📚 Пул проблем пуст — сначала недельное исследование (или демо-данные).');
        return undefined;
      }
      const lib = libraryCostEstimate(this.env, plan.length);
      estimate = lib.totalRub;
      params = { ...params, count: plan.length };
      what = `📚 <b>Библиотека сценариев</b>: ${plan.length} шт. (основные по пулу + дополнительные к лучшим проблемам), ${lib.batches} запросов OpenAI по ${this.env.LIBRARY_BATCH}, описания YouTube/Instagram — в тех же запросах. Не больше одного исправления на запрос.`;
    } else {
      const target = this.snap().scripts[String(params.scriptId)];
      if (target?.demo) {
        await this.send('🧪 Это демо-сценарий: доработка и варианты через OpenAI доступны только для реальных сценариев библиотеки.');
        return undefined;
      }
      const n = kind === 'variants' ? 4 : 1;
      estimate = batchCostEstimate(this.env, Math.min(n, this.env.LIBRARY_BATCH)) * Math.ceil(n / Math.max(1, this.env.LIBRARY_BATCH)) * 1.5;
      what = kind === 'variants' ? '🎭 <b>Четыре варианта одной темы</b> (разные сюжеты)' : '✏️ <b>Новая версия сценария</b> по вашим замечаниям';
    }
    if (!Number.isFinite(estimate)) {
      await this.send(`${what}\n\n⛔ Стоимость не рассчитана: не заданы тарифы (OPENAI_PRICE_INPUT_USD_PER_1M, OPENAI_PRICE_OUTPUT_USD_PER_1M, TAVILY_PRICE_USD_PER_CREDIT, USD_RUB_RATE). Неизвестная цена не считается нулевой — запуск заблокирован.${note}`);
      return undefined;
    }
    const block = this.guard().precheckTotal(Math.min(estimate, this.env.BUDGET_DAILY_RUB), true);
    const p = await this.d.store.tx((st) => {
      const x = ed(st);
      x.seq += 1;
      const prop: PaidProposal = { id: `bp${x.seq}`, kind, estimateRub: Math.round(estimate * 100) / 100, params, token: newToken(), status: 'proposed', createdAt: this.d.store.nowIso() };
      x.proposals[prop.id] = prop;
      return prop;
    });
    const over = estimate > this.env.BUDGET_DAILY_RUB ? `\n⚠️ Оценка больше дневного лимита ${this.env.BUDGET_DAILY_RUB} ₽ — генерация растянется на несколько дней (продолжение — автоматически в рамках согласованной суммы).` : '';
    await this.send(
      `${what}\n\nОценка: <b>≈ ${rub(estimate)}</b>${over}${block ? `\n⛔ Сейчас запуск невозможен: ${esc(block)}` : ''}${note}`,
      block ? [] : [[{ text: `▶️ Запустить за ≈ ${rub(estimate)}`, callback_data: `eP|${p.id}|${p.token}` }, { text: 'Отмена', callback_data: `eD|${p.id}|${p.token}` }]],
    );
    return p;
  }

  /**
   * Согласование производства со звуком: прогноз озвучки по каждому мультфильму (реплики из кеша — бесплатно),
   * рендер и звуковой монтаж — 0 ₽ API. Кнопка запускает по задаче на мультфильм, каждая со своим потолком.
   */
  async proposeProduction(projectIds: string[]): Promise<PaidProposal | undefined> {
    if (!this.d.speechkit) {
      await this.send('🎙 Озвучка не настроена — производство со звуком недоступно.');
      return undefined;
    }
    const st = this.d.store.snapshot();
    const rows: string[] = [];
    const params: Record<string, string | number> = { projects: projectIds.join(',') };
    let total = 0;
    let lines = 0;
    let cached = 0;
    for (const pid of projectIds) {
      const p = st.projects[pid];
      if (!p) continue;
      const ver = p.versions.find((v) => v.v === (p.approvedVersion ?? p.currentVersion)) ?? p.versions.at(-1)!;
      const f = voicingForecast(this.env, ver.episode, this.d.speechkit);
      params[`f_${pid}`] = Math.round(f.rub * 100) / 100;
      total += f.rub;
      lines += f.lines;
      cached += f.cachedLines;
      rows.push(`• ${esc(p.title)} — ${f.lines} реплик${f.requests < f.lines ? ` связной речью в ${f.requests} запрос${f.requests === 1 ? '' : f.requests < 5 ? 'а' : 'ов'}` : ''}${f.cachedLines ? `, из кеша ${f.cachedLines}` : ''}: ≈ ${rub(f.rub)}`);
    }
    const block = total > 0 ? this.guard().precheckTotal(total, true) : undefined;
    const prop = await this.d.store.tx((s) => {
      const x = ed(s);
      x.seq += 1;
      const pr: PaidProposal = { id: `bp${x.seq}`, kind: 'production', estimateRub: Math.round(total * 100) / 100, params, token: newToken(), status: 'proposed', createdAt: this.d.store.nowIso() };
      x.proposals[pr.id] = pr;
      return pr;
    });
    await this.send(
      [
        `🎙 <b>Производство ${projectIds.length} мультфильм${projectIds.length === 1 ? 'а' : 'ов'} со звуком</b>`,
        ...rows,
        '',
        `Озвучка SpeechKit (Василий, LiveTTS): ${lines} реплик, из кеша ${cached} — <b>≈ ${rub(total)}</b>`,
        'Рендер, эффекты, музыка и сведение — на нашем сервере, 0 ₽ API. Немой предварительный ролик не создаётся.',
        `Лимиты: ${this.env.BUDGET_PER_OPERATION_RUB} ₽ / запрос, ${this.env.BUDGET_DAILY_RUB} ₽ / день, ${this.env.BUDGET_MONTHLY_RUB} ₽ / месяц.`,
        block ? `⛔ Сейчас запуск невозможен: ${esc(block)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      block ? [] : [[{ text: total > 0 ? `▶️ Запустить за ≈ ${rub(total)}` : '▶️ Запустить (озвучка из кеша, 0 ₽)', callback_data: `eP|${prop.id}|${prop.token}` }, { text: 'Отмена', callback_data: `eD|${prop.id}|${prop.token}` }]],
    );
    return prop;
  }

  /** Итог пакета: когда все мультфильмы пакета готовы — время производства и фактическая себестоимость. */
  async onProjectRendered(projectId: string): Promise<void> {
    const st = this.d.store.snapshot();
    const p = st.projects[projectId];
    if (!p?.packageId) return;
    const pkg = st.editorial?.packages[p.packageId];
    if (!pkg || pkg.summarySentAt) return;
    const projects = Object.values(st.projects).filter((x) => x.packageId === pkg.id && !x.supersededAt);
    if (!projects.length || projects.some((x) => x.status !== 'rendered' && x.status !== 'video_approved' && x.status !== 'rejected')) return;
    const ready = projects.filter((x) => x.video);
    const cost = ready.reduce((a, x) => a + (x.video?.audio?.costRub ?? 0), 0);
    const startedAt = Object.values(st.editorial?.proposals ?? {}).find((pr) => pr.kind === 'production' && String(pr.params.projects ?? '').split(',').includes(projectId))?.params.startedAt;
    const minutes = startedAt ? (Date.now() - Date.parse(String(startedAt))) / 60000 : undefined;
    await this.d.store.tx((s) => void (ed(s).packages[pkg.id]!.summarySentAt = this.d.store.nowIso()));
    await this.send(
      [
        `🏁 <b>Пакет ${pkg.date.split('-').reverse().join('.')} готов</b>: ${ready.length} из ${projects.length} мультфильмов со звуком.`,
        ...ready.map((x) => `• ${esc(x.title)} — ${x.video!.durationSec.toFixed(1)} с, ${rub(x.video?.audio?.costRub ?? 0)}`),
        `Себестоимость пакета: <b>${rub(cost)}</b>${minutes !== undefined ? ` · время производства ${minutes.toFixed(0)} мин` : ''}.`,
      ].join('\n'),
    );
  }

  private envQueries(): number {
    return RESEARCH_QUERIES.length;
  }

  private async onProposal(q: TgCallbackQuery, approve: boolean, id: string, token: string): Promise<void> {
    const res = await this.d.store.tx((st) => {
      const x = ed(st);
      const p = x.proposals[id];
      if (!p || p.token !== token || p.status !== 'proposed') return { error: `Уже обработано${p ? `: ${p.status}` : ''}` };
      p.status = approve ? 'approved' : 'declined';
      p.token = newToken();
      if (!approve) return { p: structuredClone(p) };
      // потолок задания хранится на Volume; повторное нажатие сюда не попадёт (status уже approved)
      p.budget = newJobBudget(p.estimateRub);
      if (p.kind === 'production') {
        // производство со звуком: по задаче на мультфильм, у каждой — свой потолок (прогноз озвучки его реплик)
        const jobs: string[] = [];
        for (const pid of String(p.params.projects ?? '').split(',').filter(Boolean)) {
          const proj = st.projects[pid];
          if (!proj || proj.status !== 'script_approved' || proj.supersededAt || !proj.approvedHash) continue;
          const f = Number(p.params[`f_${pid}`] ?? 0);
          const { job } = this.d.store.enqueue(st, { kind: 'render', projectId: pid, version: proj.approvedVersion ?? 1, scriptHash: proj.approvedHash, paid: f > 0, ...(f > 0 ? { approvedBudgetRub: f } : {}) });
          job.params = { voiced: 1, proposalId: p.id };
          jobs.push(job.id);
        }
        p.params.startedAt = this.d.store.nowIso();
        return { p: structuredClone(p), job: jobs.join(', '), production: true };
      }
      const kind = p.kind === 'research' ? 'research' : 'library';
      const { job } = this.d.store.enqueue(st, { kind, projectId: 'editorial', version: 1, scriptHash: p.id, paid: true, approvedBudgetRub: p.estimateRub });
      job.params = { proposalId: p.id };
      return { p: structuredClone(p), job: job.id };
    });
    if ('error' in res) {
      await this.d.messenger.answerCallback(q.id, res.error);
      return;
    }
    await this.d.messenger.answerCallback(q.id, approve ? 'Запущено' : 'Отменено');
    await this.d.messenger.clearButtons(q.message!.chat.id, q.message!.message_id);
    if (approve && 'production' in res) {
      await this.send(`▶️ Производство запущено: ${res.job ? `задачи <code>${res.job}</code>` : 'нет мультфильмов, ожидающих производства'}. Согласовано ≈ ${rub(res.p.estimateRub)}. Прогресс каждого мультфильма — отдельным сообщением; доставка не задерживает следующие.`);
      this.d.onRenderQueued?.();
      return;
    }
    if (approve) {
      await this.send(`▶️ Согласовано ≈ ${rub(res.p.estimateRub)}. Задача <code>${'job' in res ? res.job : ''}</code> в очереди; расходы — в «💰 Расходы».`);
      void this.runJobs();
    }
  }

  // ======================================================== выполнение платных задач

  /** Выполняет задачи редакции из очереди по одной (переживает перезапуск: состояние на Volume). */
  async runJobs(): Promise<void> {
    // если очередь уже обрабатывается — дождаться этой обработки (одна задача редакции одновременно)
    this.running ??= this.processQueue().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async processQueue(): Promise<void> {
      for (;;) {
        const nowIso = this.now().toISOString();
        const job = await this.d.store.tx((st) => {
          const j = Object.values(st.jobs)
            .filter((x) => (x.kind === 'research' || x.kind === 'library') && x.status === 'queued' && (!x.notBefore || x.notBefore <= nowIso))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
          if (!j) return undefined;
          j.status = 'running';
          j.attempts += 1;
          j.startedAt = this.d.store.nowIso();
          return structuredClone(j);
        });
        if (!job) return;
        const prop = this.snap().proposals[String(job.params?.proposalId ?? '')];
        try {
          if (!prop) throw new Error('предложение бюджета не найдено');
          if (prop.kind === 'research') await this.doResearch(job.id, prop);
          else await this.doLibrary(job.id, prop);
        } catch (e) {
          const msg = redact((e as Error).message).slice(0, 300);
          this.log(`редакция ${job.id}: ${msg}`);
          await this.d.store.tx((st) => {
            const j = st.jobs[job.id]!;
            j.status = 'failed';
            j.error = msg;
            j.finishedAt = this.d.store.nowIso();
          });
          await this.send(`⚠️ Задача редакции <code>${job.id}</code> остановлена: ${esc(msg)}\nАвтоматического повтора нет — повторный запуск только новой кнопкой с оценкой.`).catch(() => {});
        }
      }
  }

  /** Платные вызовы задания под его согласованным потолком (проверка остатка перед каждым запросом). */
  private metered(prop: PaidProposal): { search: NonNullable<EditorialDeps['search']>; generate: NonNullable<EditorialDeps['generate']> } {
    const meter = new BudgetMeter(this.d.store, prop.id);
    const env = this.env;
    return {
      search: async (o) => {
        const credits = o.depth === 'advanced' ? 2 : 1;
        let usage: { credits: number; costRub: number } | undefined;
        const r = await meter.run(estimateTavilyRub(env, credits), async () => {
          const results = await this.d.search!({ ...o, onUsage: (u) => (usage = u) });
          return { results, costRub: usage?.costRub ?? Number.NaN, tavilyCredits: usage?.credits ?? credits };
        });
        return r.results;
      },
      generate: async (o) => {
        const est = estimateOpenAiRub(env, o.instructions + o.input, o.maxOutputTokens ?? env.OPENAI_MAX_OUTPUT_TOKENS, modelFor(env, o.task));
        return meter.run(est, () => this.d.generate!(o));
      },
    };
  }

  private budgetLine(b: JobBudget | undefined): string {
    if (!b) return '';
    return `Бюджет задания: потрачено ${rub(b.spentRub)} из ${rub(b.approvedRub)}${b.reservedRub ? `, в резерве ${rub(b.reservedRub)}` : ''}${b.uncertainRub ? `, неопределённо ${rub(b.uncertainRub)}` : ''}; запросов ${b.requests}${b.tavilyCredits ? `; Tavily: ${b.tavilyCredits} кредитов (по ответам поиска; расчётная стоимость по PAYG, бесплатная квота не вычитается)` : ''}`;
  }

  private async doResearch(jobId: string, prop: PaidProposal): Promise<void> {
    if (!this.d.search || !this.d.generate) throw new Error('Tavily/OpenAI не настроены');
    const t = this.today();
    const week = isoWeek(t.date);
    // дедупликация — только с реальными проблемами (демо-данные не участвуют)
    const known = Object.values(this.snap().problems).filter((p) => !isDemoOrigin(p));
    const m = this.metered(prop);
    const run = await runResearch({ env: this.env, search: m.search, generate: m.generate, log: this.log }, known, t.date);
    const merged = await this.d.store.tx((st) => {
      const x = ed(st);
      const m = mergeProblems(x, run.problems, { week, origin: 'research', now: this.d.store.nowIso() }, this.env.RESEARCH_POOL_SIZE);
      x.seq += 1;
      x.research[`rr${x.seq}`] = { id: `rr${x.seq}`, week, status: 'done', estimateRub: prop.estimateRub, costRub: run.costRub, queries: RESEARCH_QUERIES.length, found: run.found, kept: m.added, startedAt: st.jobs[jobId]!.startedAt, finishedAt: this.d.store.nowIso(), ...(run.errors.length ? { error: run.errors.join('; ').slice(0, 500) } : {}) };
      const j = st.jobs[jobId]!;
      j.status = 'done';
      j.finishedAt = this.d.store.nowIso();
      return m;
    });
    const real = Object.values(this.snap().problems).filter((p) => p.status === 'new' && !isDemoOrigin(p));
    const top = real.sort((a, b) => b.score - a.score).slice(0, 5);
    const full = real.length >= this.env.RESEARCH_POOL_SIZE;
    await this.send(
      [
        `🔎 <b>Исследование ${week} готово</b>: найдено материалов ${run.found}, новых проблем ${merged.added}, объединено дубликатов ${merged.merged}, отклонено без подтверждённых свежих источников ${run.rejected}.`,
        `Пул: <b>${real.length} из ${this.env.RESEARCH_POOL_SIZE}</b> подтверждённых проблем${full ? '' : ' — пул НЕПОЛНЫЙ'}.`,
        this.budgetLine(this.snap().proposals[prop.id]?.budget),
        ...top.map((p, i) => `${i + 1}. ${esc(p.title)} — ${p.score}/100`),
        run.errors.length ? `\nЗамечания: ${esc(run.errors.slice(0, 3).join('; '))}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    await this.propose('library', {});
  }

  private async doLibrary(jobId: string, prop: PaidProposal): Promise<void> {
    if (!this.d.generate) throw new Error('OpenAI не настроен');
    const week = isoWeek(this.today().date);
    const variants = prop.kind === 'variants';
    const rewrite = prop.kind === 'rewrite';
    let items: PlanItem[];
    if (rewrite || variants) {
      const s = this.snap().scripts[String(prop.params.scriptId)];
      if (!s) throw new Error('сценарий не найден');
      items = rewrite ? [{ problemId: s.problemId, angle: s.angle, feedback: String(prop.params.feedback ?? '') }] : Array.from({ length: 4 }, () => ({ problemId: s.problemId, angle: 'variant' as const }));
    } else items = planLibrary(this.snap(), week, this.env.LIBRARY_TARGET, this.env.RESEARCH_POOL_SIZE);
    const batch = Math.max(1, this.env.LIBRARY_BATCH);
    const m = this.metered(prop);
    let made = 0;
    let bad = 0;
    let stop = false;
    const createdIds: string[] = [];
    const progress = await this.send(`📚 Генерация: 0 / ${items.length}…`).catch(() => undefined);
    for (let i = 0; i < items.length; i += batch) {
      const chunk = items.slice(i, i + batch);
      const est = batchCostEstimate(this.env, chunk.length);
      // остаток согласованной суммы (на Volume: переживает перенос на завтра и перезапуск), без допусков сверх неё
      const left = remainingRub(this.snap().proposals[prop.id]!.budget!);
      if (est > left + 1e-9) {
        await this.finishJob(jobId, 'done', `остановлено: остаток согласованной суммы ${rub(left)} меньше оценки запроса ${rub(est)}`);
        await this.send(`📚 Остановлено на ${made} сценариях: согласованная сумма исчерпана.\n${this.budgetLine(this.snap().proposals[prop.id]?.budget)}\nПродолжение — только новой кнопкой с оценкой.`);
        return;
      }
      const block = this.guard().precheckTotal(est, true);
      if (block) {
        if (/дневной/.test(block)) {
          const next = new Date(this.now().getTime() + 86_400_000);
          const notBefore = `${zoned(next, this.env.EDITORIAL_TIMEZONE).date}T00:10:00${tzOffset(this.env.EDITORIAL_TIMEZONE, next)}`;
          await this.d.store.tx((st) => {
            const j = st.jobs[jobId]!;
            j.status = 'queued';
            j.notBefore = new Date(notBefore).toISOString();
          });
          await this.send(`⏸ Дневной лимит ${this.env.BUDGET_DAILY_RUB} ₽: готово ${made} из ${items.length}. Продолжу завтра после 00:10 в рамках согласованной суммы.`);
          return;
        }
        throw new Error(block);
      }
      const ids = await this.d.store.tx((st) => chunk.map(() => `ls${++ed(st).seq}`));
      let r: Awaited<ReturnType<typeof generateBatch>>;
      try {
        r = await generateBatch({ env: this.env, generate: m.generate }, this.snap(), chunk, (k) => ids[k]!, { exceptScriptId: rewrite ? String(prop.params.scriptId) : undefined });
      } catch (e) {
        if (e instanceof BudgetCeilingError) {
          await this.finishJob(jobId, 'done', e.message);
          await this.send(`📚 Остановлено на ${made} сценариях: ${esc(e.message)}`);
          return;
        }
        throw e;
      }
      if (r.stoppedByBudget) stop = true;
      await this.d.store.tx((st) => {
        const x = ed(st);
        r.results.forEach((res, k) => {
          const id = ids[k]!;
          if (rewrite) {
            const s = x.scripts[String(prop.params.scriptId)]!;
            if (!res.storyboard) return;
            const v = s.versions.length + 1;
            const val = revalidate(this.env, res, s.id, v);
            s.versions.push({ ...val.version!, source: 'openai', feedback: String(prop.params.feedback ?? ''), createdAt: this.d.store.nowIso() });
            s.current = v;
            s.forecastRub = productionForecastRub(this.env, res.storyboard, val.version!.episode);
            if (s.status !== 'in_package') s.status = val.version!.validation.ok ? 'ready' : 'invalid';
            this.supersede(st, s, v);
            createdIds.push(s.id);
            return;
          }
          // сценарий, не прошедший проверку даже после исправления, в библиотеку не попадает;
          // проблема остаётся в пуле и будет запланирована снова
          if (!res.storyboard) {
            this.log(`сценарий для ${res.item.problemId} отклонён проверкой: ${res.errors.slice(0, 3).join('; ')}`);
            return;
          }
          const val = revalidate(this.env, res, id, 1);
          x.scripts[id] = {
            id,
            problemId: res.item.problemId,
            week,
            angle: res.item.angle,
            status: 'ready',
            versions: [{ ...val.version!, source: 'openai', createdAt: this.d.store.nowIso() }],
            current: 1,
            forecastRub: productionForecastRub(this.env, res.storyboard, val.version!.episode),
            createdAt: this.d.store.nowIso(),
          };
          const pr = x.problems[res.item.problemId];
          if (pr && res.storyboard && pr.status === 'new') pr.status = 'scripted';
          createdIds.push(id);
        });
      });
      made += r.results.filter((x) => x.storyboard).length;
      bad += r.results.filter((x) => !x.storyboard).length;
      if (progress) await this.d.messenger.edit(this.d.ownerChatId, progress.message_id, `📚 Генерация: ${Math.min(i + batch, items.length)} / ${items.length} (готово ${made}, не прошли проверку ${bad})`).catch(() => {});
      if (stop) {
        await this.finishJob(jobId, 'done', 'исправление не выполнено: остаток согласованной суммы');
        await this.send(`📚 Остановлено на ${made} сценариях: на запрос исправления не хватило согласованной суммы.\n${this.budgetLine(this.snap().proposals[prop.id]?.budget)}`);
        return;
      }
    }
    await this.finishJob(jobId, 'done');
    if (variants) {
      await this.makePackage(createdIds.filter((id) => this.snap().scripts[id]?.status === 'ready'), 'variants');
      return;
    }
    if (rewrite) {
      const s = this.snap().scripts[String(prop.params.scriptId)]!;
      await this.sendLong(`✏️ Новая версия v${s.current}:\n\n${scriptFullText(this.env, this.snap(), s)}`, this.scriptButtons(s));
      await this.refreshPackagesFor(s.id);
      return;
    }
    await this.send(`📚 <b>Библиотека пополнена</b>: готово ${made}, не прошли проверку ${bad} (после одного исправления). Всего готовых к пакету: ${Object.values(this.snap().scripts).filter((s) => s.status === 'ready' && !s.demo).length}.\n${this.budgetLine(this.snap().proposals[prop.id]?.budget)}`);
  }

  private async finishJob(jobId: string, status: 'done' | 'failed', note?: string) {
    await this.d.store.tx((st) => {
      const j = st.jobs[jobId]!;
      j.status = status;
      j.finishedAt = this.d.store.nowIso();
      if (note) j.error = note;
    });
  }

  // ======================================================== утреннее согласование

  async sendDigest(opts: { force?: boolean } = {}): Promise<DigestPackage | undefined> {
    const t = this.today();
    if (!opts.force && this.snap().schedule.lastDigestDate === t.date) return undefined;
    // дата фиксируется ДО отправки: после перезапуска пакет того же дня не дублируется
    await this.d.store.tx((st) => void (ed(st).schedule.lastDigestDate = t.date));
    const ids = selectForDigest(this.snap(), this.env.DIGEST_SIZE);
    if (!ids.length && opts.force) {
      // ручной запрос при пустой реальной библиотеке — демонстрационный пакет с явной пометкой
      const demo = selectForDigest(this.snap(), this.env.DIGEST_SIZE, [], { demo: true });
      if (demo.length) return this.makePackage(demo, 'demo');
    }
    if (!ids.length) {
      await this.send('☀️ Утренний пакет: в библиотеке нет готовых сценариев.\nЗапустите недельное исследование и генерацию сценариев в «💡 Предложить идеи».', [[{ text: '💡 Открыть идеи', callback_data: 'scr|ideas' }]]);
      return undefined;
    }
    return this.makePackage(ids, 'mixed');
  }

  private async makePackage(ids: string[], mode: DigestPackage['mode']): Promise<DigestPackage> {
    const t = this.today();
    const pkg = await this.d.store.tx((st) => {
      const x = ed(st);
      x.seq += 1;
      const p: DigestPackage = { id: `pk${x.seq}`, date: t.date, mode, scriptIds: ids, status: 'sent', token: newToken(), approvals: {}, createdAt: this.d.store.nowIso() };
      x.packages[p.id] = p;
      for (const id of ids) if (x.scripts[id]) x.scripts[id]!.status = 'in_package';
      return p;
    });
    const m = await this.send(digestText(this.env, this.snap(), pkg, this.spent()), this.packageButtons(pkg));
    await this.d.store.tx((st) => void (ed(st).packages[pkg.id]!.messageId = m.message_id));
    return pkg;
  }

  private spent() {
    const s = this.d.ledger.summary(this.now());
    return { today: s.today, month: s.month };
  }

  packageButtons(p: DigestPackage): InlineKeyboard {
    const t = p.token;
    const kb: InlineKeyboard = [[{ text: '✅ Утвердить все', callback_data: `pa|${p.id}|${t}` }, { text: '📖 Полные сценарии', callback_data: `pf|${p.id}` }]];
    p.scriptIds.forEach((_, i) => {
      const n = i + 1;
      kb.push([
        { text: `✅ ${n}`, callback_data: `ps|${p.id}|${i}|${t}` },
        { text: `✏️ ${n}`, callback_data: `pr|${p.id}|${i}|${t}` },
        { text: `🔁 ${n}`, callback_data: `px|${p.id}|${i}|${t}` },
        { text: `🎭 ${n}`, callback_data: `pv|${p.id}|${i}|${t}` },
      ]);
    });
    kb.push([{ text: `⏸ Отложить на ${this.env.DIGEST_POSTPONE_HOURS} ч`, callback_data: `pp|${p.id}|${t}` }]);
    return kb;
  }

  private async onPackage(q: TgCallbackQuery, action: string, args: string[]): Promise<void> {
    const [pid = '', a1 = '', a2 = ''] = args;
    const idx = ['ps', 'pr', 'px', 'pv'].includes(action) ? Number(a1) : -1;
    const token = idx >= 0 ? a2 : a1;
    const pkg = this.snap().packages[pid];
    if (!pkg) {
      await this.d.messenger.answerCallback(q.id, 'Пакет не найден');
      return;
    }
    if (action === 'pf') {
      await this.d.messenger.answerCallback(q.id);
      for (const id of pkg.scriptIds) {
        const s = this.snap().scripts[id];
        if (s) await this.sendLong(scriptFullText(this.env, this.snap(), s), this.scriptButtons(s));
      }
      return;
    }
    if (pkg.token !== token) {
      await this.d.messenger.answerCallback(q.id, 'Кнопка устарела — используйте последнее сообщение пакета');
      return;
    }
    const sid = idx >= 0 ? pkg.scriptIds[idx] : undefined;
    if (idx >= 0 && !sid) {
      await this.d.messenger.answerCallback(q.id, 'Нет такого сценария');
      return;
    }
    if (action === 'pa' || action === 'ps') {
      const targets = action === 'pa' ? pkg.scriptIds : [sid!];
      const res = await this.d.store.tx((st) => {
        const x = ed(st);
        const p = x.packages[pid]!;
        const done: string[] = [];
        const skipped: string[] = [];
        const created: string[] = [];
        for (const id of targets) {
          const s = x.scripts[id];
          if (!s) continue;
          const v = currentVersion(s);
          if (p.approvals[id] === v.hash) continue; // уже утверждён — повтор нажатия
          if (!v.validation.ok || !v.episode) {
            skipped.push(v.storyboard.title);
            continue;
          }
          p.approvals[id] = v.hash;
          s.status = 'approved';
          s.approvedHash = v.hash;
          // мультфильм для производства: та же версия эпизода, утверждена владельцем
          const proj = this.d.store.createProject(st, { title: v.storyboard.title, episode: v.episode, source: 'openai' });
          if (s.demo) proj.demo = true;
          this.d.store.transition(proj, 'script_approved', `утверждено в пакете ${p.id}, сценарий ${s.id} v${v.v}`);
          proj.approvedVersion = 1;
          proj.approvedHash = proj.versions[0]!.hash;
          s.projectId = proj.id;
          proj.packageId = p.id;
          if (this.env.PACKAGE_PREVIEW_RENDER) this.d.store.enqueue(st, { kind: 'render', projectId: proj.id, version: 1, scriptHash: proj.approvedHash, paid: false });
          done.push(v.storyboard.title);
          created.push(proj.id);
        }
        p.status = p.scriptIds.every((id) => p.approvals[id]) ? 'approved' : Object.keys(p.approvals).length ? 'partial' : p.status;
        p.token = newToken();
        return { done, skipped, created };
      });
      await this.d.messenger.answerCallback(q.id, res.done.length ? `Утверждено: ${res.done.length}` : 'Уже утверждено');
      await this.refreshPackage(pid);
      if (res.done.length || res.skipped.length) {
        await this.send(
          [
            res.done.length ? `✅ Утверждено: ${res.done.map(esc).join('; ')}.` : '',
            res.skipped.length ? `⛔ Не утверждены (не прошли проверку): ${res.skipped.map(esc).join('; ')}.` : '',
            res.done.length && this.env.PACKAGE_PREVIEW_RENDER ? 'Запущен немой предварительный рендер (включён PACKAGE_PREVIEW_RENDER).' : '',
          ]
            .filter(Boolean)
            .join('\n'),
        );
      }
      if (res.done.length && this.env.PACKAGE_PREVIEW_RENDER) this.d.onRenderQueued?.();
      if (res.created.length && this.env.VOICE_PRODUCTION_ENABLED && !this.env.PACKAGE_PREVIEW_RENDER) await this.proposeProduction(res.created);
      return;
    }
    if (action === 'pr') {
      const s = this.snap().scripts[sid!]!;
      await this.d.store.tx((st) => {
        st.pending = { kind: 'script_rework', scriptId: s.id, version: s.current, token: newToken(), at: this.d.store.nowIso() } satisfies PendingEditorialInput;
      });
      await this.d.messenger.answerCallback(q.id);
      await this.send(`✏️ Напишите, что доработать в «${esc(currentVersion(s).storyboard.title)}». Новая версия потребует нового утверждения. /cancel — отмена.`);
      return;
    }
    if (action === 'px') {
      const res = await this.d.store.tx((st) => {
        const x = ed(st);
        const p = x.packages[pid]!;
        if (p.approvals[sid!]) return { error: 'Сценарий уже утверждён' };
        const repl = selectForDigest(x, 1, [...p.scriptIds, ...Object.values(x.packages).flatMap((o) => o.scriptIds)])[0];
        if (!repl) return { error: 'Нет других готовых сценариев' };
        x.scripts[sid!]!.status = 'ready';
        x.scripts[repl]!.status = 'in_package';
        p.scriptIds[idx] = repl;
        p.token = newToken();
        return { repl };
      });
      await this.d.messenger.answerCallback(q.id, 'error' in res ? res.error : 'Тема заменена');
      if (!('error' in res)) await this.refreshPackage(pid);
      return;
    }
    if (action === 'pv') {
      await this.d.messenger.answerCallback(q.id);
      await this.propose('variants', { scriptId: sid! });
      return;
    }
    if (action === 'pp') {
      const resendAt = new Date(this.now().getTime() + this.env.DIGEST_POSTPONE_HOURS * 3_600_000).toISOString();
      await this.d.store.tx((st) => {
        const p = ed(st).packages[pid]!;
        p.status = 'postponed';
        p.resendAt = resendAt;
        p.token = newToken();
      });
      await this.d.messenger.answerCallback(q.id, 'Отложено');
      await this.d.messenger.clearButtons(q.message!.chat.id, q.message!.message_id);
      await this.send(`⏸ Пакет отложен на ${this.env.DIGEST_POSTPONE_HOURS} ч — пришлю снова.`);
    }
  }

  private async refreshPackage(pid: string): Promise<void> {
    const p = this.snap().packages[pid];
    if (!p?.messageId) return;
    await this.d.messenger.edit(this.d.ownerChatId, p.messageId, digestText(this.env, this.snap(), p, this.spent()), { inline_keyboard: p.status === 'approved' ? [] : this.packageButtons(p) }).catch(() => {});
  }

  private async refreshPackagesFor(scriptId: string): Promise<void> {
    const pk = Object.values(this.snap().packages).filter((p) => p.scriptIds.includes(scriptId) && p.status !== 'closed');
    for (const p of pk) {
      await this.d.store.tx((st) => {
        const x = ed(st).packages[p.id]!;
        delete x.approvals[scriptId];
        x.token = newToken();
        if (x.status === 'approved') x.status = 'partial';
      });
      await this.refreshPackage(p.id);
    }
  }

  /**
   * Новая версия утверждённого сценария: утверждение снимается, мультфильм старой версии помечается устаревшим,
   * его рендер в очереди отменяется — производство и публикация устаревшей версии невозможны.
   */
  private supersede(st: BotState, s: LibraryScript, newVersion: number): void {
    delete s.approvedHash;
    if (!s.projectId) return;
    const p = st.projects[s.projectId];
    delete s.projectId;
    if (!p) return;
    p.supersededAt = this.d.store.nowIso();
    p.supersededNote = `сценарий ${s.id} изменён: v${newVersion}`;
    if (['script_ready', 'revision_requested', 'script_approved', 'rendering', 'rendered', 'needs_attention'].includes(p.status)) this.d.store.transition(p, 'rejected', p.supersededNote);
    for (const j of Object.values(st.jobs)) if (j.projectId === p.id && j.status === 'queued') j.status = 'cancelled';
  }

  // ======================================================== текст от владельца

  async acceptText(chat: number, text: string): Promise<void> {
    const pend = this.d.store.snapshot().pending as PendingEditorialInput | undefined;
    await this.d.store.tx((st) => void delete st.pending);
    if (!pend) return;
    const s = this.snap().scripts[pend.scriptId];
    if (!s || s.current !== pend.version) {
      await this.d.messenger.send(chat, 'Сценарий изменился, пока вы писали. Откройте его заново.');
      return;
    }
    if (pend.kind === 'script_rework') {
      await this.propose('rewrite', { scriptId: s.id, feedback: text.slice(0, 1500) }, `\n\nЗамечания: «${esc(text.slice(0, 300))}»`);
      return;
    }
    const platform = pend.platform ?? 'youtube';
    const cur = currentVersion(s);
    const edited = { ...cur.descriptions, [platform]: applyOwnerEdit(cur.descriptions[platform], text) };
    const chk = checkDescriptions(this.env, edited);
    const v = await this.d.store.tx((st) => {
      const x = ed(st).scripts[s.id]!;
      const base = currentVersion(x);
      const sb = { ...base.storyboard, descriptions: edited };
      // правка описания не меняет формат сценария: экспертный перепроверяется по своему плану
      const val = base.expertPlan ? validateExpert(this.env, { ...base.expertPlan, descriptions: edited }, x.id, x.versions.length + 1) : validateScript(this.env, sb, x.id, x.versions.length + 1);
      x.versions.push({ ...val.version!, source: 'owner', createdAt: this.d.store.nowIso() });
      x.current = x.versions.length;
      if (x.status === 'approved') x.status = 'ready';
      this.supersede(st, x, x.current);
      return x.current;
    });
    await this.refreshPackagesFor(s.id);
    await this.d.messenger.send(
      chat,
      `${chk.ok ? '✅' : '⚠️'} Описание ${platform === 'youtube' ? 'YouTube' : 'Instagram'} сохранено как версия v${v} сценария <code>${s.id}</code>.${chk.ok ? '' : `\nПроверка: ${esc(chk.errors.join('; '))}`}\nВерсия изменилась — нужно новое утверждение.`,
    );
  }

  // ======================================================== демо-данные (бесплатно)

  async fillDemo(): Promise<void> {
    const t = this.today();
    const week = isoWeek(t.date);
    const n = await this.d.store.tx((st) => {
      const x = ed(st);
      if (Object.values(x.scripts).some((s) => s.demo)) return 0;
      mergeProblems(x, fakeProblems(this.env.RESEARCH_POOL_SIZE, week), { week, origin: 'demo', now: this.d.store.nowIso() }, this.env.RESEARCH_POOL_SIZE);
      const probs = Object.values(x.problems).filter((p) => isDemoOrigin(p)).sort((a, b) => b.score - a.score).slice(0, 8);
      probs.forEach((p, i) => {
        const id = `ls${++x.seq}`;
        const sb = fakeStoryboard(i);
        const val = validateScript(this.env, sb, id, 1);
        x.scripts[id] = { id, problemId: p.id, week, angle: 'main', demo: true, status: val.version!.validation.ok ? 'ready' : 'invalid', versions: [{ ...val.version!, source: 'demo', createdAt: this.d.store.nowIso() }], current: 1, forecastRub: productionForecastRub(this.env, sb), createdAt: this.d.store.nowIso() };
        p.status = 'scripted';
      });
      return probs.length;
    });
    await this.send(
      n
        ? `🧪 Демо-данные: ${this.env.RESEARCH_POOL_SIZE} проблем и ${n} сценариев (бесплатно, без OpenAI и Tavily). Они отделены от реальных: не входят в пул, утреннее расписание, платную генерацию и публикацию. Нажмите «☀️ Пакет на сегодня» — придёт пакет с пометкой ДЕМО.`
        : 'Демо-данные уже есть.',
      [[{ text: '☀️ Пакет на сегодня', callback_data: 'eT' }]],
    );
  }

  /** Удаляет демо-проблемы и демо-сценарии (реальные данные и мультфильмы не трогает). */
  async clearDemo(): Promise<void> {
    const n = await this.d.store.tx((st) => {
      const x = ed(st);
      let removed = 0;
      for (const [id, s] of Object.entries(x.scripts)) {
        if (!s.demo) continue;
        delete x.scripts[id];
        removed++;
      }
      for (const [id, p] of Object.entries(x.problems)) if (isDemoOrigin(p)) delete x.problems[id];
      for (const p of Object.values(x.packages)) if (p.mode === 'demo') p.status = 'closed';
      return removed;
    });
    await this.send(`🧹 Демо-данные удалены: сценариев ${n}. Реальная библиотека не изменена.`);
  }

  // ======================================================== расписание

  /** Вызывается раз в 30 с: утренний пакет, отложенные пакеты, недельное предложение исследования, очистка. */
  async tick(): Promise<void> {
    const env = this.env;
    const t = this.today();
    const e = this.snap();
    if (env.EDITORIAL_SCHEDULE_ENABLED) {
      if (validHhmm(env.MORNING_DIGEST_TIME) && isDue(t, env.MORNING_DIGEST_TIME) && e.schedule.lastDigestDate !== t.date) await this.sendDigest();
      for (const p of Object.values(e.packages)) {
        if (p.status === 'postponed' && p.resendAt && p.resendAt <= this.now().toISOString()) {
          await this.d.store.tx((st) => {
            const x = ed(st).packages[p.id]!;
            x.status = 'sent';
            delete x.resendAt;
            x.token = newToken();
          });
          const fresh = this.snap().packages[p.id]!;
          const m = await this.send(digestText(env, this.snap(), fresh, this.spent()), this.packageButtons(fresh));
          await this.d.store.tx((st) => void (ed(st).packages[p.id]!.messageId = m.message_id));
        }
      }
      const week = isoWeek(t.date);
      if (t.weekday === env.WEEKLY_RESEARCH_DAY && isDue(t, env.WEEKLY_RESEARCH_TIME) && e.schedule.lastResearchProposalWeek !== week) {
        await this.d.store.tx((st) => void (ed(st).schedule.lastResearchProposalWeek = week));
        await this.propose('research', {}, '\n\nПлановое предложение недели. Без вашей кнопки исследование не запускается.');
      }
    }
    if (e.schedule.lastCleanupDate !== t.date) {
      await this.d.store.tx((st) => void (ed(st).schedule.lastCleanupDate = t.date));
      const c = cleanupTemp(env.CF_DATA_DIR);
      if (c.removed.length) this.log(`очистка временных файлов: удалено ${c.removed.length}`);
      const v = volumeUsage(env.CF_DATA_DIR);
      if (v && v.usedPercent >= env.VOLUME_WARN_PERCENT) await this.send(`💾 Volume заполнен на ${v.usedPercent} % (свободно ${v.freeMb} МБ из ${v.totalMb}). Готовые видео автоматически не удаляются — нужна политика хранения.`).catch(() => {});
    }
    await this.runJobs();
  }
}

/** Смещение часового пояса вида +03:00 для даты. */
export function tzOffset(tz: string, d: Date): string {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+00:00';
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(part);
  return m ? `${m[1]}:${m[2] ?? '00'}` : '+00:00';
}
