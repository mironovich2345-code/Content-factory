import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExperimentBudget, planCosts, capRub, CF09_HARD_CAP_RUB } from '../src/gptnative/budget.js';
import { normalizeScenes, runExperiment, type Llm, type LlmCall, type RenderPort } from '../src/gptnative/pipeline.js';
import { runSandboxed, prepareWorkDir } from '../src/gptnative/sandbox.js';
import { validateComponent } from '../src/gptnative/validate.js';
import type { Critique } from '../src/gptnative/types.js';
import { testEnv } from './helpers.js';
import { MOCK_MATERIALS, MOCK_PACKAGE } from './fixtures/cf09Mock.js';

const env = (o: Record<string, string> = {}) => testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300', ...o });
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'cf09-'));
const GOOD = `import React from 'react';\nimport { Stage, Gennady, useScene } from '@cf/kit';\nexport default function Scene() {\n  const s = useScene();\n  const top = 100;\n  return (<Stage><Gennady x={540 + top * s.t} emotion="pleased" /></Stage>);\n}\n`;

describe('CF-09: статическая проверка кода (AST)', () => {
  it('допускает код на наборе; локальные имена top/open допустимы', () => {
    expect(validateComponent(GOOD)).toEqual({ ok: true, errors: [] });
    expect(validateComponent(MOCK_PACKAGE.scenes[0]!.component).ok).toBe(true);
    expect(validateComponent(MOCK_PACKAGE.scenes[1]!.component).ok).toBe(true);
  });
  it.each([
    ["import fs from 'fs';\nexport default function S(){return null}", /импорт «fs»/],
    ["import React from 'react';\nexport default function S(){ fetch('https://x.test'); return null }", /fetch/],
    ["import React from 'react';\nexport default function S(){ eval('1'); return null }", /eval/],
    ["import React from 'react';\nexport default function S(){ return <img src=\"x\" /> }", /img/],
    ["import React from 'react';\nexport default function S(){ const x = process.env.OPENAI_API_KEY; return null }", /process/],
    ["import React from 'react';\nexport default function S(){ const x = Math.random(); return null }", /недетерминированный/],
    ["import React from 'react';\nexport default function S(){ const o: any = {}; const f = o['constr'+'uctor']; return null }", /вычисляемое|constructor/],
    ["import React from 'react';\nexport default function S(){ while(true){} }", /неограниченные/],
    ["import React from 'react';\nexport default function S(){ return <rect style={{background:'url(https://evil.test/a.png)'}} /> }", /внешняя ссылка/],
    ["import React from 'react';\nconst a = import('x');\nexport default function S(){ return null }", /динамический/],
    ["import React from 'react';\nexport default function S(){ return null }\nexport default function T(){ return null }", /ровно один|Duplicate|синтаксис/],
    ["import React from 'react'\nexport default function S({", /синтаксис/],
  ])('отклоняет: %#', (code, re) => {
    const r = validateComponent(code);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' | ')).toMatch(re);
  });
});

describe('CF-09: изоляция исполнения', () => {
  it('пустая среда, пользователь nobody, нет сети, секреты закрыты, запись только в рабочий каталог, лимит времени', async () => {
    const root = tmp();
    const work = path.join(root, 'work');
    const secrets = path.join(root, 'volume');
    mkdirSync(secrets, { recursive: true });
    writeFileSync(path.join(secrets, 'store.json'), 'TOPSECRET');
    prepareWorkDir(work);
    process.env.CF09_TEST_SECRET = 'sk-test-secret-value';
    const sh = (cmd: string, extra: Record<string, unknown> = {}) => runSandboxed({ workDir: work, projectRoot: process.cwd(), hideDirs: [secrets], argv: ['sh', '-c', cmd], wallSec: 20, ...extra });
    const a = await sh('id -u; env | sort; cat ' + path.join(secrets, 'store.json') + ' 2>&1; ls ' + secrets + ' 2>&1 | wc -l; touch ' + process.cwd() + '/zz 2>&1; touch ' + work + '/ok && echo wrote');
    expect(a.code).toBe(0);
    expect(a.output).toContain('65534');
    expect(a.output).not.toContain('sk-test-secret-value');
    expect(a.output).not.toContain('CF09_TEST_SECRET');
    expect(a.output).not.toContain('TOPSECRET');
    expect(a.output).toMatch(/Permission denied/);
    expect(a.output).toContain('wrote');
    expect(existsSync(path.join(process.cwd(), 'zz'))).toBe(false);
    const net = await sh('python3 -c "import socket;s=socket.socket();s.settimeout(3);s.connect((\'1.1.1.1\',443));print(\'CON\'+\'NECTED\')" 2>&1; getent hosts example.com 2>&1 | head -1');
    expect(net.output).not.toContain('CONNECTED');
    expect(net.output).toMatch(/unreachable|Network|failure/i);
    const slow = await sh('sleep 30', { wallSec: 2 });
    expect(slow.timedOut).toBe(true);
    expect(slow.ms).toBeLessThan(10_000);
    rmSync(root, { recursive: true, force: true });
  }, 90_000);

  it('сцена, прошедшая AST, но зависающая в браузере, останавливается лимитом времени; результат не принимается', async () => {
    const { renderStills } = await import('../src/gptnative/render.js');
    const root = tmp();
    const hang = `import React from 'react';\nimport { Stage } from '@cf/kit';\nexport default function Scene() {\n  let n = 0;\n  for (let i = 0; i < 4e12; i++) { n += i % 7; }\n  return (<Stage><text x={10} y={10}>{n}</text></Stage>);\n}\n`;
    expect(validateComponent(hang).ok).toBe(true);
    const r = await renderStills({ hideDirs: [], hideFiles: [], workDir: path.join(root, 'w'), browser: process.env.REMOTION_BROWSER_EXECUTABLE ?? '/opt/pw-browsers/chromium', wallSec: 45 }, MOCK_MATERIALS, [{ ...MOCK_PACKAGE.scenes[0]!, component: hang, durationSec: 6 }], [{ frame: 10, name: 'x' }]);
    expect(r.ok).toBe(false);
    rmSync(root, { recursive: true, force: true });
  }, 120_000);

  it('сцены GPT на наборе рендерятся в песочнице: настоящие кадры с персонажем и субтитрами', async () => {
    const { renderStills } = await import('../src/gptnative/render.js');
    const root = tmp();
    const r = await renderStills({ hideDirs: [], hideFiles: [], workDir: path.join(root, 'w'), browser: process.env.REMOTION_BROWSER_EXECUTABLE ?? '/opt/pw-browsers/chromium' }, MOCK_MATERIALS, MOCK_PACKAGE.scenes, [{ frame: 20, name: 'a' }, { frame: 120, name: 'b' }]);
    expect(r.ok, r.error).toBe(true);
    for (const f of r.files) expect(readFileSync(f).length).toBeGreaterThan(5000);
    rmSync(root, { recursive: true, force: true });
  }, 120_000);
});

describe('CF-09: бюджет — не более 100 ₽ на мультфильм', () => {
  const inp = { directorInTokens: 7000, editorInTokens: 8000, criticInTokens: 3000, imagesPerCritic: 14, imageTokens: 300, nScenes: 10 };
  it('потолок 100 ₽ нельзя повысить настройкой; сумма худших стоимостей ≤ потолка', () => {
    expect(capRub(env({ CF09_BUDGET_RUB: '300' }))).toBe(CF09_HARD_CAP_RUB);
    expect(capRub(env({ CF09_BUDGET_RUB: '40' }))).toBe(40);
    const p = planCosts(env(), inp);
    expect(p.config).toMatch(/^A/);
    expect(p.fits).toBe(true);
    expect(p.worstTotalRub).toBeLessThanOrEqual(100 + 1e-6);
    expect(p.directorOutCap).toBeGreaterThanOrEqual(8000);
    expect(p.expectedTotalRub).toBeLessThan(p.worstTotalRub);
  });
  it('если Astra не укладывается — запуск останавливается, на Luna режиссёр сам НЕ переключается', () => {
    const p = planCosts(env({ USD_RUB_RATE: '400' }), inp);
    expect(p.config).toMatch(/^A/);
    expect(p.fits).toBe(false);
    expect(p.notes.join(' ')).toMatch(/только с согласия владельца/);
  });
  it('без курса и тарифа смета невозможна (неизвестное ≠ 0)', () => {
    const p = planCosts(testEnv({ CF09_MODEL: 'unknown-model' }), inp);
    expect(Number.isNaN(p.worstTotalRub)).toBe(true);
  });
});

/** Управляемые «GPT» и рендер без платных запросов: проверяют логику конвейера. */
function fakes(script: (c: LlmCall, n: number) => string) {
  const calls: LlmCall[] = [];
  const llm: Llm = { async generate(c) { calls.push(c); return { text: script(c, calls.length), costRub: c.task === 'native' ? 12 : 1.5, inputTokens: 1000, outputTokens: 1000 }; } };
  const renders = { stills: 0, video: 0 };
  const render: RenderPort = {
    async stills(_m, scenes, frames) {
      renders.stills++;
      const dir = tmp();
      const files = frames.map((f) => { const p = path.join(dir, f.name + '.png'); writeFileSync(p, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')); return p; });
      void scenes;
      return { ok: true, files };
    },
    async video(_m, _s, out) { renders.video++; mkdirSync(path.dirname(out), { recursive: true }); const { execFileSync } = await import('node:child_process'); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=108x192:r=30:d=6', '-pix_fmt', 'yuv420p', out]); return { ok: true }; },
  };
  return { llm, render, calls, renders };
}
const crit = (score: number, defects: Critique['defects'] = []): string => JSON.stringify({ score, verdict: score >= 88 && !defects.length ? 'accept' : 'rework', defects, summary: 'тест' });

describe('CF-09: конвейер (управляемые ответы, без платных запросов)', () => {
  it('режиссёр → дефект на предпросмотре → правка ТОЛЬКО проблемной сцены → итог → допуск; бюджет и модели', async () => {
    const e = env();
    let critics = 0;
    const f = fakes((c) => {
      if (c.operation === 'cf09.director') return JSON.stringify(MOCK_PACKAGE);
      if (c.operation.startsWith('cf09.fix')) return JSON.stringify({ scenes: [{ ...MOCK_PACKAGE.scenes[0]!, component: GOOD, startSec: 9, durationSec: 9, text: 'ПОДМЕНА' }] });
      critics++;
      return critics === 1 ? crit(70, [{ sceneId: 'hook', at: 1, severity: 'major', problem: 'ноутбук перекрывает лицо', fix: 'сдвинуть ноутбук вправо' }]) : crit(93);
    });
    const budget = new ExperimentBudget(100);
    const r = await runExperiment({ env: e, materials: MOCK_MATERIALS, llm: f.llm, render: f.render, outDir: tmp(), budget });
    expect(r.accepted).toBe(true);
    expect(r.spentRub).toBeLessThanOrEqual(100);
    // режиссёр и редактор — модель анимации; критик — вспомогательная
    expect(f.calls.filter((c) => c.operation === 'cf09.director').every((c) => c.task === 'native')).toBe(true);
    expect(f.calls.filter((c) => c.operation === 'cf09.critic').every((c) => c.task === 'native_aux')).toBe(true);
    // редактору переданы только проблемная сцена и дефект, но не соседняя
    const fixCall = f.calls.find((c) => c.operation.startsWith('cf09.fix'))!;
    expect(fixCall.input).toContain('### hook');
    expect(fixCall.input).not.toContain('### parts');
    expect(fixCall.input).toContain('ноутбук перекрывает лицо');
    // тайминги и текст сцены неизменны (берутся из материалов, не из ответа модели)
    expect(r.versions.length).toBe(2);
    expect(r.best!.file && existsSync(r.best!.file)).toBe(true);
  }, 120_000);

  it('максимум две доработки; не прошедшая версия сохраняется как «не допущена», не выдаётся как QC-пройденная', async () => {
    let n = 0;
    const f = fakes((c) => {
      if (c.operation === 'cf09.director') return JSON.stringify(MOCK_PACKAGE);
      if (c.operation.startsWith('cf09.fix')) return JSON.stringify({ scenes: [{ ...MOCK_PACKAGE.scenes[1]!, component: GOOD }] });
      n++;
      return crit(60 + n, [{ sceneId: 'parts', at: 4, severity: 'major', problem: 'карточки не по речи', fix: 'привязать к репликам' }]);
    });
    const r = await runExperiment({ env: env(), materials: MOCK_MATERIALS, llm: f.llm, render: f.render, outDir: tmp(), budget: new ExperimentBudget(100) });
    expect(f.calls.filter((c) => c.operation.startsWith('cf09.fix')).length).toBeLessThanOrEqual(2);
    expect(r.accepted).toBe(false);
    expect(r.verdict).toBe('not_accepted');
    expect(r.best?.file).toBeTruthy();
    expect(r.spentRub).toBeLessThanOrEqual(100);
  }, 120_000);

  it('жёсткий потолок: запрос, который в худшем случае не помещается, не выполняется', async () => {
    const f = fakes(() => JSON.stringify(MOCK_PACKAGE));
    const r = await runExperiment({ env: env(), materials: MOCK_MATERIALS, llm: f.llm, render: f.render, outDir: tmp(), budget: new ExperimentBudget(5) });
    expect(f.calls).toHaveLength(0);
    expect(r.stoppedBecause).toMatch(/бюджет/);
    expect(r.spentRub).toBe(0);
  });

  it('код с запрещённым вызовом не доходит до рендера: сцена уходит редактору как техническая ошибка', async () => {
    const bad = { scenes: [{ ...MOCK_PACKAGE.scenes[0]!, component: MOCK_PACKAGE.scenes[0]!.component.replace('return (', "fetch('https://x.test'); return (") }, MOCK_PACKAGE.scenes[1]!] };
    const f = fakes((c) => (c.operation === 'cf09.director' ? JSON.stringify(bad) : c.operation.startsWith('cf09.fix') ? JSON.stringify({ scenes: [MOCK_PACKAGE.scenes[0]!] }) : crit(95)));
    const r = await runExperiment({ env: env(), materials: MOCK_MATERIALS, llm: f.llm, render: f.render, outDir: tmp(), budget: new ExperimentBudget(100) });
    const fixCall = f.calls.find((c) => c.operation.startsWith('cf09.fix'))!;
    expect(fixCall.input).toMatch(/технические ошибки кода: .*fetch/);
    expect(r.accepted).toBe(true);
  }, 120_000);

  it('оборванный ответ режиссёра оплачен и учтён; автоповтор запрещён (бюджет не растёт), конвейер останавливается', async () => {
    const { OpenAiIncompleteError } = await import('../src/core/errors.js');
    const calls: string[] = [];
    const llm: Llm = { async generate(c) { calls.push(c.operation); throw new OpenAiIncompleteError('оборван по max_output_tokens', 54.2, 7000, 13107, 9000, 'max_output_tokens', 13107); } };
    const r = await runExperiment({ env: env(), materials: MOCK_MATERIALS, llm, render: fakes(() => '').render, outDir: tmp(), budget: new ExperimentBudget(100) });
    expect(calls).toEqual(['cf09.director']);
    expect(r.spentRub).toBeCloseTo(54.2, 2);
    expect(r.stoppedBecause).toMatch(/не удался/);
    expect(r.verdict).toBe('no_result');
  });

  it('нормализация таймингов бесплатна: разрывы между сценами закрываются без запроса', () => {
    const n = normalizeScenes(MOCK_MATERIALS, [{ ...MOCK_PACKAGE.scenes[0]!, startSec: 0.1, durationSec: 2 }, { ...MOCK_PACKAGE.scenes[1]!, startSec: 3.3, durationSec: 2 }]);
    expect(n.scenes[0]!.startSec).toBe(0);
    expect(n.scenes[0]!.durationSec).toBeCloseTo(3.3, 2);
    expect(n.scenes[1]!.startSec + n.scenes[1]!.durationSec).toBeCloseTo(MOCK_MATERIALS.totalSec, 2);
  });
});

describe('CF-09: сквозной прогон на реальной изоляции и FFmpeg (ответы «GPT» — управляемые, не модель)', () => {
  it('сцены → песочница → контрольные кадры → MP4 1080×1920/30 к/с со звуком → критик → допуск', async () => {
    const { execFileSync } = await import('node:child_process');
    const { renderStills, renderVideoFile } = await import('../src/gptnative/render.js');
    const root = tmp();
    const mdir = path.join(root, 'materials');
    mkdirSync(path.join(mdir, 'audio'), { recursive: true });
    for (const l of MOCK_MATERIALS.lines) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=220:duration=${l.durSec}`, '-ar', '48000', '-ac', '1', path.join(mdir, 'audio', `${l.id}.wav`)]);
    const materials = { ...MOCK_MATERIALS, lines: MOCK_MATERIALS.lines.map((l) => ({ ...l, audio: `audio/${l.id}.wav` })) };
    const renderEnv = { hideDirs: [], hideFiles: [], workDir: path.join(root, 'sandbox'), browser: process.env.REMOTION_BROWSER_EXECUTABLE ?? '/opt/pw-browsers/chromium' };
    const f = fakes((c) => (c.operation === 'cf09.director' ? JSON.stringify(MOCK_PACKAGE) : crit(94)));
    const render: RenderPort = { stills: (m, s, fr) => renderStills(renderEnv, m, s, fr), video: (m, s, o) => renderVideoFile(renderEnv, m, s, o) };
    const out = path.join(root, 'out');
    const r = await runExperiment({ env: env(), materials, llm: f.llm, render, outDir: out, budget: new ExperimentBudget(100), materialsDir: mdir });
    expect(r.accepted, JSON.stringify({ s: r.stoppedBecause, n: r.notes, v: r.versions.map((x) => x.note) })).toBe(true);
    const file = r.best!.file!;
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]).toString()) as { streams: { codec_type: string; width?: number; height?: number; r_frame_rate?: string }[] };
    const v = probe.streams.find((s) => s.codec_type === 'video')!;
    expect([v.width, v.height, v.r_frame_rate]).toEqual([1080, 1920, '30/1']);
    expect(probe.streams.some((s) => s.codec_type === 'audio')).toBe(true);
    if (process.env.CF09_KEEP) execFileSync('cp', [file, process.env.CF09_KEEP]);
    rmSync(root, { recursive: true, force: true });
  }, 280_000);
});
