// R1-P1: платная генерация изображений под жёстким бюджетом.
// Перед КАЖДЫМ запросом: проверка доступности модели (GET /v1/models/<id>, бесплатно),
// загрузка актуальных цен с developers.openai.com, расчёт максимальной стоимости,
// проверка остатка этапа и общего лимита, запись в журнал до и после запроса.
// Ключ не читается из файлов и не печатается: берётся из OPENAI_API_KEY, либо его
// подставляет сетевой секрет окружения (тогда заголовок Authorization не нужен).
//
//   npx tsx r1/scripts/imagegen.ts <jobs.json> [--run]      (без --run — только смета)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const Job = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  stage: z.enum(['stage1', 'stage2']),
  model: z.string(),
  prompt: z.string().min(20),
  size: z.string().regex(/^\d+x\d+$/),
  quality: z.enum(['low', 'medium', 'high', 'xhigh']),
  background: z.enum(['opaque', 'transparent', 'auto']).default('auto'),
  inputImages: z.array(z.string()).default([]), // локальные PNG для правки (edits)
});
const Jobs = z.object({ out: z.string(), jobs: z.array(Job) });

const LIMITS = { total: 250, stage1: 100, stage2: 150 } as const; // ₽, утверждено владельцем
// Курс берём с запасом: фактический курс не проверяется из этой среды (ЦБ недоступен).
const USD_RUB = Number(process.env.R1_USD_RUB ?? 110);
const LEDGER = path.resolve('r1/p1/ledger.json');

interface Entry { at: string; id: string; stage: string; model: string; maxRub: number; actualRub: number | null; status: string; usage?: unknown; note?: string }
const ledger = (): Entry[] => (existsSync(LEDGER) ? (JSON.parse(readFileSync(LEDGER, 'utf8')) as Entry[]) : []);
const saveLedger = (e: Entry[]) => { mkdirSync(path.dirname(LEDGER), { recursive: true }); writeFileSync(LEDGER, JSON.stringify(e, null, 1)); };
// В расход идёт фактическая стоимость, а если её нет (сбой без usage) — максимальная.
const spent = (e: Entry[], stage?: string) => e.filter((x) => !stage || x.stage === stage).reduce((s, x) => s + (x.actualRub ?? x.maxRub), 0);

// Формула калькулятора выходных токенов GPT-Image-2.6 (developers.openai.com, GptImageTokenCalculator).
export function outputTokens(w: number, h: number, q: 'low' | 'medium' | 'high' | 'xhigh'): number {
  const base = { low: 16, medium: 24, high: 48, xhigh: 64 }[q]; const mult = { low: 4.2, medium: 3.3, high: 1, xhigh: 1 }[q];
  const s = base / (Math.max(w, h) / Math.min(w, h)); const c = Math.floor(s); const d = s - c === 0.5 ? c + (c % 2) : Math.round(s);
  const f = (w >= h ? base : d) * (w >= h ? d : base); return Math.ceil(Math.ceil((f * (2e6 + w * h)) / 4e6) * mult);
}

async function prices(model: string) {
  const html = (await (await fetch('https://developers.openai.com/api/docs/pricing')).text()).replace(/&quot;/g, '"');
  const fam = model.replace(/-(sunburst|flare)$/, '');
  const m = new RegExp(`"model":\\[0,"${model}"\\],"rows":\\[1,\\[\\[1,\\[\\[0,"Image"\\],\\[0,([\\d.]+)\\],\\[0,([\\d.]+)\\],\\[0,([\\d.]+)\\]\\]\\],\\[1,\\[\\[0,"Text"\\],\\[0,([\\d.]+)\\]`).exec(html);
  if (!m) throw new Error(`цена ${model} (${fam}) не найдена на странице цен — запрос не выполняется`);
  return { imageIn: +m[1]!, imageOut: +m[2]!, textIn: +m[4]! }; // первая таблица — стандартные цены, $/1M
}

function authHeaders(): Record<string, string> { const k = process.env.OPENAI_API_KEY; return k ? { Authorization: `Bearer ${k}` } : {}; }

async function main() {
  const [file, flag] = process.argv.slice(2);
  if (!file) throw new Error('usage: imagegen.ts <jobs.json> [--run]');
  const spec = Jobs.parse(JSON.parse(readFileSync(file, 'utf8')));
  const run = flag === '--run';
  mkdirSync(spec.out, { recursive: true });
  for (const job of spec.jobs) {
    const outPng = path.join(spec.out, `${job.id}.png`);
    if (existsSync(outPng)) { console.log(`${job.id}: уже есть, пропуск`); continue; }
    const [w, h] = job.size.split('x').map(Number) as [number, number];
    const p = await prices(job.model);
    const outTok = outputTokens(w, h, job.quality);
    const textTok = Math.ceil(job.prompt.length / 2) + 200; // верхняя оценка (кириллица/латиница)
    const imgInTok = job.inputImages.length * 6000; // верхняя оценка входа высокой точности
    const maxUsd = (outTok * p.imageOut + textTok * p.textIn + imgInTok * p.imageIn) / 1e6;
    const maxRub = Math.ceil(maxUsd * USD_RUB * 100) / 100;
    const e = ledger(); const st = spent(e, job.stage); const tot = spent(e);
    const left = Math.min(LIMITS[job.stage] - st, LIMITS.total - tot);
    console.log(`${job.id}: ${job.model} ${job.size} ${job.quality}; цены $/1M in-img ${p.imageIn} out-img ${p.imageOut} text ${p.textIn}; макс ${maxRub} ₽ (курс ${USD_RUB}); остаток ${left.toFixed(2)} ₽`);
    if (maxRub > left) { console.log(`  СТОП: превышение бюджета ${job.stage}`); break; }
    if (!run) continue;
    const av = await fetch(`https://api.openai.com/v1/models/${job.model}`, { headers: authHeaders() });
    if (!av.ok) { console.log(`  модель недоступна: HTTP ${av.status} — запрос не выполняется`); break; }
    const entry: Entry = { at: new Date().toISOString(), id: job.id, stage: job.stage, model: job.model, maxRub, actualRub: null, status: 'pending' };
    saveLedger([...e, entry]);
    let res: Response;
    if (job.inputImages.length) {
      const fd = new FormData();
      fd.append('model', job.model); fd.append('prompt', job.prompt); fd.append('size', job.size); fd.append('quality', job.quality); fd.append('background', job.background);
      for (const f of job.inputImages) fd.append('image[]', new Blob([readFileSync(f)], { type: 'image/png' }), path.basename(f));
      res = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: authHeaders(), body: fd });
    } else {
      res = await fetch('https://api.openai.com/v1/images/generations', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ model: job.model, prompt: job.prompt, size: job.size, quality: job.quality, background: job.background, n: 1 }) });
    }
    const body = (await res.json().catch(() => ({}))) as { data?: { b64_json?: string }[]; usage?: { input_tokens_details?: { text_tokens?: number; image_tokens?: number }; output_tokens?: number }; error?: { message?: string } };
    const u = body.usage;
    const actualUsd = u ? ((u.output_tokens ?? 0) * p.imageOut + (u.input_tokens_details?.text_tokens ?? 0) * p.textIn + (u.input_tokens_details?.image_tokens ?? 0) * p.imageIn) / 1e6 : null;
    const done: Entry = { ...entry, status: res.ok ? 'ok' : `HTTP ${res.status}`, actualRub: actualUsd === null ? null : Math.round(actualUsd * USD_RUB * 100) / 100, usage: u ?? null, ...(body.error?.message ? { note: body.error.message.slice(0, 300) } : {}) };
    saveLedger([...e, done]);
    const b64 = body.data?.[0]?.b64_json;
    if (!res.ok || !b64) { console.log(`  ошибка: ${done.status} ${done.note ?? ''}`); break; }
    writeFileSync(outPng, Buffer.from(b64, 'base64'));
    writeFileSync(outPng.replace(/\.png$/, '.prompt.txt'), job.prompt);
    console.log(`  готово: ${outPng}; факт ${done.actualRub ?? '—'} ₽`);
  }
  const e = ledger();
  console.log(`ИТОГО: этап1 ${spent(e, 'stage1').toFixed(2)} ₽ / ${LIMITS.stage1}; этап2 ${spent(e, 'stage2').toFixed(2)} ₽ / ${LIMITS.stage2}; всего ${spent(e).toFixed(2)} ₽ / ${LIMITS.total}`);
}
if (process.argv[1]?.endsWith('imagegen.ts')) main().catch((err: unknown) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
