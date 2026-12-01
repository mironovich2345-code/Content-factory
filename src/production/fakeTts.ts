import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import type { SpeechKitTransport, SynthesisOutcome, SynthesisParams } from '../adapters/speechkit/transport.js';

const execFileP = promisify(execFile);
/** FFmpeg с жёстким тайм-аутом: зависание даёт ошибку с причиной, а не вечное ожидание. */
const run = (cmd: string, args: string[]) => execFileP(cmd, args, { timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });

/**
 * Тестовый транспорт синтеза (бесплатно, без сети): «речеподобный» MP3 — тон с модуляцией по слогам, длительность
 * по числу символов (≈ 14 симв./с, как у реальной озвучки) плюс случайный разброс ±10 % от хеша текста.
 * Используется в тестах и бесплатном сквозном прогоне производства. В Telegram и журнале помечается как тестовый.
 */
export class FakeTtsTransport implements SpeechKitTransport {
  readonly name = 'fake-tts';
  calls: SynthesisParams[] = [];

  async selftest() {
    return { ok: true, sdkVersion: 'fake' };
  }

  static durationFor(text: string): number {
    let h = 0;
    for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) % 1000;
    const jitter = 0.9 + (h / 1000) * 0.2;
    return Math.max(0.8, Math.round(([...text].length / 14) * jitter * 100) / 100);
  }

  async synthesize(p: SynthesisParams): Promise<SynthesisOutcome> {
    this.calls.push(p);
    const d = FakeTtsTransport.durationFor(p.text);
    // слоги ≈ 5 в секунду: огибающая |sin|, основной тон 120 Гц + форманты
    const expr = `0.5*abs(sin(2*PI*2.5*t))*(sin(2*PI*120*t)+0.5*sin(2*PI*240*t)+0.3*sin(2*PI*720*t))`;
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=48000:d=${d}`, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', p.outPath]);
    return { bytes: statSync(p.outPath).size, lengthMs: Math.round(d * 1000) };
  }
}
