import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import { BudgetGuard, limitsFromEnv } from '../src/core/budget.js';
import { Ledger } from '../src/core/ledger.js';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { compileExpert } from '../src/expert/script.js';
import { exportMaterials } from '../src/gptnative/export.js';
import { MaterialsSchema } from '../src/gptnative/types.js';
import { syncVoiced } from '../src/production/produce.js';
import { FakeTtsTransport } from '../src/production/fakeTts.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

describe('CF-09: экспорт материалов (озвучка из кеша, без новых платных запросов и секретов)', () => {
  it('сценарий + реальные тайминги + WAV из кеша; нет кеша — отказ; в экспорте нет секретов', async () => {
    const dataDir = tmpDir();
    const env = testEnv({ CF_DATA_DIR: dataDir, PAID_OPERATIONS_ALLOWED: 'true', YANDEX_SPEECHKIT_API_KEY: FAKE.yandex, YANDEX_FOLDER_ID: 'fake-folder', OPENAI_API_KEY: FAKE.openai });
    const ledger = Ledger.inDataDir(dataDir);
    const tts = new FakeTtsTransport();
    const speechkit = new SpeechKitAdapter(env, ledger, new BudgetGuard(limitsFromEnv(env), ledger), tts);
    const ep = compileExpert(planToScript(EXPERT_PLAN_FIXTURES[0]!, 'p34x'), undefined, { direct: false });
    const project = { id: 'p34x', title: 'Экспорт-тест', versions: [{ v: 1, hash: 'h', episode: ep, source: 'owner', createdAt: 'x' }], approvedVersion: 1 } as never;
    // 1) без кеша озвучки экспорт не должен ничего платить
    const out0 = path.join(tmpDir(), 'o0');
    await expect(exportMaterials({ env, project, speechkit, dataDir, outDir: out0 })).rejects.toThrow();
    expect(tts.calls).toHaveLength(0);
    // 2) озвучка «оплачена» ранее (тестовый синтез) → экспорт берёт её из кеша
    await syncVoiced({ env, episode: ep, projectId: 'p34x', dataDir, speechkit, budget: { remainingRub: () => 100, spend: async () => {} } });
    const calls = tts.calls.length;
    expect(calls).toBeGreaterThan(0);
    const out = path.join(tmpDir(), 'o1');
    const m = await exportMaterials({ env, project, speechkit, dataDir, outDir: out });
    expect(tts.calls.length).toBe(calls); // новых запросов нет
    expect(MaterialsSchema.parse(JSON.parse(readFileSync(path.join(out, 'materials.json'), 'utf8')))).toEqual(m);
    expect(m.lines.length).toBeGreaterThan(5);
    for (const l of m.lines) expect(existsSync(path.join(out, l.audio!))).toBe(true);
    for (let i = 1; i < m.lines.length; i++) expect(m.lines[i]!.startSec).toBeGreaterThanOrEqual(m.lines[i - 1]!.startSec + m.lines[i - 1]!.durSec - 1e-6);
    const text = readFileSync(path.join(out, 'materials.json'), 'utf8');
    for (const secret of [FAKE.yandex, FAKE.openai, 'fake-folder']) expect(text).not.toContain(secret);
  }, 120_000);
});
