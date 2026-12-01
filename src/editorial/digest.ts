import { AGENDA_LABEL, agendaQuota, isAgendaProblem } from './agenda.js';
import type { Env } from '../config/env.js';
import { episodeDurationSec } from '../video/engine/schema.js';
import { esc } from '../bot/telegram.js';
import { CHARACTERS } from '../video/characters/specs.js';
import { LOCATION_LABEL_RU } from '../video/locations/Locations.js';
import { composeCaption, descriptionCtaAllowed, PUBLISH_PLATFORMS } from './descriptions.js';
import type { DigestPackage, EditorialState, LibraryScript, ScriptVersionE } from './types.js';

/**
 * Утреннее согласование (CF-03.2): подбор пакета сценариев на день и тексты сообщений.
 */

export function currentVersion(s: LibraryScript): ScriptVersionE {
  return s.versions.find((v) => v.v === s.current) ?? s.versions.at(-1)!;
}

/** Подбор N готовых сценариев: прошедшие проверку, разные проблемы, по убыванию перспективности проблемы. */
export function selectForDigest(ed: EditorialState, size: number, exclude: string[] = [], opts: { demo?: boolean; agendaShare?: number } = {}): string[] {
  const ready = Object.values(ed.scripts)
    .filter((s) => s.status === 'ready' && currentVersion(s).validation.ok && !exclude.includes(s.id) && !!s.demo === !!opts.demo)
    .sort((a, b) => (ed.problems[b.problemId]?.score ?? 0) - (ed.problems[a.problemId]?.score ?? 0) || a.createdAt.localeCompare(b.createdAt));
  const out: string[] = [];
  const usedProblems = new Set<string>();
  for (const s of ready) {
    if (out.length >= size) break;
    if (usedProblems.has(s.problemId)) continue;
    usedProblems.add(s.problemId);
    out.push(s.id);
  }
  // если разных проблем не хватает — добираем дополнительными сценариями
  for (const s of ready) if (out.length < size && !out.includes(s.id)) out.push(s.id);
  // GENNADY 3.1: в пакете есть место для «Повестки» (если готовые сценарии этого направления есть)
  const quota = opts.agendaShare ? agendaQuota(size, opts.agendaShare) : 0;
  const isAg = (id: string) => isAgendaProblem(ed.problems[ed.scripts[id]!.problemId]);
  const have = out.filter(isAg).length;
  if (have < quota) {
    const add = ready.filter((s) => !out.includes(s.id) && isAg(s.id) && !out.some((o) => ed.scripts[o]!.problemId === s.problemId)).slice(0, quota - have);
    for (const a of add) {
      // заменяем худший сценарий не из «Повестки»
      const victim = [...out].reverse().find((o) => !isAg(o));
      if (!victim) break;
      out[out.indexOf(victim)] = a.id;
    }
  }
  return out;
}

export interface PackageBudget {
  speechkitRub: number;
  renderRub: number;
  /** AI Quality Control (CF-03.4): тарифы на анализ изображений и аудио ещё не заданы → NaN, а не 0. */
  qcRub: number;
  totalKnownRub: number;
  unknown: string[];
}

export function packageBudget(ed: EditorialState, ids: string[]): PackageBudget {
  const speech = ids.reduce((a, id) => a + (ed.scripts[id]?.forecastRub ?? Number.NaN), 0);
  return {
    speechkitRub: speech,
    renderRub: 0,
    qcRub: Number.NaN,
    totalKnownRub: Number.isFinite(speech) ? speech : Number.NaN,
    unknown: ['AI Quality Control (CF-03.4) — тарифы анализа кадров и речи не заданы'],
  };
}

const rub = (v: number) => (Number.isFinite(v) ? `${v.toFixed(2).replace('.', ',')} ₽` : 'не рассчитано');

/**
 * Утренний пакет (CF-03.3.4): только темы, хуки и цена — до 600 символов. Хронометраж, финалы и бюджет
 * по статьям — в «Подробнее» (digestDetails), полный сценарий темы — в «📖 n».
 */
export function digestText(_env: Env, ed: EditorialState, pkg: DigestPackage, _spent: { today: number; month: number }): string {
  const b = packageBudget(ed, pkg.scriptIds);
  const date = pkg.date.split('-').reverse().slice(0, 2).join('.');
  const head =
    pkg.mode === 'demo'
      ? `🧪 ДЕМО-темы (не публикуются) · озвучка ≈ ${rub(b.speechkitRub)}`
      : pkg.mode === 'variants'
        ? `🎭 Четыре варианта темы · озвучка ≈ ${rub(b.speechkitRub)}`
        : `☀️ Темы на ${date} · озвучка ≈ ${rub(b.speechkitRub)}`;
  const cut = (t: string, n: number) => ([...t].length > n ? `${[...t].slice(0, n - 1).join('').trimEnd()}…` : t);
  const rows = pkg.scriptIds.map((id, i) => {
    const v = currentVersion(ed.scripts[id]!);
    const ok = pkg.approvals[id] === v.hash ? '✅ ' : '';
    const ag = isAgendaProblem(ed.problems[ed.scripts[id]!.problemId]) ? '📰 ' : '';
    return `${i + 1}. ${ok}${ag}<b>${esc(cut(v.storyboard.title, 32))}</b> — ${esc(cut(v.storyboard.hook, 70))}`;
  });
  const all = pkg.scriptIds.every((id) => pkg.approvals[id]);
  return [head, '', ...rows, '', all ? 'Все утверждены.' : 'Утвердите все или по номеру.'].join('\n');
}

export function digestDetails(env: Env, ed: EditorialState, pkg: DigestPackage, spent: { today: number; month: number }): string {
  const b = packageBudget(ed, pkg.scriptIds);
  const head = pkg.mode === 'demo' ? `🧪 <b>ДЕМО-пакет</b> (демонстрационные сценарии; не попадут в расписание и публикацию) · ${pkg.scriptIds.length} сцен.` : pkg.mode === 'variants' ? '🎭 <b>Четыре варианта одной темы</b>' : `☀️ <b>Пакет на ${pkg.date.split('-').reverse().join('.')}</b> · ${pkg.scriptIds.length} сценар${pkg.scriptIds.length === 1 ? 'ий' : 'ия'}`;
  const rows = pkg.scriptIds.map((id, i) => {
    const s = ed.scripts[id]!;
    const v = currentVersion(s);
    const dur = v.episode ? episodeDurationSec(v.episode) : 0;
    const appr = pkg.approvals[id] === v.hash ? ' ✅ утверждён' : '';
    return [
      `<b>${i + 1}. ${esc(v.storyboard.title)}</b> · ${dur.toFixed(1).replace('.', ',')} с · v${v.v}${appr}`,
      `Тема: ${esc(ed.problems[s.problemId]?.title ?? '—')}`,
      ...agendaLines(ed.problems[s.problemId]),
      `Хук: ${esc(v.storyboard.hook)}`,
      `Финал: ${esc(v.storyboard.ending)}`,
    ].join('\n');
  });
  return [
    head,
    '',
    ...rows.flatMap((r) => [r, '']),
    '💰 <b>Бюджет пакета</b>',
    `• Озвучка SpeechKit (CF-03.3): ${rub(b.speechkitRub)}`,
    `• Рендер: 0 ₽ (наш сервер)`,
    `• Проверка качества (CF-03.4): ${rub(b.qcRub)} — тарифы не заданы`,
    `• Израсходовано: сегодня ${spent.today.toFixed(2)} из ${env.BUDGET_DAILY_RUB} ₽, месяц ${spent.month.toFixed(2)} из ${env.BUDGET_MONTHLY_RUB} ₽`,
    '',
    'Утверждение фиксирует конкретную версию. Любое изменение сценария потребует нового утверждения.',
  ].join('\n');
}

/** Полный текст сценария из библиотеки: структура, раскадровка, диалоги, описания по площадкам. */
export function scriptFullText(env: Env, ed: EditorialState, s: LibraryScript): string {
  const v = currentVersion(s);
  const sb = v.storyboard;
  const name = (id: string) => CHARACTERS[id]?.name ?? id;
  const p = ed.problems[s.problemId];
  const dur = v.episode ? episodeDurationSec(v.episode) : 0;
  const parts = [
    `📄 <b>${esc(sb.title)}</b> · <code>${s.id}</code> v${v.v} · <code>${v.hash.slice(0, 10)}</code>`,
    `Проблема <code>${s.problemId}</code>: ${esc(p?.title ?? '—')}${p?.origin === 'demo' ? ' (демо-данные)' : ''}`,
    `Длительность: ${dur.toFixed(1).replace('.', ',')} с · прогноз производства: ${rub(s.forecastRub)}`,
    `Проверка: ${v.validation.ok ? '✅ пройдена' : `⛔ ${esc(v.validation.errors.slice(0, 3).join('; '))}`}`,
    '',
    `<b>Хук:</b> ${esc(sb.hook)}`,
    `<b>Конфликт:</b> ${esc(sb.conflict)}`,
    `<b>Сюжет:</b> ${esc(sb.plot)}`,
    `<b>Поворот:</b> ${esc(sb.twist)}`,
    `<b>Финал:</b> ${esc(sb.ending)}`,
    `<b>Вывод:</b> ${esc(sb.takeaway)}`,
    '',
    '<b>Раскадровка и диалоги</b>',
  ];
  sb.scenes.forEach((sc, i) => {
    parts.push(`Сцена ${i + 1} · ${esc(LOCATION_LABEL_RU[sc.location])} · ${sc.cast.map(name).join(', ')}`);
    for (const b of sc.beats) {
      const extra = [b.camera !== 'wide' ? (b.camera === 'closeup' ? 'крупно' : 'крупно, тряска') : '', b.caption ? `надпись «${b.caption}»` : '', b.counter ? `счётчик «${b.counter.prefix}${b.counter.to}${b.counter.suffix}»` : ''].filter(Boolean).join(', ');
      parts.push(`💬 <b>${esc(name(b.speaker))}</b> (${b.emotion}): «${esc(b.text)}»${extra ? ` — ${esc(extra)}` : ''}`);
    }
  });
  parts.push('', '<b>Описания публикаций</b>');
  for (const pl of PUBLISH_PLATFORMS) {
    const c = composeCaption(env, pl, v.descriptions[pl]);
    const cta = descriptionCtaAllowed(env, pl);
    parts.push(`<b>${pl === 'youtube' ? 'YouTube Shorts' : 'Instagram Reels'}</b>${cta.allowed ? '' : ` (CTA выключен: ${esc(cta.reason ?? '')})`}`, `Заголовок: ${esc(c.title)}`, esc(c.caption), '');
  }
  return parts.join('\n');
}

/** «Повестка» в подробностях пакета: вид темы, цитата с автором, проверяемый источник, вывод для сотрудника. */
function agendaLines(p: EditorialState['problems'][string] | undefined): string[] {
  if (!p?.agenda) return [];
  const a = p.agenda;
  return [
    `📰 Повестка: ${AGENDA_LABEL[a.kind]}${a.quote ? ` — «${esc(a.quote.slice(0, 160))}» (${esc(a.speaker ?? '')})` : ''}`,
    `Источник: ${p.sources.slice(0, 2).map((x) => esc(x.url)).join(', ')}${a.trustedSource ? '' : ' (подтверждено двумя сайтами)'}`,
    `Для сотрудника: ${esc(a.employeeAngle)}`,
  ];
}
