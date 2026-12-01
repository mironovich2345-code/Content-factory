import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { AutopilotController } from '../src/autopilot/controller.js';
import { KnowledgeBase } from '../src/autopilot/kb.js';
import { TrendseeClient } from '../src/autopilot/trendsee.js';
import { BotApp } from '../src/bot/handlers.js';
import { DeliveryWorker } from '../src/bot/delivery.js';
import { MockTelegram, UpdateFactory } from '../src/bot/mockTransport.js';
import { remotionRender } from '../src/bot/runner.js';
import { BotStore } from '../src/bot/store.js';
import { Messenger } from '../src/bot/telegram.js';
import { RenderWorker } from '../src/bot/worker.js';
import { parseEnv, PROJECT_ROOT } from '../src/config/env.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { EspeakTtsTransport } from '../src/production/espeakTts.js';

/**
 * CF-05: приёмочный прогон автопилота — ОДИН запуск → четыре готовых ролика с описаниями.
 * Внешние платные API (Tavily, OpenAI, Trendsee) — бесплатные имитации; озвучка — локальный espeak (настоящие слова);
 * рендер Геннадия 3.1 (образ А), сведение звука и контроль качества — настоящие.
 *   npx tsx scripts/autopilot-demo.ts
 */
const root = path.join(PROJECT_ROOT, 'out', 'autopilot');
rmSync(root, { recursive: true, force: true });
const dataDir = path.join(root, 'data');
mkdirSync(dataDir, { recursive: true });
const trendsee = path.join(dataDir, 'trendsee.json');
writeFileSync(trendsee, JSON.stringify({ videos: Array.from({ length: 12 }, (_, i) => ({ id: `v${i}`, username: `blog${i % 3}`, view_count: 1000 * (i + 1), like_count: 40 * (i + 1), comment_count: 4 * (i + 1), duration: i < 6 ? 28 : 45, caption: i % 2 ? 'Почему ИИ врёт в отчётах? #ии' : '3 шага к отчёту #ии', taken_at: `2026-11-${10 + i}` })) }));
const env = parseEnv({
  CF_DATA_DIR: dataDir,
  OPENAI_API_KEY: 'sk-fake-openai-key-for-demo-0000', // cf-allow-fake-secret
  OPENAI_PRICES: 'gpt-6-luna=0.10/0.50',
  USD_RUB_RATE: '100',
  TAVILY_API_KEY: 'tvly-fake-key-for-demo-0000', // cf-allow-fake-secret
  TAVILY_PRICE_USD_PER_CREDIT: '0.008',
  PAID_OPERATIONS_ALLOWED: 'true',
  YANDEX_SPEECHKIT_API_KEY: 'fake-yandex-api-key-000', // cf-allow-fake-secret
  YANDEX_FOLDER_ID: 'fake-folder',
  TELEGRAM_BOT_TOKEN: '1234567890:AAFakeFakeFakeFakeFakeFakeFakeFake_x', // cf-allow-fake-secret
  TELEGRAM_OWNER_ID: '777000111',
  TELEGRAM_SEND_ENABLED: 'true',
  TRENDSEE_IMPORT_FILE: trendsee,
  RENDER_CONCURRENCY: process.env.RENDER_CONCURRENCY ?? '1',
});
const OWNER = 777000111;
const tg = new MockTelegram();
const store = new BotStore(dataDir);
const messenger = new Messenger(env, tg);
const ledger = Ledger.inDataDir(dataDir);
const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), new EspeakTtsTransport());

const NEWS = { url: 'https://www.rbc.ru/demo', title: 'Основатель о рабочей неделе', content: 'Основатель компании Иван Петров заявил: «сотрудники должны работать семьдесят часов в неделю», и это обсуждают.', published_date: '2026-11-30' };
const GENERAL = [1, 2, 3, 4, 5].map((i) => ({ url: `https://vc.ru/demo${i}`, title: `Обсуждение ${i}`, content: `Сотрудники обсуждают тему ${i}: часы на отчёты, совещания, почту.` }));
const TITLES = ['Совещания без решений', 'Отчёты никто не читает', 'Почта съедает утро', 'Задачи в последний момент', 'Нейросеть сказала неправду, а отчёт уже ушёл'];
const P = { audience: 'сотрудники', evidence: 'по данным источника', trigger: 'усталость', humorPotential: 4, productLink: 'ИИ экономит время', speaker: '', quote: '', quoteUrl: '', employeeAngle: '', agendaKind: '' };
const probs = [
  ...TITLES.map((t, i) => ({ ...P, title: t, description: `${t}: знакомая сотрудникам ситуация.`, sourceUrls: [GENERAL[i % 5]!.url], score: 90 - i * 3, direction: 'pains' })),
  { ...P, title: 'Основатель призвал работать 70 часов', description: 'Высказывание предпринимателя о рабочей неделе.', sourceUrls: [NEWS.url], score: 72, direction: 'agenda', agendaKind: 'founder_quote', speaker: 'Иван Петров', quote: 'сотрудники должны работать семьдесят часов в неделю', quoteUrl: NEWS.url, employeeAngle: 'Часы не равны результату: договаривайтесь о целях, а не о переработках.' },
];
let fx = 0;
const search = async (q: { topic?: string; onUsage?: (u: { credits: number; costRub: number }) => void }) => {
  q.onUsage?.({ credits: 1, costRub: 0.8 });
  return q.topic === 'news' ? [NEWS] : GENERAL;
};
const generate = async (g: { operation?: string; input: string }) => {
  if (g.operation === 'research.analyze') return { text: JSON.stringify({ problems: probs }), costRub: 0.2 };
  const inp = JSON.parse(g.input) as { problems: { problemId: string; title: string; direction: string; score: number }[] };
  if (g.operation === 'autopilot.annotate') {
    const cats = ['practical', 'office', 'career', 'ai_mistakes'];
    return { text: JSON.stringify({ items: inp.problems.map((p) => ({ problemId: p.problemId, category: p.direction === 'agenda' ? 'newsbreak' : cats[Number(p.problemId.replace(/\D/g, '')) % 4], hook: `Хук про «${p.title}»`, hookType: 'question', format: 'экспертный ролик', arguments: ['тема подтверждена источниками'], potential: p.score, productLink: 'навыки работы с ИИ', hypotheses: [{ text: 'Хук-вопрос удержит внимание в первые секунды', basis: [] }], trendSignals: [] })) }), costRub: 0.1 };
  }
  return { text: JSON.stringify({ scripts: inp.problems.map(() => EXPERT_PLAN_FIXTURES[fx++ % EXPERT_PLAN_FIXTURES.length]) }), costRub: 0.15 };
};

const deps: ConstructorParameters<typeof BotApp>[0] = { env, store, messenger, ledger };
const app = new BotApp(deps);
const delivery = new DeliveryWorker({ env, store, messenger, app, ownerChatId: OWNER, backoffMs: [0] });
deps.delivery = delivery;
const worker = new RenderWorker({ env, store, messenger, app, delivery, speechkit, render: remotionRender(env), ownerChatId: OWNER, progressIntervalMs: 2000 });
const ap = new AutopilotController({ env, store, messenger, ledger, kb: new KnowledgeBase(dataDir), ownerChatId: OWNER, search: search as never, generate: generate as never, speechkit, trendsee: new TrendseeClient(env), onRenderQueued: () => void worker.wake(), deliver: (id) => delivery.enqueue(id, 'auto') });
deps.autopilot = ap;
const u = new UpdateFactory(OWNER);

const started = Date.now();
await ap.propose();
const offer = tg.calls.filter((c) => c.method === 'sendMessage').at(-1)!;
const go = (offer.params.reply_markup as { inline_keyboard: { text: string; callback_data?: string }[][] }).inline_keyboard.flat().find((b) => b.text.includes('Запустить за'))!;
await app.handleUpdate(u.click(go.callback_data!, offer.messageId!));
for (let i = 0; i < 400; i++) {
  await ap.tick();
  await worker.drain();
  await delivery.drain();
  const r = Object.values(store.snapshot().autopilot!.runs)[0]!;
  if (['done', 'failed', 'stopped'].includes(r.status)) break;
}
const st = store.snapshot();
const run = Object.values(st.autopilot!.runs)[0]!;
mkdirSync(root, { recursive: true });
const videos = Object.values(run.items).map((it, i) => {
  const p = st.projects[it.projectId]!;
  const file = path.join(root, `${i + 1}-${p.id}.mp4`);
  if (p.video) copyFileSync(p.video.file, file);
  return { n: i + 1, project: p.id, title: p.title, category: it.category, slot: it.slot, state: it.state, verdict: it.verdict, qc: p.video?.qc ? { verdict: p.video.qc.verdict, score: p.video.qc.score, critical: p.video.qc.critical, major: p.video.qc.major } : null, durationSec: p.video?.durationSec, traits: p.autopilot?.traits, captions: p.autopilot?.captions, file };
});
const texts = tg.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => String(c.params.text));
const summary = { status: run.status, minutes: Math.round((Date.now() - started) / 600) / 100, spentRub: ap.runSpent(st, run), approvedRub: run.budget.totalRub, budget: run.budget, limitations: run.limitations, videos, telegram: { messages: texts.length, texts, videoCaptions: tg.calls.filter((c) => c.method === 'sendVideo').map((c) => String(c.params.caption)) } };
writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ status: summary.status, minutes: summary.minutes, spentRub: summary.spentRub, videos: videos.map((v) => [v.title, v.state, v.qc?.verdict, v.qc?.score, v.durationSec]) }, null, 1));
