import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { diagnoseError } from '../src/adapters/diagnostics.js';
import { describeBuiltRequest, SpeechKitAdapter } from '../src/adapters/speechkit/speechkit.js';
import type { SpeechKitTransport, SynthesisParams } from '../src/adapters/speechkit/transport.js';
import { TTS_CATALOG, voiceConfigProblem } from '../src/adapters/speechkit/voices.js';
import { PROJECT_ROOT } from '../src/config/env.js';
import { classifyFailure } from '../src/core/budget.js';
import { CfError } from '../src/core/errors.js';
import { ctxFor, FAKE, testEnv } from './helpers.js';

const PERMISSION_DENIED = 'SpeechKit: AioRpcError: StatusCode.PERMISSION_DENIED details = "Feature permission denied model=general, voice=vasily"';

class RecordingTransport implements SpeechKitTransport {
  readonly name = 'mock';
  calls: SynthesisParams[] = [];
  built: unknown[] = [];
  constructor(private readonly fail?: () => never) {}
  async selftest() {
    return { ok: true, sdkVersion: 'mock', python: 'mock' };
  }
  async synthesize(p: SynthesisParams) {
    this.calls.push(p);
    if (this.fail) this.fail();
    writeFileSync(p.outPath, Buffer.from('ID3-fake'));
    return { bytes: 8, lengthMs: 900 };
  }
  async buildRequest(p: Omit<SynthesisParams, 'outPath' | 'timeoutMs'>) {
    this.built.push(p);
    return { model: p.model, hints: [{ voice: p.voice }, { role: p.role }], output_audio_spec: { container_audio: { container_audio_type: 'MP3' } }, loudness_normalization_type: 'LUFS' };
  }
}

const paid = { YANDEX_SPEECHKIT_API_KEY: FAKE.yandex, YANDEX_FOLDER_ID: 'b1gfakefolder0000000', PAID_OPERATIONS_ALLOWED: 'true' };
function make(over: Record<string, string> = {}, t = new RecordingTransport()) {
  const env = testEnv({ ...paid, ...over });
  const { ledger, guard } = ctxFor(env);
  return { sk: new SpeechKitAdapter(env, ledger, guard, t), t, ledger, env };
}

describe('LiveTTS: конфигурация', () => {
  it('по умолчанию model=livetts, voice=vasily, role=sales, speed=1', () => {
    const env = testEnv();
    expect([env.YANDEX_TTS_MODEL, env.YANDEX_TTS_VOICE, env.YANDEX_TTS_ROLE, env.YANDEX_TTS_SPEED]).toEqual(['livetts', 'vasily', 'sales', 1]);
    expect(voiceConfigProblem({ model: 'livetts', voice: 'vasily', role: 'sales', speed: 1 })).toBeUndefined();
  });

  it('шаблоны окружения содержат YANDEX_TTS_MODEL=livetts', () => {
    for (const f of ['.env.example', '.env.railway.example']) {
      expect(readFileSync(path.join(PROJECT_ROOT, f), 'utf8')).toMatch(/^YANDEX_TTS_MODEL=livetts$/m);
    }
  });

  it('несовместимые сочетания запрещены', () => {
    expect(voiceConfigProblem({ model: 'general', voice: 'vasily', role: 'sales', speed: 1 })).toMatch(/не входит в разрешённые/);
    expect(voiceConfigProblem({ model: 'livetts', voice: 'alena', role: 'sales', speed: 1 })).toMatch(/голос/);
    expect(voiceConfigProblem({ model: 'livetts', voice: 'vasily', role: 'neutral', speed: 1 })).toMatch(/амплуа/);
    expect(voiceConfigProblem({ model: 'livetts', voice: 'vasily', role: 'sales', speed: 1.1 })).toMatch(/скорости/);
    expect(TTS_CATALOG.livetts?.supportsSpeed).toBe(false);
  });
});

describe('LiveTTS: адаптер', () => {
  it('модель livetts передаётся в транспорт вместе с голосом и амплуа', async () => {
    const { sk, t } = make();
    await sk.synthesize({ text: 'Привет', allowPaid: true });
    expect(t.calls[0]).toMatchObject({ model: 'livetts', voice: 'vasily', role: 'sales', speed: 1 });
  });

  it('несовместимая конфигурация отклоняется до резерва и до API', async () => {
    const variants: Record<string, string>[] = [{ YANDEX_TTS_MODEL: 'general' }, { YANDEX_TTS_VOICE: 'alena' }, { YANDEX_TTS_ROLE: 'neutral' }, { YANDEX_TTS_SPEED: '1.2' }];
    for (const over of variants) {
      const { sk, t, ledger } = make(over);
      await expect(sk.synthesize({ text: 'Привет', allowPaid: true })).rejects.toThrow(/несовместимые параметры/);
      expect(t.calls).toHaveLength(0);
      expect(ledger.readAll()).toHaveLength(0);
    }
  });

  it('модель входит в ключ кеша', () => {
    const a = make().sk.cacheKeyFor({ text: 'x' });
    const env2 = testEnv({ ...paid, YANDEX_TTS_MODEL: 'other' });
    const { ledger, guard } = ctxFor(env2);
    const b = new SpeechKitAdapter(env2, ledger, guard, new RecordingTransport()).cacheKeyFor({ text: 'x' });
    expect(a).not.toBe(b);
  });

  it('PERMISSION_DENIED: один запрос, без повтора и без подмены голоса/модели; резерв освобождён', async () => {
    const t = new RecordingTransport(() => {
      throw new CfError(PERMISSION_DENIED, 'SPEECHKIT_ERROR');
    });
    const { sk, ledger } = make({}, t);
    await expect(sk.synthesize({ text: 'Геннадий на связи', allowPaid: true })).rejects.toThrow(/PERMISSION_DENIED/);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({ model: 'livetts', voice: 'vasily' });
    expect(ledger.spentRub()).toBe(0);
    expect(ledger.readAll().map((e) => e.status)).toEqual(['reserved', 'released']);
  });

  it('длинный текст: ошибка на первом фрагменте останавливает остальные платные запросы', async () => {
    const t = new RecordingTransport(() => {
      throw new CfError(PERMISSION_DENIED, 'SPEECHKIT_ERROR');
    });
    const { sk } = make({}, t);
    const long = Array.from({ length: 12 }, (_, i) => `Предложение номер ${i + 1} про офис и отчёты.`).join(' ');
    await expect(sk.synthesizeLong({ text: long, allowPaid: true })).rejects.toThrow();
    expect(t.calls).toHaveLength(1);
  });

  it('check: бесплатная сборка запроса показывает model=livetts; статус — требуется платный тест', async () => {
    const { sk, t } = make();
    const r = await sk.check();
    expect(r.status).toBe('PAID_TEST_REQUIRED');
    expect(t.calls).toHaveLength(0);
    expect(r.details?.join('\n')).toMatch(/model=livetts voice=vasily role=sales format=MP3 loudness=LUFS/);
  });

  it('check: несовместимая конфигурация — FAIL CONFIG_INVALID без обращений', async () => {
    const { sk, t } = make({ YANDEX_TTS_MODEL: 'general' });
    const r = await sk.check();
    expect(r).toMatchObject({ status: 'FAIL', code: 'CONFIG_INVALID' });
    expect(t.built).toHaveLength(0);
  });
});

describe('LiveTTS: диагностика ошибки пилота', () => {
  it('Feature permission denied → MODEL_NOT_PERMITTED, без ссылки на подмену голоса', () => {
    const d = diagnoseError('speechkit', new CfError(PERMISSION_DENIED, 'SPEECHKIT_ERROR'));
    expect(d.code).toBe('MODEL_NOT_PERMITTED');
    expect(d.recommendation).toMatch(/livetts/);
    expect(classifyFailure(new CfError(PERMISSION_DENIED, 'SPEECHKIT_ERROR'))).toBe('released');
  });
});

const venvPython = path.join(PROJECT_ROOT, 'python', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
describe.skipIf(!existsSync(venvPython))('LiveTTS: настоящий SDK 0.22.1 (без сети)', () => {
  const worker = path.join(PROJECT_ROOT, 'python', 'speechkit_worker.py');
  const run = (req: object) => {
    const env = { ...process.env };
    delete env.YANDEX_SPEECHKIT_API_KEY;
    const r = spawnSync(venvPython, ['-I', worker], { input: JSON.stringify(req), encoding: 'utf8', env, timeout: 60_000 });
    return JSON.parse(r.stdout) as { ok: boolean; request?: Record<string, unknown>; error?: string };
  };

  it('SDK формирует UtteranceSynthesisRequest с model=livetts, vasily/sales, MP3, LUFS и без speed', () => {
    const r = run({ cmd: 'build_request', text: 'Геннадий на связи.', model: 'livetts', voice: 'vasily', role: 'sales', speed: 1 });
    expect(r.ok).toBe(true);
    expect(describeBuiltRequest(r.request!)).toBe('model=livetts voice=vasily role=sales format=MP3 loudness=LUFS');
    expect(JSON.stringify(r.request)).not.toMatch(/speed/);
  });

  it('воркер сам отклоняет отсутствие модели и speed≠1 для livetts (до сети)', () => {
    expect(run({ cmd: 'build_request', text: 'x', voice: 'vasily', role: 'sales' }).error).toMatch(/модель не указана/);
    expect(run({ cmd: 'synthesize', text: 'x', model: 'livetts', voice: 'vasily', role: 'sales', speed: 1.3, out_path: '/tmp/x.mp3' }).error).toMatch(/скорости/);
  });
});

describe('Docker: исправление Chromium закреплено', () => {
  const env = readFileSync(path.join(PROJECT_ROOT, 'docker', 'runtime-env.sh'), 'utf8');
  it('HOME/XDG указывают в записываемый каталог данных и создаются для app', () => {
    expect(env).toContain('export HOME="${CF_RUNTIME_HOME:-$DATA_DIR/tmp}"');
    expect(env).toContain('XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/chromium-config}"');
    expect(env).toContain('XDG_CACHE_HOME="${XDG_CACHE_HOME:-$HOME/chromium-cache}"');
    expect(env).toMatch(/for d in "\$HOME" "\$XDG_CONFIG_HOME" "\$XDG_CACHE_HOME"; do\s+mkdir -p "\$d" && chown app:app "\$d"/);
  });
  it('entrypoint и cf подключают runtime-env.sh', () => {
    for (const f of ['entrypoint.sh', 'cf']) expect(readFileSync(path.join(PROJECT_ROOT, 'docker', f), 'utf8')).toContain('. /app/bin/runtime-env.sh');
    expect(readFileSync(path.join(PROJECT_ROOT, 'Dockerfile'), 'utf8')).toContain('docker/runtime-env.sh');
  });
});
