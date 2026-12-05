import { mockQcConfig } from './visualQaFixture.js';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { CfError, TimeoutError } from '../src/core/errors.js';
import { Ledger } from '../src/core/ledger.js';
import { OpenAiAdapter } from '../src/adapters/openai.js';
import { DEFAULT_MODEL, modelFor, priceFor } from '../src/adapters/openaiModels.js';
import { estimateOpenAiRub } from '../src/adapters/pricing.js';
import { TavilyAdapter } from '../src/adapters/tavily.js';
import { assertCanPublish, BotApp } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { RenderWorker } from '../src/bot/worker.js';
import { EditorialController } from '../src/editorial/controller.js';
import { DESCRIPTION_CTA, descriptionCtaAllowed } from '../src/editorial/descriptions.js';
import { selectForDigest } from '../src/editorial/digest.js';
import { fakeProblems, fakeStoryboard } from '../src/editorial/fixtures.js';
import { descriptionMatchesPlot, generateBatch, planLibrary, plotWords, validateScript } from '../src/editorial/library.js';
import { BudgetCeilingError, BudgetMeter, newJobBudget, remainingRub } from '../src/editorial/meter.js';
import { isFresh, mergeProblems, runResearch } from '../src/editorial/research.js';
import { emptyEditorial } from '../src/editorial/types.js';
import { FAKE, mockFetch, testEnv } from './helpers.js';

const OWNER = 777000111;
let restore: (() => void) | undefined;
afterEach(() => restore?.());
const msk = (s: string) => new Date(`${s.replace(' ', 'T')}:00+03:00`);

function setup(over: Record<string, string> = {}, clock = { now: new Date() }) {
  const env = testEnv({ ...mockQcConfig, TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', PACKAGE_PREVIEW_RENDER: 'true', OPENAI_API_KEY: FAKE.openai, USD_RUB_RATE: '100', TAVILY_API_KEY: FAKE.tavily, TAVILY_PRICE_USD_PER_CREDIT: '0.008', ...over });
  const tg = new MockTelegram();
  const now = () => clock.now;
  const store = new BotStore(env.CF_DATA_DIR, now);
  const messenger = new Messenger(env, tg);
  const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
  const guard = new BudgetGuard(limitsFromEnv(env), ledger, now);
  const tavily = new TavilyAdapter(env, ledger, guard);
  const openai = new OpenAiAdapter(env, ledger, guard);
  const mk = () => new EditorialController({ env, store, messenger, ledger, ownerChatId: OWNER, search: (o) => tavily.search(o), generate: (o) => openai.generate(o), now });
  const editorial = mk();
  const app = new BotApp({ env, store, messenger, ledger, editorial, now });
  const u = new UpdateFactory(OWNER, () => Math.floor(clock.now.getTime() / 1000));
  return { env, tg, store, ledger, editorial, app, u, clock, mk, messenger };
}
const texts = (tg: MockTelegram) => tg.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));
function button(tg: MockTelegram, label: string) {
  for (const c of [...tg.calls].reverse()) {
    const kb = (c.params.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined)?.inline_keyboard;
    const b = kb?.flat().find((x) => x.text.includes(label));
    if (b?.callback_data) return { data: b.callback_data, msgId: c.messageId ?? 0 };
  }
  throw new Error(`нет кнопки ${label}`);
}
async function seedReal(s: ReturnType<typeof setup>, n = 6) {
  await s.store.tx((st) => {
    const e = (st.editorial ??= emptyEditorial());
    mergeProblems(e, fakeProblems(n), { week: 'W', origin: 'research', now: 'n' }, 25);
    Object.values(e.problems)
      .filter((p) => p.origin === 'research')
      .slice(0, n)
      .forEach((p, i) => {
        const id = `ls${++e.seq}`;
        const val = validateScript(s.env, fakeStoryboard(i), id, 1);
        e.scripts[id] = { id, problemId: p.id, week: 'W', angle: 'main', status: 'ready', versions: [{ ...val.version!, source: 'openai', createdAt: 'n' }], current: 1, forecastRub: 2.25, createdAt: `2026-12-01T00:0${i}:00Z` };
      });
  });
}

/** Сеть OpenAI/Tavily: OpenAI отвечает сценариями (разными) или проблемами по имени схемы. */
function fakeNet(opts: { usage?: { input_tokens: number; output_tokens: number }; invalidFirst?: boolean } = {}) {
  const bodies: Record<string, unknown>[] = [];
  let idx = 0;
  const m = mockFetch((url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (url.includes('api.tavily.com/search')) {
      bodies.push(body);
      return [200, { results: [{ title: `Статья ${body.query}`, url: `https://news.example/${bodies.length}`, content: 'Сотрудники жалуются.', published_date: '2026-11-29' }], usage: { credits: 1 } }];
    }
    if (url.includes('/v1/responses')) {
      bodies.push(body);
      const input = JSON.parse(body.input);
      if (body.text?.format?.name === 'problems') {
        const urls = input.results.map((r: { url: string }) => r.url);
        const problems = fakeProblems(3).map((p, i) => ({ title: p.title, description: p.description, audience: p.audience, sourceUrls: [urls[i % urls.length]], evidence: p.evidence, trigger: p.trigger, humorPotential: 3, productLink: p.productLink, score: p.score }));
        return [200, { output_text: JSON.stringify({ problems }), usage: opts.usage ?? { input_tokens: 5000, output_tokens: 3000 } }];
      }
      const scripts = (input.problems as unknown[]).map(() => {
        const sb = fakeStoryboard(idx++);
        if (opts.invalidFirst && !input.task) sb.descriptions.youtube.description = 'Цена 1 993 ₽';
        return sb;
      });
      return [200, { output_text: JSON.stringify({ scripts }), usage: opts.usage ?? { input_tokens: 3000, output_tokens: 6000 } }];
    }
    return [404, {}];
  });
  restore = m.restore;
  return { bodies, calls: m.calls };
}

describe('OpenAI: gpt-6-luna и выбор модели', () => {
  it('по умолчанию gpt-6-luna с официальным тарифом $0,10 / $0,50', () => {
    const env = testEnv({ USD_RUB_RATE: '100' });
    expect(DEFAULT_MODEL).toBe('gpt-6-luna');
    expect(modelFor(env)).toBe('gpt-6-luna');
    expect(priceFor(env, 'gpt-6-luna')).toMatchObject({ inputUsdPer1M: 0.1, outputUsdPer1M: 0.5 });
    // 1 млн входных + 1 млн выходных токенов = $0,60 = 60 ₽ при курсе 100
    expect(estimateOpenAiRub(env, 'x'.repeat(2_000_000), 1_000_000)).toBeCloseTo(60, 5);
  });

  it('отдельные модели для исследования, сценариев и AI QC; неизвестный тариф — NaN', () => {
    const env = testEnv({ OPENAI_MODEL_RESEARCH: 'gpt-6-luna', OPENAI_MODEL_SCRIPTS: 'other-model', OPENAI_MODEL_QC: 'qc-model', OPENAI_PRICES: 'qc-model=1/4', USD_RUB_RATE: '100' });
    expect(modelFor(env, 'research')).toBe('gpt-6-luna');
    expect(modelFor(env, 'scripts')).toBe('other-model');
    expect(priceFor(env, 'qc-model')).toMatchObject({ inputUsdPer1M: 1, outputUsdPer1M: 4 });
    expect(Number.isNaN(estimateOpenAiRub(env, 'x', 10, 'other-model'))).toBe(true);
  });

  it('запрос уходит в модель задачи, reasoning.effort передаётся, strict-схема; без переключения на другую модель', async () => {
    const net = fakeNet();
    const env = testEnv({ OPENAI_API_KEY: FAKE.openai, USD_RUB_RATE: '100', PAID_OPERATIONS_ALLOWED: 'true', OPENAI_MODEL_SCRIPTS: 'gpt-6-luna', OPENAI_REASONING_EFFORT: 'low' });
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const oa = new OpenAiAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger));
    await oa.generate({ instructions: 'i', input: JSON.stringify({ problems: [{}] }), allowPaid: true, task: 'scripts', maxOutputTokens: 7000, jsonSchema: { name: 'scripts', schema: { type: 'object' } } });
    const body = net.bodies[0] as { model: string; reasoning: { effort: string }; text: { format: { strict: boolean } } };
    expect(body.model).toBe('gpt-6-luna');
    expect(body.reasoning).toEqual({ effort: 'low' });
    expect(body.text.format.strict).toBe(true);
    restore!();
    // ошибка модели (404) — одна попытка, без перехода на другую модель
    let calls = 0;
    const m = mockFetch(() => {
      calls++;
      return [404, { error: { message: 'model not found' } }];
    });
    restore = m.restore;
    await expect(oa.generate({ instructions: 'i', input: 'x', allowPaid: true, task: 'scripts', maxOutputTokens: 7000 })).rejects.toThrow(/404|model not found/);
    expect(calls).toBe(1);
    expect(new Set(m.calls.map((c) => JSON.parse(String(c.init?.body)).model))).toEqual(new Set(['gpt-6-luna']));
  });

  it.each([
    ['gpt-5-mini', /gpt-5-mini.*11\.12\.2026/],
    ['gpt-4.1-nano', /gpt-4\.1-nano.*23\.10\.2026/],
    ['gpt-4.1-nano-2025-04-14', /gpt-4\.1-nano-2025-04-14.*23\.10\.2026/],
  ])('%s запрещена до запроса', async (model, reason) => {
    const env = testEnv({ OPENAI_API_KEY: FAKE.openai, OPENAI_MODEL: model, USD_RUB_RATE: '100', PAID_OPERATIONS_ALLOWED: 'true' });
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const oa = new OpenAiAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger));
    await expect(oa.generate({ instructions: 'i', input: 'x', allowPaid: true })).rejects.toThrow(reason);
  });

  it('ответ, оборванный лимитом токенов: ошибка, но расход учтён', async () => {
    const m = mockFetch(() => [200, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output_text: '{"scr', usage: { input_tokens: 100, output_tokens: 7000 } }]);
    restore = m.restore;
    const env = testEnv({ OPENAI_API_KEY: FAKE.openai, USD_RUB_RATE: '100', PAID_OPERATIONS_ALLOWED: 'true' });
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const oa = new OpenAiAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger));
    await expect(oa.generate({ instructions: 'i', input: 'x', allowPaid: true })).rejects.toThrow(/неполный.*max_output_tokens/);
    expect(ledger.summary().today).toBeGreaterThan(0);
  });
});

describe('бюджет задания: потолок без допуска, на Volume', () => {
  async function prop(s: ReturnType<typeof setup>, approved: number) {
    await s.store.tx((st) => {
      const e = (st.editorial ??= emptyEditorial());
      e.proposals.bp1 = { id: 'bp1', kind: 'library', estimateRub: approved, params: {}, token: 't', status: 'approved', createdAt: 'n', budget: newJobBudget(approved) };
    });
    return new BudgetMeter(s.store, 'bp1');
  }

  it('нет превышения согласованной суммы: запрос сверх остатка блокируется до отправки', async () => {
    const s = setup();
    const m = await prop(s, 1);
    await m.run(0.6, async () => ({ costRub: 0.55 }));
    let sent = false;
    await expect(
      m.run(0.6, async () => {
        sent = true;
        return { costRub: 0.5 };
      }),
    ).rejects.toBeInstanceOf(BudgetCeilingError);
    expect(sent).toBe(false);
    expect(m.budget().spentRub).toBeCloseTo(0.55, 6);
  });

  it('расходы хранятся на Volume: перезапуск не обнуляет их', async () => {
    const s = setup();
    const m = await prop(s, 1);
    await m.run(0.5, async () => ({ costRub: 0.45 }));
    const fresh = new BotStore(s.env.CF_DATA_DIR);
    expect(fresh.snapshot().editorial!.proposals.bp1!.budget!.spentRub).toBeCloseTo(0.45, 6);
    await expect(new BudgetMeter(fresh, 'bp1').run(0.6, async () => ({ costRub: 0.1 }))).rejects.toBeInstanceOf(BudgetCeilingError);
  });

  it('резерв при сбое процесса и неопределённый исход занимают сумму', async () => {
    const s = setup();
    const m = await prop(s, 1);
    // тайм-аут: исход неизвестен — оценка остаётся потраченной
    await expect(m.run(0.4, async () => Promise.reject(new TimeoutError('openai.responses', 1000)))).rejects.toBeInstanceOf(TimeoutError);
    expect(m.budget().uncertainRub).toBeCloseTo(0.4, 6);
    // «падение посреди запроса»: резерв записан до отправки и после перезапуска остаётся
    await s.store.tx((st) => void (st.editorial!.proposals.bp1!.budget!.reservedRub = 0.5));
    const fresh = new BotStore(s.env.CF_DATA_DIR);
    expect(remainingRub(fresh.snapshot().editorial!.proposals.bp1!.budget!)).toBeCloseTo(0.1, 6);
    await expect(new BudgetMeter(fresh, 'bp1').run(0.2, async () => ({ costRub: 0.1 }))).rejects.toBeInstanceOf(BudgetCeilingError);
  });

  it('отказ до отправки (лимит BudgetGuard) не списывает сумму задания', async () => {
    const s = setup();
    const m = await prop(s, 1);
    const { BudgetError } = await import('../src/core/errors.js');
    await expect(m.run(0.3, async () => Promise.reject(new BudgetError('дневной лимит')))).rejects.toThrow();
    expect(remainingRub(m.budget())).toBeCloseTo(1, 6);
  });

  it('запрос на исправление сценария тоже проверяется: без остатка годные сценарии сохраняются, исправление не отправляется', async () => {
    const s = setup();
    const m = await prop(s, 0.5);
    const e = emptyEditorial();
    mergeProblems(e, fakeProblems(2), { week: 'W', origin: 'research', now: 'n' }, 25);
    let calls = 0;
    const generate = (o: { input: string }) =>
      m.run(0.3, async () => {
        calls++;
        const input = JSON.parse(o.input);
        const scripts = (input.problems as unknown[]).map((_, i) => {
          const sb = fakeStoryboard(i);
          if (i === 1) sb.descriptions.youtube.description = 'Цена 1 993 ₽';
          return sb;
        });
        return { text: JSON.stringify({ scripts }), costRub: 0.3 };
      });
    const r = await generateBatch({ env: s.env, generate }, e, Object.keys(e.problems).map((id) => ({ problemId: id, angle: 'main' as const })), (i) => `x${i}`);
    expect(calls).toBe(1);
    expect(r.stoppedByBudget).toBe(true);
    expect(r.results[0]!.storyboard).toBeDefined();
    expect(r.results[1]!.storyboard).toBeUndefined();
  });

  it('библиотека: перенос на завтра сохраняет потраченное, новая дата не открывает сумму заново, потолок не превышается', async () => {
    fakeNet({ usage: { input_tokens: 3000, output_tokens: 6000 } });
    const clock = { now: new Date() };
    const s = setup({ PAID_OPERATIONS_ALLOWED: 'true', BUDGET_DAILY_RUB: '0.8', LIBRARY_TARGET: '6' }, clock);
    await s.store.tx((st) => {
      st.editorial = emptyEditorial();
      mergeProblems(st.editorial, fakeProblems(6), { week: 'W', origin: 'research', now: 'n' }, 25);
    });
    // планирование идёт по неделе текущей даты: подставим неделю
    await s.store.tx((st) => {
      for (const p of Object.values(st.editorial!.problems)) p.week = 'W';
    });
    await s.editorial.propose('library', {});
    const b = button(s.tg, 'Запустить за');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.editorial.runJobs();
    const p1 = Object.values(s.store.snapshot().editorial!.proposals).find((p) => p.kind === 'library')!;
    const spentDay1 = p1.budget!.spentRub;
    expect(spentDay1).toBeGreaterThan(0);
    expect(Object.values(s.store.snapshot().jobs).find((j) => j.kind === 'library')!.status).toBe('queued');
    // «перезапуск» и «следующий день»: новый экземпляр контроллера, время после notBefore
    const job = Object.values(s.store.snapshot().jobs).find((j) => j.kind === 'library')!;
    clock.now = new Date(Date.parse(job.notBefore!) + 60_000);
    // дневной лимит считается по журналу реального времени — снимаем его для дня 2, потолок задания остаётся
    const s2 = setup({ PAID_OPERATIONS_ALLOWED: 'true', BUDGET_DAILY_RUB: '50', LIBRARY_TARGET: '6', CF_DATA_DIR: s.env.CF_DATA_DIR }, clock);
    await s2.editorial.runJobs();
    const p2 = s2.store.snapshot().editorial!.proposals[p1.id]!;
    expect(p2.budget!.spentRub).toBeGreaterThanOrEqual(spentDay1);
    expect(p2.budget!.spentRub).toBeLessThanOrEqual(p2.budget!.approvedRub + 1e-9);
    expect(p2.budget!.reservedRub).toBe(0);
    // повторное нажатие той же кнопки ничего не открывает
    await s2.app.handleUpdate(s2.u.click(b.data, b.msgId));
    expect(Object.values(s2.store.snapshot().jobs).filter((j) => j.kind === 'library')).toHaveLength(1);
  });

  it('недельное исследование: общий потолок — поиск и анализ не превышают согласованную сумму', async () => {
    fakeNet();
    const s = setup({ PAID_OPERATIONS_ALLOWED: 'true', BUDGET_PER_OPERATION_RUB: '50', BUDGET_DAILY_RUB: '500' });
    const p = await s.editorial.propose('research', {});
    // занижаем согласованную сумму: хватит на несколько поисков, но не на анализ
    // 1 поиск Tavily = 0,8 ₽ (PAYG): хватит на два поиска, третий и анализ блокируются потолком
    await s.store.tx((st) => void (st.editorial!.proposals[p!.id]!.estimateRub = 2));
    const b = button(s.tg, 'Запустить за');
    await s.app.handleUpdate(s.u.click(b.data, b.msgId));
    await s.editorial.runJobs();
    const bud = s.store.snapshot().editorial!.proposals[p!.id]!.budget!;
    expect(bud.approvedRub).toBe(2);
    expect(bud.spentRub + bud.reservedRub + bud.uncertainRub).toBeLessThanOrEqual(2 + 1e-9);
    expect(bud.tavilyCredits).toBe(2);
    const job = Object.values(s.store.snapshot().jobs).find((j) => j.kind === 'research')!;
    expect(job.status).toBe('failed');
    expect(texts(s.tg).at(-1)).toMatch(/остановлена/);
  });

  it('Tavily: бесплатная квота не вычитается без подтверждения — каждый кредит по PAYG', async () => {
    fakeNet();
    const s = setup({ PAID_OPERATIONS_ALLOWED: 'true' });
    const guard = new BudgetGuard(limitsFromEnv(s.env), s.ledger);
    const tav = new TavilyAdapter(s.env, s.ledger, guard);
    let usage: { credits: number; costRub: number } | undefined;
    await tav.search({ query: 'q', allowPaid: true, onUsage: (u) => (usage = u) });
    expect(usage).toEqual({ credits: 1, costRub: 0.8 }); // 1 кредит × $0,008 × 100
  });
});

describe('демо и реальные данные разделены', () => {
  it('расписание и платная генерация не используют демо; демо-пакет помечен; демо-мультфильм не публикуется', async () => {
    const s = setup({}, { now: msk('2026-12-01 09:00') });
    await s.editorial.fillDemo();
    const e = s.store.snapshot().editorial!;
    expect(Object.values(e.scripts).every((x) => x.demo)).toBe(true);
    expect(selectForDigest(e, 4)).toEqual([]);
    expect(planLibrary(e, 'W', 28, 25)).toEqual([]);
    s.tg.clear();
    await s.editorial.tick();
    expect(texts(s.tg).join()).toMatch(/Готовых сценариев на сегодня нет/);
    await s.editorial.sendDigest({ force: true });
    expect(texts(s.tg).at(-1)).toMatch(/ДЕМО-темы/);
    const all = button(s.tg, 'Утвердить все');
    await s.app.handleUpdate(s.u.click(all.data, all.msgId));
    const proj = Object.values(s.store.snapshot().projects);
    expect(proj.length).toBe(4);
    expect(proj.every((p) => p.demo)).toBe(true);
    expect(() => assertCanPublish(s.env, { ...proj[0]!, status: 'video_approved' }, 'youtube')).toThrow(/демонстрационный/);
  });

  it('исследование не объединяет реальные проблемы с демо; «удалить демо» не трогает реальные', async () => {
    const s = setup();
    await s.editorial.fillDemo();
    await s.store.tx((st) => {
      mergeProblems(st.editorial!, fakeProblems(3), { week: 'W', origin: 'research', now: 'n' }, 25);
    });
    const e = s.store.snapshot().editorial!;
    expect(Object.values(e.problems).filter((p) => p.origin === 'research')).toHaveLength(3);
    await seedReal(s, 2);
    await s.editorial.clearDemo();
    const after = s.store.snapshot().editorial!;
    expect(Object.values(after.problems).every((p) => p.origin === 'research')).toBe(true);
    expect(Object.values(after.scripts).filter((x) => !x.demo).length).toBe(2);
    expect(Object.values(after.scripts).some((x) => x.demo)).toBe(false);
  });

  it('доработка демо-сценария через OpenAI недоступна', async () => {
    const s = setup();
    await s.editorial.fillDemo();
    const id = Object.keys(s.store.snapshot().editorial!.scripts)[0]!;
    await s.editorial.propose('rewrite', { scriptId: id });
    expect(texts(s.tg).at(-1)).toMatch(/Демо-сценарий нельзя дорабатывать/);
  });
});

describe('качество редакции', () => {
  it('исследование: только свежие материалы и подтверждённые источники; пул не выдаётся за полный', async () => {
    expect(isFresh('2026-11-20', '2026-12-01')).toBe(true);
    expect(isFresh('2026-09-01', '2026-12-01')).toBe(false);
    expect(isFresh(undefined, '2026-12-01')).toBe(false);
    let n = 0;
    const r = await runResearch(
      {
        env: testEnv(),
        search: async () => [
          { title: 'старое', url: `https://old.example/${n++}`, content: 'c', published_date: '2025-01-01' },
          { title: 'без даты', url: `https://nodate.example/${n++}`, content: 'c' },
          { title: 'свежее', url: `https://fresh.example/${n++}`, content: 'c', published_date: '2026-11-30' },
        ],
        generate: async (o) => {
          const urls = JSON.parse(o.input).results.map((x: { url: string }) => x.url);
          // CF-04.1: ответ без даты принимается по фильтру «за неделю», старый — нет
          expect(urls.some((u: string) => u.startsWith('https://old.example/'))).toBe(false);
          expect(urls.some((u: string) => u.startsWith('https://nodate.example/'))).toBe(true);
          urls.sort((a: string, b: string) => (a.startsWith('https://fresh') ? -1 : 1) - (b.startsWith('https://fresh') ? -1 : 1));
          const p = fakeProblems(2);
          return { text: JSON.stringify({ problems: [{ ...p[0]!, sourceUrls: [urls[0]] }, { ...p[1]!, sourceUrls: ['https://old.example/0'] }] }), costRub: 0 };
        },
        queries: ['q'],
      },
      [],
      '2026-12-01',
    );
    expect(r.problems).toHaveLength(1);
    expect(r.rejected).toBe(1);
    expect(r.stale).toBe(1);
    // пул из 1 проблемы явно помечается неполным
    const s = setup();
    await s.store.tx((st) => mergeProblems((st.editorial ??= emptyEditorial()), r.problems, { week: 'W', origin: 'research', now: 'n' }, 25));
    expect(s.editorial.ideasScreen().text).toMatch(/Тем в пуле: 1 из 25/);
    expect(s.editorial.ideasScreen().details).toMatch(/1 из 25<\/b> подтверждённых проблем \(неполный\)/);
    // проблема без источников в пул не попадает
    const e = emptyEditorial();
    mergeProblems(e, [{ ...fakeProblems(1)[0]!, sources: [] }], { week: 'W', origin: 'research', now: 'n' }, 25);
    expect(Object.keys(e.problems)).toHaveLength(0);
  });

  it('сценарии содержательно различаются: повтор сюжета отклоняется', () => {
    const env = testEnv();
    const ex = [0, 1, 2].map((i) => ({ id: `s${i}`, title: fakeStoryboard(i).title, words: plotWords(fakeStoryboard(i)) }));
    expect(validateScript(env, fakeStoryboard(3), 'n', 1, ex).errors).toEqual([]);
    expect(validateScript(env, fakeStoryboard(7), 'n', 1, ex).errors.join()).toMatch(/повторяет сценарий s0/);
  });

  it('описание должно соответствовать конкретному сюжету', () => {
    const sb = fakeStoryboard(2);
    expect(descriptionMatchesPlot(sb, sb.descriptions.youtube)).toBe(true);
    const other = fakeStoryboard(4).descriptions.youtube;
    expect(descriptionMatchesPlot(sb, other)).toBe(false);
    const bad = { ...sb, descriptions: { ...sb.descriptions, youtube: other } };
    expect(validateScript(testEnv(), bad, 'x', 1).errors.join()).toMatch(/описание YouTube не связано с сюжетом/);
  });

  it('утренний пакет не дублируется после перезапуска', async () => {
    const clock = { now: msk('2026-12-01 09:00') };
    const s = setup({}, clock);
    await seedReal(s);
    await s.editorial.tick();
    clock.now = msk('2026-12-01 09:05');
    await s.mk().tick(); // новый экземпляр — как после перезапуска контейнера
    await new EditorialController({ env: s.env, store: new BotStore(s.env.CF_DATA_DIR, () => clock.now), messenger: s.messenger, ledger: s.ledger, ownerChatId: OWNER, now: () => clock.now }).tick();
    expect(texts(s.tg).filter((t) => t.includes('Темы на 01.12'))).toHaveLength(1);
  });

  it('правка утверждённого сценария: старая версия не производится и не публикуется', async () => {
    const s = setup({}, { now: msk('2026-12-01 10:00') });
    await seedReal(s);
    await s.editorial.sendDigest({ force: true });
    const sid = Object.values(s.store.snapshot().editorial!.packages)[0]!.scriptIds[0]!;
    const one = button(s.tg, '✅ 1');
    await s.app.handleUpdate(s.u.click(one.data, one.msgId));
    const pid = s.store.snapshot().editorial!.scripts[sid]!.projectId!;
    expect(Object.values(s.store.snapshot().jobs).find((j) => j.projectId === pid)!.status).toBe('queued');
    await s.app.handleUpdate(s.u.click(`de|${sid}|y|1`, 1));
    await s.app.handleUpdate(s.u.text('Заголовок: Новый заголовок про задачи'));
    const st = s.store.snapshot();
    const proj = st.projects[pid]!;
    expect(proj.status).toBe('rejected');
    expect(proj.supersededAt).toBeDefined();
    expect(Object.values(st.jobs).find((j) => j.projectId === pid)!.status).toBe('cancelled');
    expect(st.editorial!.scripts[sid]!.projectId).toBeUndefined();
    expect(() => assertCanPublish(s.env, { ...proj, status: 'video_approved' }, 'youtube')).toThrow(/устарела/);
  });

  it('если сценарий изменён во время рендера — видео устаревшей версии не выдаётся', async () => {
    const s = setup({}, { now: msk('2026-12-01 10:00') });
    await seedReal(s);
    await s.editorial.sendDigest({ force: true });
    const sid = Object.values(s.store.snapshot().editorial!.packages)[0]!.scriptIds[0]!;
    const one = button(s.tg, '✅ 1');
    await s.app.handleUpdate(s.u.click(one.data, one.msgId));
    const { writeFileSync } = await import('node:fs');
    const worker = new RenderWorker({
      env: s.env,
      store: s.store,
      messenger: s.messenger,
      app: s.app,
      ownerChatId: OWNER,
      render: async ({ out }) => {
        // владелец правит описание прямо во время рендера
        await s.app.handleUpdate(s.u.click(`de|${sid}|y|1`, 1));
        await s.app.handleUpdate(s.u.text('Заголовок: Правка во время рендера'));
        writeFileSync(out, 'v');
        return { file: out, ms: 1, frames: 1, segments: 1, reusedSegments: 0, peakGroupRss: 0, peakCgroupUsage: 0, peakCgroupWorkingSet: 0, leftoverProcesses: 0, bundleMs: 0, browserMs: 0 };
      },
    });
    await worker.wake();
    expect(s.tg.calls.filter((c) => c.method === 'sendVideo')).toHaveLength(0);
    const job = Object.values(s.store.snapshot().jobs).find((j) => j.kind === 'render')!;
    expect(job.status).toBe('cancelled');
  });
});

describe('CTA в описаниях', () => {
  it('утверждённый шаблон сохранён; по умолчанию выключен; Instagram — юридический запрет', () => {
    expect(DESCRIPTION_CTA).toBe('Пиши «КАК» в комментариях, и я отправлю тебе пакет материалов по работе с ИИ');
    expect(descriptionCtaAllowed(testEnv(), 'youtube').allowed).toBe(false);
    expect(descriptionCtaAllowed(testEnv({ CHATPLACE_CONFIRMED_PLATFORMS: 'instagram', DESCRIPTION_CTA_MATERIAL_CONFIRMED: 'true' }), 'instagram').allowed).toBe(false);
  });
});

describe('ошибки', () => {
  it('CfError с кодом BUDGET_CEILING', () => {
    expect(new BudgetCeilingError('x')).toBeInstanceOf(CfError);
  });
});
