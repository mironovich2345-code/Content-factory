import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { executePackage } from '../src/gptnative/executor.js';
import { safeUnpack } from '../src/gptnative/pack.js';
import type { Llm, LlmCall } from '../src/gptnative/pipeline.js';
import { RemoteFlow } from '../src/gptnative/remote.js';
import { MOCK_MATERIALS, MOCK_PACKAGE, mockPlanFor } from './fixtures/cf09Mock.js';
import { testEnv } from './helpers.js';

const BROWSER = process.env.REMOTION_BROWSER_EXECUTABLE ?? '/opt/pw-browsers/chromium';
const env = testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' });
const GOOD = `import React from 'react';\nimport { Stage, Gennady, useScene } from '@cf/kit';\nexport default function Scene() {\n  const s = useScene();\n  return (<Stage><Gennady x={540 + 100 * s.t} emotion="pleased" /></Stage>);\n}\n`;
const crit = (score: number, defects: object[] = []) => JSON.stringify({ score, verdict: score >= 88 && !defects.length ? 'accept' : 'rework', defects, summary: 'тест' });

describe('CF-09.4: генерация на Railway и внешний рендер через пакеты (ответы «GPT» управляемые, платных запросов нет)', () => {
  it('генерация → пакет → внешний исполнитель → QC с дефектом → правка только проблемной сцены → кадры → итоговое видео → допуск; бюджет общий', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cf09r-'));
    const dir = path.join(root, 'p34');
    mkdirSync(path.join(dir, 'audio'), { recursive: true });
    for (const l of MOCK_MATERIALS.lines) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=220:duration=${l.durSec}`, '-ar', '48000', '-ac', '1', path.join(dir, 'audio', `${l.id}.wav`)]);
    const materials = { ...MOCK_MATERIALS, lines: MOCK_MATERIALS.lines.map((l) => ({ ...l, audio: `audio/${l.id}.wav` })) };
    const seen: LlmCall[] = [];
    const bad = MOCK_PACKAGE.scenes[0]!.id;
    let critics = 0;
    const llm: Llm = {
      async generate(c) {
        seen.push(c);
        if (c.operation === 'cf09.plan') return { text: JSON.stringify(mockPlanFor(materials)), costRub: 0.2 };
        if (c.operation === 'cf09.plancheck') return { text: JSON.stringify({ score: 90, mismatches: [] }), costRub: 0.1 };
        if (c.operation === 'cf09.director') return { text: JSON.stringify(MOCK_PACKAGE), costRub: 12 };
        if (c.operation.startsWith('cf09.fix')) return { text: JSON.stringify({ scenes: [{ ...MOCK_PACKAGE.scenes[0]!, component: GOOD }] }), costRub: 8 };
        critics++;
        return { text: critics === 1 ? crit(70, [{ sceneId: bad, at: 1, severity: 'major', problem: 'перекрытие', fix: 'сдвинуть' }]) : crit(94), costRub: 0.3 };
      },
    };
    const mk = () => new RemoteFlow({ env, llm, dir, materials, materialsDir: dir });
    const g = await mk().generate();
    expect(g.state.version).toBe(1);
    expect(seen.map((c) => c.operation)).toEqual(['cf09.plan', 'cf09.director', 'cf09.plancheck']);
    expect(g.packagePath && existsSync(g.packagePath)).toBe(true);
    // пакет: сценарий, сцены, без аудио на этапе кадров, без секретов
    const inspect = path.join(root, 'inspect');
    await safeUnpack(g.packagePath!, inspect, /.*/);
    expect(existsSync(path.join(inspect, 'audio'))).toBe(false);
    expect(readFileSync(path.join(inspect, 'scenes.json'), 'utf8')).not.toMatch(/sk-|OPENAI|TOKEN/);
    await expect(mk().generate()).rejects.toThrow(/уже начат/);

    const ex1 = path.join(root, 'ex1');
    mkdirSync(ex1);
    const r1 = await executePackage(g.packagePath!, ex1, { browser: BROWSER });
    expect(r1.ok, r1.error).toBe(true);
    const i1 = await mk().ingest(r1.resultTgz); // новый экземпляр: состояние и бюджет читаются из state.json
    expect(i1.state.version).toBe(2);
    expect(i1.state.spentRub).toBeCloseTo(0.2 + 12 + 0.1 + 0.3 + 8, 5);
    expect(seen.map((c) => c.operation)).toEqual(['cf09.plan', 'cf09.director', 'cf09.plancheck', 'cf09.critic.stills', 'cf09.fix1']);
    expect(JSON.stringify(seen[4]!.input)).toContain(bad); // редактору — только проблемная сцена
    expect(JSON.stringify(seen[4]!.input)).not.toContain(MOCK_PACKAGE.scenes[1]!.component.slice(60, 120));
    expect((await mk().ingest(r1.resultTgz)).message).toMatch(/уже обработан/); // тот же архив повторно: дедупликация, без повторной оплаты (CF-09.7)

    const ex2 = path.join(root, 'ex2');
    mkdirSync(ex2);
    const r2 = await executePackage(i1.packagePath!, ex2, { browser: BROWSER });
    expect(r2.ok, r2.error).toBe(true);
    const i2 = await mk().ingest(r2.resultTgz);
    expect(i2.state.want).toBe('final');
    await safeUnpack(i2.packagePath!, path.join(root, 'inspect2'), /.*/);
    expect(existsSync(path.join(root, 'inspect2', 'audio'))).toBe(true);

    const ex3 = path.join(root, 'ex3');
    mkdirSync(ex3);
    const r3 = await executePackage(i2.packagePath!, ex3, { browser: BROWSER });
    expect(r3.ok, r3.error).toBe(true);
    expect(r3.mp4 && existsSync(r3.mp4)).toBe(true);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', r3.mp4!]).toString()) as { streams: { codec_type: string; width?: number; height?: number }[] };
    expect(probe.streams.find((s) => s.codec_type === 'video')).toMatchObject({ width: 1080, height: 1920 });
    expect(probe.streams.some((s) => s.codec_type === 'audio')).toBe(true);
    const i3 = await mk().ingest(r3.resultTgz);
    expect(i3.state.status).toBe('accepted');
    expect(i3.state.spentRub).toBeCloseTo(0.2 + 12 + 0.1 + 0.3 + 8 + 0.3 + 0.3, 5);
    expect(i3.state.spentRub).toBeLessThan(90);
    rmSync(root, { recursive: true, force: true });
  }, 280_000);

  it('резерв 10 ₽ не тратится: запрос, не помещающийся в 90 ₽, не отправляется; чужой архив и «..» отклоняются', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cf09r-'));
    const dir = path.join(root, 'p34');
    mkdirSync(dir, { recursive: true });
    const calls: string[] = [];
    const llm: Llm = { async generate(c) { calls.push(c.operation); return c.operation === 'cf09.plan' ? { text: JSON.stringify(mockPlanFor(MOCK_MATERIALS)), costRub: 0.1 } : { text: JSON.stringify(MOCK_PACKAGE), costRub: 89.9 }; } };
    const f = new RemoteFlow({ env, llm, dir, materials: MOCK_MATERIALS, materialsDir: dir });
    const g = await f.generate();
    expect(g.state.spentRub).toBeCloseTo(90, 5);
    // до резерва 10 ₽ ничего не осталось: платных вызовов больше быть не должно
    writeFileSync(path.join(root, 'evil.sh'), 'x');
    execFileSync('tar', ['-czf', path.join(root, 'evil.tgz'), '-C', root, '--transform', 's#evil.sh#../evil.sh#', 'evil.sh']);
    await expect(f.ingest(path.join(root, 'evil.tgz'))).rejects.toThrow(/недопустимое имя/);
    expect(calls).toEqual(['cf09.plan', 'cf09.director']); // проверка плана не отправлена: резерв 10 ₽ неприкосновенен
    rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it('режим одноразового контейнера (без unshare): рендер кадров работает; при секретах в среде исполнитель отказывается', async () => {
    const { renderStills } = await import('../src/gptnative/render.js');
    const saved = Object.fromEntries(Object.entries(process.env).filter(([k]) => /(API_KEY|TOKEN|SECRET|PASSWORD)/i.test(k)));
    for (const k of Object.keys(saved)) delete process.env[k];
    const w = mkdtempSync(path.join(os.tmpdir(), 'cf09d-'));
    const r = await renderStills({ hideDirs: [], hideFiles: [], workDir: w, browser: BROWSER, direct: true }, MOCK_MATERIALS, MOCK_PACKAGE.scenes, [{ frame: 10, name: 'a' }]);
    expect(r.ok, r.error).toBe(true);
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    try {
      const w2 = mkdtempSync(path.join(os.tmpdir(), 'cf09d-'));
      await expect(renderStills({ hideDirs: [], hideFiles: [], workDir: w2, browser: BROWSER, direct: true }, MOCK_MATERIALS, MOCK_PACKAGE.scenes, [{ frame: 10, name: 'a' }])).rejects.toThrow(/секреты/);
    } finally { delete process.env.OPENAI_API_KEY; Object.assign(process.env, saved); }
    rmSync(w, { recursive: true, force: true });
  }, 120_000);
});
