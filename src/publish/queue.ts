import { videoReviewBlock } from '../qc/gate.js';
import type { Env } from '../config/env.js';
import { redact } from '../core/redact.js';
import { type Platform, publishingBlockReason } from '../core/publishing.js';
import { sha256File } from '../bot/compare.js';
import type { BotStore } from '../bot/store.js';
import { esc, type InlineKeyboard, type Messenger, type TgCallbackQuery } from '../bot/telegram.js';
import type { BotState, Project } from '../bot/types.js';
import { qt, rubs } from '../bot/ui.js';
import { composeCaption } from '../editorial/descriptions.js';
import { currentVersion } from '../editorial/digest.js';
import { type PlatformPublisher, PublishError } from './platforms.js';
import { AUTO_POLICY_VERSION, evaluateAdmission, validatePolicyInput } from './autoPolicy.js';

/**
 * CF-04: публикация утверждённого пакета и статистика.
 *
 * Защита от повторных публикаций:
 *  - ключ публикации = площадка + sha256 утверждённого файла; при любой записи с этим ключом в состоянии
 *    published / publishing / uncertain / scheduled новая не создаётся;
 *  - статус «publishing» записывается на Volume ДО запроса к API; если сервер перезапустился посреди загрузки,
 *    запись становится «uncertain» и автоматически не повторяется — владелец проверяет площадку;
 *  - перед каждой публикацией заново проверяются политика (этап, флаги, одобрение владельцем) и sha256 файла.
 * Статистика: через 24 ч, 72 ч и 7 дней после публикации — только показатели, которые API реально вернул.
 */

export type StatPoint = 'h24' | 'h72' | 'd7';
export const STAT_POINTS: Record<StatPoint, { hours: number; label: string }> = { h24: { hours: 24, label: '24 ч' }, h72: { hours: 72, label: '72 ч' }, d7: { hours: 168, label: '7 дней' } };
export const PLATFORM_LABEL: Record<Platform, string> = { youtube: 'YouTube', instagram: 'Instagram' };

/** Признаки ограничения площадки в тексте ошибки: квота, лимит запросов, блокировка, ограничение аккаунта. */
export const PLATFORM_LIMIT_RE = /(quota|rate.?limit|too many|429|\b(403|368|613)\b|spam|restricted|suspend|blocked|policy|ограничен|лимит)/i;

export type PublicationStatus = 'scheduled' | 'publishing' | 'published' | 'failed' | 'uncertain' | 'cancelled';

export interface Publication {
  id: string;
  key: string;
  planId: string;
  projectId: string;
  platform: Platform;
  videoSha256: string;
  title: string;
  scheduledAt: string;
  status: PublicationStatus;
  attempts: number;
  externalId?: string;
  url?: string;
  error?: string;
  warning?: string;
  publishedAt?: string;
  stats?: Partial<Record<StatPoint, { at: string; metrics: Record<string, number>; unavailable: string[] }>>;
}

export interface PublishPlan {
  id: string;
  token: string;
  projectIds: string[];
  platforms: Platform[];
  status: 'proposed' | 'scheduled' | 'cancelled';
  createdAt: string;
  packageId?: string;
}

/** Ключ защиты от дублей: одна публикация файла на площадку. */
export const pubKey = (platform: Platform, sha: string) => `${platform}:${sha}`;
const ACTIVE: PublicationStatus[] = ['scheduled', 'publishing', 'published', 'uncertain'];

export function platformsFromEnv(env: Env): Platform[] {
  return env.PUBLISH_PLATFORMS.split(',')
    .map((s) => s.trim())
    .filter((s): s is Platform => s === 'youtube' || s === 'instagram');
}

/** Утверждённые владельцем ролики, ещё не опубликованные (и не запланированные) на этой площадке. */
export function publishable(st: BotState, platform: Platform, ids?: string[]): Project[] {
  const pubs = Object.values(st.publications ?? {});
  return Object.values(st.projects).filter(
    (p) =>
      (!ids || ids.includes(p.id)) &&
      !videoReviewBlock(p.video) &&
      !p.demo &&
      !!p.video &&
      // ручное одобрение владельца ИЛИ отдельно зафиксированный автодопуск по политике (CF-06.5)
      ((p.status === 'video_approved' && p.approvedVideoSha256 === p.video.sha256) || (p.autopilot?.autoAdmission?.videoSha256 === p.video.sha256 && p.autopilot?.autoAdmission.platforms.includes(platform))) &&
      // CF-05: критический дефект автопилота блокирует публикацию именно этого файла
      !(p.autopilot?.blocked && p.autopilot.blocked.sha === p.video.sha256) &&
      !pubs.some((x) => x.key === pubKey(platform, p.video!.sha256) && ACTIVE.includes(x.status)),
  );
}

/** Расписание: ролик i — в момент start + i × интервал; на обе площадки в одном слоте. */
export function schedule(projects: Project[], platforms: Platform[], startMs: number, intervalMin: number): { projectId: string; platform: Platform; at: string }[] {
  return projects.flatMap((p, i) => platforms.map((platform) => ({ projectId: p.id, platform, at: new Date(startMs + i * intervalMin * 60_000).toISOString() })));
}

/** Готовность площадок к публикации (без сети): этап, флаги, ключи. Онлайн-проверка — `npm run cf -- check`. */
export function readiness(env: Env, platform: Platform, hasPublisher: boolean): string[] {
  const out: string[] = [];
  return readinessFull(env, platform, hasPublisher).blockers.concat(out);
}

/** Блокеры (публикация невозможна) и предупреждения (публикация возможна, но есть риск). */
export function readinessFull(env: Env, platform: Platform, hasPublisher: boolean): { blockers: string[]; warnings: string[] } {
  const out: string[] = [];
  const warnings: string[] = [];
  const policy = publishingBlockReason(env, { platform, videoId: 'x', fileSha256: 'x', containsAdvertising: false, approval: { videoId: 'x', versionSha256: 'x', approvedByTelegramId: (env.TELEGRAM_OWNER_ID ?? '').split(',')[0]!.trim(), approvedAt: '' } });
  if (policy) out.push(policy);
  if (platform === 'instagram' && !env.INSTAGRAM_ACCESS_TOKEN) out.push('нет INSTAGRAM_ACCESS_TOKEN (нужны права instagram_content_publish и instagram_manage_insights)');
  if (platform === 'youtube' && !hasPublisher) out.push('нет авторизации YouTube (refresh token владельца)');
  if (platform === 'youtube' && env.YOUTUBE_OAUTH_TESTING_MODE) warnings.push('OAuth-приложение YouTube в режиме Testing: refresh token живёт 7 дней — статистика за 7 дней может не собраться без повторной авторизации');
  if (platform === 'youtube' && env.YOUTUBE_PRIVACY === 'public') warnings.push('проект YouTube API без аудита Google: загруженные через API видео остаются приватными — проверьте статус проекта');
  return { blockers: out, warnings };
}

export interface PublishDeps {
  env: Env;
  store: BotStore;
  messenger: Messenger;
  ownerChatId: number;
  publishers: Partial<Record<Platform, PlatformPublisher>>;
  now?: () => Date;
  log?: (l: string) => void;
}

export class PublishDesk {
  private running?: Promise<void>;
  constructor(private readonly d: PublishDeps) {}

  private now() {
    return this.d.now?.() ?? new Date();
  }
  private log(l: string) {
    this.d.log?.(l);
  }

  /** После перезапуска: прерванная загрузка — «неизвестно», без автоматического повтора. */
  async recover(): Promise<string[]> {
    return this.d.store.tx((st) => {
      const out: string[] = [];
      for (const p of Object.values(st.publications ?? {}))
        if (p.status === 'publishing') {
          p.status = 'uncertain';
          p.error = 'сервер перезапустился во время публикации — проверьте площадку';
          out.push(p.id);
        }
      return out;
    });
  }

  // ------------------------------------------------------------ CF-06.5: автопубликация по политике владельца

  /** Утверждение политики автопубликации владельцем (отдельно от ручного одобрения файлов). Публикации по-прежнему требуют флагов окружения. */
  async approvePolicy(by: number, input: { platforms: unknown; testMode: unknown; maxPerDay: unknown; minScore: unknown; ack: unknown }): Promise<{ ok: true } | { error: string }> {
    const v = validatePolicyInput(input);
    if ('error' in v) return v;
    await this.d.store.tx((s) => {
      s.autoPublishPolicy = { approved: true, version: AUTO_POLICY_VERSION, approvedAt: this.now().toISOString(), approvedBy: by, platforms: v.platforms, testMode: v.testMode, maxPerDay: v.maxPerDay, minScore: v.minScore };
    });
    return { ok: true };
  }

  async revokePolicy(): Promise<void> {
    await this.d.store.tx((s) => {
      if (s.autoPublishPolicy) s.autoPublishPolicy.approved = false;
    });
  }

  /**
   * Автодопуск готового ролика к публикации. Фиксирует основание допуска (версия файла, QC, контентная политика, режим)
   * и ставит публикации в очередь с интервалом PUBLISH_INTERVAL_MIN. Ручное одобрение не подделывается: поле
   * approvedVideoSha256 не трогается. Публикации исполняются только при включённых флагах окружения.
   */
  async autoPublish(projectId: string, autonomyAllowsPublish: boolean): Promise<{ scheduled: Platform[]; reasons: string[] }> {
    const st = this.d.store.snapshot();
    const p = st.projects[projectId];
    if (!p) return { scheduled: [], reasons: ['проект не найден'] };
    // версия файла, к которой относится прошедшая проверка (ворота QC), — сверяется с файлом при допуске
    const g = p.video?.gate;
    const qcSha = g && g.visual === 'passed' && g.ai === 'passed' ? g.sha256 : undefined;
    const now = this.now();
    const dayAgo = now.getTime() - 86_400_000;
    const pubs = Object.values(st.publications ?? {});
    const r = evaluateAdmission(p, {
      policy: st.autoPublishPolicy,
      autonomyAllowsPublish,
      now,
      qcSha256: qcSha,
      usedToday: (pl) => pubs.filter((x) => x.platform === pl && ['scheduled', 'publishing', 'published', 'uncertain'].includes(x.status) && Date.parse(x.scheduledAt) > dayAgo).length,
      duplicate: (pl, sha) => pubs.some((x) => x.key === pubKey(pl, sha) && ACTIVE.includes(x.status)),
    });
    if (!r.admission) return { scheduled: [], reasons: r.reasons };
    const platforms = r.platforms.filter((pl) => !readinessFull(this.d.env, pl, !!this.d.publishers[pl]).blockers.some((b) => !/одобрения владельцем/.test(b)));
    const scheduled = await this.d.store.tx((s) => {
      const x = s.projects[projectId]!;
      if (!x.autopilot) return [] as Platform[];
      x.autopilot.autoAdmission = { ...r.admission!, platforms };
      s.seq += 1;
      const plan: PublishPlan = { id: `pp${s.seq}`, token: 'auto', projectIds: [projectId], platforms, status: 'scheduled', createdAt: now.toISOString() };
      (s.publishPlans ??= {})[plan.id] = plan;
      const out: Platform[] = [];
      for (const pl of platforms) {
        // интервал между публикациями: следующий слот после последней запланированной на площадке
        const last = Object.values(s.publications ?? {}).filter((y) => y.platform === pl && y.status !== 'cancelled' && y.status !== 'failed').map((y) => Date.parse(y.scheduledAt)).reduce((a, b) => Math.max(a, b), 0);
        const at = new Date(Math.max(now.getTime(), last + this.d.env.PUBLISH_INTERVAL_MIN * 60_000));
        s.seq += 1;
        const pub: Publication = { id: `pub${s.seq}`, key: pubKey(pl, x.video!.sha256), planId: plan.id, projectId, platform: pl, videoSha256: x.video!.sha256, title: x.title, scheduledAt: at.toISOString(), status: 'scheduled', attempts: 0 };
        (s.publications ??= {})[pub.id] = pub;
        out.push(pl);
      }
      return out;
    });
    return { scheduled, reasons: scheduled.length ? [] : ['площадки не готовы к публикации'] };
  }

  // ------------------------------------------------------------ предложение публикации

  /** Предложение опубликовать ролики (пакет или все утверждённые). Коротко: что, куда, когда; детали — «Подробнее». */
  async propose(projectIds?: string[], packageId?: string): Promise<PublishPlan | undefined> {
    const platforms = platformsFromEnv(this.d.env);
    const st = this.d.store.snapshot();
    const ids = [...new Set(platforms.flatMap((pl) => publishable(st, pl, projectIds).map((p) => p.id)))];
    if (!ids.length) {
      await this.d.messenger.send(this.d.ownerChatId, '📤 Нечего публиковать: нет утверждённых видео без публикации.');
      return undefined;
    }
    const blocks = platforms.map((pl) => {
      const x = readinessFull(this.d.env, pl, !!this.d.publishers[pl]);
      return { pl, r: x.blockers, w: x.warnings };
    });
    const ready = blocks.filter((b) => !b.r.length).map((b) => b.pl);
    const plan = await this.d.store.tx((s) => {
      s.seq += 1;
      const p: PublishPlan = { id: `pp${s.seq}`, token: Math.random().toString(36).slice(2, 10), projectIds: ids, platforms: ready, status: 'proposed', createdAt: this.now().toISOString(), ...(packageId ? { packageId } : {}) };
      (s.publishPlans ??= {})[p.id] = p;
      return p;
    });
    const n = this.d.env.PUBLISH_INTERVAL_MIN;
    const end = new Date(this.now().getTime() + (ids.length - 1) * n * 60_000);
    const hhmm = (d: Date) => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: this.d.env.EDITORIAL_TIMEZONE });
    const text = ready.length
      ? `📤 ${ids.length} ${ids.length === 1 ? 'ролик' : ids.length < 5 ? 'ролика' : 'роликов'} → ${ready.map((p) => PLATFORM_LABEL[p]).join(', ')}.\nСейчас и каждые ${n} мин, до ${hhmm(end)}. Ссылки пришлю.${ready.length < platforms.length ? `\n⛔ ${blocks.filter((b) => b.r.length).map((b) => PLATFORM_LABEL[b.pl]).join(', ')}: не готово — см. «Подробнее».` : ''}`
      : `⛔ Публикация пока невозможна (${ids.length} готовых видео). Причины — в «Подробнее».`;
    const details = [
      '<b>Публикация пакета</b>',
      ...ids.map((id, i) => `${i + 1}. ${esc(st.projects[id]!.title)} — +${i * n} мин`),
      '',
      ...blocks.map((b) => `<b>${PLATFORM_LABEL[b.pl]}</b>: ${b.r.length ? `⛔ ${b.r.map(esc).join('; ')}` : 'готово'}${b.w.length ? `\n⚠️ ${b.w.map(esc).join('; ')}` : ''}`),
      '',
      'Защита от дублей: один файл — одна публикация на площадку. Прерванная загрузка не повторяется автоматически.',
      'Статистика придёт через 24 ч, 72 ч и 7 дней — только показатели, которые отдаёт API площадки. API площадок — 0 ₽.',
    ].join('\n');
    const kb: InlineKeyboard = [];
    if (ready.length) kb.push([{ text: '📤 Опубликовать', callback_data: `pb|go|${plan.id}|${plan.token}` }, { text: 'Отмена', callback_data: `pb|no|${plan.id}|${plan.token}` }]);
    kb.push([await this.d.store.detailsButton(details)]);
    await this.d.messenger.send(this.d.ownerChatId, text, { inline_keyboard: kb });
    return plan;
  }

  /** Пакет: когда все его ролики решены владельцем (утверждены или отклонены) — предложить публикацию. */
  async onVideoApproved(projectId: string): Promise<void> {
    const st = this.d.store.snapshot();
    const p = st.projects[projectId];
    if (!p) return;
    if (!p.packageId) return void (await this.propose([p.id]));
    const all = Object.values(st.projects).filter((x) => x.packageId === p.packageId && !x.supersededAt);
    if (all.some((x) => x.status !== 'video_approved' && x.status !== 'rejected')) return;
    if (Object.values(st.publishPlans ?? {}).some((x) => x.packageId === p.packageId && x.status !== 'cancelled')) return;
    await this.propose(all.filter((x) => x.status === 'video_approved').map((x) => x.id), p.packageId);
  }

  async onCallback(q: TgCallbackQuery, args: string[]): Promise<void> {
    const [op = '', id = '', token = ''] = args;
    const answer = (t?: string) => this.d.messenger.answerCallback(q.id, t);
    if (op === 'resume') {
      const had = await this.d.store.tx((s) => {
        const h = !!s.publishPaused;
        delete s.publishPaused;
        return h;
      });
      await answer(had ? 'Публикации продолжены' : 'Уже продолжены');
      if (had) void this.tick();
      return;
    }
    if (op === 'retry') {
      const res = await this.d.store.tx((s) => {
        const p = s.publications?.[id];
        if (!p || (p.status !== 'failed' && p.status !== 'uncertain')) return 'Уже обработано';
        if (Object.values(s.publications!).some((x) => x.id !== p.id && x.key === p.key && ACTIVE.includes(x.status))) return 'Уже опубликовано или запланировано';
        p.status = 'scheduled';
        p.scheduledAt = this.now().toISOString();
        delete p.error;
        return 'Повторю сейчас';
      });
      await answer(res);
      void this.tick();
      return;
    }
    const res = await this.d.store.tx((s) => {
      const plan = s.publishPlans?.[id];
      if (!plan || plan.token !== token || plan.status !== 'proposed') return { error: 'Уже обработано' };
      plan.token = 'used';
      if (op !== 'go') {
        plan.status = 'cancelled';
        return { count: 0 };
      }
      plan.status = 'scheduled';
      const projects = plan.projectIds.map((pid) => s.projects[pid]!).filter(Boolean);
      let count = 0;
      for (const slot of schedule(projects, plan.platforms, this.now().getTime(), this.d.env.PUBLISH_INTERVAL_MIN)) {
        const p = s.projects[slot.projectId]!;
        if (!publishable(s, slot.platform, [p.id]).length) continue; // уже запланировано/опубликовано — дубль не создаём
        s.seq += 1;
        const pub: Publication = { id: `pub${s.seq}`, key: pubKey(slot.platform, p.video!.sha256), planId: plan.id, projectId: p.id, platform: slot.platform, videoSha256: p.video!.sha256, title: p.title, scheduledAt: slot.at, status: 'scheduled', attempts: 0 };
        (s.publications ??= {})[pub.id] = pub;
        count++;
      }
      return { count };
    });
    if ('error' in res) return void (await answer(res.error));
    await answer(op === 'go' ? `Запланировано: ${res.count}` : 'Отменено');
    await this.d.messenger.clearButtons(q.message!.chat.id, q.message!.message_id);
    if (op === 'go') void this.tick();
  }

  // ------------------------------------------------------------ исполнение

  /** Один проход очереди: публикации, срок которых наступил, затем статистика. Одновременно — один проход. */
  async tick(): Promise<void> {
    this.running ??= this.loop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async loop(): Promise<void> {
    for (;;) {
      // публикации приостановлены из-за ограничения площадки — до кнопки «Продолжить»
      if (this.d.store.snapshot().publishPaused) break;
      const nowIso = this.now().toISOString();
      const pub = await this.d.store.tx((s) => {
        const due = Object.values(s.publications ?? {})
          .filter((p) => p.status === 'scheduled' && p.scheduledAt <= nowIso)
          .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];
        if (!due) return undefined;
        if (Object.values(s.publications!).some((x) => x.id !== due.id && x.key === due.key && (x.status === 'published' || x.status === 'publishing' || x.status === 'uncertain'))) {
          due.status = 'cancelled';
          due.error = 'дубликат: этот файл уже опубликован на площадке';
          return { skip: true as const };
        }
        due.status = 'publishing';
        due.attempts += 1;
        return { pub: structuredClone(due) };
      });
      if (!pub) break;
      if ('skip' in pub) continue;
      await this.publishOne(pub.pub);
    }
    await this.collectStats();
  }

  private captionFor(st: BotState, p: Project, platform: Platform): { title: string; caption: string; tags: string[] } {
    // CF-05: подпись автопилота — ровно та, что показана владельцу (отдельные описания и CTA площадок)
    const apCap = p.autopilot?.captions?.[platform];
    if (apCap) return { title: apCap.title, caption: platform === 'youtube' && !/#shorts/i.test(apCap.caption) ? `${apCap.caption} #Shorts` : apCap.caption, tags: apCap.tags };
    const script = Object.values(st.editorial?.scripts ?? {}).find((s) => s.projectId === p.id);
    const d = script ? currentVersion(script).descriptions[platform] : undefined;
    if (!d) return { title: p.title, caption: `${p.title}\n\n#офис #работа #нейросети`, tags: ['офис', 'работа', 'нейросети'] };
    const c = composeCaption(this.d.env, platform, d);
    return { title: c.title, caption: platform === 'youtube' && !/#shorts/i.test(c.caption) ? `${c.caption} #Shorts` : c.caption, tags: d.hashtags };
  }

  private async publishOne(pub: Publication): Promise<void> {
    const st = this.d.store.snapshot();
    const p = st.projects[pub.projectId];
    const fail = async (msg: string, kind: 'definite' | 'uncertain') => {
      await this.d.store.tx((s) => {
        const x = s.publications![pub.id]!;
        x.status = kind === 'definite' ? 'failed' : 'uncertain';
        x.error = msg.slice(0, 300);
      });
      this.log(`${pub.id} ${pub.platform}: ${kind} ${msg}`);
      // ограничение площадки (квота, лимит запросов, блокировка) — остановить очередь, а не бить в стену остальными роликами
      if (PLATFORM_LIMIT_RE.test(msg)) {
        await this.d.store.tx((s) => void (s.publishPaused = { reason: `${PLATFORM_LABEL[pub.platform]}: ${msg.slice(0, 120)}`, at: this.now().toISOString() }));
        await this.d.messenger.send(this.d.ownerChatId, `⏸ Публикации остановлены: ${PLATFORM_LABEL[pub.platform]} ограничил запросы. Остальное в очереди сохранено.`, { inline_keyboard: [[{ text: '▶️ Продолжить', callback_data: 'pb|resume' }]] }).catch(() => {});
      }
      const text = kind === 'definite' ? `⚠️ ${qt(pub.title)} — ${PLATFORM_LABEL[pub.platform]} не опубликован: ${esc(msg.slice(0, 110))}` : `⚠️ ${qt(pub.title)} — ${PLATFORM_LABEL[pub.platform]}: статус неизвестен. Проверьте площадку, автоповтора нет.`;
      await this.d.messenger.send(this.d.ownerChatId, text.slice(0, 250), { inline_keyboard: [[{ text: kind === 'definite' ? '🔁 Повторить' : '🔁 Повторить всё равно', callback_data: `pb|retry|${pub.id}` }]] }).catch(() => {});
    };
    try {
      const manual = p?.status === 'video_approved' && p.approvedVideoSha256 === pub.videoSha256;
      const adm = p?.autopilot?.autoAdmission;
      const auto = !!adm && adm.videoSha256 === pub.videoSha256 && adm.platforms.includes(pub.platform);
      if (!p?.video || (!manual && !auto) || p.video.sha256 !== pub.videoSha256) return await fail('видео больше не утверждено в этой версии', 'definite');
      const blocked = videoReviewBlock(p.video);
      if (blocked) return await fail(blocked, 'definite');
      const policy = publishingBlockReason(this.d.env, {
        platform: pub.platform,
        videoId: p.id,
        fileSha256: pub.videoSha256,
        containsAdvertising: false,
        ...(manual
          ? { approval: { videoId: p.id, versionSha256: p.approvedVideoSha256!, approvedByTelegramId: (this.d.env.TELEGRAM_OWNER_ID ?? '').split(',')[0]!.trim(), approvedAt: p.updatedAt } }
          : { autoAdmission: { videoSha256: adm!.videoSha256, policyVersion: adm!.policyVersion, basis: adm!.basis } }),
      });
      if (policy) return await fail(policy, 'definite');
      // автодопуск действует только пока политика утверждена и версия совпадает
      if (!manual && !this.d.store.snapshot().autoPublishPolicy?.approved) return await fail('политика автопубликации отозвана владельцем', 'definite');
      if ((await sha256File(p.video.file)) !== pub.videoSha256) return await fail('файл изменился после утверждения (sha256)', 'definite');
      const publisher = this.d.publishers[pub.platform];
      if (!publisher) return await fail('площадка не подключена', 'definite');
      const r = await publisher.publish({ file: p.video.file, ...this.captionFor(st, p, pub.platform) });
      await this.d.store.tx((s) => {
        const x = s.publications![pub.id]!;
        x.status = 'published';
        x.externalId = r.externalId;
        x.url = r.url;
        x.publishedAt = this.now().toISOString();
        if (r.warning) x.warning = r.warning;
      });
      this.d.store.event('publish.done', { id: pub.id, platform: pub.platform, projectId: pub.projectId, externalId: r.externalId });
      await this.d.messenger.send(this.d.ownerChatId, `📤 ${qt(pub.title)} — ${PLATFORM_LABEL[pub.platform]}:\n${r.url}${r.warning ? `\n⚠️ ${esc(r.warning.slice(0, 120))}` : ''}`).catch(() => {});
    } catch (e) {
      const kind = e instanceof PublishError ? e.kind : 'uncertain';
      await fail(redact(String((e as Error).message ?? e)), kind);
    }
  }

  /** Статистика по наступившим точкам (24 ч / 72 ч / 7 дней). Одно короткое сообщение на проход. */
  async collectStats(): Promise<void> {
    const now = this.now().getTime();
    const st = this.d.store.snapshot();
    const due: { pub: Publication; point: StatPoint }[] = [];
    for (const pub of Object.values(st.publications ?? {})) {
      if (pub.status !== 'published' || !pub.publishedAt || !pub.externalId) continue;
      for (const point of Object.keys(STAT_POINTS) as StatPoint[]) {
        if (pub.stats?.[point]) continue;
        if (now >= Date.parse(pub.publishedAt) + STAT_POINTS[point].hours * 3_600_000) due.push({ pub, point });
      }
    }
    if (!due.length) return;
    const lines: string[] = [];
    const totals: Partial<Record<Platform, number>> = {};
    let point: StatPoint = due[0]!.point;
    for (const x of due) {
      const publisher = this.d.publishers[x.pub.platform];
      let rec: { at: string; metrics: Record<string, number>; unavailable: string[] };
      try {
        if (!publisher) throw new Error('площадка не подключена');
        const r = await publisher.stats(x.pub.externalId!, x.pub.publishedAt!);
        rec = { at: this.now().toISOString(), ...r };
      } catch (e) {
        rec = { at: this.now().toISOString(), metrics: {}, unavailable: [`запрос статистики не удался: ${redact((e as Error).message).slice(0, 120)}`] };
      }
      await this.d.store.tx((s) => void ((s.publications![x.pub.id]!.stats ??= {})[x.point] = rec));
      point = x.point;
      if (rec.metrics.views !== undefined) totals[x.pub.platform] = (totals[x.pub.platform] ?? 0) + rec.metrics.views;
      const m = Object.entries(rec.metrics).map(([k, v]) => `${k} ${Math.round(v * 100) / 100}`).join(', ');
      lines.push(`<b>${esc(x.pub.title)}</b> · ${PLATFORM_LABEL[x.pub.platform]} · ${STAT_POINTS[x.point].label}: ${m || 'нет данных'}${rec.unavailable.length ? `\n<i>недоступно: ${esc(rec.unavailable.join('; ').slice(0, 300))}</i>` : ''}`);
    }
    const sum = (Object.keys(totals) as Platform[]).map((p) => `${PLATFORM_LABEL[p]} ${totals[p]!.toLocaleString('ru-RU')}`).join(' · ');
    const text = `📊 Статистика ${STAT_POINTS[point].label}: ${new Set(due.map((x) => x.pub.projectId)).size} ролик(ов).${sum ? `\nПросмотры: ${sum}` : '\nПросмотры: API пока не отдал'}`;
    await this.d.messenger.send(this.d.ownerChatId, text.slice(0, 250), { inline_keyboard: [[await this.d.store.detailsButton(`📊 <b>Статистика публикаций</b>\n\n${lines.join('\n\n')}\n\nТолько показатели, которые вернул API площадки. ${rubs(0)}`)]] }).catch(() => {});
  }
}
