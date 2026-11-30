import type { Env } from '../config/env.js';
import { isValidBotTokenFormat } from '../adapters/telegram.js';
import { Ledger } from '../core/ledger.js';
import { redact } from '../core/redact.js';
import { parseChatplacePlatforms, type Platform } from '../video/engine/cta.js';
import { BotApp } from './handlers.js';
import { BotStore } from './store.js';
import { HttpTelegramTransport, Messenger, type TgTransport, type TgUpdate } from './telegram.js';
import { type RenderFn, RenderWorker } from './worker.js';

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

/** Реальный рендер Remotion (загружается лениво, чтобы не тянуть рендерер в процессы без бота). */
export const remotionRender =
  (env: Env): RenderFn =>
  async ({ episode, out, platform, concurrency, onProgress }) => {
    const { renderVideo } = await import('../video/render.js');
    const chatplaceConfirmed = parseChatplacePlatforms(env.CHATPLACE_CONFIRMED_PLATFORMS);
    const r = await renderVideo({ id: 'Episode', props: { episode, platform: platform as Platform, chatplaceConfirmed }, out, concurrency, onProgress });
    return { ms: r.ms, frames: r.frames };
  };

export interface RunningBot {
  stop(): Promise<void>;
  store: BotStore;
  worker: RenderWorker;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startBot(env: Env, opts: { log: (l: string) => void; transport?: TgTransport; render?: RenderFn }): Promise<RunningBot | undefined> {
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
  const app = new BotApp({ env, store, messenger, ledger, log: (l) => log(`[bot] ${l}`), onJobQueued: () => void worker.wake() });
  const worker = new RenderWorker({ env, store, messenger, app, render: opts.render ?? remotionRender(env), ownerChatId, log: (l) => log(`[render] ${l}`) });

  const rec = await store.tx((s) => store.recover(s));
  if (rec.requeued.length || rec.attention.length) {
    log(`восстановление после перезапуска: в очередь ${rec.requeued.join(', ') || '—'}, требуют внимания ${rec.attention.join(', ') || '—'}`);
    if (rec.attention.length) {
      await messenger.send(ownerChatId, `⚠️ После перезапуска сервера задачи ${rec.attention.join(', ')} требуют внимания (повторной оплаты не было). Откройте «📂 Мои мультфильмы».`).catch(() => {});
    }
  }
  void worker.wake();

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
  log(`бот запущен (long polling, владелец ${ownerChatId}, параллельность рендера ${env.RENDER_CONCURRENCY})`);
  return {
    store,
    worker,
    async stop() {
      stopped = true;
      worker.stop();
      await Promise.race([loop, sleep(1000)]);
    },
  };
}
