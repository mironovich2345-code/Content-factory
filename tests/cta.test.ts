import { describe, expect, it } from 'vitest';
import { loadEpisode, loadExpertScript } from '../src/bot/catalog.js';
import { generateBatch, productionForecastRub, validateExpert } from '../src/editorial/library.js';
import { emptyEditorial } from '../src/editorial/types.js';
import { checkCtaSpec, checkExpertCta, ctaContextFromEnv, KEYWORD_CTA_TEXT, keywordAllowed, resolveExpertCta, type CtaSpecT } from '../src/expert/cta.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { EXPERT_LIBRARY_JSON_SCHEMA, EXPERT_SCRIPT_INSTRUCTIONS, planToScript } from '../src/expert/plan.js';
import { checkExpertScript, compileExpert, CTA_SCENE } from '../src/expert/script.js';
import { planNarrationChunks } from '../src/production/narration.js';
import { episodeDurationSec } from '../src/video/engine/schema.js';
import { accentTimes, checkEpisode } from '../src/video/engine/validate.js';
import { testEnv } from './helpers.js';
import { scriptHeader } from '../src/bot/format.js';

/** CF-03.3.3 — озвученные тематические призывы и перевод еженедельной генерации на GENNADY 3.0. */
const script = loadExpertScript('ai-more-work');
const ALL = { platform: 'youtube' as const, chatplaceConfirmed: ['youtube' as const], materialConfirmed: true };

describe('CF-03.3.3: правила «КАК»', () => {
  it('«КАК» — только при разрешённой площадке, подтверждённом ChatPlace и подтверждённом материале', () => {
    expect(keywordAllowed(ALL).allowed).toBe(true);
    expect(keywordAllowed({ ...ALL, materialConfirmed: false }).reason).toMatch(/материал не подтверждён/);
    expect(keywordAllowed({ ...ALL, chatplaceConfirmed: [] }).reason).toMatch(/ChatPlace на youtube не подтверждена/);
    expect(keywordAllowed({ platform: 'instagram', chatplaceConfirmed: ['instagram'], materialConfirmed: true }).allowed).toBe(false);
  });

  it('по умолчанию (переменные окружения не заданы) — запасной призыв, без «КАК»', () => {
    const env = testEnv({});
    const ctx = ctaContextFromEnv(env);
    expect(ctx).toEqual({ platform: 'youtube', chatplaceConfirmed: [], materialConfirmed: false });
    expect(resolveExpertCta(script.cta, ctx)).toMatchObject({ usedFallback: true, spec: { type: 'save' } });
    const on = ctaContextFromEnv(testEnv({ CHATPLACE_CONFIRMED_PLATFORMS: 'youtube', VIDEO_CTA_MATERIAL_CONFIRMED: 'true' }));
    expect(resolveExpertCta(script.cta, on)).toMatchObject({ usedFallback: false, spec: { type: 'keyword', say: KEYWORD_CTA_TEXT } });
  });
});

describe('CF-03.3.3: проверка текста призыва', () => {
  const save: CtaSpecT = { type: 'save', say: 'Сохрани ролик — пригодится перед разговором с руководителем.', headline: [{ text: 'Сохрани', accent: true }, { text: 'перед разговором', cue: 'перед разговором', accent: false }] };
  it('корректный тематический призыв проходит', () => expect(checkCtaSpec(save, 'CTA')).toEqual([]));
  it('ловит: несоответствие типу, два действия, ноль/два акцента, надпись вне речи, «бесплатно», чужую формулировку «КАК», длину', () => {
    const e = (p: Partial<CtaSpecT>) => checkCtaSpec({ ...save, ...p }, 'CTA').join(' | ');
    expect(e({ type: 'subscribe' })).toMatch(/не соответствует типу «подписка»/);
    expect(e({ say: 'Сохрани ролик и подпишись, чтобы не пропустить следующий выпуск.' })).toMatch(/больше одного действия/);
    expect(e({ headline: [{ text: 'Сохрани', accent: false }] })).toMatch(/ровно одно выделенное действие/);
    expect(e({ headline: [{ text: 'Сохрани', accent: true }, { text: 'Лайк', accent: false }] })).toMatch(/«Лайк» не звучит в речи/);
    expect(e({ say: 'Сохрани ролик — бесплатно пришлю чек-лист для разговора с шефом.' })).toMatch(/бесплатное/);
    expect(e({ type: 'keyword', say: 'Пиши КАК в комментариях и получи подарок прямо сейчас!' })).toMatch(/только утверждённая формулировка/);
    expect(e({ say: 'Сохрани.' })).toMatch(/длина призыва/);
  });
  it('один основной призыв: запасной — только для «КАК» и не «КАК»', () => {
    expect(checkExpertCta({ primary: save, fallback: save }).join()).toMatch(/запасной призыв нужен только для «КАК»/);
    expect(checkExpertCta({ primary: script.cta.primary }).join()).toMatch(/нужен запасной призыв/);
    expect(checkExpertCta(script.cta)).toEqual([]);
  });
});

describe('CF-03.3.3: финал эталона', () => {
  for (const [name, ctx] of [
    ['без воронки (запасной «Сохрани»)', undefined],
    ['с воронкой «КАК»', ALL],
  ] as const) {
    it(`${name}: озвученная финальная сцена 4–7 с, надпись синхронна с речью, ролик ≤ 60 с`, () => {
      const ep = loadEpisode('ai-more-work', ctx);
      expect(checkEpisode(ep).errors).toEqual([]);
      const last = ep.scenes.at(-1)!;
      expect(last.mode).toBe('cta');
      expect(ep.scenes.filter((s) => s.mode === 'cta')).toHaveLength(1);
      expect(last.duration).toBeGreaterThanOrEqual(CTA_SCENE.min);
      expect(last.duration).toBeLessThanOrEqual(CTA_SCENE.max);
      expect(ep.cta.enabled).toBe(false);
      expect(episodeDurationSec(ep)).toBeLessThanOrEqual(60);
      // голос Геннадия — рассказчик
      expect(last.lines).toHaveLength(1);
      expect(last.lines[0]!.actor).toBe('gennady');
      const callout = last.blocks.find((b) => b.type === 'callout')!;
      expect(callout.hideSubtitles).toBe(true);
      expect(callout.items.filter((i) => i.accent)).toHaveLength(1);
      const line = last.lines[0]!;
      for (const it of callout.items) {
        expect(it.t).toBeGreaterThanOrEqual(line.t - 1e-6);
        expect(it.t).toBeLessThanOrEqual(line.t + line.d);
      }
      // ключевое действие произносится раньше конца строки — зритель видит красное слово, пока его слышит
      expect(ep.finale!.type).toBe(ctx ? 'keyword' : 'save');
    });
  }

  it('озвучка призыва учтена в прогнозе: в эталоне она входит в последний связный запрос (+0 ₽)', () => {
    const env = testEnv({});
    for (const ctx of [undefined, ALL]) {
      const ep = loadEpisode('ai-more-work', ctx);
      const chunks = planNarrationChunks(ep);
      expect(chunks.at(-1)!.text).toContain(ep.scenes.at(-1)!.lines[0]!.text);
      expect(productionForecastRub(env, {} as never, ep)).toBeCloseTo(1, 6);
    }
    // длинный призыв и чуть больше текста — больше связных запросов: прогноз растёт на 0,25 ₽ за каждый
    const long = structuredClone(script);
    long.cta = { primary: { type: 'comment', say: 'Напиши в комментариях, сколько часов в неделю ИИ уже экономит тебе на отчётах и письмах.', headline: [{ text: 'Напиши', accent: true }, { text: 'сколько часов', cue: 'сколько часов', accent: false }] } };
    const last = long.segments.at(-1)!;
    last.text = `${last.text} Шеф в этот момент уже печатал пятый отчёт и улыбался. А Геннадий молча открыл новый файл и вздохнул ещё раз.`;
    const ep = compileExpert(long);
    const chunks = planNarrationChunks(ep);
    expect(chunks.some((c) => c.text.includes(long.cta.primary.say))).toBe(true);
    expect(chunks.length).toBeGreaterThan(4);
    expect(productionForecastRub(env, {} as never, ep)).toBeCloseTo(chunks.length * 0.25, 6);
  });

  it('редакторская проверка эталона: призыв и длительность с финалом', () => {
    const r = checkExpertScript(script);
    expect(r.errors).toEqual([]);
    expect(r.estimatedSec).toBeLessThan(70);
  });
});

describe('CF-03.3.3: карточка в Telegram', () => {
  it('показывает тип озвученного призыва и причину, если вместо «КАК» — запасной', () => {
    const ep = loadEpisode('ai-more-work');
    const text = scriptHeader({ id: 'p1', status: 'script_ready' } as never, { v: 1, hash: 'a'.repeat(64), episode: ep } as never, testEnv({}));
    expect(text).toMatch(/озвученный призыв Геннадия: <b>сохранение<\/b> — вместо «КАК»: интеграция ChatPlace на youtube не подтверждена/);
  });
});

describe('CF-03.3.3: перевод еженедельной генерации на GENNADY 3.0', () => {
  it('режиссёр раскладывает 4 разных плана в валидные ролики 45–60 с с тематическими призывами всех типов', () => {
    const env = testEnv({});
    const types = new Set<string>();
    EXPERT_PLAN_FIXTURES.forEach((plan, i) => {
      const r = validateExpert(env, plan, `w${i}`, 1);
      expect(r.errors, plan.title).toEqual([]);
      const ep = r.version!.episode!;
      const d = episodeDurationSec(ep);
      expect(d).toBeGreaterThanOrEqual(45);
      expect(d).toBeLessThanOrEqual(60);
      expect(ep.scenes.at(-1)!.mode).toBe('cta');
      types.add(plan.cta.primary.type);
      const a = accentTimes(ep);
      for (let k = 1; k < a.length; k++) expect(a[k]! - a[k - 1]!, `${plan.title} после ${a[k - 1]} с`).toBeLessThanOrEqual(3.6);
      expect(r.version!.expertPlan).toBeTruthy();
      expect(r.version!.expert!.schema).toBe('expert-1');
      expect(r.version!.storyboard.title).toBe(plan.title);
    });
    expect(types).toEqual(new Set(['comment', 'save', 'subscribe', 'keyword']));
  });

  it('разные ролики не повторяют вступление и порядок режимов', () => {
    const env = testEnv({});
    const orders = EXPERT_PLAN_FIXTURES.map((p, i) => validateExpert(env, p, `w${i}`, 1).version!.episode!.scenes.map((s) => s.mode).join(','));
    expect(new Set(orders).size).toBe(orders.length);
  });

  it('проверка ловит плохой план OpenAI: два действия в призыве, привязку к несуществующим словам, обещание', () => {
    const env = testEnv({});
    const bad = structuredClone(EXPERT_PLAN_FIXTURES[0]!);
    bad.cta.primary.say = 'Напиши в комментариях и подпишись, чтобы не пропустить следующий выпуск.';
    bad.segments[2]!.visual.items[0]!.cue = 'квантовый компьютер';
    bad.segments[5]!.text = 'ИИ гарантирует повышение зарплаты каждому сотруднику, который освоит промпты.';
    const errs = validateExpert(env, bad, 'b1', 1).errors.join(' | ');
    expect(errs).toMatch(/больше одного действия/);
    expect(errs).toMatch(/нет слов «квантовый компьютер»/);
    expect(errs).toMatch(/обещание роста зарплаты/);
  });

  it('strict JSON-схема OpenAI: все поля обязательны, дополнительные запрещены', () => {
    const walk = (s: unknown, path: string): void => {
      if (!s || typeof s !== 'object') return;
      const o = s as { type?: unknown; properties?: Record<string, unknown>; required?: string[]; additionalProperties?: boolean; items?: unknown };
      if (o.properties) {
        expect(new Set(o.required), path).toEqual(new Set(Object.keys(o.properties)));
        expect(o.additionalProperties, path).toBe(false);
        for (const [k, v] of Object.entries(o.properties)) walk(v, `${path}.${k}`);
      }
      if (o.items) walk(o.items, `${path}[]`);
    };
    walk(EXPERT_LIBRARY_JSON_SCHEMA, 'scripts');
    expect(EXPERT_SCRIPT_INSTRUCTIONS).toContain(KEYWORD_CTA_TEXT);
  });

  it('EDITORIAL_FORMAT=expert: генерация пачки идёт по новой схеме, результаты несут план; по умолчанию — прежний формат', async () => {
    const ed = emptyEditorial();
    ed.problems.p1 = { id: 'p1', title: 'Совещания', description: 'Много встреч', audience: 'сотрудники', trigger: 'усталость', evidence: '', score: 9, status: 'new', origin: 'research', week: 'W', sources: [] } as never;
    ed.problems.p2 = { ...(ed.problems.p1 as object), id: 'p2', title: 'Почта' } as never;
    const calls: { instructions: string; schema: unknown }[] = [];
    const generate = async (o: { instructions: string; jsonSchema?: { schema: unknown } }) => {
      calls.push({ instructions: o.instructions, schema: o.jsonSchema?.schema });
      return { text: JSON.stringify({ scripts: EXPERT_PLAN_FIXTURES.slice(0, 2) }), costRub: 0.4 };
    };
    const env = testEnv({ EDITORIAL_FORMAT: 'expert' });
    const r = await generateBatch({ env, generate: generate as never }, ed, [{ problemId: 'p1', angle: 'main' }, { problemId: 'p2', angle: 'main' }], (i) => `ls${i + 1}`);
    expect(calls[0]!.instructions).toBe(EXPERT_SCRIPT_INSTRUCTIONS);
    expect(calls[0]!.schema).toBe(EXPERT_LIBRARY_JSON_SCHEMA);
    expect(r.results.map((x) => x.errors)).toEqual([[], []]);
    expect(r.results.every((x) => x.plan && x.storyboard)).toBe(true);
    expect(testEnv({}).EDITORIAL_FORMAT).toBe('story');
  });

  it('правка описания экспертного сценария сохраняет формат и перепроверяет по плану', () => {
    const env = testEnv({});
    const plan = EXPERT_PLAN_FIXTURES[1]!;
    const edited = { ...plan, descriptions: { ...plan.descriptions, youtube: { ...plan.descriptions.youtube, description: 'Геннадий разбирает триста писем и показывает сортировку почты по важности с помощью ИИ.' } } };
    const r = validateExpert(env, edited, 'e1', 2);
    expect(r.errors).toEqual([]);
    expect(r.version!.v).toBe(2);
    expect(r.version!.episode!.kind).toBe('expert');
    expect(planToScript(edited, 'e1').cta.primary.type).toBe('save');
  });
});
