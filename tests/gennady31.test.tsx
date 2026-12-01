import { writeFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { loadEpisode, loadExpertScript } from '../src/bot/catalog.js';
import { BotApp } from '../src/bot/handlers.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { type RenderFn, RenderWorker } from '../src/bot/worker.js';
import { Ledger } from '../src/core/ledger.js';
import { AGENDA_QUERIES, agendaBrief, isTrusted, pickWithAgenda, quoteInSource, verifyAgenda } from '../src/editorial/agenda.js';
import { mergeProblems, researchQueries, runResearch } from '../src/editorial/research.js';
import { emptyEditorial, type ProblemInput } from '../src/editorial/types.js';
import { type ExpertPlan, withGag } from '../src/expert/plan.js';
import { compileExpert } from '../src/expert/script.js';
import { planSfx } from '../src/production/sfxPlan.js';
import { sceneEventTimes } from '../src/production/retime.js';
import { amplifyFace, Character, STILL } from '../src/video/characters/Character.js';
import { CHARACTERS, GENNADY_LOOKS, headCenterOf, LOOK_VARIANTS, specFor } from '../src/video/characters/specs.js';
import { comedicTransition, GagLayer } from '../src/video/engine/Gags.js';
import { actorGagEffect, gagEnvelope } from '../src/video/engine/gagMath.js';
import { sampleActor } from '../src/video/engine/sample.js';
import { GAG_TYPES, parseEpisode } from '../src/video/engine/schema.js';
import { checkEpisode } from '../src/video/engine/validate.js';
import { gagDemoEpisode } from '../src/video/gallery/GagSheet.js';
import { withDemoGags } from '../src/video/gallery/demo31.js';
import { EMOTION_PARAMS } from '../src/video/rig/emotions.js';
import { POSE_HANDS, POSE_PARAMS } from '../src/video/rig/poses.js';
import { FAKE, testEnv } from './helpers.js';

const svg = (spec: ReturnType<typeof specFor>, face = EMOTION_PARAMS.confident) =>
  renderToStaticMarkup(
    <svg>
      <Character spec={spec} face={face} pose={POSE_PARAMS.explain} hands={POSE_HANDS.explain} motion={{ ...STILL, t: 0.5, talk: 0.3 }} uid="x" />
    </svg>,
  );

describe('GENNADY 3.1: варианты образа', () => {
  it('классический образ — та же модель, что и раньше (без выбора ничего не меняется)', () => {
    expect(specFor('gennady')).toBe(CHARACTERS.gennady);
    expect(specFor('gennady', 'classic')).toBe(CHARACTERS.gennady);
    expect(svg(specFor('gennady', 'classic'))).toBe(svg(CHARACTERS.gennady!));
    // образ меняет только Геннадия
    expect(specFor('boss', 'chibi')).toBe(CHARACTERS.boss);
    const ep = loadEpisode('ai-more-work');
    expect(ep.look).toBeUndefined();
    const s = sampleActor(ep, ep.scenes[0]!, ep.scenes[0]!.actors[0]!, 1);
    expect(s.spec.look).toBeUndefined();
  });

  it('три варианта: серый кот, чёрный костюм, белая рубашка, красный галстук сохранены; пропорции и мимика разные', () => {
    const base = CHARACTERS.gennady!;
    const outs = new Set<string>();
    for (const id of ['chibi', 'expressive', 'caricature'] as const) {
      const s = specFor('gennady', id);
      expect([s.species, s.fur, s.jacket, s.shirt, s.tie]).toEqual([base.species, base.fur, base.jacket, base.shirt, base.tie]);
      expect(s.look).toBeDefined();
      const m = svg(s);
      expect(m).toContain(base.tie!);
      outs.add(m);
    }
    outs.add(svg(base));
    expect(outs.size).toBe(4);
    expect(specFor('gennady', 'chibi').build.headScale).toBeGreaterThan(1.4);
    expect(specFor('gennady', 'chibi').look!.bodyY).toBeLessThan(0.8);
    expect(specFor('gennady', 'expressive').look!.faceGain).toBeGreaterThan(1.5);
    expect(specFor('gennady', 'caricature').extras).toEqual(expect.arrayContaining(['expertGlasses', 'quiff', 'pens']));
    expect(GENNADY_LOOKS.map((l) => LOOK_VARIANTS[l].letter)).toEqual(['0', 'А', 'Б', 'В']);
  });

  it('усиление мимики: нейтральное лицо не меняется, эмоция — сильнее; голова над компактным телом ниже', () => {
    expect(amplifyFace(EMOTION_PARAMS.neutral, 2)).toMatchObject({ browLiftL: 0, smile: EMOTION_PARAMS.neutral.smile });
    const s = amplifyFace(EMOTION_PARAMS.surprised, 1.9);
    expect(s.browLiftL).toBeLessThan(EMOTION_PARAMS.surprised.browLiftL);
    expect(s.eyeScale).toBeGreaterThan(EMOTION_PARAMS.surprised.eyeScale);
    expect(s.mouthOpen).toBeLessThanOrEqual(1);
    expect(headCenterOf(CHARACTERS.gennady!)).toBe(900);
    expect(headCenterOf(specFor('gennady', 'chibi'))).toBeLessThan(900);
  });

  it('образ задаётся полем эпизода и попадает в персонажа', () => {
    const ep = parseEpisode({ ...loadEpisode('ai-more-work'), look: 'caricature' });
    const s = sampleActor(ep, ep.scenes[0]!, ep.scenes[0]!.actors[0]!, 1);
    expect(s.spec.extras).toContain('expertGlasses');
    expect(() => parseEpisode({ ...loadEpisode('ai-more-work'), look: 'anime' })).toThrow();
  });
});

describe('GENNADY 3.1: гиперболизированные анимации', () => {
  it('огибающая: вне интервала 0, атака с перелётом, спад к концу', () => {
    expect(gagEnvelope(-0.1, 1)).toBe(0);
    expect(gagEnvelope(1.1, 1)).toBe(0);
    expect(gagEnvelope(0.12, 1.4)).toBeGreaterThan(0.9);
    expect(gagEnvelope(0.7, 1.4)).toBeGreaterThan(0.9);
    expect(gagEnvelope(1.38, 1.4)).toBeLessThan(0.1);
  });

  it('абсурдные пропорции и реакции меняют персонажа: голова, масштаб, сплющивание, лицо', () => {
    const ep = gagDemoEpisode();
    const at = (type: string, t: number) => {
      const sc = ep.scenes.find((s) => s.gags![0]!.type === type)!;
      return { e: actorGagEffect(sc, 'gennady', t), st: sampleActor(ep, sc, sc.actors[0]!, t) };
    };
    expect(at('inflateHead', 1).e.headMul).toBeGreaterThan(1.6);
    expect(at('inflateHead', 1).st.motion.headMul).toBeGreaterThan(1.6);
    expect(at('shrink', 1).st.scale).toBeLessThan(0.62 * 0.5);
    expect(at('weight', 1).st.squash).toBeGreaterThan(0.25);
    expect(at('jawDrop', 1).st.face.mouthOpen).toBeGreaterThan(0.9);
    expect(at('inflateHead', 2.9).e.headMul).toBe(1);
  });

  it('каждый гэг рисуется (14 типов), переходы whip/smash/iris/spin заканчиваются за полсекунды', () => {
    const ep = gagDemoEpisode();
    expect(ep.scenes).toHaveLength(GAG_TYPES.length);
    for (const sc of ep.scenes) {
      const actors = sc.actors.map((a) => sampleActor(ep, sc, a, 1));
      const m = renderToStaticMarkup(
        <svg>
          <GagLayer scene={sc} actors={actors} t={1} />
        </svg>,
      );
      if (!['inflateHead', 'shrink'].includes(sc.gags![0]!.type)) expect(m.length, sc.gags![0]!.type).toBeGreaterThan(200);
    }
    for (const k of ['whip', 'smash', 'iris', 'spin'] as const) {
      const a = comedicTransition(k, 2);
      expect(a.dx !== 0 || a.scale !== 1 || a.rotate !== 0 || a.iris !== null).toBe(true);
      expect(comedicTransition(k, 15)).toMatchObject({ dx: 0, scale: 1, rotate: 0, iris: null, flash: 0 });
    }
  });

  it('старые раскадровки не меняются (нет поля gags), гэги проверяются, следуют за речью и звучат', () => {
    for (const id of ['ai-more-work', 'urgent-2347', 'tasks-200']) expect(loadEpisode(id).scenes.every((s) => !('gags' in s))).toBe(true);
    const ep = compileExpert(withDemoGags());
    expect(checkEpisode(ep).errors).toEqual([]);
    const three = ep.scenes.find((s) => s.id.endsWith('three-more'))!;
    expect(three.transitionIn).toBe('smash');
    expect(sceneEventTimes(three)).toEqual(expect.arrayContaining([three.gags![0]!.t]));
    const sfx = planSfx(ep);
    expect(sfx.some((c) => /гэг giantDrop: удар/.test(c.reason))).toBe(true);
    expect(sfx.some((c) => /переход smash/.test(c.reason))).toBe(true);
    const bad = structuredClone(ep);
    bad.scenes[0]!.gags = [{ type: 'steam', t: 0.5, d: 1, x: 540, y: 1500, scale: 1, actor: 'boss' }];
    expect(checkEpisode(bad).errors.join(' ')).toMatch(/нет в сцене/);
  });

  it('режиссёр: гипербола плана → гэг сцены (предмет — напротив ведущего, реакция — над головой)', () => {
    const visual = { actors: [{ ref: 'gennady', track: [{ t: 0, x: 260 }] }] };
    const seg = (type: string, text: string | null = null) => ({ gag: { type, cue: 'отчёт', text } }) as unknown as ExpertPlan['segments'][number];
    const a = withGag(visual, seg('giantDrop', 'отчёт'), 2) as { gags: { x: number; text: string }[]; transitionIn: string };
    expect(a.gags[0]).toMatchObject({ x: 790, text: 'ОТЧЁТ' });
    expect(a.transitionIn).toBe('smash');
    const b = withGag(visual, seg('steam'), 1) as { gags: { actor: string }[] };
    expect(b.gags[0]!.actor).toBe('gennady');
    expect(withGag({}, seg('steam'), 1)).toEqual({});
    expect(withGag(visual, { gag: null } as unknown as ExpertPlan['segments'][number], 1)).toBe(visual);
    // эталон остаётся валидным
    expect(compileExpert(loadExpertScript('ai-more-work')).scenes.length).toBeGreaterThan(5);
  });
});

// ---------------------------------------------------------------- «Повестка»

const R = (url: string, content: string, title = 'Новость') => ({ url, title, content, published_date: '2026-11-30' });

describe('GENNADY 3.1: направление «Повестка» — проверяемые источники', () => {
  const quote = 'сотрудники должны работать семьдесят часов в неделю';
  const byUrl = new Map([
    ['https://www.rbc.ru/a', R('https://www.rbc.ru/a', `Основатель компании Иван Петров заявил: «${quote}, иначе страна отстанет».`)],
    ['https://blog.example.com/x', R('https://blog.example.com/x', 'Слух о новой функции нейросети.')],
    ['https://other.example.net/y', R('https://other.example.net/y', 'Та же новость о функции нейросети.')],
  ]);
  const cand = { kind: 'founder_quote' as const, speaker: 'Иван Петров', quote, quoteUrl: 'https://www.rbc.ru/a', employeeAngle: 'Переработки не равны результату: договаривайтесь о целях, а не о часах.', sourceUrls: ['https://www.rbc.ru/a'] };

  it('цитата подтверждается дословно, автор упомянут; выдуманная или пересказанная — отклоняется', () => {
    expect(quoteInSource(quote, byUrl.get('https://www.rbc.ru/a')!.content)).toBe(true);
    expect(verifyAgenda(cand, byUrl)).toMatchObject({ ok: true, info: { kind: 'founder_quote', speaker: 'Иван Петров', trustedSource: true } });
    expect(verifyAgenda({ ...cand, quote: 'сотрудники должны работать восемьдесят часов' }, byUrl)).toMatchObject({ ok: false, reason: expect.stringMatching(/дословно/) });
    expect(verifyAgenda({ ...cand, speaker: 'Пётр Сидоров' }, byUrl)).toMatchObject({ ok: false, reason: expect.stringMatching(/автор/) });
    expect(verifyAgenda({ ...cand, sourceUrls: ['https://fake.example/z'] }, byUrl)).toMatchObject({ ok: false });
  });

  it('непроверяемое издание — только при подтверждении вторым сайтом; вывод для сотрудника обязателен', () => {
    const news = { kind: 'ai_news' as const, speaker: '', quote: '', quoteUrl: '', employeeAngle: 'Отчёты по шаблону можно поручить нейросети и сэкономить час в день.', sourceUrls: ['https://blog.example.com/x'] };
    expect(verifyAgenda(news, byUrl)).toMatchObject({ ok: false, reason: expect.stringMatching(/вторым сайтом/) });
    expect(verifyAgenda({ ...news, sourceUrls: ['https://blog.example.com/x', 'https://other.example.net/y'] }, byUrl)).toMatchObject({ ok: true, info: { trustedSource: false } });
    expect(verifyAgenda({ ...news, sourceUrls: ['https://www.rbc.ru/a'], employeeAngle: 'важно' }, byUrl)).toMatchObject({ ok: false, reason: expect.stringMatching(/сотрудник/) });
    expect(isTrusted('https://news.rbc.ru/x')).toBe(true);
    expect(isTrusted('https://rbc.ru.evil.com/x')).toBe(false);
  });

  it('исследование: запросы «Повестки» добавлены; модель не может протащить неподтверждённую цитату', async () => {
    const env = testEnv({ EDITORIAL_AGENDA_SHARE: '0.25' });
    expect(researchQueries(env)).toEqual(expect.arrayContaining([...AGENDA_QUERIES]));
    expect(researchQueries(testEnv({ EDITORIAL_AGENDA_SHARE: '0' }))).not.toEqual(expect.arrayContaining([AGENDA_QUERIES[0]]));
    const base = { audience: 'сотрудники', evidence: 'по данным источника', trigger: 'переработки', humorPotential: 4, productLink: 'ИИ экономит время', score: 80, speaker: '', quote: '', quoteUrl: '', employeeAngle: '', agendaKind: '' };
    const problems = [
      { ...base, title: 'Совещания съедают день', description: 'Сотрудники тратят полдня на встречи без решений.', sourceUrls: ['https://www.rbc.ru/a'], direction: 'pains' },
      { ...base, title: 'Основатель призвал работать 70 часов', description: 'Высказывание предпринимателя о рабочей неделе.', sourceUrls: ['https://www.rbc.ru/a'], direction: 'agenda', agendaKind: 'founder_quote', speaker: 'Иван Петров', quote, quoteUrl: 'https://www.rbc.ru/a', employeeAngle: cand.employeeAngle },
      { ...base, title: 'Миллиардер сказал выдуманное', description: 'Цитаты нет в источнике — должна быть отклонена.', sourceUrls: ['https://www.rbc.ru/a'], direction: 'agenda', agendaKind: 'founder_quote', speaker: 'Иван Петров', quote: 'отдыхать вредно для карьеры сотрудников всегда', quoteUrl: 'https://www.rbc.ru/a', employeeAngle: cand.employeeAngle },
    ];
    const r = await runResearch(
      { env, search: async () => [...byUrl.values()], generate: async () => ({ text: JSON.stringify({ problems }), costRub: 0 }), queries: ['q'] },
      [],
      '2026-12-01',
    );
    expect(r.problems.map((p) => p.title)).toEqual(['Совещания съедают день', 'Основатель призвал работать 70 часов']);
    expect(r.problems[1]).toMatchObject({ direction: 'agenda', agenda: { quote, speaker: 'Иван Петров' } });
    expect(r.agenda).toBe(1);
    expect(r.errors.join(' ')).toMatch(/«Повестка»: отклонено тем 1 \(цитата не найдена в тексте источника дословно/);
  });

  it('резерв в пуле: лучшие темы «Повестки» остаются, даже если оценка ниже; бриф сценаристу — с цитатой и правилами', () => {
    expect(pickWithAgenda([1, 2, 3, 4, 5, 6], 4, 1, (x) => x === 6)).toEqual([1, 2, 3, 6]);
    const ed = emptyEditorial();
    const TITLES = ['Совещания без решений', 'Отчёты никто не читает', 'Переписка ночью', 'Начальник присвоил идею', 'Выгорание отдела продаж', 'Зарплата стоит годами', 'Коллега выслуживается', 'Дедлайн вчера', 'Ремонт в офисе'];
    const pain = (i: number): ProblemInput => ({ title: TITLES[i]!, description: 'описание проблемы сотрудников', audience: 'сотрудники', sources: [{ url: `https://rbc.ru/${i}`, title: 't', date: '2026-11-30' }], evidence: 'e', trigger: 't', humorPotential: 3, productLink: 'p', score: 90 - i });
    const agenda: ProblemInput = { ...pain(0), title: 'Предприниматель о семидесятичасовой неделе', score: 10, direction: 'agenda', agenda: { kind: 'founder_quote', speaker: 'Иван Петров', quote, quoteUrl: 'https://www.rbc.ru/a', employeeAngle: cand.employeeAngle, trustedSource: true } };
    mergeProblems(ed, [...Array.from({ length: 8 }, (_, i) => pain(i + 1)), agenda], { week: 'W', origin: 'research', now: 'n' }, 4, 0.25);
    const active = Object.values(ed.problems).filter((p) => p.status === 'new');
    expect(active).toHaveLength(4);
    expect(active.some((p) => p.direction === 'agenda')).toBe(true);
    const p = Object.values(ed.problems).find((x) => x.direction === 'agenda')!;
    expect(agendaBrief(p)).toMatchObject({ quote, speaker: 'Иван Петров', rules: expect.stringMatching(/не изображай/) });
    // без доли — прежнее поведение
    const ed2 = emptyEditorial();
    mergeProblems(ed2, [...Array.from({ length: 8 }, (_, i) => pain(i + 1)), agenda], { week: 'W', origin: 'research', now: 'n' }, 4);
    expect(Object.values(ed2.problems).filter((x) => x.status === 'new').some((x) => x.direction === 'agenda')).toBe(false);
  });
});

// ---------------------------------------------------------------- Telegram: выбор образа

describe('GENNADY 3.1: согласование образа в Telegram', () => {
  const OWNER = 777000111;
  function setup() {
    // образ по умолчанию CF-04 — А (GENNADY_LOOK=chibi); здесь проверяется сам выбор, начиная с классического
    const env = testEnv({ TELEGRAM_BOT_TOKEN: FAKE.telegram, TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_SEND_ENABLED: 'true', BOT_ENABLED: 'true', GENNADY_LOOK: 'classic' });
    const tg = new MockTelegram();
    const store = new BotStore(env.CF_DATA_DIR);
    const messenger = new Messenger(env, tg);
    const ledger = Ledger.inDataDir(env.CF_DATA_DIR);
    const looks: (string | undefined)[] = [];
    const render: RenderFn = async ({ episode, out }) => {
      looks.push(episode.look);
      writeFileSync(out, 'fake');
      return { file: out, ms: 1, frames: 30, segments: 1, reusedSegments: 0, peakGroupRss: 1, peakCgroupUsage: 1, peakCgroupWorkingSet: 1, leftoverProcesses: 0, oomKills: 0, bundleMs: 0, browserMs: 0 };
    };
    const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger, onJobQueued: () => void worker.wake() };
    const app = new BotApp(deps);
    const worker = new RenderWorker({ env, store, messenger, app, render, ownerChatId: OWNER, progressIntervalMs: 0 });
    return { tg, store, app, worker, looks, u: new UpdateFactory(OWNER) };
  }
  const kb = (tg: MockTelegram) => {
    const m = [...tg.calls].reverse().find((c) => (c.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard);
    return { id: m!.messageId!, kb: (m!.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard.flat() };
  };

  it('/look: лист сравнения картинкой, короткая подпись, выбор кнопками; до выбора — классический', async () => {
    const s = setup();
    await s.app.handleUpdate(s.u.text('/look'));
    const photo = s.tg.calls.find((c) => c.method === 'sendPhoto')!;
    expect(photo.file).toMatch(/assets\/looks\/00-looks-overview\.png$/);
    expect([...String(photo.params.caption)].length).toBeLessThanOrEqual(250);
    expect(String(photo.params.caption)).toMatch(/Сейчас: Сейчас|Сейчас: /);
    const b = kb(s.tg);
    expect(b.kb.map((x) => x.text)).toEqual(expect.arrayContaining(['А', 'Б', 'В', '✅ Оставить текущий', '🖼 Листы вариантов', 'ℹ️ Подробнее']));
    expect(s.store.snapshot().look).toBeUndefined();

    const a = b.kb.find((x) => x.text === 'А')!;
    await s.app.handleUpdate(s.u.click(a.callback_data, b.id));
    expect(s.store.snapshot().look?.id).toBe('chibi');
    expect(String(s.tg.calls.at(-1)!.params.text)).toMatch(/Большая голова.*новым роликам/);
    await s.app.handleUpdate(s.u.click(a.callback_data, b.id));
    expect(s.tg.calls.filter((c) => c.method === 'sendMessage' && /Выбран образ/.test(String(c.params.text)))).toHaveLength(1);

    await s.app.handleUpdate(s.u.click('lk|sheets', b.id));
    expect(s.tg.calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(5);
    await s.app.handleUpdate(s.u.click('lk|set|classic', b.id));
    expect(s.store.snapshot().look?.id).toBe('classic');
    expect(testEnv({}).GENNADY_LOOK).toBe('chibi');
  });
});
