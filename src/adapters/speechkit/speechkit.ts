import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { type Env, resolveProjectPath } from '../../config/env.js';
import { BudgetGuard } from '../../core/budget.js';
import { FileCache, stableHash } from '../../core/cache.js';
import { CfError, MissingConfigError } from '../../core/errors.js';
import type { Ledger } from '../../core/ledger.js';
import { registerSecret } from '../../core/redact.js';
import { estimateSpeechkitRub, speechkitBillableChars } from '../pricing.js';
import { type CheckResult, result } from '../types.js';
import { PythonSdkTransport } from './pythonTransport.js';
import type { SpeechKitTransport } from './transport.js';

/**
 * Адаптер озвучки Yandex SpeechKit.
 * Утверждённые параметры: голос vasily, амплуа sales, русский, MP3, нормализация LUFS.
 *
 * Конвейер вызова: валидация → кеш (одинаковый запрос не оплачивается повторно)
 * → BudgetGuard → транспорт (официальный SDK) → запись в кеш → журнал расходов.
 */

export const TTS_FORMAT = 'MP3' as const;
export const TTS_LOUDNESS = 'LUFS' as const;
/** Ограничение длины одной реплики — защита от случайной оплаты огромного текста. */
export const MAX_TTS_CHARS = 2000;

export interface SynthesizeRequest {
  text: string;
  voice?: string;
  role?: string;
  speed?: number;
  allowPaid: boolean;
  videoId?: string;
}

export interface SynthesizeResult {
  file: string;
  cached: boolean;
  costRub: number;
  billableChars: number;
  cacheKey: string;
}

export class SpeechKitAdapter {
  readonly cache: FileCache;
  private readonly transport: SpeechKitTransport;

  constructor(
    private readonly env: Env,
    private readonly ledger: Ledger,
    private readonly guard: BudgetGuard,
    transport?: SpeechKitTransport,
  ) {
    registerSecret(env.YANDEX_SPEECHKIT_API_KEY);
    this.cache = new FileCache(path.join(resolveProjectPath(env.CF_DATA_DIR), 'cache', 'tts'));
    this.transport =
      transport ??
      new PythonSdkTransport({
        pythonBin: env.PYTHON_BIN,
        apiKey: env.YANDEX_SPEECHKIT_API_KEY,
        folderId: env.YANDEX_FOLDER_ID,
      });
  }

  cacheKeyFor(req: Pick<SynthesizeRequest, 'text' | 'voice' | 'role' | 'speed'>): string {
    return stableHash({
      v: 1,
      text: req.text.normalize('NFC').trim(),
      voice: req.voice ?? this.env.YANDEX_TTS_VOICE,
      role: req.role ?? this.env.YANDEX_TTS_ROLE,
      speed: req.speed ?? this.env.YANDEX_TTS_SPEED,
      format: TTS_FORMAT,
      loudness: TTS_LOUDNESS,
    });
  }

  async synthesize(req: SynthesizeRequest): Promise<SynthesizeResult> {
    const text = req.text.normalize('NFC').trim();
    if (!text) throw new CfError('пустой текст для озвучки', 'TTS_EMPTY');
    if ([...text].length > MAX_TTS_CHARS) throw new CfError(`текст длиннее ${MAX_TTS_CHARS} символов`, 'TTS_TOO_LONG');

    const voice = req.voice ?? this.env.YANDEX_TTS_VOICE;
    const role = req.role ?? this.env.YANDEX_TTS_ROLE;
    const speed = req.speed ?? this.env.YANDEX_TTS_SPEED;
    const key = this.cacheKeyFor({ text, voice, role, speed });
    const billableChars = speechkitBillableChars(this.env, text);

    const hit = this.cache.get(key, 'mp3');
    if (hit) {
      this.ledger.record({
        provider: 'yandex-speechkit',
        operation: 'tts.synthesize',
        status: 'cache-hit',
        paid: true,
        units: { chars: billableChars },
        estimatedCostRub: 0,
        videoId: req.videoId,
        requestHash: key,
      });
      return { file: hit.file, cached: true, costRub: 0, billableChars, cacheKey: key };
    }

    const missing = [
      !this.env.YANDEX_SPEECHKIT_API_KEY && 'YANDEX_SPEECHKIT_API_KEY',
      !this.env.YANDEX_FOLDER_ID && 'YANDEX_FOLDER_ID',
    ].filter(Boolean) as string[];
    if (missing.length) throw new MissingConfigError(missing);

    const estimate = estimateSpeechkitRub(this.env, text);
    this.guard.authorize({
      provider: 'yandex-speechkit',
      operation: 'tts.synthesize',
      estimatedCostRub: estimate,
      explicitApproval: req.allowPaid,
      videoId: req.videoId,
    });

    mkdirSync(this.cache.dir, { recursive: true });
    const tmpOut = path.join(this.cache.dir, `${key}.partial.mp3`);
    try {
      const outcome = await this.transport.synthesize({
        text,
        voice,
        role,
        speed,
        outPath: tmpOut,
        timeoutMs: this.env.YANDEX_TTS_TIMEOUT_MS,
      });
      const data = readFileSync(tmpOut);
      if (data.length === 0) throw new CfError('SpeechKit вернул пустой аудиофайл', 'TTS_EMPTY_AUDIO');
      const file = this.cache.set(key, 'mp3', data, {
        voice,
        role,
        speed,
        format: TTS_FORMAT,
        loudness: TTS_LOUDNESS,
        chars: billableChars,
        lengthMs: outcome.lengthMs ?? null,
        createdAt: new Date().toISOString(),
        transport: this.transport.name,
      });
      this.ledger.record({
        provider: 'yandex-speechkit',
        operation: 'tts.synthesize',
        status: 'ok',
        paid: true,
        units: { chars: billableChars },
        estimatedCostRub: estimate,
        videoId: req.videoId,
        requestHash: key,
      });
      return { file, cached: false, costRub: estimate, billableChars, cacheKey: key };
    } catch (e) {
      this.ledger.record({
        provider: 'yandex-speechkit',
        operation: 'tts.synthesize',
        status: 'error',
        paid: true,
        estimatedCostRub: 0,
        videoId: req.videoId,
        requestHash: key,
        note: (e as Error).message,
      });
      throw e;
    } finally {
      rmSync(tmpOut, { force: true });
    }
  }

  /** Офлайн-проверка: ключи и импорт SDK. Платный тестовый синтез — только по явному флагу. */
  async check(opts: { paidTest?: boolean } = {}): Promise<CheckResult> {
    const name = 'Yandex SpeechKit';
    const details: string[] = [
      `голос ${this.env.YANDEX_TTS_VOICE}, амплуа ${this.env.YANDEX_TTS_ROLE}, ${TTS_FORMAT}, ${TTS_LOUDNESS}`,
    ];
    const st = await this.transport.selftest();
    details.push(st.ok ? `SDK: ${this.transport.name} ${st.sdkVersion ?? ''} (Python ${st.python ?? '?'})` : `SDK недоступен: ${st.error}`);
    const missing = [
      !this.env.YANDEX_SPEECHKIT_API_KEY && 'YANDEX_SPEECHKIT_API_KEY',
      !this.env.YANDEX_FOLDER_ID && 'YANDEX_FOLDER_ID',
    ].filter(Boolean) as string[];
    if (missing.length) return result(name, 'NOT_CONFIGURED', 'offline', `не заданы: ${missing.join(', ')}`, details);
    if (!st.ok) return result(name, 'FAIL', 'offline', 'Python SDK не установлен', details);
    if (this.env.YANDEX_TTS_PRICE_RUB_PER_1M_CHARS === undefined) {
      details.push('YANDEX_TTS_PRICE_RUB_PER_1M_CHARS не задан — платный синтез будет заблокирован');
    }
    if (!opts.paidTest) {
      return result(
        name,
        'NOT_VERIFIED',
        'offline',
        'ключи заданы, SDK установлен; у SpeechKit нет бесплатного запроса для проверки ключа — запустите check speechkit --paid-test',
        details,
      );
    }
    try {
      const r = await this.synthesize({ text: 'Геннадий на связи. Проверка озвучки.', allowPaid: true, videoId: 'cf01-healthcheck' });
      details.push(`файл: ${r.file}`, `стоимость (оценка): ${r.costRub.toFixed(4)} ₽${r.cached ? ' (из кеша, без оплаты)' : ''}`);
      return result(name, r.cached ? 'NOT_VERIFIED' : 'OK', r.cached ? 'offline' : 'real', r.cached ? 'ответ взят из кеша — API не вызывался' : 'тестовый синтез выполнен', details);
    } catch (e) {
      return result(name, 'FAIL', 'real', (e as Error).message, details);
    }
  }
}
