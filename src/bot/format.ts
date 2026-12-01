import { planNarrationChunks } from '../production/narration.js';
import { CTA_LABEL_RU } from '../expert/cta.js';
import type { Env } from '../config/env.js';
import { estimateOpenAiRub, estimateSpeechkitRequestRub, estimateSpeechkitRequestsRub, speechkitBillingUnits } from '../adapters/pricing.js';
import { CHARACTERS } from '../video/characters/specs.js';
import { parseChatplacePlatforms, type Platform, resolveCta } from '../video/engine/cta.js';
import { episodeDurationSec, type EpisodeT } from '../video/engine/schema.js';
import { checkEpisode } from '../video/engine/validate.js';
import { LOCATION_LABEL_RU } from '../video/locations/Locations.js';
import { EMOTION_LABEL_RU } from '../video/rig/emotions.js';
import { POSE_LABEL_RU } from '../video/rig/poses.js';
import { esc } from './telegram.js';
import { STATUS_LABEL, type Project, type ScriptVersion } from './types.js';

/**
 * Тексты экранов бота (HTML parse_mode). Все пользовательские и сценарные строки экранируются.
 */

/** Замер CF-02: 1009 с рендера на 38,5 с ролика при 1 vCPU / 2 ГБ и параллельности 1. */
export const RAILWAY_RENDER_SEC_PER_VIDEO_SEC = 1009 / 38.5;

const fmtSec = (s: number) => `${s.toFixed(1).replace('.', ',')} с`;
const fmtRub = (r: number) => (Number.isFinite(r) ? `${r.toFixed(2).replace('.', ',')} ₽` : 'тариф не задан');

export function castName(ep: EpisodeT, ref: string): string {
  const c = ep.cast.find((x) => x.id === ref);
  return c ? (CHARACTERS[c.character]?.name ?? ref) : ref;
}

export interface CostEstimate {
  apiNowRub: number;
  speechkitRub: number;
  speechkitUnits: number;
  speechkitRequests: number;
  openAiRub: number;
  renderMin: number;
  totalFutureRub: number;
}

/** Расчёт расходов на производство. В CF-03.1 платные API не вызываются (0 ₽), прогноз — для CF-03.2/03.3. */
export function estimateCost(env: Env, ep: EpisodeT): CostEstimate {
  const lines = ep.scenes.flatMap((s) => s.lines.map((l) => l.text));
  const speechkitRub = estimateSpeechkitRequestsRub(env, lines);
  const speechkitUnits = lines.reduce((a, l) => a + speechkitBillingUnits(env, l), 0);
  const openAiRub = estimateOpenAiRub(env, JSON.stringify(ep), env.OPENAI_MAX_OUTPUT_TOKENS);
  const renderMin = (episodeDurationSec(ep) * RAILWAY_RENDER_SEC_PER_VIDEO_SEC) / 60;
  return {
    apiNowRub: 0,
    speechkitRub,
    speechkitUnits,
    speechkitRequests: lines.length,
    openAiRub,
    renderMin,
    totalFutureRub: speechkitRub + (Number.isFinite(openAiRub) ? openAiRub : 0),
  };
}

export function scriptHeader(p: Project, v: ScriptVersion, env: Env): string {
  const ep = v.episode;
  const check = checkEpisode(ep);
  const dur = episodeDurationSec(ep);
  const scenesDur = episodeDurationSec(ep, false);
  const cost = estimateCost(env, ep);
  const chatplace = parseChatplacePlatforms(env.CHATPLACE_CONFIRMED_PLATFORMS);
  const ctaLine = (pl: Platform) => {
    const c = resolveCta(ep, pl, { chatplaceConfirmed: chatplace });
    return `• ${pl}: ${c.show ? `«${esc(c.text)}»` : 'без финала'}${c.mechanism === 'chatplace' ? ' (воронка ChatPlace)' : ''}`;
  };
  return [
    `🎬 <b>${esc(ep.title)}</b>`,
    `Мультфильм <code>${p.id}</code> · версия <b>v${v.v}</b> · <code>${v.hash.slice(0, 12)}</code>`,
    `Статус: ${STATUS_LABEL[p.status]}`,
    '',
    `⏱ <b>Длительность:</b> ${fmtSec(dur)} (сцены ${fmtSec(scenesDur)} + финал ${fmtSec(dur - scenesDur)}), ${ep.scenes.length} сцен, 1080×1920, 30 к/с`,
    `👥 <b>Персонажи:</b> ${ep.cast.map((c) => esc(CHARACTERS[c.character]?.name ?? c.id)).join(', ')}`,
    `🎯 <b>Триггеры:</b> ${esc(ep.strategy.triggers.join(', ') || '—')}`,
    `✅ <b>Проверка:</b> ${check.ok ? 'пройдена' : `<b>ошибки: ${check.errors.length}</b>`}${check.warnings.length ? `, замечаний ${check.warnings.length}` : ''}`,
    ...check.errors.slice(0, 5).map((e) => `  ⛔ ${esc(e)}`),
    '',
    '💰 <b>Расходы на производство</b>',
    `• Этот прогон (CF-03.1): <b>${fmtRub(cost.apiNowRub)}</b> — без озвучки и OpenAI, рендер на нашем сервере`,
    `• Рендер на Railway (1 vCPU): ≈ ${Math.ceil(cost.renderMin)} мин, API — 0 ₽`,
    `• Прогноз озвучки SpeechKit (CF-03.3): ${fmtRub(cost.speechkitRub)} — ${cost.speechkitRequests} реплик, ${cost.speechkitUnits} ед.`,
    `• Прогноз сценария OpenAI (CF-03.2): ${fmtRub(cost.openAiRub)}`,
    `• Лимиты: ${env.BUDGET_PER_OPERATION_RUB} ₽ / операция, ${env.BUDGET_DAILY_RUB} ₽ / день, ${env.BUDGET_MONTHLY_RUB} ₽ / месяц; цель — до ${env.TARGET_COST_PER_VIDEO_RUB} ₽ за ролик`,
    '',
    '📣 <b>Финал по площадкам</b>',
    ...(ep.finale
      ? [
          `• озвученный призыв Геннадия: <b>${esc(CTA_LABEL_RU[ep.finale.type])}</b>${ep.finale.usedFallback ? ` — вместо «КАК»: ${esc(ep.finale.reason ?? '')}` : ''}`,
        ]
      : (['youtube', 'instagram', 'telegram'] as const).map(ctaLine)),
  ].join('\n');
}

/** Полный сценарий: раскадровка по сценам + реплики. */
export function scriptBody(v: ScriptVersion): string {
  const ep = v.episode;
  let t0 = 0;
  const out: string[] = ['📖 <b>Сценарий и раскадровка</b>'];
  ep.scenes.forEach((s, i) => {
    const from = t0;
    t0 += s.duration;
    out.push('', `<b>Сцена ${i + 1}. ${esc(LOCATION_LABEL_RU[s.location])}</b> · ${fmtSec(from)}–${fmtSec(t0)} · переход: ${s.transitionIn}`);
    for (const a of s.actors) {
      const first = a.track[0]!;
      const changes = a.track
        .slice(1)
        .map((k) => [k.emotion && EMOTION_LABEL_RU[k.emotion], k.pose && POSE_LABEL_RU[k.pose], k.mark && k.mark !== 'none' ? `значок «${k.mark}»` : '']
          .filter(Boolean)
          .join(', '))
        .filter(Boolean);
      const start = [first.emotion && EMOTION_LABEL_RU[first.emotion], first.pose && POSE_LABEL_RU[first.pose]].filter(Boolean).join(', ');
      out.push(`🎭 ${esc(castName(ep, a.ref))}: ${esc(start || 'в кадре')}${changes.length ? ` → ${esc(changes.join(' → '))}` : ''}`);
    }
    const zooms = s.camera.filter((k) => k.zoom >= 1.5).length;
    const shake = s.camera.some((k) => k.shake > 0);
    if (zooms || shake) out.push(`🎥 Камера: ${[zooms ? `крупные планы (${zooms})` : '', shake ? 'тряска' : ''].filter(Boolean).join(', ')}`);
    for (const c of s.counters) out.push(`🔢 Счётчик: «${esc(`${c.prefix}${c.to}${c.suffix}`)}»`);
    for (const c of s.captions) out.push(`🏷 Надпись: «${esc(c.text)}»`);
    for (const pr of s.props.filter((x) => x.layer === 'back' || x.type === 'chart')) out.push(`📦 Реквизит: ${esc(pr.type)}`);
    for (const e of s.effects) out.push(`💥 Эффект: ${e.type}`);
    for (const l of s.lines) out.push(`💬 <b>${esc(castName(ep, l.actor))}:</b> «${esc(l.text)}»`);
  });
  return out.join('\n');
}

/** Только диалоги — компактно, для быстрого чтения. */
export function dialogues(v: ScriptVersion): string {
  const ep = v.episode;
  const rows = ep.scenes.flatMap((s, i) => s.lines.map((l) => `${i + 1}. <b>${esc(castName(ep, l.actor))}:</b> ${esc(l.text)}`));
  return ['🗣 <b>Диалоги</b>', ...rows].join('\n');
}

export function projectLine(p: Project): string {
  return `<code>${p.id}</code> ${esc(p.title)} · v${p.currentVersion} · ${STATUS_LABEL[p.status]}`;
}

/** Прогноз озвучки ролика без учёта кеша (для карточки): экспертный — связные запросы, сюжетный — по репликам. */
export function voiceForecastRub(env: Env, ep: EpisodeT): number {
  if (ep.kind === 'expert') return planNarrationChunks(ep).reduce((a, c) => a + estimateSpeechkitRequestRub(env, c.text), 0);
  return estimateSpeechkitRequestsRub(env, ep.scenes.flatMap((s) => s.lines.map((l) => l.text)));
}
