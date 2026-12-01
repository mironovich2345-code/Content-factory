import type { TavilyResult } from '../adapters/tavily.js';
import type { AgendaInfo, Problem } from './types.js';

/**
 * Направление «Повестка» еженедельной редакции (GENNADY 3.1).
 *
 * Три вида тем: высказывания известных предпринимателей и руководителей, новости ИИ, резонансные рабочие ситуации.
 * Ориентация та же — наёмные сотрудники: каждая тема обязана отвечать «что это значит для сотрудника».
 *
 * Проверяемость (код, не модель):
 *  - ссылка только из реально найденных результатов поиска, дата публикации известна и свежая;
 *  - источник из списка проверяемых изданий ИЛИ подтверждение минимум двумя разными сайтами;
 *  - цитата предпринимателя должна дословно (с допуском на пунктуацию) встречаться в тексте источника,
 *    а фамилия говорящего — в том же источнике. Неподтверждённая цитата в редакцию не попадает;
 *  - реальные люди в мультфильме не изображаются и не высмеиваются: Геннадий пересказывает высказывание со ссылкой.
 */

export const AGENDA_QUERIES: readonly string[] = [
  'заявление основателя компании о сотрудниках и удалённой работе',
  'CEO сказал сотрудники искусственный интеллект заменит работу интервью',
  'миллиардер предприниматель высказывание о рабочей неделе',
  'новости ИИ для офисной работы на этой неделе',
  'новая функция нейросети для работы с документами запуск',
  'резонансный случай увольнение сотрудника соцсети',
  'скандал в компании переработки сотрудники обсуждают',
];

export const AGENDA_KINDS = ['founder_quote', 'ai_news', 'work_case'] as const;
export type AgendaKind = (typeof AGENDA_KINDS)[number];
export const AGENDA_LABEL: Record<AgendaKind, string> = { founder_quote: 'высказывание предпринимателя', ai_news: 'новость ИИ', work_case: 'резонансная рабочая ситуация' };

/** Издания с редакционной ответственностью (проверяемые источники). Остальные — только при подтверждении двумя сайтами. */
export const TRUSTED_DOMAINS: readonly string[] = [
  'rbc.ru', 'kommersant.ru', 'vedomosti.ru', 'forbes.ru', 'tass.ru', 'interfax.ru', 'ria.ru', 'rg.ru', 'frankmedia.ru', 'vc.ru', 'habr.com', 'hh.ru',
  'reuters.com', 'bloomberg.com', 'apnews.com', 'bbc.com', 'cnbc.com', 'ft.com', 'wsj.com', 'nytimes.com', 'theverge.com', 'techcrunch.com', 'wired.com',
  'businessinsider.com', 'fortune.com', 'theguardian.com', 'axios.com', 'openai.com', 'anthropic.com', 'blog.google', 'microsoft.com',
];

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}
export const isTrusted = (url: string) => {
  const d = domainOf(url);
  return !!d && TRUSTED_DOMAINS.some((t) => d === t || d.endsWith(`.${t}`));
};

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Цитата подтверждена, если её нормализованный текст целиком встречается в тексте источника. */
export function quoteInSource(quote: string, content: string): boolean {
  const q = norm(quote);
  if (q.split(' ').length < 4) return false;
  return norm(content).includes(q);
}

export interface AgendaCandidate {
  kind: AgendaKind;
  speaker: string;
  quote: string;
  quoteUrl: string;
  employeeAngle: string;
  sourceUrls: string[];
}

/** Проверка темы «Повестки» по найденным материалам. Возвращает причину отказа или подтверждённые данные. */
export function verifyAgenda(c: AgendaCandidate, byUrl: Map<string, TavilyResult>): { ok: true; info: AgendaInfo } | { ok: false; reason: string } {
  const urls = c.sourceUrls.filter((u) => byUrl.has(u));
  if (!urls.length) return { ok: false, reason: 'нет ссылки из результатов поиска' };
  const domains = new Set(urls.map(domainOf));
  const trusted = urls.some(isTrusted);
  if (!trusted && domains.size < 2) return { ok: false, reason: 'источник не из списка проверяемых изданий и не подтверждён вторым сайтом' };
  if (c.employeeAngle.trim().length < 15) return { ok: false, reason: 'нет вывода для сотрудника' };
  if (c.kind === 'founder_quote') {
    const src = byUrl.get(c.quoteUrl);
    if (!src || !urls.includes(c.quoteUrl)) return { ok: false, reason: 'цитата без ссылки на найденный источник' };
    if (!c.speaker.trim() || !quoteInSource(c.quote, `${src.title} ${src.content}`)) return { ok: false, reason: 'цитата не найдена в тексте источника дословно' };
    const surname = norm(c.speaker).split(' ').filter((w) => w.length > 2).at(-1) ?? '';
    if (!surname || !norm(src.content + ' ' + src.title).includes(surname.slice(0, Math.max(4, surname.length - 2)))) return { ok: false, reason: 'автор цитаты не упомянут в источнике' };
  }
  return {
    ok: true,
    info: {
      kind: c.kind,
      ...(c.kind === 'founder_quote' ? { speaker: c.speaker.trim(), quote: c.quote.trim(), quoteUrl: c.quoteUrl } : {}),
      employeeAngle: c.employeeAngle.trim(),
      trustedSource: trusted,
    },
  };
}

/** Резерв мест под «Повестку» в пуле и в утреннем пакете: не менее доли share (если такие темы есть). */
export function agendaQuota(size: number, share: number): number {
  return share <= 0 ? 0 : Math.max(1, Math.round(size * share));
}

/** Отбор лучших с резервом под «Повестку»: сначала quota лучших тем повестки, затем остальные по оценке. */
export function pickWithAgenda<T>(items: T[], size: number, quota: number, isAgenda: (x: T) => boolean): T[] {
  const ag = items.filter(isAgenda).slice(0, quota);
  const rest = items.filter((x) => !ag.includes(x)).slice(0, Math.max(0, size - ag.length));
  return [...ag, ...rest].sort((a, b) => items.indexOf(a) - items.indexOf(b));
}

export const isAgendaProblem = (p: Pick<Problem, 'direction'> | undefined) => p?.direction === 'agenda';

/** Контекст темы повестки для сценариста: цитата дословно, ссылка, правила обращения с реальными людьми. */
export function agendaBrief(p: Problem): Record<string, unknown> | undefined {
  if (!p.agenda) return undefined;
  const a = p.agenda;
  return {
    direction: `Повестка: ${AGENDA_LABEL[a.kind]}`,
    ...(a.quote ? { quote: a.quote, speaker: a.speaker, quoteSource: a.quoteUrl } : {}),
    sources: p.sources.map((s) => `${s.title} — ${s.url} (${s.date})`).slice(0, 3),
    employeeAngle: a.employeeAngle,
    rules:
      'Высказывание приводи дословно и с указанием автора; не приписывай слов, которых нет в цитате. Реального человека не изображай и не высмеивай — ' +
      'Геннадий пересказывает новость и объясняет, что она значит для сотрудника. В описании ролика укажи источник.',
  };
}
