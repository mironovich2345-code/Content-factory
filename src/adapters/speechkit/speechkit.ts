import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { type Env, resolveProjectPath } from '../../config/env.js';
import { probeDurationSec, concatMp3 } from '../../core/audio.js';
import { BudgetGuard } from '../../core/budget.js';
import { FileCache, stableHash } from '../../core/cache.js';
import { BudgetError, CfError, MissingConfigError } from '../../core/errors.js';
import type { Ledger } from '../../core/ledger.js';
import { registerSecret } from '../../core/redact.js';
import {
  estimateSpeechkitRequestRub,
  estimateSpeechkitRequestsRub,
  estimateSpeechSeconds,
  speechkitBillingUnits,
  speechkitChars,
} from '../pricing.js';
import { type CheckResult, result } from '../types.js';
import { PythonSdkTransport } from './pythonTransport.js';
import { normalizeText, splitForSynthesis } from './splitText.js';
import type { SpeechKitTransport } from './transport.js';

/**
 * Адаптер озвучки Yandex SpeechKit (API v3, livetts).
 * Утверждённые параметры: голос vasily, амплуа sales, русский, MP3, нормализация LUFS.
 *
 * Один запрос: проверка длины и продолжительности → кеш → резерв бюджета → SDK →
 * фиксация стоимости (блоки по 250 символов × 0,25 ₽) → кеш.
 * Длинный текст: деление по смысловым границам → отдельный запрос на каждый фрагмент
 * (каждый со своим резервом и стоимостью) → склейка MP3 через FFmpeg.
 */

export const TTS_FORMAT = 'MP3' as const;
export const TTS_LOUDNESS = 'LUFS' as const;

export interface SynthesizeRequest {
  text: string;
  voice?: string;
  role?: string;
  speed?: number;
  allowPaid: boolean;
  /** Разрешить повторную оплату того же текста, если кеш был удалён. */
  allowDuplicate?: boolean;
  videoId?: string;
}

export interface SynthesizeResult {
  file: string;
  cached: boolean;
  costRub: number;
  billingUnits: number;
  chars: number;
  cacheKey: string;
}

export interface LongSynthesisPlan {
  chunks: string[];
  totalChars: number;
  requests: number;
  billingUnits: number;
  /** Стоимость только тех фрагментов, которых нет в кеше. */
  costRub: number;
  estimatedSeconds: number;
}

export interface LongSynthesisResult extends LongSynthesisPlan {
  file: string;
  parts: SynthesizeResult[];
  durationSec?: number;
  paidRub: number;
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
      text: normalizeText(req.text),
      voice: req.voice ?? this.env.YANDEX_TTS_VOICE,
      role: req.role ?? this.env.YANDEX_TTS_ROLE,
      speed: req.speed ?? this.env.YANDEX_TTS_SPEED,
      format: TTS_FORMAT,
      loudness: TTS_LOUDNESS,
    });
  }

  /** Проверка одного запроса: длина и оценочная продолжительность. */
  validateRequest(text: string, speed = this.env.YANDEX_TTS_SPEED): void {
    if (!text) throw new CfError('пустой текст для озвучки', 'TTS_EMPTY');
    const chars = speechkitChars(text);
    if (chars > this.env.YANDEX_TTS_MAX_CHARS_PER_REQUEST) {
      throw new CfError(
        `текст ${chars} симв. длиннее лимита одного запроса ${this.env.YANDEX_TTS_MAX_CHARS_PER_REQUEST}; используйте synthesizeLong`,
        'TTS_TOO_LONG',
      );
    }
    const sec = estimateSpeechSeconds(this.env, text, speed);
    if (sec > this.env.YANDEX_TTS_MAX_SECONDS_PER_REQUEST) {
      throw new CfError(`оценочная длительность ${sec.toFixed(1)} с превышает ${this.env.YANDEX_TTS_MAX_SECONDS_PER_REQUEST} с на запрос`, 'TTS_TOO_LONG');
    }
  }

  private assertConfigured(): void {
    const missing = [
      !this.env.YANDEX_SPEECHKIT_API_KEY && 'YANDEX_SPEECHKIT_API_KEY',
      !this.env.YANDEX_FOLDER_ID && 'YANDEX_FOLDER_ID',
    ].filter(Boolean) as string[];
    if (missing.length) throw new MissingConfigError(missing);
  }

  async synthesize(req: SynthesizeRequest): Promise<SynthesizeResult> {
    const text = normalizeText(req.text);
    const voice = req.voice ?? this.env.YANDEX_TTS_VOICE;
    const role = req.role ?? this.env.YANDEX_TTS_ROLE;
    const speed = req.speed ?? this.env.YANDEX_TTS_SPEED;
    this.validateRequest(text, speed);

    const key = this.cacheKeyFor({ text, voice, role, speed });
    const chars = speechkitChars(text);
    const billingUnits = speechkitBillingUnits(this.env, text);

    const hit = this.cache.get(key, 'mp3');
    if (hit) {
      this.ledger.record({
        provider: 'yandex-speechkit',
        operation: 'tts.synthesize',
        status: 'cache-hit',
        paid: true,
        units: { chars, billingUnits },
        estimatedCostRub: 0,
        videoId: req.videoId,
        requestHash: key,
      });
      return { file: hit.file, cached: true, costRub: 0, billingUnits, chars, cacheKey: key };
    }

    this.assertConfigured();
    const cost = estimateSpeechkitRequestRub(this.env, text);
    const reservation = await this.guard.reserve({
      provider: 'yandex-speechkit',
      operation: 'tts.synthesize',
      estimatedCostRub: cost,
      explicitApproval: req.allowPaid,
      idempotencyKey: key,
      allowDuplicate: req.allowDuplicate,
      videoId: req.videoId,
    });

    mkdirSync(this.cache.dir, { recursive: true });
    const tmpOut = path.join(this.cache.dir, `${key}.partial.mp3`);
    try {
      let outcome;
      try {
        outcome = await this.transport.synthesize({ text, voice, role, speed, outPath: tmpOut, timeoutMs: this.env.YANDEX_TTS_TIMEOUT_MS });
      } catch (e) {
        reservation.fail(e);
        throw e;
      }
      // Запрос выполнен — тарификация состоялась, даже если файл окажется непригодным.
      const units = { chars, billingUnits };
      let data: Buffer;
      try {
        data = readFileSync(tmpOut);
        if (data.length === 0) throw new CfError('SpeechKit вернул пустой аудиофайл', 'TTS_EMPTY_AUDIO');
      } catch (e) {
        reservation.settle(cost, units, `ответ получен, но аудио непригодно: ${(e as Error).message}`);
        throw e;
      }
      const file = this.cache.set(key, 'mp3', data, {
        voice,
        role,
        speed,
        format: TTS_FORMAT,
        loudness: TTS_LOUDNESS,
        chars,
        billingUnits,
        lengthMs: outcome.lengthMs ?? null,
        createdAt: new Date().toISOString(),
        transport: this.transport.name,
      });
      reservation.settle(cost, units);
      return { file, cached: false, costRub: cost, billingUnits, chars, cacheKey: key };
    } finally {
      rmSync(tmpOut, { force: true });
    }
  }

  /** План озвучки длинного текста: фрагменты, число запросов и стоимость (без вызова API). */
  planLong(text: string, opts: Pick<SynthesizeRequest, 'voice' | 'role' | 'speed'> = {}): LongSynthesisPlan {
    const clean = normalizeText(text);
    if (!clean) throw new CfError('пустой текст для озвучки', 'TTS_EMPTY');
    const totalChars = speechkitChars(clean);
    if (totalChars > this.env.YANDEX_TTS_MAX_TOTAL_CHARS) {
      throw new CfError(`текст ${totalChars} симв. длиннее общего лимита ${this.env.YANDEX_TTS_MAX_TOTAL_CHARS}`, 'TTS_TOO_LONG');
    }
    const estimatedSeconds = estimateSpeechSeconds(this.env, clean, opts.speed);
    if (estimatedSeconds > this.env.YANDEX_TTS_MAX_TOTAL_SECONDS) {
      throw new CfError(`оценочная длительность ${estimatedSeconds.toFixed(0)} с превышает ${this.env.YANDEX_TTS_MAX_TOTAL_SECONDS} с`, 'TTS_TOO_LONG');
    }
    const chunks = splitForSynthesis(clean, Math.floor(this.env.YANDEX_TTS_MAX_CHARS_PER_REQUEST));
    const uncached = chunks.filter((c) => !this.cache.get(this.cacheKeyFor({ ...opts, text: c }), 'mp3'));
    return {
      chunks,
      totalChars,
      requests: chunks.length,
      billingUnits: chunks.reduce((a, c) => a + speechkitBillingUnits(this.env, c), 0),
      costRub: estimateSpeechkitRequestsRub(this.env, uncached),
      estimatedSeconds,
    };
  }

  /** Озвучка длинного текста несколькими запросами с последующей склейкой. */
  async synthesizeLong(req: SynthesizeRequest): Promise<LongSynthesisResult> {
    const plan = this.planLong(req.text, req);
    if (plan.costRub > 0) {
      this.assertConfigured();
      const reason = this.guard.precheckTotal(plan.costRub, req.allowPaid);
      if (reason) throw new BudgetError(`${reason} (озвучка целиком: ${plan.requests} запр., ${plan.costRub.toFixed(2)} ₽)`);
    }
    const parts: SynthesizeResult[] = [];
    for (const chunk of plan.chunks) parts.push(await this.synthesize({ ...req, text: chunk }));

    let file = parts[0]!.file;
    if (parts.length > 1) {
      const joinedKey = stableHash({ v: 1, parts: parts.map((p) => p.cacheKey) });
      const existing = this.cache.get(`long-${joinedKey}`, 'mp3');
      if (existing) file = existing.file;
      else {
        const out = this.cache.paths(`long-${joinedKey}`, 'mp3');
        await concatMp3(
          parts.map((p) => p.file),
          out.data,
        );
        this.cache.set(`long-${joinedKey}`, 'mp3', readFileSync(out.data), {
          parts: parts.map((p) => p.cacheKey),
          createdAt: new Date().toISOString(),
        });
        file = out.data;
      }
    }
    const durationSec = await probeDurationSec(file);
    return { ...plan, file, parts, durationSec, paidRub: parts.reduce((a, p) => a + p.costRub, 0) };
  }

  /**
   * Проверка: ключи и импорт SDK. У SpeechKit нет бесплатного запроса для проверки ключа,
   * поэтому без --paid-test статус «требуется платный тест», а не «подключено».
   */
  async check(opts: { paidTest?: boolean } = {}): Promise<CheckResult> {
    const name = 'Yandex SpeechKit';
    const details: string[] = [
      `голос ${this.env.YANDEX_TTS_VOICE}, амплуа ${this.env.YANDEX_TTS_ROLE}, ${TTS_FORMAT}, ${TTS_LOUDNESS}`,
      `тариф: ${this.env.YANDEX_TTS_PRICE_RUB_PER_UNIT} ₽ за блок до ${this.env.YANDEX_TTS_UNIT_CHARS} симв. в каждом запросе`,
    ];
    const st = await this.transport.selftest();
    details.push(st.ok ? `SDK: ${this.transport.name} ${st.sdkVersion ?? ''} (Python ${st.python ?? '?'})` : `SDK недоступен: ${st.error}`);
    const missing = [
      !this.env.YANDEX_SPEECHKIT_API_KEY && 'YANDEX_SPEECHKIT_API_KEY',
      !this.env.YANDEX_FOLDER_ID && 'YANDEX_FOLDER_ID',
    ].filter(Boolean) as string[];
    if (missing.length) return result(name, 'NOT_CONFIGURED', 'offline', `не заданы: ${missing.join(', ')}`, details);
    if (!st.ok) return result(name, 'FAIL', 'offline', 'Python SDK не установлен', details);
    if (!opts.paidTest) {
      return result(
        name,
        'PAID_TEST_REQUIRED',
        'offline',
        'ключи заданы, SDK установлен; бесплатного проверочного запроса нет — требуется платный тест (1 запрос = 0,25 ₽)',
        details,
      );
    }
    try {
      const r = await this.synthesize({
        text: 'Геннадий на связи. Проверка озвучки.',
        allowPaid: true,
        allowDuplicate: true,
        videoId: 'cf01-healthcheck',
      });
      details.push(`файл: ${r.file}`, `стоимость: ${r.costRub.toFixed(2)} ₽ (${r.billingUnits} ед.)${r.cached ? ', из кеша — без оплаты' : ''}`);
      return r.cached
        ? result(name, 'PAID_TEST_REQUIRED', 'offline', 'ответ взят из кеша — API не вызывался; удалите data/cache/tts для повторного теста', details)
        : result(name, 'OK', 'real', 'тестовый синтез выполнен', details);
    } catch (e) {
      return result(name, 'FAIL', 'real', (e as Error).message, details);
    }
  }
}
