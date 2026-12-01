import type { Env } from '../config/env.js';
import { isOwner } from '../adapters/telegram.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import type { Ledger } from '../core/ledger.js';
import { assertPublishingAllowed, CURRENT_STAGE } from '../core/publishing.js';
import { CfError } from '../core/errors.js';
import { CHARACTERS } from '../video/characters/specs.js';
import { parseChatplacePlatforms } from '../video/engine/cta.js';
import { CONCEPTS, isReadyScript, loadEpisode, READY_SCRIPTS } from './catalog.js';
import { ctaContextFromEnv } from '../expert/cta.js';
import { dialogues, estimateCost, projectLine, scriptBody, scriptHeader } from './format.js';
import { BotStore, currentVersion, TransitionError } from './store.js';
import { esc, type InlineKeyboard, Messenger, type ReplyKeyboard, splitMessage, type TgCallbackQuery, type TgMessage, type TgUpdate } from './telegram.js';
import { type BotState, type PendingInput, type Project, type ProjectStatus, STATUS_LABEL } from './types.js';
import type { EditorialController } from '../editorial/controller.js';
import { volumeUsage } from '../editorial/volume.js';
import { DELIVERY_LABEL, latestDelivery } from './delivery.js';

/**
 * Обработчики бота @gena_content_factory_bot (CF-03.1).
 *
 * Безопасность:
 *  - отвечает только TELEGRAM_OWNER_ID в личном чате; сообщения остальных игнорируются без ответа,
 *    на чужие нажатия кнопок — только всплывающее «Нет доступа» (сообщений чужим бот не пишет);
 *  - каждое обновление обрабатывается один раз (update_id сохраняется на Volume до побочных эффектов);
 *  - кнопки содержат id мультфильма, версию и одноразовый токен состояния: после любого перехода токен меняется,
 *    поэтому повторное нажатие и кнопки старых сообщений не запускают действие повторно;
 *  - публикации нет: даже утверждённое видео не отправляется на площадки (CF-05, по отдельному согласованию).
 */

export const MENU = {
  create: '🎬 Создать мультфильм',
  ideas: '💡 Предложить идеи',
  mine: '📂 Мои мультфильмы',
  plan: '🗓 Контент-план',
  chars: '👥 Персонажи',
  costs: '💰 Расходы',
  settings: '⚙️ Настройки',
} as const;

export function menuKeyboard(): ReplyKeyboard {
  return {
    keyboard: [[{ text: MENU.create }, { text: MENU.ideas }], [{ text: MENU.mine }, { text: MENU.plan }], [{ text: MENU.chars }, { text: MENU.costs }], [{ text: MENU.settings }]],
    resize_keyboard: true,
    is_persistent: true,
  };
}

/** Сообщения старше этого при запуске считаются устаревшими (бот был выключен) и не исполняются. */
export const STALE_MESSAGE_SEC = 300;

export interface BotDeps {
  env: Env;
  store: BotStore;
  messenger: Messenger;
  ledger: Ledger;
  /** Разбудить воркер рендера после постановки задачи. */
  onJobQueued?: () => void;
  /** Редакция CF-03.2: утренние пакеты, исследование, библиотека сценариев. */
  editorial?: EditorialController;
  /** Очередь доставки готовых видео (CF-03.2.2). */
  delivery?: { enqueue(projectId: string, requestedBy: 'auto' | 'owner', method?: 'video' | 'document'): Promise<{ created: boolean; reason?: string }> };
  log?: (line: string) => void;
  now?: () => Date;
}

type Reply = { text: string; keyboard?: InlineKeyboard };

export class BotApp {
  private readonly log: (l: string) => void;
  private readonly now: () => Date;

  constructor(private readonly d: BotDeps) {
    this.log = d.log ?? (() => {});
    this.now = d.now ?? (() => new Date());
  }

  private get env(): Env {
    return this.d.env;
  }

  /** Обработка одного обновления. Исключения перехватывает вызывающий (runner). */
  async handleUpdate(u: TgUpdate): Promise<void> {
    const fresh = await this.d.store.tx((s) => this.d.store.markUpdate(s, u.update_id));
    if (!fresh) {
      this.log(`update ${u.update_id}: уже обработан — пропуск`);
      return;
    }
    if (u.message) await this.onMessage(u.message);
    else if (u.callback_query) await this.onCallback(u.callback_query);
  }

  private ownerChat(m: TgMessage | undefined, fromId: number | undefined): boolean {
    return !!m && m.chat.type === 'private' && isOwner(this.env, fromId) && m.chat.id === fromId;
  }

  // ---------------------------------------------------------------- сообщения

  private async onMessage(m: TgMessage): Promise<void> {
    if (!this.ownerChat(m, m.from?.id)) {
      this.d.store.event('access.denied', { kind: 'message', chatType: m.chat.type });
      this.log('сообщение не от владельца — проигнорировано');
      return;
    }
    if (this.now().getTime() / 1000 - m.date > STALE_MESSAGE_SEC) {
      this.log('устаревшее сообщение (бот был выключен) — не исполняется');
      return;
    }
    const chat = m.chat.id;
    const text = (m.text ?? '').trim();
    if (!text) return;

    if (text === '/start' || text === '/menu') {
      await this.d.store.tx((s) => void delete s.pending);
      await this.d.messenger.send(chat, this.welcome(), menuKeyboard());
      return;
    }
    if (text === '/cancel') {
      const had = await this.d.store.tx((s) => {
        const p = !!s.pending;
        delete s.pending;
        return p;
      });
      await this.d.messenger.send(chat, had ? 'Ввод замечаний отменён.' : 'Нечего отменять.', menuKeyboard());
      return;
    }
    const screen = (Object.entries(MENU) as [keyof typeof MENU, string][]).find(([, label]) => label === text)?.[0];
    if (screen) {
      await this.d.store.tx((s) => void delete s.pending);
      const r = this.screen(screen);
      await this.sendLong(chat, r.text, r.keyboard);
      return;
    }
    const pending = this.d.store.snapshot().pending;
    if (pending) {
      if (pending.kind === 'script_rework' || pending.kind === 'description_edit') await this.d.editorial?.acceptText(chat, text);
      else await this.acceptFeedback(chat, text);
      return;
    }
    await this.d.messenger.send(chat, 'Выберите действие в меню ниже. Замечания к сценарию или видео принимаются после кнопки «Доработать» / «Замечания».', menuKeyboard());
  }

  private async acceptFeedback(chat: number, text: string): Promise<void> {
    const res = await this.d.store.tx((s) => {
      const raw = s.pending;
      if (!raw || raw.kind === 'script_rework' || raw.kind === 'description_edit') return { ok: false as const, msg: 'Замечания сейчас не ожидаются.' };
      const pend = raw as PendingInput;
      delete s.pending;
      const p = s.projects[pend.projectId];
      if (!p || p.token !== pend.token) return { ok: false as const, msg: 'Мультфильм изменился, пока вы писали. Откройте его заново в «Мои мультфильмы».' };
      const fb = { at: this.d.store.nowIso(), target: pend.kind === 'script_feedback' ? ('script' as const) : ('video' as const), version: pend.version, videoSha256: pend.videoSha256, text: text.slice(0, 3000) };
      p.feedback.push(fb);
      if (pend.kind === 'script_feedback') this.d.store.transition(p, 'revision_requested', 'замечания владельца');
      // для видео статус не меняется: замечание сохраняется к конкретному sha256
      p.updatedAt = this.d.store.nowIso();
      this.d.store.event('feedback', { projectId: p.id, target: fb.target, version: fb.version });
      return { ok: true as const, p: structuredClone(p), kind: pend.kind };
    });
    if (!res.ok) {
      await this.d.messenger.send(chat, res.msg, menuKeyboard());
      return;
    }
    const p = res.p;
    if (res.kind === 'script_feedback') {
      await this.d.messenger.send(
        chat,
        [
          `✏️ Замечания к <b>${esc(p.title)}</b> v${p.currentVersion} сохранены.`,
          '',
          'Автоматическая доработка сценария по замечаниям (новая версия через OpenAI с согласованием бюджета) — этап <b>CF-03.2</b>. Сейчас новая версия не создаётся, замечание хранится в истории мультфильма.',
        ].join('\n'),
        { inline_keyboard: this.projectButtons(p) },
      );
    } else {
      await this.d.messenger.send(
        chat,
        [
          `📝 Замечания к видео <code>${p.video?.sha256.slice(0, 12) ?? ''}</code> сохранены.`,
          '',
          'Правка сценария по замечаниям — <b>CF-03.2</b>, перерендер без повторной озвучки неизменённых реплик — <b>CF-03.3</b>.',
        ].join('\n'),
        { inline_keyboard: this.projectButtons(p) },
      );
    }
  }

  // ---------------------------------------------------------------- кнопки

  private async onCallback(q: TgCallbackQuery): Promise<void> {
    if (!this.ownerChat(q.message, q.from.id)) {
      this.d.store.event('access.denied', { kind: 'callback' });
      await this.d.messenger.answerCallback(q.id, 'Нет доступа');
      return;
    }
    const chat = q.message!.chat.id;
    const msgId = q.message!.message_id;
    const [action = '', ...args] = (q.data ?? '').split('|');
    try {
      if (this.d.editorial && (await this.d.editorial.onCallback(q, action, args))) return;
      switch (action) {
        case 'scr':
          return await this.onScreen(q, args[0] ?? '');
        case 'new':
          return await this.onCreate(q, chat, msgId, args[0] ?? '');
        case 'open':
          await this.d.messenger.answerCallback(q.id);
          return await this.sendProjectCard(chat, args[0] ?? '');
        case 'full':
          await this.d.messenger.answerCallback(q.id);
          return await this.sendScript(chat, args[0] ?? '', false);
        case 'sa':
        case 'sf':
        case 'sx':
        case 'so':
          return await this.onScriptAction(q, chat, msgId, action, args);
        case 'va':
        case 'vf':
        case 'vd':
        case 'vs':
        case 'vg':
          return await this.onVideoAction(q, chat, msgId, action, args);
        case 'rr':
          return await this.onRetry(q, chat, msgId, args);
        default:
          await this.d.messenger.answerCallback(q.id, 'Неизвестная кнопка');
      }
    } catch (e) {
      if (e instanceof TransitionError) {
        await this.d.messenger.answerCallback(q.id, `Действие недоступно: ${e.message}`);
        return;
      }
      throw e;
    }
  }

  private async onScreen(q: TgCallbackQuery, name: string): Promise<void> {
    await this.d.messenger.answerCallback(q.id);
    if (!(name in MENU)) return;
    const r = this.screen(name as keyof typeof MENU);
    await this.sendLong(q.message!.chat.id, r.text, r.keyboard);
  }

  /** Создание мультфильма из готового сценария. Ключ — (сообщение, шаблон): двойное нажатие не создаёт дубль. */
  private async onCreate(q: TgCallbackQuery, chat: number, msgId: number, templateId: string): Promise<void> {
    if (!isReadyScript(templateId)) {
      await this.d.messenger.answerCallback(q.id, 'Сценарий не найден');
      return;
    }
    const episode = loadEpisode(templateId, ctaContextFromEnv(this.env));
    const key = `${chat}:${msgId}:${templateId}`;
    const r = await this.d.store.tx((s) => {
      const existing = s.createKeys[key];
      if (existing && s.projects[existing]) return { created: false, id: existing };
      const p = this.d.store.createProject(s, { title: episode.title, episode, templateId, source: 'template' });
      s.createKeys[key] = p.id;
      return { created: true, id: p.id };
    });
    if (!r.created) {
      const p = this.d.store.snapshot().projects[r.id]!;
      await this.d.messenger.answerCallback(q.id, `Уже создан: ${p.id}, ${STATUS_LABEL[p.status]}`);
      return;
    }
    await this.d.messenger.answerCallback(q.id, 'Сценарий загружен');
    await this.sendScript(chat, r.id, true);
  }

  private verify(s: BotState, pid: string, token: string, expect: readonly ProjectStatus[], version?: number): { p: Project } | { error: string } {
    const p = s.projects[pid];
    if (!p) return { error: 'Мультфильм не найден' };
    if (version !== undefined && version !== p.currentVersion) return { error: `Кнопка от версии v${version}, актуальная — v${p.currentVersion}` };
    if (p.token !== token || !expect.includes(p.status)) return { error: `Уже выполнено или устарело. Сейчас: ${STATUS_LABEL[p.status]}` };
    return { p };
  }

  private async onScriptAction(q: TgCallbackQuery, chat: number, msgId: number, action: string, args: string[]): Promise<void> {
    const [pid = '', vStr = '', token = ''] = args;
    const version = Number(vStr);
    const allowed: readonly ProjectStatus[] = ['script_ready', 'revision_requested'];

    if (action === 'so') {
      // «Другой сценарий» — не меняет состояние текущего мультфильма, только показывает выбор.
      const snap = this.verify(this.d.store.snapshot(), pid, token, allowed, version);
      if ('error' in snap) return this.d.messenger.answerCallback(q.id, snap.error);
      await this.d.messenger.answerCallback(q.id);
      const others = READY_SCRIPTS.filter((r) => r.id !== snap.p.templateId);
      await this.d.messenger.send(
        chat,
        [
          '🔁 <b>Другой сценарий</b>',
          '',
          ...others.map((o) => `• ${esc(o.title)} — ${esc(o.note)}`),
          '',
          'Сценарии по остальным утверждённым концепциям и по вашей теме генерирует OpenAI — этап <b>CF-03.2</b>.',
          `Текущий мультфильм <code>${pid}</code> остаётся в статусе «${STATUS_LABEL[snap.p.status]}».`,
        ].join('\n'),
        { inline_keyboard: others.map((o) => [{ text: `▶️ ${o.title}`, callback_data: `new|${o.id}` }]) },
      );
      return;
    }

    const res = await this.d.store.tx((s) => {
      const v = this.verify(s, pid, token, allowed, version);
      if ('error' in v) return v;
      const p = v.p;
      if (action === 'sa') {
        const ver = currentVersion(p);
        this.d.store.transition(p, 'script_approved', `утверждена v${ver.v}`);
        p.approvedVersion = ver.v;
        p.approvedHash = ver.hash;
        // CF-03.3: со звуком — производство запускается после согласования бюджета озвучки (немой рендер не делается)
        if (this.env.VOICE_PRODUCTION_ENABLED && this.d.editorial) return { p: structuredClone(p), job: '', created: false, voiced: true };
        const { job, created } = this.d.store.enqueue(s, { kind: 'render', projectId: p.id, version: ver.v, scriptHash: ver.hash, paid: false });
        return { p: structuredClone(p), job: job.id, created };
      }
      if (action === 'sf') {
        s.pending = { kind: 'script_feedback', projectId: p.id, version: p.currentVersion, token: p.token, at: this.d.store.nowIso() };
        return { p: structuredClone(p) };
      }
      this.d.store.transition(p, 'rejected', 'отклонён владельцем');
      return { p: structuredClone(p) };
    });
    if ('error' in res) {
      await this.d.messenger.answerCallback(q.id, res.error);
      return;
    }
    const p = res.p;
    if (action === 'sa' && 'voiced' in res && res.voiced) {
      await this.d.messenger.answerCallback(q.id, 'Утверждено');
      await this.d.messenger.clearButtons(chat, msgId);
      await this.d.editorial!.proposeProduction([p.id]);
      return;
    }
    if (action === 'sa') {
      await this.d.messenger.answerCallback(q.id, 'Утверждено');
      await this.d.messenger.clearButtons(chat, msgId);
      await this.d.messenger.send(
        chat,
        [
          `✅ Утверждена версия <b>v${p.approvedVersion}</b> (<code>${p.approvedHash!.slice(0, 12)}</code>) мультфильма <b>${esc(p.title)}</b>.`,
          `Рендер поставлен в очередь: задача <code>${'job' in res ? res.job : ''}</code>. Платные API не используются (0 ₽).`,
          'Прогресс появится отдельным сообщением, готовое видео придёт сюда.',
        ].join('\n'),
      );
      this.d.onJobQueued?.();
      return;
    }
    if (action === 'sf') {
      await this.d.messenger.answerCallback(q.id);
      await this.d.messenger.send(chat, `✏️ Напишите замечания к <b>${esc(p.title)}</b> v${p.currentVersion} одним сообщением. /cancel — отмена.`);
      return;
    }
    await this.d.messenger.answerCallback(q.id, 'Отклонено');
    await this.d.messenger.clearButtons(chat, msgId);
    await this.d.messenger.send(chat, `🗑 Мультфильм <code>${p.id}</code> «${esc(p.title)}» отклонён. Он остаётся в истории.`);
  }

  private async onVideoAction(q: TgCallbackQuery, chat: number, msgId: number, action: string, args: string[]): Promise<void> {
    const [pid = '', shaPrefix = '', token = ''] = args;
    const snap = this.d.store.snapshot().projects[pid];
    if (!snap?.video || !snap.video.sha256.startsWith(shaPrefix) || shaPrefix.length < 12) {
      await this.d.messenger.answerCallback(q.id, 'Видео не найдено или заменено другим файлом');
      return;
    }
    if (action === 'vd' || action === 'vs' || action === 'vg') {
      // повторная отправка уже готового MP4 через очередь доставки — рендер не запускается, обработчик не ждёт Telegram
      if (!this.d.delivery) {
        await this.d.messenger.answerCallback(q.id, 'Очередь доставки не запущена');
        return;
      }
      const r = await this.d.delivery.enqueue(pid, 'owner', action === 'vd' ? 'document' : undefined);
      await this.d.messenger.answerCallback(q.id, r.created ? (action === 'vd' ? 'Файл поставлен в очередь отправки' : 'Видео поставлено в очередь отправки') : `Не поставлено: ${r.reason ?? 'уже в очереди'}`);
      return;
    }
    const res = await this.d.store.tx((s) => {
      const v = this.verify(s, pid, token, ['rendered']);
      if ('error' in v) return v;
      const p = v.p;
      if (p.video!.sha256.slice(0, shaPrefix.length) !== shaPrefix) return { error: 'Видео заменено другим файлом' };
      if (action === 'va') {
        this.d.store.transition(p, 'video_approved', `утверждено видео ${p.video!.sha256}`);
        p.approvedVideoSha256 = p.video!.sha256;
      } else {
        s.pending = { kind: 'video_feedback', projectId: p.id, version: p.currentVersion, videoSha256: p.video!.sha256, token: p.token, at: this.d.store.nowIso() };
      }
      return { p: structuredClone(p) };
    });
    if ('error' in res) {
      await this.d.messenger.answerCallback(q.id, res.error);
      return;
    }
    const p = res.p;
    if (action === 'va') {
      await this.d.messenger.answerCallback(q.id, 'Видео утверждено');
      await this.d.messenger.clearButtons(chat, msgId);
      await this.d.messenger.send(
        chat,
        [
          `🏁 Утверждено видео <b>${esc(p.title)}</b> v${p.approvedVersion}`,
          `sha256: <code>${p.approvedVideoSha256}</code>`,
          '',
          `Публикация — этап <b>CF-05</b> и отдельное согласование (видео по sha256 + площадка + текст). Сейчас публикация выключена (этап ${CURRENT_STAGE}), автопубликации нет.`,
        ].join('\n'),
      );
      return;
    }
    await this.d.messenger.answerCallback(q.id);
    await this.d.messenger.send(chat, `📝 Напишите замечания к видео <code>${shaPrefix}</code> одним сообщением. /cancel — отмена.`);
  }

  /** Повтор бесплатного рендера после сбоя (needs_attention). Платные шаги здесь не повторяются. */
  private async onRetry(q: TgCallbackQuery, chat: number, msgId: number, args: string[]): Promise<void> {
    const [pid = '', token = ''] = args;
    const res = await this.d.store.tx((s) => {
      const v = this.verify(s, pid, token, ['needs_attention']);
      if ('error' in v) return v;
      const p = v.p;
      if (!p.approvedHash || p.approvedVersion === undefined) return { error: 'Нет утверждённой версии сценария' };
      this.d.store.transition(p, 'script_approved', 'повтор рендера владельцем');
      const last = Object.values(s.jobs).filter((j) => j.projectId === p.id && j.kind === 'render').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      for (const j of Object.values(s.jobs)) if (j.projectId === p.id && j.kind === 'render' && j.status === 'needs_attention') j.status = 'cancelled';
      // ролик со звуком повторяется со звуком: остаток согласованной суммы, озвученные реплики берутся из кеша бесплатно
      const voiced = !!last?.params?.voiced;
      const left = voiced ? Math.max(0, (last!.approvedBudgetRub ?? 0) - (last!.spentRub ?? 0)) : 0;
      const { job } = this.d.store.enqueue(s, { kind: 'render', projectId: p.id, version: p.approvedVersion, scriptHash: p.approvedHash, paid: voiced && left > 0, ...(voiced && left > 0 ? { approvedBudgetRub: left } : {}) });
      if (voiced) job.params = { voiced: 1 };
      return { p: structuredClone(p), job: job.id };
    });
    if ('error' in res) {
      await this.d.messenger.answerCallback(q.id, res.error);
      return;
    }
    await this.d.messenger.answerCallback(q.id, 'Рендер в очереди');
    await this.d.messenger.clearButtons(chat, msgId);
    await this.d.messenger.send(chat, `🔁 Рендер <code>${res.p.id}</code> снова в очереди (задача <code>${res.job}</code>, бесплатно).`);
    this.d.onJobQueued?.();
  }

  // ---------------------------------------------------------------- отправка

  private async sendLong(chat: number, text: string, keyboard?: InlineKeyboard): Promise<void> {
    const parts = splitMessage(text);
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      await this.d.messenger.send(chat, parts[i]!, last && keyboard?.length ? { inline_keyboard: keyboard } : undefined);
    }
  }

  /** Полный сценарий: шапка (длительность, расходы), раскадровка, диалоги и кнопки решения. */
  async sendScript(chat: number, pid: string, withActions: boolean): Promise<void> {
    const p = this.d.store.snapshot().projects[pid];
    if (!p) return;
    const v = currentVersion(p);
    await this.sendLong(chat, scriptHeader(p, v, this.env));
    await this.sendLong(chat, scriptBody(v));
    const tail = [dialogues(v), '', withActions ? `Что делаем с версией <b>v${v.v}</b>?` : ''].join('\n').trim();
    await this.sendLong(chat, tail, withActions ? this.projectButtons(p) : undefined);
  }

  async sendProjectCard(chat: number, pid: string): Promise<void> {
    const p = this.d.store.snapshot().projects[pid];
    if (!p) {
      await this.d.messenger.send(chat, 'Мультфильм не найден.');
      return;
    }
    const v = currentVersion(p);
    const lines = [
      `🎬 <b>${esc(p.title)}</b> · <code>${p.id}</code>`,
      `Статус: ${STATUS_LABEL[p.status]}`,
      `Версия: v${v.v} · <code>${v.hash.slice(0, 12)}</code>${p.approvedVersion ? ` · утверждена v${p.approvedVersion}` : ''}`,
      p.video ? `Видео: <code>${p.video.sha256.slice(0, 12)}</code>, ${(p.video.bytes / 1048576).toFixed(1)} МБ, ${p.video.durationSec.toFixed(1)} с` : '',
      p.video ? `Доставка: ${(() => {
        const dl = latestDelivery(this.d.store.snapshot(), p);
        return dl ? `${DELIVERY_LABEL[dl.status]}${dl.status === 'failed' || dl.status === 'unknown' ? ` (${esc((dl.lastError ?? '').slice(0, 100))})` : ''}` : p.video.delivered ? DELIVERY_LABEL.delivered : 'не отправлялось';
      })()}` : '',
      p.video?.compare ? `Сверка с эталоном: ${p.video.compare.ok ? '✅' : '⚠️'} ${esc(p.video.compare.summary)}` : '',
      p.approvedVideoSha256 ? `Утверждено видео: <code>${p.approvedVideoSha256.slice(0, 12)}</code>` : '',
      ...this.lastDiagnosis(p.id),
      p.feedback.length ? `Замечаний: ${p.feedback.length} (последнее: «${esc(p.feedback.at(-1)!.text.slice(0, 120))}»)` : '',
      '',
      '<b>История</b>',
      ...p.history.slice(-6).map((h) => `${h.at.slice(0, 16).replace('T', ' ')} — ${STATUS_LABEL[h.to]}${h.note ? ` (${esc(h.note)})` : ''}`),
    ].filter((x) => x !== '');
    const kb = this.projectButtons(p);
    kb.push([{ text: '📖 Полный сценарий', callback_data: `full|${p.id}` }]);
    await this.d.messenger.send(chat, lines.join('\n'), { inline_keyboard: kb });
  }

  private lastDiagnosis(pid: string): string[] {
    const jobs = Object.values(this.d.store.snapshot().jobs).filter((j) => j.projectId === pid && j.diagnosis);
    const j = jobs.sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt))[0];
    if (!j?.diagnosis || this.d.store.snapshot().projects[pid]?.status !== 'needs_attention') return [];
    const d = j.diagnosis;
    return [`Последняя ошибка (${j.id}): ${esc(d.stage)}, кадр ${d.frame}/${d.totalFrames} — ${esc(d.reason)}`];
  }

  /** Отправка видео владельцу с кнопками решения. Возвращает file_id Telegram. */
  async sendVideo(chat: number, p: Project, as: 'video' | 'document'): Promise<string | undefined> {
    const vid = p.video!;
    const caption = [
      `🎬 <b>${esc(p.title)}</b> · v${vid.version} · <code>${p.id}</code>`,
      `sha256 <code>${vid.sha256.slice(0, 16)}</code>`,
      `${vid.width ?? 1080}×${vid.height ?? 1920}, ${vid.fps ?? 30} к/с, ${vid.durationSec.toFixed(1)} с, ${(vid.bytes / 1048576).toFixed(1)} МБ`,
      vid.audio
        ? `🎙 Озвучка: ${vid.audio.lines} реплик (из кеша ${vid.audio.cachedLines}), эффектов ${vid.audio.sfx}${vid.audio.music ? ', музыка' : ''}; ${vid.audio.integratedLufs.toFixed(1)} LUFS\n💰 Себестоимость: ${vid.audio.costRub.toFixed(2).replace('.', ',')} ₽${vid.audio.fakeTts ? ' (тестовая озвучка)' : ''}`
        : `Рендер: ${(vid.renderMs / 60000).toFixed(1)} мин, API 0 ₽, без звука`,
      vid.compare ? `Эталон: ${vid.compare.ok ? '✅' : '⚠️'} ${esc(vid.compare.summary)}` : '',
      as === 'document' ? 'Файл без пересжатия Telegram.' : '',
    ]
      .filter(Boolean)
      .join('\n');
    const markup = as === 'video' && p.status === 'rendered' ? { inline_keyboard: this.projectButtons(p) } : undefined;
    const msg = await this.d.messenger.sendFile(chat, { method: as === 'video' ? 'sendVideo' : 'sendDocument', field: as, file: vid.file, caption: caption.slice(0, 1024), markup });
    return msg.video?.file_id ?? msg.document?.file_id;
  }

  /** Кнопки действий по статусу мультфильма. Все привязаны к версии/sha256 и токену состояния. */
  projectButtons(p: Project): InlineKeyboard {
    const t = p.token;
    switch (p.status) {
      case 'script_ready':
      case 'revision_requested':
        return [
          [
            { text: '✅ Утвердить', callback_data: `sa|${p.id}|${p.currentVersion}|${t}` },
            { text: '✏️ Доработать', callback_data: `sf|${p.id}|${p.currentVersion}|${t}` },
          ],
          [
            { text: '🔁 Другой сценарий', callback_data: `so|${p.id}|${p.currentVersion}|${t}` },
            { text: '🗑 Отклонить', callback_data: `sx|${p.id}|${p.currentVersion}|${t}` },
          ],
        ];
      case 'rendered': {
        const sha = p.video!.sha256.slice(0, 12);
        return [
          [
            { text: '🏁 Утвердить видео', callback_data: `va|${p.id}|${sha}|${t}` },
            { text: '📝 Замечания', callback_data: `vf|${p.id}|${sha}|${t}` },
          ],
          [
            { text: '📥 Получить готовое видео', callback_data: `vg|${p.id}|${sha}` },
            { text: '⬇️ Скачать файлом', callback_data: `vd|${p.id}|${sha}` },
          ],
        ];
      }
      case 'video_approved': {
        const sha = p.video!.sha256.slice(0, 12);
        return [[
          { text: '📥 Получить готовое видео', callback_data: `vg|${p.id}|${sha}` },
          { text: '⬇️ Скачать файлом', callback_data: `vd|${p.id}|${sha}` },
        ]];
      }
      case 'needs_attention':
        return [[{ text: '🔁 Повторить рендер (бесплатно)', callback_data: `rr|${p.id}|${t}` }]];
      default:
        return [];
    }
  }

  // ---------------------------------------------------------------- экраны меню

  welcome(): string {
    return [
      '👋 <b>Content Factory — пульт мультфильмов о Геннадии</b>',
      '',
      `Этап <b>CF-03.1</b>: каркас бота, очередь задач и бесплатный сквозной тест (готовый сценарий → утверждение → рендер → видео сюда).`,
      'Платные API не вызываются, публикации нет. Доступ — только у владельца.',
      '',
      'Начните с «🎬 Создать мультфильм».',
    ].join('\n');
  }

  screen(name: keyof typeof MENU): Reply {
    switch (name) {
      case 'create':
        return {
          text: [
            '🎬 <b>Создать мультфильм</b>',
            '',
            '<b>Готовые сценарии</b> (бесплатно, без OpenAI):',
            ...READY_SCRIPTS.map((r) => `• ${esc(r.title)} — ${esc(r.note)}`),
            '',
            '⏳ <b>Своя тема</b> → сценарий через OpenAI с согласованием бюджета до запроса — этап CF-03.2 (пока недоступно).',
          ].join('\n'),
          keyboard: READY_SCRIPTS.filter((r) => isReadyScript(r.id)).map((r) => [{ text: `▶️ ${r.title}`, callback_data: `new|${r.id}` }]),
        };
      case 'ideas':
        if (this.d.editorial) return this.d.editorial.ideasScreen();
        return {
          text: [
            '💡 <b>Идеи — утверждённые концепции</b> (в порядке выпуска)',
            '',
            ...CONCEPTS.map((c) => `<b>${c.priority}. ${esc(c.title)}</b>${c.episodeId ? ' — ✅ сценарий готов' : ' — сценарий в CF-03.2'}\n${esc(c.hook)}\n<i>Триггеры: ${esc(c.triggers.join(', '))}</i>`),
            '',
            '⏳ Новые идеи под триггеры аудитории через OpenAI — этап CF-03.2 (с согласованием бюджета).',
          ].join('\n'),
          keyboard: CONCEPTS.filter((c) => c.episodeId && isReadyScript(c.episodeId)).map((c) => [{ text: `▶️ Создать: ${c.title}`, callback_data: `new|${c.episodeId}` }]),
        };
      case 'mine': {
        const all = Object.values(this.d.store.snapshot().projects).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        if (!all.length) return { text: '📂 <b>Мои мультфильмы</b>\n\nПока пусто. Создайте первый в «🎬 Создать мультфильм».', keyboard: [[{ text: '🎬 Создать мультфильм', callback_data: 'scr|create' }]] };
        const shown = all.slice(0, 10);
        return {
          text: ['📂 <b>Мои мультфильмы</b>', '', ...shown.map(projectLine), all.length > 10 ? `…и ещё ${all.length - 10}` : ''].filter(Boolean).join('\n'),
          keyboard: shown.map((p) => [{ text: `Открыть ${p.id}: ${p.title.slice(0, 40)}`, callback_data: `open|${p.id}` }]),
        };
      }
      case 'plan': {
        if (this.d.editorial) return this.d.editorial.planScreen();
        const projects = Object.values(this.d.store.snapshot().projects);
        const rows = CONCEPTS.map((c) => {
          const mine = projects.filter((p) => p.templateId === c.episodeId && c.episodeId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
          const state = mine ? `${STATUS_LABEL[mine.status]} (<code>${mine.id}</code>)` : c.episodeId ? '✅ сценарий готов' : '🧩 концепция утверждена, сценарий — CF-03.2';
          return `${c.priority}. <b>${esc(c.title)}</b> — ${state}`;
        });
        return {
          text: ['🗓 <b>Контент-план</b>', '', ...rows, '', 'Очередь утверждённых тем и сценариев с датами выхода — CF-03.2; расписание публикаций — CF-05.'].join('\n'),
        };
      }
      case 'chars':
        return {
          text: [
            '👥 <b>Персонажи мультвселенной</b> (стиль gennady-editorial-v1)',
            '',
            ...Object.values(CHARACTERS).map((c) => `<b>${esc(c.name)}</b> — ${esc(c.role)}. ${esc(c.personality)}`),
            '',
            'Галерея (листы персонажей, эмоций, поз, локаций) — страница /gallery на сервере; одноразовая ссылка: <code>cf gallery:link</code>.',
          ].join('\n'),
        };
      case 'costs':
        return { text: this.costsText() };
      case 'settings':
        return { text: this.settingsText() };
    }
  }

  costsText(): string {
    const s = this.d.ledger.summary(this.now());
    const env = this.env;
    const guard = new BudgetGuard(limitsFromEnv(env), this.d.ledger, this.now);
    const ep = isReadyScript('tasks-200') ? loadEpisode('tasks-200') : undefined;
    const est = ep ? estimateCost(env, ep) : undefined;
    const block = est ? guard.precheckTotal(est.totalFutureRub, false) : undefined;
    const by = Object.entries(s.byProvider)
      .filter(([, v]) => v.rub > 0 || v.count > 0)
      .map(([k, v]) => `• ${esc(k)}: ${v.rub.toFixed(2)} ₽ (${v.count} операций)`);
    return [
      '💰 <b>Расходы</b> (журнал BudgetGuard на Volume)',
      '',
      `Сегодня: <b>${s.today.toFixed(2)} ₽</b> из ${env.BUDGET_DAILY_RUB} ₽`,
      `Месяц: <b>${s.month.toFixed(2)} ₽</b> из ${env.BUDGET_MONTHLY_RUB} ₽`,
      `Всего: ${s.total.toFixed(2)} ₽ · лимит на операцию ${env.BUDGET_PER_OPERATION_RUB} ₽`,
      ...(by.length ? ['', '<b>По сервисам</b>', ...by] : []),
      '',
      `Заблокировано операций: ${s.blocked} · открытых резервов: ${s.openReservations} · неопределённых: ${s.uncertain}${s.uncertain ? ' ⚠️ (сверка: cf costs:resolve)' : ''}`,
      `Платные операции: ${env.PAID_OPERATIONS_ALLOWED ? 'разрешены с подтверждением' : '<b>запрещены</b> (PAID_OPERATIONS_ALLOWED=false)'}`,
      est ? `Прогноз полного ролика (CF-03.2/03.3): ≈ ${est.totalFutureRub.toFixed(2)} ₽ — ${block ? `сейчас было бы заблокировано: ${esc(block)}` : 'в пределах лимитов'}` : '',
    ]
      .filter((x) => x !== '')
      .join('\n');
  }

  settingsText(): string {
    const env = this.env;
    const flag = (b: boolean) => (b ? 'вкл' : 'выкл');
    const chatplace = parseChatplacePlatforms(env.CHATPLACE_CONFIRMED_PLATFORMS);
    return [
      '⚙️ <b>Настройки</b> (только просмотр; меняются в Railway Variables)',
      '',
      `Этап: <b>${CURRENT_STAGE}</b> → бот CF-03.1`,
      `Бот: ${flag(env.BOT_ENABLED)} · отправка сообщений владельцу: ${flag(env.TELEGRAM_SEND_ENABLED)}`,
      `Платные операции: ${flag(env.PAID_OPERATIONS_ALLOWED)} · лимиты ${env.BUDGET_PER_OPERATION_RUB} / ${env.BUDGET_DAILY_RUB} / ${env.BUDGET_MONTHLY_RUB} ₽`,
      `Публикация: <b>выключена</b> (PUBLISHING_ENABLED=${flag(env.PUBLISHING_ENABLED)}, YouTube ${flag(env.YOUTUBE_UPLOAD_ENABLED)}, Instagram ${flag(env.INSTAGRAM_PUBLISH_ENABLED)}; этап не разрешает публикацию)`,
      `ChatPlace подтверждён: ${chatplace.length ? chatplace.join(', ') : 'нигде — в роликах нейтральный финал'}`,
      `Рендер: параллельность ${env.RENDER_CONCURRENCY}, одна задача одновременно, 1080×1920, 30 к/с, h264 crf 20`,
      `Данные: ${esc(env.CF_DATA_DIR)} · Volume: ${env.IS_RAILWAY ? (env.DATA_ON_VOLUME ? 'да' : '<b>НЕТ</b>') : 'локально'}`,
      `Голос (CF-03.3): ${esc(env.YANDEX_TTS_MODEL)} / ${esc(env.YANDEX_TTS_VOICE)} / ${esc(env.YANDEX_TTS_ROLE)}`,
      '',
      `Редакция: утренний пакет ${esc(env.MORNING_DIGEST_TIME)} (${esc(env.EDITORIAL_TIMEZONE)}), ${env.DIGEST_SIZE} сценария; предложение исследования — день ${env.WEEKLY_RESEARCH_DAY} в ${esc(env.WEEKLY_RESEARCH_TIME)}; расписания ${flag(env.EDITORIAL_SCHEDULE_ENABLED)}`,
      `CTA в описаниях: материал подтверждён ${flag(env.DESCRIPTION_CTA_MATERIAL_CONFIRMED)}; предварительный рендер после утверждения ${flag(env.PACKAGE_PREVIEW_RENDER)}`,
      (() => {
        const v = volumeUsage(env.CF_DATA_DIR);
        return v ? `Volume: занято ${v.usedPercent} %, свободно ${v.freeMb} МБ из ${v.totalMb} МБ (временные файлы чистятся ежедневно; видео не удаляются)` : 'Volume: размер недоступен';
      })(),
      '',
      'Сверка рендера с эталоном выполняется автоматически для сценария «Задач +200%» и показывается в подписи к видео.',
    ].join('\n');
  }
}

/**
 * Публикация из бота невозможна в CF-03.1. Функция фиксирует правило: без утверждения конкретного sha256 —
 * отказ; с утверждением — всё равно проверка общей политики публикации (сейчас всегда отказ).
 */
export function assertCanPublish(env: Env, p: Project, platform: 'youtube' | 'instagram'): void {
  if (p.demo) throw new CfError('демонстрационный мультфильм не публикуется', 'PUBLISH_DEMO');
  if (p.supersededAt) throw new CfError(`версия устарела: ${p.supersededNote ?? 'сценарий изменён'}`, 'PUBLISH_SUPERSEDED');
  if (p.status !== 'video_approved' || !p.approvedVideoSha256 || p.approvedVideoSha256 !== p.video?.sha256) {
    throw new CfError('видео не утверждено владельцем (нужно утверждение конкретного sha256)', 'PUBLISH_NOT_APPROVED');
  }
  const approvedAt = p.history.findLast((h) => h.to === 'video_approved')?.at ?? '';
  assertPublishingAllowed(env, {
    platform,
    videoId: p.id,
    fileSha256: p.video.sha256,
    containsAdvertising: false,
    approval: { videoId: p.id, versionSha256: p.approvedVideoSha256, approvedByTelegramId: (env.TELEGRAM_OWNER_ID ?? '').split(',')[0]!.trim(), approvedAt },
  });
}
