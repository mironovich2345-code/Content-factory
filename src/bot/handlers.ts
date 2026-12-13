import { qcReserveRub } from '../qc/providers.js';
import { isVisualLayoutFailure, latestRenderJob } from './types.js';
import { reviewText, videoReviewBlock } from '../qc/gate.js';
import path from 'node:path';
import { PROJECT_ROOT } from '../config/env.js';
import { GENNADY_LOOKS, LOOK_VARIANTS, type LookId } from '../video/characters/specs.js';
import type { Env } from '../config/env.js';
import { isOwner } from '../adapters/telegram.js';
import { redact } from '../core/redact.js';
import { miniAppUrl } from '../miniapp/auth.js';
import { BudgetGuard, limitsFromEnv } from '../core/budget.js';
import type { Ledger } from '../core/ledger.js';
import { assertPublishingAllowed, CURRENT_STAGE } from '../core/publishing.js';
import { CfError } from '../core/errors.js';
import { CHARACTERS } from '../video/characters/specs.js';
import { parseChatplacePlatforms } from '../video/engine/cta.js';
import { CONCEPTS, isReadyScript, loadEpisode, READY_SCRIPTS } from './catalog.js';
import { ctaContextFromEnv } from '../expert/cta.js';
import { dialogues, estimateCost, scriptBody, scriptHeader, voiceForecastRub } from './format.js';
import { CTA_SHORT, fmtMin, humanError, qt, rubs, short } from './ui.js';
import { checkEpisode } from '../video/engine/validate.js';
import { episodeDurationSec } from '../video/engine/schema.js';
import { BotStore, currentVersion, TransitionError } from './store.js';
import { esc, type InlineKeyboard, Messenger, type ReplyKeyboard, type ReplyMarkup, splitMessage, type TgCallbackQuery, type TgMessage, type TgUpdate } from './telegram.js';
import { type BotState, type PendingInput, type Project, type ProjectStatus, STATUS_LABEL } from './types.js';
import type { EditorialController } from '../editorial/controller.js';
import { volumeUsage } from '../editorial/volume.js';
import { DELIVERY_LABEL, latestDelivery } from './delivery.js';
import { qcCaption, qcDetails, type QcSummary } from '../qc/summary.js';
import type { PublishDesk } from '../publish/queue.js';
import type { AutopilotController } from '../autopilot/controller.js';
import type { ScriptQueue } from '../queue/queue.js';
import { MAX_IMPORT_BYTES } from '../queue/queue.js';
import { formatImportReport } from '../queue/report.js';
import type { QcReport } from '../qc/types.js';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Обработчики бота @gena_content_factory_bot (CF-03.1).
 *
 * Безопасность:
 *  - отвечает только TELEGRAM_OWNER_ID в личном чате; сообщения остальных игнорируются без ответа,
 *    на чужие нажатия кнопок — только всплывающее «Нет доступа» (сообщений чужим бот не пишет);
 *  - каждое обновление обрабатывается один раз (update_id сохраняется на Volume до побочных эффектов);
 *  - кнопки содержат id мультфильма, версию и одноразовый токен состояния: после любого перехода токен меняется,
 *    поэтому повторное нажатие и кнопки старых сообщений не запускают действие повторно;
 *  - публикация (CF-04): только утверждённый владельцем файл (sha256), только после кнопки «📤 Опубликовать».
 */

export const MENU = {
  create: '🎬 Создать мультфильм',
  ideas: '💡 Предложить идеи',
  mine: '📂 Мои мультфильмы',
  plan: '🗓 Контент-план',
  chars: '👥 Персонажи',
  costs: '💰 Расходы',
  autopilot: '🤖 Автопилот',
  settings: '⚙️ Настройки',
} as const;

/** CF-05.2: постоянная клавиатура — одна кнопка запуска и (после готовности) Mini App. Прежние разделы доступны по команде и тексту. */
export const LAUNCH = '▶️ Запустить производство';
export const MINI_APP = '📱 Открыть Mini App';

/** Прежняя клавиатура CF-03…CF-05 (разделы сохранены в логике; в постоянное меню не выводятся). */
export const LEGACY_MENU_ROWS = [[MENU.create, MENU.ideas], [MENU.mine, MENU.plan], [MENU.chars, MENU.costs], [MENU.autopilot, MENU.settings]];

export function menuKeyboard(miniAppUrl?: string): ReplyKeyboard {
  return {
    keyboard: [[{ text: LAUNCH }], ...(miniAppUrl ? [[{ text: MINI_APP, web_app: { url: miniAppUrl } }]] : [])],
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
  /** CF-04: публикация утверждённых видео и статистика. */
  publish?: PublishDesk;
  /** CF-05: автопилот контент-завода. */
  autopilot?: AutopilotController;
  /** CF-07: постоянная очередь сценариев. */
  queue?: ScriptQueue;
  /** CF-07.2: повторная ИИ-проверка готового видео (без рендера и озвучки). */
  recheck?: (projectId: string) => Promise<{ ok: true } | { error: string }>;
  /** CF-09.3: экспериментальные команды владельца /cf09check, /cf09prepare, /cf09run. */
  cf09?: import('../gptnative/desk.js').Cf09Desk;
  log?: (line: string) => void;
  now?: () => Date;
}

export type Reply = { text: string; keyboard?: InlineKeyboard; details?: string };

export class BotApp {
  private readonly log: (l: string) => void;
  private readonly now: () => Date;

  constructor(private readonly d: BotDeps) {
    this.log = d.log ?? (() => {});
    this.now = d.now ?? (() => new Date());
  }

  /** Постоянная клавиатура: «Запустить производство» и, когда Mini App готов, «Открыть Mini App». */
  private menu(): ReplyKeyboard {
    return menuKeyboard(miniAppUrl(this.env));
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
    if (m.document && /^cf09-frames-/.test(m.document.file_name ?? '') && this.d.cf09) {
      await this.d.cf09.ingestDocument(m.document);
      return;
    }
    if (m.document) {
      await this.importDocument(chat, m);
      return;
    }
    if (!text) return;

    if (text === '/start' || text === '/menu') {
      await this.d.store.tx((s) => void delete s.pending);
      await this.d.messenger.send(chat, this.welcome(), this.menu());
      return;
    }
    if (text === '/rerender_ap4') {
      if (this.d.editorial) await this.d.editorial.proposeAp4Rerender();
      else await this.d.messenger.send(chat, 'Повторная сборка недоступна.');
      return;
    }
    if (text === '/publish') {
      if (this.d.publish) await this.d.publish.propose();
      else await this.d.messenger.send(chat, '📤 Публикация не подключена.');
      return;
    }
    if (text === '/look') {
      await this.sendLooks(chat);
      return;
    }
    const c9 = /^\/cf09(check|prepare|run|generate|compare|resend|resume|final|exec)(?:@\w+)?(?:\s+(p\d+))?(?:\s+(again|luna|astra|pro|standard|diag))?(?:\s+(diag))?$/.exec(text);
    if (c9) {
      const desk = this.d.cf09;
      if (!desk) await this.d.messenger.send(chat, 'CF-09 не подключён.');
      else if (c9[1] === 'exec') await desk.execStatus();
      else if (c9[1] === 'check') await desk.check(c9[2]);
      else if (!c9[2]) await this.d.messenger.send(chat, `Формат: /cf09${c9[1]} p34`);
      else if (c9[1] === 'prepare') await desk.prepare(c9[2]);
      else if (c9[1] === 'generate') await desk.generateRequest(c9[2], c9[3] === 'astra', c9[3] === 'pro' ? 'pro' : undefined);
      else if (c9[1] === 'compare') await desk.compare(c9[2]);
      else if (c9[1] === 'resume') await desk.resumeRequest(c9[2], c9[3] === 'astra');
      else if (c9[1] === 'resend') await desk.resend(c9[2], c9[3] === 'astra', c9[3] === 'diag' || c9[4] === 'diag');
      else if (c9[1] === 'final') await desk.final(c9[2], c9[3] === 'astra');
      else await desk.runRequest(c9[2], c9[3] === 'again');
      return;
    }
    const rb = /^\/rebuild\s+(p\d+)$/.exec(text);
    if (rb) {
      const r = this.d.autopilot ? await this.d.autopilot.rebuild(rb[1]!) : { error: 'Автопилот не подключён' };
      await this.d.messenger.send(chat, 'error' in r ? `⛔ ${r.error}` : `🔁 Повторная сборка ${rb[1]} запущена: озвучка из кеша (0 ₽), платным остаётся только обязательный QC.`, this.menu());
      return;
    }
    const rc = /^\/recheck\s+(p\d+)$/.exec(text);
    if (rc) {
      const r = this.d.recheck ? await this.d.recheck(rc[1]!) : { error: 'Повторная проверка не подключена' };
      await this.d.messenger.send(chat, 'error' in r ? `⛔ ${r.error}` : `🔎 Повторная проверка ${rc[1]} запущена: используется готовый MP4 и сохранённая транскрипция, рендера и озвучки не будет. Платным остаётся только анализ кадров.`, this.menu());
      return;
    }
    const rp = /^\/repair\s+(p\d+)(\s+ok)?$/.exec(text);
    if (rp) {
      const ap = this.d.autopilot;
      if (!ap) {
        await this.d.messenger.send(chat, '⛔ Автопилот не подключён', this.menu());
        return;
      }
      const f = ap.repairForecast(rp[1]!);
      if ('error' in f) {
        await this.d.messenger.send(chat, `⛔ ${f.error}`, this.menu());
        return;
      }
      if (!rp[2]) {
        await this.d.messenger.send(chat, `🛠 Ремонт ${rp[1]}: правки визуала в сценах ${f.scenes.join(', ')} (замечаний: ${f.remarks}). Речь и озвучка не меняются (озвучка из кеша). Расход ≈ ${f.rub.toFixed(2)} ₽ (правки GPT ${f.editorRub.toFixed(2)} + обязательная ИИ-проверка ${f.qcRub.toFixed(2)}), в пределах общих лимитов. Подтвердить: /repair ${rp[1]} ok`, this.menu());
        return;
      }
      const r = await ap.repair(rp[1]!, { approvedRub: f.rub });
      await this.d.messenger.send(chat, 'error' in r ? `⛔ ${r.error}` : `🛠 Ремонт ${rp[1]} запущен: принято правок ${r.applied.length}, отклонено ${r.rejected.length}. Идёт пересборка с озвучкой из кеша и обязательная ИИ-проверка.`, this.menu());
      return;
    }
    const gv = /^\/getvideo\s+(p\d+)$/.exec(text);
    if (gv) {
      const r = await this.sendBlockedForReview(chat, gv[1]!);
      if (r.error) await this.d.messenger.send(chat, `⛔ ${r.error}`, this.menu());
      return;
    }
    if (text === '/queue') {
      await this.d.messenger.send(chat, this.queueSummary(), this.menu());
      return;
    }
    if (text === '/cancel') {
      const had = await this.d.store.tx((s) => {
        const p = !!s.pending;
        delete s.pending;
        return p;
      });
      await this.d.messenger.send(chat, had ? 'Отменено.' : 'Нечего отменять.', this.menu());
      return;
    }
    if (text === LAUNCH) {
      await this.d.store.tx((s) => void delete s.pending);
      if (this.d.autopilot) await this.d.autopilot.propose();
      else await this.d.messenger.send(chat, 'Автопилот не подключён.', this.menu());
      return;
    }
    const screen = (Object.entries(MENU) as [keyof typeof MENU, string][]).find(([, label]) => label === text)?.[0];
    if (screen) {
      await this.d.store.tx((s) => void delete s.pending);
      await this.sendScreen(chat, screen);
      return;
    }
    const pending = this.d.store.snapshot().pending;
    if (pending) {
      if (pending.kind === 'script_rework' || pending.kind === 'description_edit') await this.d.editorial?.acceptText(chat, text);
      else await this.acceptFeedback(chat, text);
      return;
    }
    await this.d.messenger.send(chat, 'Выберите действие в меню ниже.', this.menu());
  }

  /** CF-07: JSON-файл (или .txt) со сценариями, присланный боту. */
  private async importDocument(chat: number, m: TgMessage): Promise<void> {
    const q = this.d.queue;
    const doc = m.document!;
    if (!q) {
      await this.d.messenger.send(chat, 'Очередь сценариев не подключена.', this.menu());
      return;
    }
    const name = doc.file_name ?? 'file';
    if (!/\.(json|txt|md)$/i.test(name)) {
      await this.d.messenger.send(chat, `Файл «${name}» не принят: нужен JSON-пакет (.json) или текст сценария (.txt).`, this.menu());
      return;
    }
    const tr = this.d.messenger.transport;
    if (!tr.download) {
      await this.d.messenger.send(chat, 'Приём файлов недоступен в этом режиме.', this.menu());
      return;
    }
    let raw: string;
    try {
      raw = (await tr.download(doc.file_id, MAX_IMPORT_BYTES)).toString('utf8');
    } catch (e) {
      await this.d.messenger.send(chat, `Не удалось получить файл: ${(e as Error).message}`, this.menu());
      return;
    }
    const rep = await q.importRaw(raw, 'telegram', name);
    await this.d.messenger.send(chat, formatImportReport(rep, q.readyCount()), this.menu());
  }

  private queueSummary(): string {
    const q = this.d.queue;
    if (!q) return 'Очередь сценариев не подключена.';
    const c = q.counts();
    const perDay = this.env.AUTOPILOT_VIDEOS || 4;
    return [
      '📚 Очередь сценариев',
      `Готовы к производству: ${c.ready_to_produce}`,
      `В производстве: ${c.producing + c.checking + c.reworking}`,
      `Готовы: ${c.done} · опубликованы: ${c.published}`,
      `Заблокированы: ${c.blocked}`,
      `Запаса на ${q.daysOfContent(perDay)} дн. (по ${perDay} в день).`,
      'Пришлите JSON-файл с пакетом сценариев, чтобы пополнить очередь.',
    ].join('\n');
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
      await this.d.messenger.send(chat, res.msg, this.menu());
      return;
    }
    const p = res.p;
    await this.d.messenger.send(chat, `✏️ Замечание к ${qt(p.title)} сохранено.`, { inline_keyboard: this.projectButtons(p) });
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
        case 'c9':
          if (!this.d.cf09) return await this.d.messenger.answerCallback(q.id, 'CF-09 не подключён');
          return await this.d.cf09.onCallback(q, args);
        case 'scr':
          return await this.onScreen(q, args[0] ?? '');
        case 'ap':
          if (!this.d.autopilot) return await this.d.messenger.answerCallback(q.id, 'Автопилот не подключён');
          return await this.d.autopilot.onCallback(q, args);
        case 'pb':
          if (!this.d.publish) return await this.d.messenger.answerCallback(q.id, 'Публикация не подключена');
          return await this.d.publish.onCallback(q, args);
        case 'lk':
          return await this.onLook(q, chat, args);
        case 'dt': {
          // «Подробнее»: технические подробности, сохранённые при отправке короткого сообщения
          await this.d.messenger.answerCallback(q.id);
          const d = this.d.store.snapshot().details?.[args[0] ?? ''];
          await this.sendLong(chat, d ? d.text : 'Подробности устарели.');
          return;
        }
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
    await this.sendScreen(q.message!.chat.id, name as keyof typeof MENU);
  }

  /** Экран меню: короткий текст, кнопки действий и при необходимости «Подробнее». */
  private async sendScreen(chat: number, name: keyof typeof MENU): Promise<void> {
    const r = this.screen(name);
    const kb = [...(r.keyboard ?? [])];
    const details = r.details ?? this.screenDetails(name);
    if (details) kb.push([await this.d.store.detailsButton(details)]);
    await this.sendLong(chat, r.text, kb);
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
    await this.sendScriptCard(chat, r.id);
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
      await this.d.messenger.send(chat, '🔁 Выберите другой сценарий:', { inline_keyboard: others.map((o) => [{ text: `▶️ ${o.title}`, callback_data: `new|${o.id}` }]) });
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
      await this.d.messenger.send(chat, `✅ ${qt(p.title)} утверждён. Рендер без озвучки, 0 ₽ — прогресс ниже.`);
      this.d.onJobQueued?.();
      return;
    }
    if (action === 'sf') {
      await this.d.messenger.answerCallback(q.id);
      await this.d.messenger.send(chat, `✏️ Напишите, что поправить в ${qt(p.title)}. /cancel — отмена.`);
      return;
    }
    await this.d.messenger.answerCallback(q.id, 'Отклонено');
    await this.d.messenger.clearButtons(chat, msgId);
    await this.d.messenger.send(chat, `🗑 ${qt(p.title)} отклонён.`);
  }

  private async onVideoAction(q: TgCallbackQuery, chat: number, msgId: number, action: string, args: string[]): Promise<void> {
    const [pid = '', shaPrefix = '', token = ''] = args;
    const snap = this.d.store.snapshot().projects[pid];
    if (!snap?.video || !snap.video.sha256.startsWith(shaPrefix) || shaPrefix.length < 12) {
      await this.d.messenger.answerCallback(q.id, 'Видео не найдено или заменено другим файлом');
      return;
    }
    const blocked = videoReviewBlock(snap.video);
    if (blocked) {
      await this.d.messenger.answerCallback(q.id, blocked.slice(0, 180));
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
      const reason = videoReviewBlock(p.video);
      if (reason) return { error: reason.slice(0, 180) };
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
      await this.d.messenger.send(chat, `🏁 Видео ${qt(p.title)} утверждено.${this.d.publish ? ' Публикация — после вашего подтверждения.' : ' Публикация не подключена.'}`, {
        inline_keyboard: [[await this.d.store.detailsButton(`Утверждённое видео: sha256 <code>${p.approvedVideoSha256}</code>\nПубликуется ровно этот файл (проверка sha256 перед отправкой). Этап ${CURRENT_STAGE}: публикация только после кнопки «📤 Опубликовать» и при включённых флагах площадок.`)]],
      });
      // CF-04: когда все ролики пакета решены — предложение публикации (с расписанием и готовностью площадок)
      await this.d.publish?.onVideoApproved(p.id);
      return;
    }
    await this.d.messenger.answerCallback(q.id);
    await this.d.messenger.send(chat, `📝 Напишите замечания к видео ${qt(p.title)}. /cancel — отмена.`);
  }

  /** Повтор бесплатного рендера после сбоя (needs_attention). Платные шаги здесь не повторяются. */
  private async onRetry(q: TgCallbackQuery, chat: number, msgId: number, args: string[]): Promise<void> {
    const [pid = '', token = ''] = args;
    const res = await this.d.store.tx((s) => {
      const v = this.verify(s, pid, token, ['needs_attention']);
      if ('error' in v) return v;
      const p = v.p;
      if (!p.approvedHash || p.approvedVersion === undefined) return { error: 'Нет утверждённой версии сценария' };
      const last = latestRenderJob(s, p);
      if (isVisualLayoutFailure(last)) return { error: 'Сначала исправьте композицию — повтор той же сборки заблокирован' };
      // обязательный QC платный: единый резерв (как в worker и смете ремонта); «бесплатно» — только безголосый рендер без QC-резерва
      const reserve = qcReserveRub(this.env);
      const cachedOnly = !!last?.params?.cachedVoiceOnly;
      this.d.store.transition(p, 'script_approved', 'повтор рендера владельцем');
      for (const j of Object.values(s.jobs)) if (j.projectId === p.id && j.kind === 'render' && j.status === 'needs_attention') j.status = 'cancelled';
      // ролик со звуком повторяется со звуком: остаток согласованной суммы, озвученные реплики берутся из кеша бесплатно
      const voiced = !!last?.params?.voiced;
      const leftRaw = voiced ? Math.max(0, (last!.approvedBudgetRub ?? 0) - (last!.spentRub ?? 0)) : 0;
      // сборка из кеша озвучки (ремонт/доработка p29 v2): озвучка и исправленная раскадровка уже оплачены, GPT-редактор не вызывается;
      // нужен только резерв QC — он согласуется отдельно и не берётся из «остатка», который мог быть списан ранее
      const left = cachedOnly ? Math.max(leftRaw, reserve) : leftRaw;
      if (voiced && reserve > 0 && left + 1e-9 < reserve) return { error: `Для повторной сборки нужен резерв проверки ≈ ${reserve.toFixed(2)} ₽, осталось ${left.toFixed(2)} ₽. Запросите смету заново.` };
      const { job } = this.d.store.enqueue(s, { kind: 'render', projectId: p.id, version: p.approvedVersion, scriptHash: p.approvedHash, paid: voiced && left > 0, ...(voiced && left > 0 ? { approvedBudgetRub: left } : {}) });
      if (voiced) job.params = cachedOnly ? { ...last!.params, voiced: 1, cachedVoiceOnly: 1 } : { voiced: 1 };
      return { p: structuredClone(p), job: job.id };
    });
    if ('error' in res) {
      await this.d.messenger.answerCallback(q.id, res.error);
      return;
    }
    // отдельного сообщения нет: сразу появится живой прогресс повтора
    await this.d.messenger.answerCallback(q.id, 'Повтор запущен');
    await this.d.messenger.clearButtons(chat, msgId);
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
    // шапка (расходы, проверка, финал) — в «Подробнее» карточки; здесь — сам сценарий
    if (withActions) await this.sendLong(chat, scriptHeader(p, v, this.env));
    await this.sendLong(chat, scriptBody(v));
    const tail = [dialogues(v), '', withActions ? `Что делаем с версией <b>v${v.v}</b>?` : ''].join('\n').trim();
    await this.sendLong(chat, tail, withActions ? this.projectButtons(p) : undefined);
  }

  /**
   * Короткая карточка сценария (CF-03.3.4): название, длительность, стоимость озвучки, проверка и решение.
   * Полный сценарий — кнопка «📖 Сценарий», технические детали (расходы, финал, лимиты) — «ℹ️ Подробнее».
   */
  async sendScriptCard(chat: number, pid: string): Promise<void> {
    const p = this.d.store.snapshot().projects[pid];
    if (!p) return;
    const v = currentVersion(p);
    const check = checkEpisode(v.episode);
    const voice = voiceForecastRub(this.env, v.episode);
    const text = [
      `🎬 ${qt(p.title, 60)}`,
      `${Math.round(episodeDurationSec(v.episode))} с · озвучка ≈ ${rubs(voice)}${v.episode.finale ? ` · финал: ${CTA_SHORT[v.episode.finale.type]}` : ''}`,
      check.ok ? 'Проверка пройдена. Утверждаем?' : `⛔ Проверка не пройдена (${check.errors.length}) — см. «Подробнее».`,
    ].join('\n');
    const kb = this.projectButtons(p);
    kb.push([{ text: '📖 Сценарий', callback_data: `full|${p.id}` }, await this.d.store.detailsButton(scriptHeader(p, v, this.env))]);
    await this.d.messenger.send(chat, text, { inline_keyboard: kb });
  }

  async sendProjectCard(chat: number, pid: string): Promise<void> {
    const p = this.d.store.snapshot().projects[pid];
    if (!p) {
      await this.d.messenger.send(chat, 'Мультфильм не найден.');
      return;
    }
    const v = currentVersion(p);
    const dl = p.video ? latestDelivery(this.d.store.snapshot(), p) : undefined;
    const diag = this.lastDiagnosis(p.id);
    const blocked = p.video && videoReviewBlock(p.video);
    const text = [
      `🎬 ${qt(p.title, 60)}`,
      `${STATUS_LABEL[p.status]}${p.video ? ` · ${Math.round(p.video.durationSec)} с${p.video.audio ? ` · ${rubs(p.video.audio.costRub)}` : ''}` : ''}`,
      p.video ? reviewText(p.video) : '',
      blocked ? `⛔ ${esc(blocked)}` : '',
      dl && (dl.status === 'failed' || dl.status === 'unknown') ? `Доставка: ${DELIVERY_LABEL[dl.status]}` : '',
      diag.length ? `Ошибка: ${humanError(this.lastKind(p.id), diag[0])}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const details = [
      `<b>${esc(p.title)}</b> · <code>${p.id}</code>`,
      `Версия: v${v.v} · <code>${v.hash.slice(0, 12)}</code>${p.approvedVersion ? ` · утверждена v${p.approvedVersion}` : ''}`,
      p.video ? `Видео: <code>${p.video.sha256.slice(0, 12)}</code>, ${(p.video.bytes / 1048576).toFixed(1)} МБ, ${p.video.durationSec.toFixed(1)} с` : '',
      p.video ? `Доставка: ${dl ? `${DELIVERY_LABEL[dl.status]}${dl.lastError ? ` (${esc(dl.lastError.slice(0, 160))})` : ''}` : p.video.delivered ? DELIVERY_LABEL.delivered : 'не отправлялось'}` : '',
      p.video?.compare ? `Сверка с эталоном: ${p.video.compare.ok ? '✅' : '⚠️'} ${esc(p.video.compare.summary)}` : '',
      p.approvedVideoSha256 ? `Утверждено видео: <code>${p.approvedVideoSha256.slice(0, 12)}</code>` : '',
      ...diag,
      p.feedback.length ? `Замечаний: ${p.feedback.length} (последнее: «${esc(p.feedback.at(-1)!.text.slice(0, 200))}»)` : '',
      '',
      '<b>История</b>',
      ...p.history.slice(-8).map((h) => `${h.at.slice(0, 16).replace('T', ' ')} — ${STATUS_LABEL[h.to]}${h.note ? ` (${esc(h.note)})` : ''}`),
    ]
      .filter((x) => x !== '')
      .join('\n');
    const kb = this.projectButtons(p);
    kb.push([{ text: '📖 Сценарий', callback_data: `full|${p.id}` }, await this.d.store.detailsButton(details)]);
    await this.d.messenger.send(chat, text, { inline_keyboard: kb });
  }

  private lastKind(pid: string): string {
    const j = Object.values(this.d.store.snapshot().jobs).filter((x) => x.projectId === pid && x.diagnosis).sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt))[0];
    return j?.diagnosis?.kind ?? 'error';
  }

  private lastDiagnosis(pid: string): string[] {
    const jobs = Object.values(this.d.store.snapshot().jobs).filter((j) => j.projectId === pid && j.diagnosis);
    const j = jobs.sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt))[0];
    if (!j?.diagnosis || this.d.store.snapshot().projects[pid]?.status !== 'needs_attention') return [];
    const d = j.diagnosis;
    return [`Последняя ошибка (${j.id}): ${esc(d.stage)}, кадр ${d.frame}/${d.totalFrames} — ${esc(d.reason)}`];
  }

  /**
   * GENNADY 3.1: выбор образа Геннадия владельцем. Лист сравнения — картинкой, выбор — кнопками.
   * Выбор меняет образ только в НОВЫХ роликах; готовые не перерисовываются. До выбора — классический образ.
   */
  async sendLooks(chat: number): Promise<void> {
    const cur = this.d.store.snapshot().look?.id ?? this.env.GENNADY_LOOK;
    const caption = `🐱 Образ Геннадия: три варианта.\nСейчас: ${LOOK_VARIANTS[cur].short}. Выбор — только для новых роликов.`;
    const kb: InlineKeyboard = [
      (['chibi', 'expressive', 'caricature'] as const).map((id) => ({ text: `${cur === id ? '✅ ' : ''}${LOOK_VARIANTS[id].letter}`, callback_data: `lk|set|${id}` })),
      [{ text: cur === 'classic' ? '✅ Оставить текущий' : '↩️ Вернуть классический', callback_data: 'lk|set|classic' }, { text: '🖼 Листы вариантов', callback_data: 'lk|sheets' }],
      [await this.d.store.detailsButton(lookDetails())],
    ];
    const file = path.join(PROJECT_ROOT, 'assets', 'looks', '00-looks-overview.png');
    if (existsSync(file)) await this.d.messenger.sendFile(chat, { method: 'sendPhoto', field: 'photo', file, caption, markup: { inline_keyboard: kb } });
    else await this.d.messenger.send(chat, caption, { inline_keyboard: kb });
  }

  private async onLook(q: TgCallbackQuery, chat: number, args: string[]): Promise<void> {
    const [op = '', id = ''] = args;
    if (op === 'sheets') {
      await this.d.messenger.answerCallback(q.id);
      for (const [f, c] of [['02-look-chibi', 'А'], ['03-look-expressive', 'Б'], ['04-look-caricature', 'В'], ['10-gags', 'Гиперболы']] as const) {
        const file = path.join(PROJECT_ROOT, 'assets', 'looks', `${f}.png`);
        if (existsSync(file)) await this.d.messenger.sendFile(chat, { method: 'sendPhoto', field: 'photo', file, caption: c.length === 1 ? `Вариант ${c}` : c });
      }
      return;
    }
    if (op !== 'set' || !(GENNADY_LOOKS as readonly string[]).includes(id)) {
      await this.d.messenger.answerCallback(q.id, 'Неизвестный вариант');
      return;
    }
    const look = id as LookId;
    const prev = await this.d.store.tx((s) => {
      const was = s.look?.id ?? this.env.GENNADY_LOOK;
      // выбор хранится явно (и классический тоже): он важнее образа по умолчанию из настроек
      s.look = { id: look, at: this.d.store.nowIso() };
      return was;
    });
    this.d.store.event('look.set', { from: prev, to: look });
    await this.d.messenger.answerCallback(q.id, prev === look ? 'Уже выбран' : 'Сохранено');
    if (prev === look) return;
    await this.d.messenger.send(
      chat,
      look === 'classic' ? '↩️ Геннадий снова классический — для новых роликов.' : `✅ Выбран образ «${LOOK_VARIANTS[look].short}». Применится к новым роликам; готовые не меняются.`,
      look === 'classic' ? undefined : { inline_keyboard: [[{ text: '↩️ Вернуть классический', callback_data: 'lk|set|classic' }]] },
    );
  }

  /**
   * CF-07.3: отправка видео с повторным использованием file_id. Если этот файл уже загружен в Telegram (id сохранён для
   * текущего sha256), он отправляется без повторной загрузки — исчезают тайм-ауты на больших файлах. Недействительный id → обычная загрузка.
   */
  private async sendVideoFile(chat: number, p: Project, o: { method: 'sendVideo' | 'sendDocument'; caption: string; markup?: ReplyMarkup }): Promise<string | undefined> {
    const vid = p.video!;
    const reuse = o.method === 'sendVideo' && vid.telegramFileId;
    if (reuse) {
      try {
        const m = await this.d.messenger.sendByFileId(chat, { method: o.method, fileId: vid.telegramFileId!, caption: o.caption, ...(o.markup ? { markup: o.markup } : {}) });
        this.d.store.event('video.sent_by_file_id', { projectId: p.id });
        return m.video?.file_id ?? vid.telegramFileId;
      } catch {
        /* file_id устарел — загрузка файла */
      }
    }
    const msg = await this.d.messenger.sendFile(chat, { method: o.method, field: o.method === 'sendVideo' ? 'video' : 'document', file: vid.file, caption: o.caption, ...(o.markup ? { markup: o.markup } : {}) });
    const id = msg.video?.file_id ?? msg.document?.file_id;
    if (id && o.method === 'sendVideo') {
      await this.d.store.tx((s) => {
        const v = s.projects[p.id]?.video;
        if (v && v.sha256 === vid.sha256) v.telegramFileId = id;
      });
    }
    return id;
  }

  /** Отправка видео владельцу с кнопками решения. Возвращает file_id Telegram. */
  async sendVideo(chat: number, p: Project, as: 'video' | 'document'): Promise<string | undefined> {
    const blocked = videoReviewBlock(p.video);
    if (blocked) throw new Error(blocked);
    const vid = p.video!;
    // подпись — только результат, качество и расходы (CF-03.4); отчёт проверки, размеры, sha256 — в «Подробнее»
    const total = (vid.audio?.costRub ?? 0) + (vid.qc?.costRub ?? 0);
    const caption = [
      vid.audio ? qcCaption(vid.qc, total, qt(p.title, 60)) + (vid.audio.fakeTts ? ' (тестовая озвучка)' : '') : `🎬 ${qt(p.title, 60)}\n${Math.round(vid.durationSec)} с · без звука, 0 ₽`,
      reviewText(vid),
      as === 'document' ? 'Файл без пересжатия.' : '',
    ]
      .filter(Boolean)
      .join('\n');
    const tech = [
      `<b>${esc(p.title)}</b> · v${vid.version} · <code>${p.id}</code>`,
      `sha256 <code>${vid.sha256}</code>`,
      `${vid.width ?? 1080}×${vid.height ?? 1920}, ${vid.fps ?? 30} к/с, ${vid.durationSec.toFixed(1)} с, ${(vid.bytes / 1048576).toFixed(1)} МБ`,
      vid.audio ? `Озвучка: ${vid.audio.lines} реплик (из кеша ${vid.audio.cachedLines}), эффектов ${vid.audio.sfx}${vid.audio.music ? ', музыка' : ''}; ${vid.audio.integratedLufs.toFixed(1)} LUFS, пик ${vid.audio.truePeakDb.toFixed(1)} dBTP; ${rubs(vid.audio.costRub)}` : 'Без озвучки',
      `Рендер: ${fmtMin(vid.renderMs)}${vid.stats ? `, пик памяти ${vid.stats.peakContainerMb} МБ` : ''}`,
      vid.compare ? `Эталон: ${vid.compare.ok ? '✅' : '⚠️'} ${esc(vid.compare.summary)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const details = `${qcReportText(vid.qc)}${tech}`;
    const kb: InlineKeyboard = [];
    if (as === 'video' && p.status === 'rendered') {
      // решение по видео: Утвердить / Доработать / Подробнее (+ исходный файл без пересжатия)
      const sha = vid.sha256.slice(0, 12);
      kb.push([
        { text: '✅ Утвердить', callback_data: `va|${p.id}|${sha}|${p.token}` },
        { text: '✏️ Доработать', callback_data: `vf|${p.id}|${sha}|${p.token}` },
      ]);
      kb.push([await this.d.store.detailsButton(details), { text: '⬇️ Файлом', callback_data: `vd|${p.id}|${sha}` }]);
    } else if (as === 'video') kb.push([await this.d.store.detailsButton(details)]);
    const markup = kb.length ? { inline_keyboard: kb } : undefined;
    return this.sendVideoFile(chat, p, { method: as === 'video' ? 'sendVideo' : 'sendDocument', caption: caption.slice(0, 1024), ...(markup ? { markup } : {}) });
  }

  /**
   * CF-07.2: заблокированное видео — владельцу для ручного просмотра. Подпись «QC не пройден», без кнопок утверждения
   * и публикации; в очередь доставки и публикации оно не попадает.
   */
  async sendBlockedForReview(chat: number, projectId: string): Promise<{ ok?: true; error?: string }> {
    const p = this.d.store.snapshot().projects[projectId];
    if (!p?.video) return { error: 'У ролика нет собранного видео' };
    const reason = videoReviewBlock(p.video);
    if (!reason) return { error: 'QC этого видео пройден — оно выдаётся обычным способом' };
    if (!existsSync(p.video.file)) return { error: 'Файл видео не найден на Volume' };
    const caption = [`⛔ QC не пройден — только для ручного просмотра. Публикация запрещена.`, `${qt(p.title, 60)} · ${p.id} · ${Math.round(p.video.durationSec)} с`, `Причина: ${esc(reason).slice(0, 300)}`].join('\n');
    const details = `${qcReportText(p.video.qc)}<code>${p.video.sha256}</code>`;
    const markup = { inline_keyboard: [[await this.d.store.detailsButton(details)]] };
    try {
      await this.sendVideoFile(chat, p, { method: 'sendVideo', caption: caption.slice(0, 1024), markup });
    } catch (e) {
      // CF-07.3: тайм-аут/обрыв загрузки — понятная причина и запасной путь (защищённая скачка в Mini App), а не голый ETIMEDOUT
      const why = redact((e as Error).message).slice(0, 160);
      return { error: `Telegram не принял загрузку (${why}). Видео цело на Volume (${Math.round(p.video.bytes / 1048576)} МБ): откройте Mini App → ролик → «Скачать MP4» или повторите /getvideo ${projectId}` };
    }
    this.d.store.event('qc.blocked_review_sent', { projectId });
    return { ok: true };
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
            { text: '🔁 Другой', callback_data: `so|${p.id}|${p.currentVersion}|${t}` },
            { text: '🗑 Отклонить', callback_data: `sx|${p.id}|${p.currentVersion}|${t}` },
          ],
        ];
      case 'rendered': {
        if (videoReviewBlock(p.video)) return [];
        const sha = p.video!.sha256.slice(0, 12);
        return [
          [
            { text: '🏁 Утвердить видео', callback_data: `va|${p.id}|${sha}|${t}` },
            { text: '📝 Замечания', callback_data: `vf|${p.id}|${sha}|${t}` },
          ],
          [
            { text: '📥 Получить видео', callback_data: `vg|${p.id}|${sha}` },
            { text: '⬇️ Файлом', callback_data: `vd|${p.id}|${sha}` },
          ],
        ];
      }
      case 'video_approved': {
        if (videoReviewBlock(p.video)) return [];
        const sha = p.video!.sha256.slice(0, 12);
        return [[
          { text: '📥 Получить видео', callback_data: `vg|${p.id}|${sha}` },
          { text: '⬇️ Файлом', callback_data: `vd|${p.id}|${sha}` },
        ]];
      }
      case 'needs_attention':
        if (isVisualLayoutFailure(latestRenderJob(this.d.store.snapshot(), p))) return [];
      {
        const lastJob = latestRenderJob(this.d.store.snapshot(), p);
        const paidRetry = !!lastJob?.params?.voiced || !!lastJob?.params?.cachedVoiceOnly;
        const label = paidRetry ? `🔁 Повторить сборку (озвучка из кеша, QC до ${qcReserveRub(this.env).toFixed(2)} ₽)` : '🔁 Повторить бесплатно';
        return [[{ text: label, callback_data: `rr|${p.id}|${t}` }]];
      }
      default:
        return [];
    }
  }

  // ---------------------------------------------------------------- экраны меню

  welcome(): string {
    return '👋 Пульт мультфильмов о Геннадии.\nНажмите «▶️ Запустить производство»: покажу число роликов и стоимость, после одного подтверждения система сама доведёт всё до готовых роликов. Платное — только после вашей кнопки.';
  }

  screen(name: keyof typeof MENU): Reply {
    switch (name) {
      case 'create':
        return {
          text: '🎬 Выберите сценарий — запуск бесплатный, озвучка только после вашего подтверждения цены.',
          keyboard: READY_SCRIPTS.filter((r) => isReadyScript(r.id)).map((r) => [{ text: `▶️ ${r.title}`, callback_data: `new|${r.id}` }]),
        };
      case 'autopilot':
        if (this.d.autopilot) return this.d.autopilot.screen();
        return { text: '🤖 Автопилот не подключён.' };
      case 'ideas':
        if (this.d.editorial) return this.d.editorial.ideasScreen();
        return {
          text: '💡 Готовые концепции — нажмите, чтобы создать мультфильм.',
          keyboard: CONCEPTS.filter((c) => c.episodeId && isReadyScript(c.episodeId)).map((c) => [{ text: `▶️ ${c.title}`, callback_data: `new|${c.episodeId}` }]),
        };
      case 'mine': {
        const all = Object.values(this.d.store.snapshot().projects).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        if (!all.length) return { text: '📂 Пока пусто.', keyboard: [[{ text: '🎬 Создать мультфильм', callback_data: 'scr|create' }]] };
        const shown = all.slice(0, 8);
        return {
          text: `📂 Мультфильмов: ${all.length}. Последние — кнопками ниже.`,
          keyboard: shown.map((p) => [{ text: `${STATUS_LABEL[p.status].split(' ')[0]} ${short(p.title, 40)}`, callback_data: `open|${p.id}` }]),
        };
      }
      case 'plan': {
        if (this.d.editorial) return this.d.editorial.planScreen();
        return { text: `🗓 Концепций: ${CONCEPTS.length}. Готовые сценарии — в «🎬 Создать мультфильм».` };
      }
      case 'chars':
        return { text: `👥 ${Object.values(CHARACTERS).map((c) => esc(c.name)).join(', ')}.\nОписания — в «Подробнее».` };
      case 'costs':
        return { text: this.costsText() };
      case 'settings':
        return { text: this.settingsText() };
    }
  }

  /** Подробности для экранов меню (кнопка «Подробнее»). */
  screenDetails(name: keyof typeof MENU): string | undefined {
    switch (name) {
      case 'chars':
        return ['👥 <b>Персонажи мультвселенной</b>', '', ...Object.values(CHARACTERS).map((c) => `<b>${esc(c.name)}</b> — ${esc(c.role)}. ${esc(c.personality)}`), '', 'Галерея: страница /gallery на сервере; ссылка — <code>cf gallery:link</code>.'].join('\n');
      case 'costs':
        return this.costsDetails();
      case 'settings':
        return this.settingsDetails();
      default:
        return undefined;
    }
  }

  costsText(): string {
    const s = this.d.ledger.summary(this.now());
    const env = this.env;
    return [
      `💰 Сегодня ${rubs(s.today)} из ${env.BUDGET_DAILY_RUB} ₽ · месяц ${rubs(s.month)} из ${env.BUDGET_MONTHLY_RUB} ₽.`,
      env.PAID_OPERATIONS_ALLOWED ? 'Платные операции — только после вашей кнопки.' : 'Платные операции выключены.',
      s.uncertain ? `⚠️ ${s.uncertain} операций с неизвестным исходом — нужна сверка (см. «Подробнее»).` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  costsDetails(): string {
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
    const on = (b: boolean) => (b ? 'вкл' : 'выкл');
    return [
      `⚙️ Платные операции: ${on(env.PAID_OPERATIONS_ALLOWED)} · публикация: выкл.`,
      `Утренний пакет: ${esc(env.MORNING_DIGEST_TIME)}, ${env.DIGEST_SIZE} темы · голос: Василий.`,
      'Меняется в Railway Variables. Всё остальное — в «Подробнее».',
    ].join('\n');
  }

  settingsDetails(): string {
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
  const blocked = videoReviewBlock(p.video);
  if (blocked) throw new CfError(blocked, 'PUBLISH_QC_BLOCKED');
  const approvedAt = p.history.findLast((h) => h.to === 'video_approved')?.at ?? '';
  assertPublishingAllowed(env, {
    platform,
    videoId: p.id,
    fileSha256: p.video.sha256,
    containsAdvertising: false,
    approval: { videoId: p.id, versionSha256: p.approvedVideoSha256, approvedByTelegramId: (env.TELEGRAM_OWNER_ID ?? '').split(',')[0]!.trim(), approvedAt },
  });
}

/** Отчёт автопроверки для «Подробнее»: полный текст из файла на Volume (или причина, почему его нет). */
function qcReportText(q: QcSummary | undefined): string {
  if (!q) return '';
  if (q.error) return `<b>Автопроверка не выполнена:</b> ${esc(q.error)}\nДопуск к утверждению заблокирован.\n\n`;
  try {
    if (q.reportFile && existsSync(q.reportFile)) return `${qcDetails(JSON.parse(readFileSync(q.reportFile, 'utf8')) as QcReport)}\n\n`;
  } catch {
    /* отчёт повреждён — ниже краткая сводка */
  }
  return `<b>Автопроверка:</b> ${q.verdict}${q.score !== undefined ? `, ${q.score}/100` : ''}; критических ${q.critical}, серьёзных ${q.major}; ${rubs(q.costRub)}\n\n`;
}

function lookDetails(): string {
  return [
    '<b>GENNADY 3.1: варианты образа</b>',
    'Во всех вариантах сохранены фирменные признаки: серый кот, чёрный костюм, белая рубашка, красный галстук.',
    ...(['chibi', 'expressive', 'caricature'] as const).map((id) => `<b>${LOOK_VARIANTS[id].letter}. ${esc(LOOK_VARIANTS[id].title)}</b> — ${esc(LOOK_VARIANTS[id].idea)}`),
    '',
    'Выбор применяется только к новым роликам (производство после выбора). Уже готовые и утверждённые видео не перерисовываются. Вернуть классический образ можно в любой момент.',
    'Экспертный формат, озвучка, бюджет и интерфейс не меняются. Команда: /look',
  ].join('\n');
}
