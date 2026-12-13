import { Cf09Desk } from '../gptnative/desk.js';
import { sharedExchange } from '../gptnative/exchange.js';
import { InstagramPublisher, type PlatformPublisher, YouTubePublisher } from '../publish/platforms.js';
import { PublishDesk } from '../publish/queue.js';
import { YouTubeAdapter } from '../adapters/youtube/youtube.js';
import type { Platform } from '../core/publishing.js';
import { AutopilotController } from '../autopilot/controller.js';
import { KnowledgeBase } from '../autopilot/kb.js';
import { TrendseeClient } from '../autopilot/trendsee.js';
import { ScriptQueue } from '../queue/queue.js';
import { qcProviders } from '../qc/providers.js';
import { PROJECT_ROOT, type Env } from '../config/env.js';
import { isValidBotTokenFormat } from '../adapters/telegram.js';
import { Ledger } from '../core/ledger.js';
import { SpeechKitAdapter } from '../adapters/speechkit/speechkit.js';
import type { SpeechKitTransport } from '../adapters/speechkit/transport.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import { OpenAiAdapter } from '../adapters/openai.js';
import { TavilyAdapter } from '../adapters/tavily.js';
import { EditorialController, type EditorialDeps } from '../editorial/controller.js';
import { redact } from '../core/redact.js';
import { FunnelService } from '../funnel/service.js';
import { MiniAppService } from '../miniapp/service.js';
import { BotApp } from './handlers.js';
import { BotStore } from './store.js';
import { esc, HttpTelegramTransport, Messenger, type TgTransport, type TgUpdate } from './telegram.js';
import { type RenderFn, RenderWorker } from './worker.js';
import { DeliveryWorker, recoverDeliveries } from './delivery.js';
import { QcRechecker } from './recheck.js';

/**
 * Запуск бота в процессе сервера (long polling). Webhook и настройки бота не меняются:
 * если у бота установлен webhook, бот не запускается и сообщает причину в журнал.
 */

export function botStartBlockers(env: Env): string[] {
  const r: string[] = [];
  if (!env.BOT_ENABLED) r.push('BOT_ENABLED не равен true');
  if (!env.TELEGRAM_SEND_ENABLED) r.push('TELEGRAM_SEND_ENABLED не равен true (бот не сможет отвечать владельцу)');
  if (!isValidBotTokenFormat(env.TELEGRAM_BOT_TOKEN)) r.push('TELEGRAM_BOT_TOKEN не задан или неверного формата');
  if (!env.TELEGRAM_OWNER_ID || !/^\d+$/.test(env.TELEGRAM_OWNER_ID.split(',')[0]!.trim())) r.push('TELEGRAM_OWNER_ID не задан');
  if (env.IS_RAILWAY && !env.DATA_ON_VOLUME) r.push('каталог данных не на Volume — очередь и история потерялись бы при деплое');
  return r;
}

/** Реальный рендер: Remotion в отдельном дочернем процессе (renderRunner), параметры из окружения. */
export const remotionRender =
  (env: Env): RenderFn =>
  async ({ episode, out, platform, workDir, onEvent, signal, envelope }) => {
    const { renderEpisodeIsolated } = await import('../video/renderRunner.js');
    const { renderPlanFor } = await import('./renderPlan.js');
    const plan = renderPlanFor(env, { episode, platform, out, workDir });
    // огибающая речи: рот анимируется по фактической озвучке
    if (envelope) plan.inputProps = { ...plan.inputProps, envelope };
    return renderEpisodeIsolated({ ...plan, onEvent, cancel: signal });
  };

/** Площадки публикации: подключаются, только если есть ключи (без них — «не готово» в предложении публикации). */
function makePublishers(env: Env, ledger: Ledger, log: (l: string) => void): Partial<Record<Platform, PlatformPublisher>> {
  const out: Partial<Record<Platform, PlatformPublisher>> = {};
  if (env.INSTAGRAM_ACCESS_TOKEN) out.instagram = new InstagramPublisher(env, fetch, ledger);
  try {
    const yt = new YouTubeAdapter(env, ledger);
    if (yt.storedToken()) out.youtube = new YouTubePublisher(env, () => yt.accessToken(), fetch, ledger);
  } catch (e) {
    log(`[publish] YouTube не подключён: ${redact((e as Error).message).slice(0, 120)}`);
  }
  return out;
}

/** Редакция с реальными адаптерами Tavily и OpenAI (каждый вызов — через BudgetGuard). */
async function makeEditorial(env: Env, base: Omit<EditorialDeps, 'env' | 'search' | 'generate'>, adapters?: Pick<EditorialDeps, 'search' | 'generate'>): Promise<EditorialController> {
  const guard = new BudgetGuard(limitsFromEnv(env), base.ledger);
  const tavily = new TavilyAdapter(env, base.ledger, guard);
  const openai = new OpenAiAdapter(env, base.ledger, guard);
  const speechkit = new SpeechKitAdapter(env, base.ledger, guard);
  return new EditorialController({
    env,
    ...base,
    speechkit,
    search: adapters?.search ?? ((o) => tavily.search(o)),
    generate: adapters?.generate ?? ((o) => openai.generate(o)),
  });
}

export interface RunningBot {
  stop(): Promise<void>;
  store: BotStore;
  worker: RenderWorker;
  /** CF-05.2: данные и действия Mini App (поверх того же состояния, без второго конвейера). */
  miniApp: MiniAppService;
  /** CF-06.7: приём событий воронки. */
  funnel: FunnelService;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startBot(
  env: Env,
  opts: { log: (l: string) => void; transport?: TgTransport; render?: RenderFn; editorialAdapters?: Pick<EditorialDeps, 'search' | 'generate'>; ttsTransport?: SpeechKitTransport },
): Promise<RunningBot | undefined> {
  const { log } = opts;
  const blockers = botStartBlockers(env);
  if (blockers.length) {
    log(`бот не запущен: ${blockers.join('; ')}`);
    return undefined;
  }
  const transport = opts.transport ?? new HttpTelegramTransport(env);
  const wh = await transport.call<{ url: string }>('getWebhookInfo', {});
  if (wh.url) {
    log('бот не запущен: у бота установлен webhook. Long polling несовместим с webhook; настройки бота не меняем.');
    return undefined;
  }
  const store = new BotStore(env.CF_DATA_DIR);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const messenger = new Messenger(env, transport);
  const ownerChatId = Number(env.TELEGRAM_OWNER_ID!.split(',')[0]!.trim());
  const autopilotRef: { current?: AutopilotController } = {};
  const editorial = await makeEditorial(env, { store, messenger, ledger, ownerChatId, scheduleSuppressed: () => !!autopilotRef.current?.autonomyEnabled(), log: (l) => log(`[editorial] ${l}`), onRenderQueued: () => void worker.wake() }, opts.editorialAdapters);
  const publish = new PublishDesk({ env, store, messenger, ownerChatId, publishers: makePublishers(env, ledger, log), log: (l) => log(`[publish] ${l}`) });
  // CF-07: постоянная очередь внешних сценариев — основной источник производства
  const queue = new ScriptQueue({ env, store });
  const queueMode = env.CONTENT_SOURCE === 'queue';
  const appDeps = { env, store, messenger, ledger, editorial, publish, queue, log: (l: string) => log(`[bot] ${l}`), onJobQueued: () => void worker.wake() };
  const app = new BotApp(appDeps);
  // CF-09.3: экспериментальный пульт владельца (отдельный каталог, журнал и потолок ≤100 ₽; production-конвейер не затрагивается)
  (appDeps as { cf09?: Cf09Desk }).cf09 = new Cf09Desk({ env, store, messenger, ownerChatId, speechkit: new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), opts.ttsTransport), ...(sharedExchange(env, PROJECT_ROOT) ? { exchange: sharedExchange(env, PROJECT_ROOT)! } : {}), log });
  // Очередь доставки отдельно от очереди производства: Telegram не задерживает рендер
  const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId, log: (l) => log(`[delivery] ${l}`) });
  // BotApp хранит ссылку на deps — очередь доставки подключается после создания воркера
  (appDeps as { delivery?: DeliveryWorker }).delivery = delivery;
  // озвучка SpeechKit через BudgetGuard (в тестах — FakeTtsTransport)
  const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), opts.ttsTransport);
  const worker = new RenderWorker({
    env,
    store,
    messenger,
    app,
    delivery,
    speechkit,
    // платные части автопроверки — только по настройкам (по умолчанию выключены); каждый вызов через BudgetGuard
    qc: qcProviders(env, new OpenAiAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger))),
    onProjectRendered: (pid) => void (queueMode ? Promise.resolve() : editorial.onProjectRendered(pid)).catch(() => {}),
    render: opts.render ?? remotionRender(env),
    ownerChatId,
    log: (l) => log(`[render] ${l}`),
  });

  const apKb = new KnowledgeBase(env.CF_DATA_DIR);
  const apGuard = new BudgetGuard(limitsFromEnv(env), ledger);
  const apTavily = new TavilyAdapter(env, ledger, apGuard);
  const apOpenai = new OpenAiAdapter(env, ledger, apGuard);
  const autopilot = new AutopilotController({
    env,
    publicationPolicyApproved: () => !!store.snapshot().autoPublishPolicy?.approved,
    autoPublish: (id) => publish.autoPublish(id, true),
    store,
    messenger,
    ledger,
    kb: apKb,
    ownerChatId,
    // CF-07: в режиме очереди Tavily и Trendsee не подключаются; OpenAI нужен только для адаптации текста и QC
    ...(queueMode ? {} : { search: opts.editorialAdapters?.search ?? ((o: Parameters<typeof apTavily.search>[0]) => apTavily.search(o)) }),
    generate: opts.editorialAdapters?.generate ?? ((o) => apOpenai.generate(o)),
    queue,
    speechkit: new SpeechKitAdapter(env, ledger, apGuard, opts.ttsTransport),
    ...(queueMode ? {} : { trendsee: new TrendseeClient(env) }),
    onRenderQueued: () => void worker.wake(),
    deliver: (id) => delivery.enqueue(id, 'auto'),
    log: (l) => log(`[autopilot] ${l}`),
  });
  (appDeps as { autopilot?: AutopilotController }).autopilot = autopilot;
  // CF-07.2: повторная ИИ-проверка готового MP4 (хеш, сохранённая транскрипция, без рендера и озвучки)
  const rechecker = new QcRechecker({ env, store, messenger, ownerChatId, speechkit, qc: qcProviders(env, new OpenAiAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger))), onDone: (pid) => autopilot.afterRecheck(pid), log: (l) => log(`[recheck] ${l}`) });
  (appDeps as { recheck?: QcRechecker['start'] }).recheck = (pid: string) => rechecker.start(pid);

  const rec = await store.tx((s) => store.recover(s));
  if (rec.requeued.length || rec.attention.length) {
    log(`восстановление после перезапуска: в очередь ${rec.requeued.join(', ') || '—'}, требуют внимания ${rec.attention.join(', ') || '—'}`);
    if (rec.attention.length) {
      await messenger.send(ownerChatId, `⚠️ Сервер перезапускался: ${rec.attention.length} задач ждут решения. Повторной оплаты не было — откройте «📂 Мои мультфильмы».`).catch(() => {});
    }
  }
  // Мультфильмы, ожидающие решения после сбоя (в том числе до обновления): напоминание с кнопкой повтора.
  const waiting = Object.values(store.snapshot().projects).filter((p) => p.status === 'needs_attention');
  for (const p of waiting) {
    await messenger
      .send(ownerChatId, `⚠️ «${esc(p.title.slice(0, 40))}» ждёт решения после сбоя. Повтор бесплатный.`, { inline_keyboard: app.projectButtons(p) })
      .catch(() => {});
  }
  void worker.wake();
  // Доставка: отправки, прерванные перезапуском, и видео, не доставленные до появления очереди (например, p6), —
  // «неизвестно»: автоматического повтора нет (защита от дублей), владелец получает кнопку «Получить готовое видео».
  const unknown = await store.tx((s) => recoverDeliveries(s, new Date().toISOString(), () => ++s.seq));
  for (const dl of unknown) {
    const p = store.snapshot().projects[dl.projectId];
    if (!p) continue;
    await messenger
      .send(ownerChatId, `📦 Видео «${esc(p.title.slice(0, 40))}» готово, но не уверен, что оно дошло. Нет в чате — нажмите «📥 Получить видео».`, { inline_keyboard: app.projectButtons(p) })
      .catch(() => {});
  }
  void delivery.wake();
  const deliveryTick = setInterval(() => void delivery.wake(), 30_000);
  // Периодическая повторная доставка готовых, но не отправленных видео (без перерендера).
  const redeliver = setInterval(() => void worker.wake(), 5 * 60_000);
  // Расписание редакции: утренний пакет, отложенные пакеты, недельное предложение, очередь платных задач редакции.
  // CF-04: публикация утверждённых пакетов и статистика (в этом же процессе, без новых серверов)
  const publishTick = setInterval(() => void publish.tick().catch((e: unknown) => log(`[publish] ${redact((e as Error).message)}`)), env.PUBLISH_TICK_SEC * 1000);
  const interrupted = await rechecker.recover();
  if (interrupted.length) log(`[recheck] повторные проверки прерваны перезапуском (без автоплатежа): ${interrupted.join(', ')}`);
  const recovered = await publish.recover();
  if (recovered.length) log(`[publish] прерванные публикации отмечены «неизвестно» (без автоповтора): ${recovered.join(', ')}`);
  // CF-05: автопилот — конвейер «исследование → … → готовые MP4»; после перезапуска цикл продолжается (или ждёт кнопки)
  autopilotRef.current = autopilot;
  const apRec = await autopilot.recover();
  if (apRec.interrupted.length || apRec.resumed.length) log(`[autopilot] восстановление: ждут кнопки ${apRec.interrupted.join(', ') || '—'}, продолжены ${apRec.resumed.join(', ') || '—'}`);
  const autopilotTick = setInterval(() => void autopilot.tick().catch((e: unknown) => log(`[autopilot] ${redact((e as Error).message)}`)), 30_000);
  // CF-07: в режиме очереди редакционные расписания, уведомления и исследования не запускаются (модуль остаётся в коде)
  const editorialTick = queueMode ? undefined : setInterval(() => void editorial.tick().catch((e: unknown) => log(`[editorial] ${redact((e as Error).message)}`)), 30_000);
  if (!queueMode) void editorial.tick().catch(() => {});

  let stopped = false;
  const loop = (async () => {
    let backoff = 2000;
    while (!stopped) {
      try {
        const offset = store.snapshot().offset;
        const updates = await transport.call<TgUpdate[]>('getUpdates', { offset, timeout: env.BOT_POLL_TIMEOUT_SEC }, { timeoutMs: (env.BOT_POLL_TIMEOUT_SEC + 15) * 1000 });
        backoff = 2000;
        for (const u of updates) {
          if (stopped) break;
          try {
            await app.handleUpdate(u);
          } catch (e) {
            log(`[bot] ошибка обработки update ${u.update_id}: ${redact((e as Error).message)}`);
          }
        }
      } catch (e) {
        if (stopped) break;
        log(`[bot] getUpdates: ${redact((e as Error).message)} — повтор через ${backoff / 1000} с`);
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 60_000);
      }
    }
  })();
  log(
    `бот запущен (long polling, владелец ${ownerChatId}); рендер: отдельный процесс, параллельность ${env.RENDER_CONCURRENCY}, GL ${env.RENDER_GL}, сегмент ${env.RENDER_SEGMENT_FRAMES} кадров, тайм-аут кадра ${env.RENDER_FRAME_TIMEOUT_MS / 1000} с, задачи ${env.RENDER_JOB_TIMEOUT_MIN} мин, сборка Remotion: ${env.REMOTION_BUNDLE_DIR ?? 'webpack при рендере'}`,
  );
  const kb = apKb;
  const funnel = new FunnelService(store);
  return {
    store,
    worker,
    funnel,
    miniApp: new MiniAppService({ env, store, ledger, kb, autopilot, publish, funnel, queue, recheck: (pid) => rechecker.start(pid), sendForReview: (pid) => app.sendBlockedForReview(ownerChatId, pid) }),
    async stop() {
      stopped = true;
      clearInterval(redeliver);
      clearInterval(deliveryTick);
      delivery.stop();
      if (editorialTick) clearInterval(editorialTick);
      clearInterval(publishTick);
      clearInterval(autopilotTick);
      worker.stop();
      await Promise.race([loop, sleep(1000)]);
    },
  };
}
