import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Llm, LlmCall } from '../src/gptnative/pipeline.js';
import { directorInstructions } from '../src/gptnative/prompts.js';
import { RemoteFlow, assertPublishable, type RemoteState } from '../src/gptnative/remote.js';
import { safeUnpack } from '../src/gptnative/pack.js';
import { GENNADY_UNIVERSE, universeFor } from '../src/gptnative/universe.js';
import { MOCK_MATERIALS, MOCK_PACKAGE, mockPlanFor } from './fixtures/cf09Mock.js';
import { testEnv } from './helpers.js';

const env = testEnv({ USD_RUB_RATE: '100', QC_IMAGE_INPUT_TOKENS: '300' });
const GOOD = `import React from 'react';\nimport { Stage, Gennady, useScene } from '@cf/kit';\nexport default function Scene() {\n  const s = useScene();\n  return (<Stage><Gennady x={540 + 100 * s.t} emotion="pleased" /></Stage>);\n}\n`;
const tmp = () => { const d = path.join(mkdtempSync(path.join(os.tmpdir(), 'cf09e-')), 'p34-luna'); mkdirSync(d, { recursive: true }); return d; };
const sc0 = MOCK_PACKAGE.scenes[0]!;
const crit = (score: number, defects: object[] = []) => JSON.stringify({ score, verdict: score >= 88 && !defects.length ? 'accept' : 'rework', defects, summary: 'тест' });
const defect = { sceneId: sc0.id, at: 1, severity: 'major', problem: 'содержание реплики не раскрыто', fix: 'показать пример' };

/** Управляемый «GPT»: ответы по имени операции; все вызовы записываются. */
function fake(script: Partial<Record<string, (n: number, c: LlmCall) => string>>) {
  const calls: LlmCall[] = [];
  const counts: Record<string, number> = {};
  const llm: Llm = { async generate(c) {
    calls.push(c);
    const key = c.operation.replace(/\.(stills|final)$/, '').replace(/\d+$/, '');
    counts[key] = (counts[key] ?? 0) + 1;
    const f = script[key];
    if (!f) throw new Error(`нет ответа для ${c.operation}`);
    return { text: f(counts[key]!, c), costRub: 0.1 };
  } };
  return { llm, calls };
}
const base = (over: Partial<Record<string, (n: number, c: LlmCall) => string>> = {}) => ({
  'cf09.plan': () => JSON.stringify(mockPlanFor(MOCK_MATERIALS)),
  'cf09.director': () => JSON.stringify(MOCK_PACKAGE),
  'cf09.plancheck': () => JSON.stringify({ score: 90, mismatches: [] }),
  'cf09.critic': () => crit(95),
  'cf09.fix': () => JSON.stringify({ scenes: [{ ...sc0, component: GOOD }] }),
  ...over,
});
const framesTgz = (dir: string, s: RemoteState, ok = true) => {
  const d = path.join(dir, `fr-${s.version}-${s.want}`);
  mkdirSync(path.join(d, 'frames'), { recursive: true });
  writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id: s.id, version: s.version, want: s.want, ok }));
  for (const f of s.frames) writeFileSync(path.join(d, 'frames', `${f.name}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const out = `${d}.tgz`;
  execFileSync('tar', ['-czf', out, '-C', d, 'manifest.json', 'frames']);
  return out;
};
const mk = (llm: Llm, dir: string, m = MOCK_MATERIALS) => new RemoteFlow({ env, llm, dir, materials: m, materialsDir: dir });

describe('CF-09.5: режиссёрский план, проверка до рендера, лучшие версии', () => {
  it('план создаётся ДО кода и передаётся режиссёру; план и сцены проверяются по тексту до рендера', async () => {
    const f = fake(base());
    const r = await mk(f.llm, tmp()).generate();
    expect(f.calls.map((c) => c.operation)).toEqual(['cf09.plan', 'cf09.director', 'cf09.plancheck']);
    expect(f.calls.every((c) => c.task === 'native_aux')).toBe(true); // Luna везде, Astra не используется
    expect(f.calls[1]!.input).toContain('Режиссёрский план');
    expect(f.calls[1]!.input).toContain('наглядный пример по содержанию реплики');
    expect(r.state.plan!.items.length).toBe(MOCK_MATERIALS.lines.length);
    expect(r.packagePath).toBeTruthy();
  });

  it('расхождение действия и речи найдено до рендера → правка проблемной сцены без внешнего рендера', async () => {
    const f = fake(base({ 'cf09.plancheck': () => JSON.stringify({ score: 60, mismatches: [{ lineId: 'l01', sceneId: sc0.id, severity: 'major', problem: 'пример не раскрывает смысл', fix: 'показать письмо' }] }) }));
    const r = await mk(f.llm, tmp()).generate();
    expect(f.calls.map((c) => c.operation)).toEqual(['cf09.plan', 'cf09.director', 'cf09.plancheck', 'cf09.fix1']);
    expect(r.state.iterations).toBe(1);
    expect(r.state.version).toBe(2);
    expect(f.calls[3]!.input).toContain('пример не раскрывает смысл');
  });

  it('критик сравнивает с предыдущей версией; при регрессии лучшая версия сохраняется и правка идёт от неё', async () => {
    const dir = tmp();
    const scores = [80, 70];
    const f = fake(base({ 'cf09.critic': (n) => crit(scores[n - 1]!, [defect]) }));
    const flow = mk(f.llm, dir);
    const g = await flow.generate();
    const i1 = await flow.ingest(framesTgz(dir, g.state)); // v1: 80 → правка → v2 (GOOD)
    expect(i1.state.best).toMatchObject({ v: 1, score: 80 });
    expect(i1.state.version).toBe(2);
    const i2 = await flow.ingest(framesTgz(dir, i1.state)); // v2: 70 < 80 → регрессия
    expect(f.calls.find((c) => c.operation === 'cf09.critic.stills' && c.input.includes('Предыдущая версия v1: оценка 80'))).toBeTruthy();
    expect(i2.message).toMatch(/Регрессия: v2 \(70\) хуже лучшей v1 \(80\)/);
    const fix2 = f.calls.filter((c) => c.operation.startsWith('cf09.fix')).at(-1)!;
    expect(fix2.input).toContain(sc0.component.slice(30, 90)); // основа — код лучшей версии v1
    expect(fix2.input).not.toContain('emotion="pleased"');
    expect(i2.state.best!.v).toBe(1);
  });
});

describe('CF-09.5: экспериментальный MP4 и запрет публикации', () => {
  it('итог лучшей версии без QC: бесплатно, помечен экспериментальным, публиковать нельзя', async () => {
    const dir = tmp();
    const f = fake(base());
    const flow = mk(f.llm, dir);
    const g = await flow.generate();
    const spent = g.state.spentRub;
    const n = f.calls.length;
    const r = await flow.requestFinal();
    expect(f.calls).toHaveLength(n); // GPT не вызывался
    expect(r.state.spentRub).toBe(spent);
    expect(r.state).toMatchObject({ status: 'experimental', experimental: true, publishable: false, want: 'final' });
    expect(() => assertPublishable(r.state)).toThrow(/публикация запрещена/);
    const out = path.join(dir, 'unp');
    await safeUnpack(r.packagePath!, out, /.*/);
    expect(JSON.parse(readFileSync(path.join(out, 'manifest.json'), 'utf8'))).toMatchObject({ experimental: true, want: 'final' });
  });
  it('публикация разрешена только допущенному QC ролику', () => {
    expect(() => assertPublishable({ status: 'stopped' })).toThrow();
    expect(() => assertPublishable({ status: 'accepted', experimental: true, publishable: true })).toThrow();
    expect(() => assertPublishable({ status: 'accepted', publishable: true })).not.toThrow();
  });
});

describe('CF-09.5: мультвселенные — движок не привязан к Геннадию', () => {
  it('инструкции строятся из описания вселенной; неизвестная вселенная отклоняется до платных запросов', async () => {
    const custom = { ...GENNADY_UNIVERSE, id: 'acme', brief: 'роликов про робота Рика для клиентов Acme', kitHero: 'Rick', kitDocs: 'ДОКУМЕНТАЦИЯ-НАБОРА-ACME' };
    const text = directorInstructions(custom);
    expect(text).toContain('робота Рика');
    expect(text).toContain('Rick');
    expect(text).toContain('ДОКУМЕНТАЦИЯ-НАБОРА-ACME');
    expect(text).not.toMatch(/Геннадий|Gennady/);
    expect(universeFor(undefined).id).toBe('gennady');
    expect(() => universeFor('acme')).toThrow(/не зарегистрирована/);
    const f = fake(base());
    await expect(mk(f.llm, tmp(), { ...MOCK_MATERIALS, universe: 'acme' }).generate()).rejects.toThrow(/не зарегистрирована/);
    expect(f.calls).toHaveLength(0);
  });
});
