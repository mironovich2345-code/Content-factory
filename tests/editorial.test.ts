import { mockQcConfig } from './visualQaFixture.js';
import { DIGEST_MAX, visibleLength } from '../src/bot/ui.js';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { OpenAiAdapter } from '../src/adapters/openai.js';
import { TavilyAdapter } from '../src/adapters/tavily.js';
import { BotApp, MENU } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { EditorialController } from '../src/editorial/controller.js';
import { applyOwnerEdit, checkDescriptions, composeCaption, DESCRIPTION_CTA, descriptionCtaAllowed } from '../src/editorial/descriptions.js';
import { fakeProblems, fakeStoryboard } from '../src/editorial/fixtures.js';
import { generateBatch, planLibrary, validateScript } from '../src/editorial/library.js';
import { fingerprint, mergeProblems, researchCostEstimate, runResearch } from '../src/editorial/research.js';
import { isoWeek, zoned } from '../src/editorial/schedule.js';
import { compileStoryboard, STORYBOARD_JSON_SCHEMA } from '../src/editorial/storyboard.js';
import { emptyEditorial } from '../src/editorial/types.js';
import { episodeDurationSec } from '../src/video/engine/schema.js';
import { FAKE, mockFetch, testEnv } from './helpers.js';

const OWNER = 777000111;
// тариф gpt-6-luna встроен ($0,10 / $0,50); курс — пример
const PRICES = { OPENAI_API_KEY: FAKE.openai, USD_RUB_RATE: '100', TAVILY_API_KEY: FAKE.tavily, TAVILY_PRICE_USD_PER_CREDIT: '0.008' };

let restoreFetch: (() => void) | undefined;
afterEach(() => restoreFetch?.());

/** Часы в МСК: «2026-12-01 08:59» → Date. */
const msk = (s: string) => new Date(`${s.replace(' ', 'T')}:00+03:00`);

function setup(over: Record<string, string> = {}, clock = { now: msk('2026-12-01 08:00') }) {
  const env = testEnv({ ...mockQcConfig, OPENAI_API_KEY: FAKE.openai, TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', PACKAGE_PREVIEW_RENDER: 'true', ...over });
  const tg = new MockTelegram();
  const now = () => clock.now;
  const store = new BotStore(env.CF_DATA_DIR, now);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const guard = new BudgetGuard(limitsFromEnv(env), ledger, now);
  const tavily = new TavilyAdapter(env, ledger, guard);
  const openai = new OpenAiAdapter(env, ledger, guard);
  let renders = 0;
  const editorial = new EditorialController({ env, store, messenger, ledger, ownerChatId: OWNER, search: (o) => tavily.search(o), generate: (o) => openai.generate(o), onRenderQueued: () => renders++, now });
  const app = new BotApp({ env, store, messenger, ledger, editorial, now });
  const u = new UpdateFactory(OWNER, () => Math.floor(clock.now.getTime() / 1000));
  return { env, tg, store, ledger, editorial, app, u, clock, renders: () => renders };
}

/** Реальная (не демо) библиотека для тестов расписания: проблемы с источниками и проверенные сценарии. */
async function seedReal(s: ReturnType<typeof setup>, n = 6) {
  await s.store.tx((st) => {
    const e = (st.editorial ??= emptyEditorial());
    mergeProblems(e, fakeProblems(n), { week: 'W', origin: 'research', now: 'n' }, 25);
    Object.values(e.problems)
      .filter((p) => p.origin === 'research')
      .slice(0, n)
      .forEach((p, i) => {
        const id = `ls${++e.seq}`;
        const sb = fakeStoryboard(i);
        const val = validateScript(s.env, sb, id, 1);
        e.scripts[id] = { id, problemId: p.id, week: 'W', angle: 'main', status: 'ready', versions: [{ ...val.version!, source: 'openai', createdAt: 'n' }], current: 1, forecastRub: 2.25, createdAt: `2026-12-01T00:0${i}:00Z` };
      });
  });
}

const texts = (tg: MockTelegram) => tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));
/** Текст за кнопкой «Подробнее» (CF-03.3.4). */
function detailsText(s: { tg: MockTelegram; store: BotStore }): string {
  const b = button(s.tg, 'Подробнее');
  return s.store.snapshot().details![b.data.split('|')[1]!]!.text;
}
const answers = (tg: MockTelegram) => tg.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.params.text ?? ''));
function button(tg: MockTelegram, label: string) {
  for (const c of [...tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? Number(c.params.message_id ?? 0) };
  }
  throw new Error(`нет кнопки ${label}`);
}

/** Фиктивные Tavily и OpenAI: ответ по имени JSON-схемы запроса. */
function fakeApis(opts: { scriptsValid?: boolean } = {}) {
  let scriptCalls = 0;
  let storyIdx = 1;
  const m = mockFetch((url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (url.includes('api.tavily.com/search')) {
      return [200, { results: [1, 2, 3].map((i) => ({ title: `Статья ${i}: ${body.query}`, url: `https://news.example/${encodeURIComponent(body.query)}/${i}`, content: 'Сотрудники жалуются на рутину и совещания.', published_date: '2026-11-28' })), usage: { credits: 1 } }];
    }
    if (url.includes('api.openai.com/v1/responses')) {
      const name = body.text?.format?.name;
      if (name === 'problems') {
        const input = JSON.parse(body.input);
        const urls: string[] = input.results.map((r: { url: string }) => r.url);
        const problems = fakeProblems(27).map((p, i) => ({ title: p.title, description: p.description, audience: p.audience, sourceUrls: i === 26 ? ['https://invented.example/x'] : [urls[i % urls.length]], evidence: p.evidence, trigger: p.trigger, humorPotential: p.humorPotential, productLink: p.productLink, score: p.score }));
        return [200, { id: 'r1', output_text: JSON.stringify({ problems }), usage: { input_tokens: 9000, output_tokens: 5000 } }];
      }
      if (name === 'scripts') {
        scriptCalls++;
        const input = JSON.parse(body.input);
        const n = (input.problems ?? []).length;
        const scripts = Array.from({ length: n }, () => {
          const sb = fakeStoryboard(storyIdx++);
          if (opts.scriptsValid === false && !input.task) sb.descriptions.youtube.description = 'Купи курс за 1 993 ₽ — гарантируем повышение!';
          return sb;
        });
        return [200, { id: 'r2', output_text: JSON.stringify({ scripts }), usage: { input_tokens: 3000, output_tokens: 6000 } }];
      }
    }
    return [404, { error: 'unexpected' }];
  });
  restoreFetch = m.restore;
  return { calls: m.calls, scriptCalls: () => scriptCalls };
}

describe('описания публикаций', () => {
  const env = testEnv();
  const sb = fakeStoryboard(0);

  it('CTA точной формулировки — только где разрешено, ChatPlace подтверждён и материал подтверждён', () => {
    expect(DESCRIPTION_CTA).toBe('Пиши «КАК» в комментариях, и я отправлю тебе пакет материалов по работе с ИИ');
    expect(descriptionCtaAllowed(env, 'youtube').allowed).toBe(false);
    const on = testEnv({ CHATPLACE_CONFIRMED_PLATFORMS: 'youtube,instagram', DESCRIPTION_CTA_MATERIAL_CONFIRMED: 'true' });
    expect(descriptionCtaAllowed(on, 'youtube').allowed).toBe(true);
    expect(descriptionCtaAllowed(on, 'instagram').allowed).toBe(false); // юридический запрет Instagram
    expect(composeCaption(on, 'youtube', sb.descriptions.youtube).caption).toContain(DESCRIPTION_CTA);
    expect(composeCaption(on, 'instagram', sb.descriptions.instagram).caption).not.toContain('КАК');
    const noMaterial = testEnv({ CHATPLACE_CONFIRMED_PLATFORMS: 'youtube' });
    expect(descriptionCtaAllowed(noMaterial, 'youtube').reason).toMatch(/пакет материалов/);
  });

  it('проверка: продукт, цена, покупка, «бесплатно», гарантии, CTA от модели, хештеги, одинаковые тексты', () => {
    expect(checkDescriptions(env, sb.descriptions).ok).toBe(true);
    const bad = structuredClone(sb.descriptions);
    bad.youtube.description = 'Курс AI Career за 1 993 ₽ — купи и получи бесплатный пакет, гарантируем повышение!';
    bad.youtube.hashtags = ['#офис', 'нетрешётки'];
    bad.instagram.description = bad.youtube.description;
    bad.instagram.takeaway = 'Напиши «КАК» в комментариях';
    const r = checkDescriptions(env, bad).errors.join('\n');
    for (const m of ['название продукта', 'цену', 'покупку', 'бесплатный', 'гарантии', 'хештегов должно быть 3–5', 'неверные хештеги', 'CTA добавляется автоматически', 'должны различаться']) expect(r).toContain(m);
  });

  it('правка владельцем по полям и целиком', () => {
    const d = sb.descriptions.youtube;
    const e = applyOwnerEdit(d, 'Заголовок: Новый заголовок\nХештеги: офис, #ИИ карьера');
    expect(e.title).toBe('Новый заголовок');
    expect(e.hashtags).toEqual(['#офис', '#ИИ', '#карьера']);
    expect(e.description).toBe(d.description);
    expect(applyOwnerEdit(d, 'Просто новый текст описания').description).toBe('Просто новый текст описания');
  });
});

describe('раскадровка → эпизод', () => {
  it('сценарий собирается в эпизод 30–45 с, проходит валидатор движка', () => {
    for (let i = 0; i < 7; i++) {
      const r = validateScript(testEnv(), fakeStoryboard(i), `ls${i}`, 1);
      expect(r.errors, String(i)).toEqual([]);
      const dur = episodeDurationSec(r.version!.episode!);
      expect(dur).toBeGreaterThanOrEqual(30);
      expect(dur).toBeLessThanOrEqual(45);
    }
  });

  it('слишком длинная реплика и отсутствие Геннадия в хуке — ошибки', () => {
    const sb = fakeStoryboard(0);
    sb.scenes[0]!.cast = ['boss'];
    sb.scenes[0]!.beats = sb.scenes[0]!.beats.map((b) => ({ ...b, speaker: 'boss' as const, text: 'Очень длинная реплика, которая точно не поместится в три строки субтитров по двадцать шесть символов' }));
    const r = validateScript(testEnv(), sb, 'x', 1);
    expect(r.errors.join()).toMatch(/Геннадий/);
    expect(r.errors.join()).toMatch(/длиннее 78/);
  });

  it('JSON-схема для OpenAI строгая: все поля обязательны, лишние запрещены', () => {
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      const o = n as Record<string, unknown>;
      if (o.type === 'object') {
        expect(o.additionalProperties).toBe(false);
        expect([...(o.required as string[])].sort()).toEqual(Object.keys(o.properties as object).sort());
      }
      Object.values(o).forEach(walk);
    };
    walk(STORYBOARD_JSON_SCHEMA);
  });

  it('компилятор детерминирован', () => {
    expect(compileStoryboard(fakeStoryboard(2), { id: 'a', version: 1 })).toEqual(compileStoryboard(fakeStoryboard(2), { id: 'a', version: 1 }));
  });
});

describe('исследование и пул проблем', () => {
  it('дедупликация, слияние источников, пул 25, остальное — в архив', () => {
    const e = emptyEditorial();
    mergeProblems(e, fakeProblems(25), { week: 'W', origin: 'demo', now: 'n' }, 25);
    const r = mergeProblems(e, [{ ...fakeProblems(1)[0]!, title: 'Задачи растут, а зарплата нет!', sources: [{ url: 'https://x/2', title: 't', date: 'd' }], score: 99 }, ...['Кофемашина сломалась навсегда', 'Парковка у офиса исчезла', 'Пропуск не работает по понедельникам'].map((t) => ({ ...fakeProblems(1)[0]!, title: t, score: 1 }))], { week: 'W', origin: 'demo', now: 'n' }, 25);
    expect(r.merged).toBe(1);
    const merged = Object.values(e.problems).find((p) => p.fingerprint === fingerprint('Задачи растут, зарплата нет'))!;
    expect(merged.score).toBe(99);
    expect(merged.sources).toHaveLength(2);
    expect(Object.values(e.problems).filter((p) => p.status === 'new')).toHaveLength(25);
    expect(Object.values(e.problems).filter((p) => p.status === 'archived').length).toBeGreaterThan(0);
  });

  it('неизвестный тариф не считается нулевым', () => {
    const r = researchCostEstimate(testEnv());
    expect(Number.isNaN(r.totalRub)).toBe(true);
  });

  it('runResearch: только реально найденные источники, выдуманные ссылки отброшены', async () => {
    fakeApis();
    const s = setup({ ...PRICES, PAID_OPERATIONS_ALLOWED: 'true', BUDGET_PER_OPERATION_RUB: '50', BUDGET_DAILY_RUB: '500' });
    const guard = new BudgetGuard(limitsFromEnv(s.env), s.ledger);
    const tav = new TavilyAdapter(s.env, s.ledger, guard);
    const oa = new OpenAiAdapter(s.env, s.ledger, guard);
    const r = await runResearch({ env: s.env, search: (o) => tav.search(o), generate: (o) => oa.generate(o), queries: ['q1', 'q2'] }, [], '2026-12-01');
    expect(r.found).toBe(6);
    expect(r.problems).toHaveLength(26);
    expect(r.problems.every((p) => p.sources.every((x) => x.url.startsWith('https://news.example/')))).toBe(true);
    expect(r.errors.join()).toMatch(/без подтверждённых свежих источников: 1/);
  });
});

describe('библиотека сценариев', () => {
  it('план недели: 25 основных + 3 дополнительных = 28', () => {
    const e = emptyEditorial();
    mergeProblems(e, fakeProblems(25), { week: 'W', origin: 'research', now: 'n' }, 25);
    const plan = planLibrary(e, 'W', 28, 25);
    expect(plan).toHaveLength(28);
    expect(plan.filter((p) => p.angle === 'extra')).toHaveLength(3);
    expect(new Set(plan.filter((p) => p.angle === 'main').map((p) => p.problemId)).size).toBe(25);
  });

  it('ошибки проверки → не более одного запроса на исправление', async () => {
    const e = emptyEditorial();
    mergeProblems(e, fakeProblems(2), { week: 'W', origin: 'demo', now: 'n' }, 25);
    let calls = 0;
    const env = testEnv();
    const items = Object.keys(e.problems).map((id) => ({ problemId: id, angle: 'main' as const }));
    const r = await generateBatch(
      {
        env,
        generate: async (o) => {
          calls++;
          const input = JSON.parse(o.input);
          const scripts = (input.problems as unknown[]).map((_, i) => {
            const sb = fakeStoryboard(i);
            if (!input.task) sb.descriptions.youtube.description = 'Цена 1 993 ₽';
            return sb;
          });
          return { text: JSON.stringify({ scripts }), costRub: 0.5 };
        },
      },
      e,
      items,
      (i) => `ls${i}`,
    );
    expect(calls).toBe(2);
    expect(r.results.every((x) => x.storyboard)).toBe(true);
  });
});

describe('Telegram: согласование бюджета и утренний пакет', () => {
  it('без тарифов платная операция заблокирована и кнопки запуска нет', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text(MENU.ideas));
    const b = button(s.tg, 'Исследование');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    expect(texts(s.tg).at(-1)).toMatch(/Цена неизвестна.*не считается нулевой/s);
    expect(() => button(s.tg, 'Запустить за')).toThrow();
  });

  it('при PAID_OPERATIONS_ALLOWED=false оценка показана, запуск невозможен', async () => {
    const s = setup(PRICES);
    await s.editorial.propose('research', {});
    // подтверждение расходов: цена и обязательное предупреждение в самом сообщении, причина — в «Подробнее»
    expect(texts(s.tg).at(-1)).toMatch(/Исследование недели: ≈ <b>\d+,\d+ ₽<\/b>.*⛔ Сейчас нельзя: .*PAID_OPERATIONS_ALLOWED/s);
    expect(detailsText(s)).toMatch(/Оценка: ≈ \d+,\d+ ₽.*PAID_OPERATIONS_ALLOWED/s);
    expect(() => button(s.tg, 'Запустить за')).toThrow();
  });

  it('исследование → библиотека: по кнопкам, двойное нажатие не повторяет оплату, расходы в журнале', async () => {
    const api = fakeApis();
    const s = setup({ ...PRICES, PAID_OPERATIONS_ALLOWED: 'true', LIBRARY_TARGET: '6', RESEARCH_POOL_SIZE: '5' });
    await s.editorial.propose('research', {});
    const run = button(s.tg, 'Запустить за');
    await s.app.handleUpdate(s.u.click(run.data, run.msgId));
    await s.app.handleUpdate(s.u.click(run.data, run.msgId));
    await s.editorial.runJobs();
    const rj = Object.values(s.store.snapshot().jobs).filter((j) => j.kind === 'research');
    expect(rj.map((j) => j.error ?? j.status)).toEqual(['done']);
    expect(answers(s.tg)).toContain('Уже обработано: approved');
    const ed1 = s.store.snapshot().editorial!;
    expect(Object.values(ed1.problems).filter((p) => p.status === 'new')).toHaveLength(5);
    expect(texts(s.tg).some((t) => t.includes('Исследование') && t.includes('готово'))).toBe(true);
    // после исследования предложена библиотека
    const lib = button(s.tg, 'Запустить за');
    await s.app.handleUpdate(s.u.click(lib.data, lib.msgId));
    await s.editorial.runJobs();
    const ed2 = s.store.snapshot().editorial!;
    expect(Object.values(ed2.scripts).filter((x) => x.status === 'ready')).toHaveLength(6);
    expect(api.scriptCalls()).toBe(3); // 6 сценариев по 2 в запросе
    const paid = s.ledger.readAll().filter((e) => e.paid && e.status === 'ok');
    expect(paid.length).toBeGreaterThan(0);
    expect(s.ledger.summary().today).toBeGreaterThan(0);
    // описания хранятся вместе с версией сценария
    const any = Object.values(ed2.scripts)[0]!;
    expect(any.versions[0]!.descriptions.youtube.hashtags.length).toBeGreaterThanOrEqual(3);
  });

  it('дневной лимит: генерация переносится на завтра, а не обрывается', async () => {
    fakeApis();
    // журнал расходов пишет реальное время — часы теста тоже реальные
    const s = setup({ ...PRICES, PAID_OPERATIONS_ALLOWED: 'true', BUDGET_DAILY_RUB: '0.8', LIBRARY_TARGET: '6' }, { now: new Date() });
    await s.store.tx((st) => {
      st.editorial = emptyEditorial();
      mergeProblems(st.editorial, fakeProblems(6), { week: isoWeek(zoned(new Date(), 'Europe/Moscow').date), origin: 'research', now: 'n' }, 25);
    });
    await s.editorial.propose('library', {});
    const b = button(s.tg, 'Запустить за');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.editorial.runJobs();
    const job = Object.values(s.store.snapshot().jobs).find((j) => j.kind === 'library')!;
    expect(job.status).toBe('queued');
    expect(job.notBefore! > s.clock.now.toISOString()).toBe(true);
    expect(texts(s.tg).at(-1)).toMatch(/Продолжу завтра/);
  });

  it('09:00 МСК: пакет из 4 сценариев один раз; «утвердить все» создаёт 4 мультфильма без дублей', async () => {
    const s = setup();
    await seedReal(s);
    s.tg.clear();
    s.clock.now = msk('2026-12-01 08:59');
    await s.editorial.tick();
    expect(texts(s.tg).filter((t) => t.includes('Темы на'))).toHaveLength(0);
    s.clock.now = msk('2026-12-01 09:00');
    await s.editorial.tick();
    await s.editorial.tick();
    const digests = texts(s.tg).filter((t) => t.includes('Темы на 01.12'));
    expect(digests).toHaveLength(1);
    // утренний пакет: 4 темы с хуками и цена — коротко; бюджет по статьям — в «Подробнее»
    expect(visibleLength(digests[0]!)).toBeLessThanOrEqual(DIGEST_MAX);
    expect(digests[0]!.match(/^\d\. /gm)).toHaveLength(4);
    expect(digests[0]).toMatch(/озвучка ≈ \d+,\d{2} ₽/);
    const det = detailsText(s);
    expect(det).toMatch(/Хук:.*Финал:.*Бюджет пакета.*Озвучка SpeechKit/s);
    expect(det).toMatch(/Проверка качества \(CF-03\.4\): не рассчитано/);
    const all = button(s.tg, 'Утвердить все');
    await s.app.handleUpdate(s.u.click(all.data, all.msgId));
    await s.app.handleUpdate(s.u.click(all.data, all.msgId));
    const st = s.store.snapshot();
    expect(Object.values(st.projects)).toHaveLength(4);
    expect(Object.values(st.projects).every((p) => p.status === 'script_approved')).toBe(true);
    expect(Object.values(st.jobs).filter((j) => j.kind === 'render')).toHaveLength(4);
    expect(Object.values(st.editorial!.packages)[0]!.status).toBe('approved');
    expect(answers(s.tg).at(-1)).toMatch(/устарела/);
    expect(s.renders()).toBe(1);
  });

  it('отдельное утверждение, замена темы, отложить и повторная отправка через 2 ч', async () => {
    const s = setup({}, { now: msk('2026-12-01 10:00') });
    await seedReal(s);
    await s.editorial.sendDigest({ force: true });
    const pkg0 = Object.values(s.store.snapshot().editorial!.packages)[0]!;
    const one = button(s.tg, '✅ 1');
    await s.app.handleUpdate(s.u.click(one.data, one.msgId));
    expect(Object.keys(s.store.snapshot().editorial!.packages[pkg0.id]!.approvals)).toEqual([pkg0.scriptIds[0]]);
    const rep = button(s.tg, '🔁 2');
    await s.app.handleUpdate(s.u.click(rep.data, rep.msgId));
    const pkg1 = s.store.snapshot().editorial!.packages[pkg0.id]!;
    expect(pkg1.scriptIds[1]).not.toBe(pkg0.scriptIds[1]);
    expect(s.store.snapshot().editorial!.scripts[pkg0.scriptIds[1]!]!.status).toBe('ready');
    const pp = button(s.tg, 'Отложить');
    await s.app.handleUpdate(s.u.click(pp.data, pp.msgId));
    s.tg.clear();
    s.clock.now = msk('2026-12-01 11:30');
    await s.editorial.tick();
    expect(texts(s.tg).filter((t) => t.includes('Темы на'))).toHaveLength(0);
    s.clock.now = msk('2026-12-01 12:01');
    await s.editorial.tick();
    expect(texts(s.tg).filter((t) => t.includes('Темы на'))).toHaveLength(1);
  });

  it('правка описания создаёт новую версию и снимает утверждение', async () => {
    const s = setup({}, { now: msk('2026-12-01 10:00') });
    await seedReal(s);
    await s.editorial.sendDigest({ force: true });
    const pkg = Object.values(s.store.snapshot().editorial!.packages)[0]!;
    const sid = pkg.scriptIds[0]!;
    const one = button(s.tg, '✅ 1');
    await s.app.handleUpdate(s.u.click(one.data, one.msgId));
    const full = button(s.tg, '📖 1');
    await s.app.handleUpdate(s.u.click(full.data, full.msgId));
    expect(texts(s.tg).some((t) => t.includes('Описания публикаций') && t.includes('YouTube Shorts'))).toBe(true);
    await s.app.handleUpdate(s.u.click(`de|${sid}|y|1`, 1));
    await s.app.handleUpdate(s.u.text('Заголовок: Геннадий и счётчик задач'));
    const st = s.store.snapshot().editorial!;
    expect(st.scripts[sid]!.current).toBe(2);
    expect(st.scripts[sid]!.versions[1]!.descriptions.youtube.title).toBe('Геннадий и счётчик задач');
    expect(st.packages[pkg.id]!.approvals[sid]).toBeUndefined();
    expect(texts(s.tg).at(-1)).toMatch(/нужно утвердить заново/);
  });

  it('«Доработать» → предложение новой версии с оценкой (без тарифов — заблокировано)', async () => {
    const s = setup({}, { now: msk('2026-12-01 10:00') });
    await seedReal(s);
    await s.editorial.sendDigest({ force: true });
    const pr = button(s.tg, '✏️ 1');
    await s.app.handleUpdate(s.u.click(pr.data, pr.msgId));
    await s.app.handleUpdate(s.u.text('Сделай шефа смешнее'));
    expect(texts(s.tg).at(-1)).toMatch(/Цена неизвестна/);
    expect(detailsText(s)).toMatch(/Новая версия сценария.*Не заданы тарифы.*Сделай шефа смешнее/s);
  });

  it('после перезапуска прерванная платная задача редакции не перезапускается сама', async () => {
    const s = setup({ ...PRICES, PAID_OPERATIONS_ALLOWED: 'true' });
    await s.store.tx((st) => {
      const j = s.store.enqueue(st, { kind: 'research', projectId: 'editorial', version: 1, scriptHash: 'bp1', paid: true, approvedBudgetRub: 5 }).job;
      j.status = 'running';
    });
    const fresh = new BotStore(s.env.CF_DATA_DIR);
    const r = await fresh.tx((st) => fresh.recover(st));
    expect(r.attention).toHaveLength(1);
    expect(Object.values(fresh.snapshot().jobs)[0]!.status).toBe('needs_attention');
  });

  it('часовой пояс и ISO-неделя', () => {
    expect(zoned(new Date('2026-12-01T06:00:00Z'), 'Europe/Moscow')).toEqual({ date: '2026-12-01', hhmm: '09:00', weekday: 2 });
    expect(isoWeek('2026-12-01')).toBe('2026-W49');
    expect(isoWeek('2027-01-01')).toBe('2026-W53');
  });
});
