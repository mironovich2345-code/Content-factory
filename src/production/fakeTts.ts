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

  /** Отрезки «речи» и пауз: после .!?… — 0,32 с тишины, после ,:;— — 0,14 с (как у живого диктора). */
  static segments(text: string): { speech: number; pause: number }[] {
    const parts = text.split(/(?<=[.!?…,:;—])\s+/).filter(Boolean);
    const all = FakeTtsTransport.durationFor(text);
    const pauses = parts.map((p, i): number => {
      if (i === parts.length - 1) return 0;
      const end = p.trim().slice(-1);
      return /[.!?…]/.test(end) ? 0.32 : /[,:;—]/.test(end) ? 0.14 : 0;
    });
    // паузы входят в общий темп ≈ 14 симв./с (как у живого диктора), а не добавляются сверху
    const speechTotal = Math.max(all * 0.6, all - pauses.reduce((a, b) => a + b, 0));
    const chars = parts.reduce((a, p) => a + [...p].length, 0) || 1;
    return parts.map((p, i) => ({ speech: Math.max(0.2, (speechTotal * [...p].length) / chars), pause: pauses[i]! }));
  }

  async synthesize(p: SynthesisParams): Promise<SynthesisOutcome> {
    this.calls.push(p);
    const segs = FakeTtsTransport.segments(p.text);
    let t = 0;
    const gates: string[] = [];
    for (const s of segs) {
      gates.push(`between(t,${t.toFixed(3)},${(t + s.speech).toFixed(3)})`);
      t += s.speech + s.pause;
    }
    const d = Math.round(t * 100) / 100;
    // слоги ≈ 5 в секунду: огибающая без провалов в тишину (паузы — только между фразами), основной тон 120 Гц + форманты; вне «речи» — тишина
    const expr = `(${gates.join('+')})*0.5*(0.35+0.65*abs(sin(2*PI*2.5*t)))*(sin(2*PI*120*t)+0.5*sin(2*PI*240*t)+0.3*sin(2*PI*720*t))`;
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=48000:d=${d}`, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', p.outPath]);
    return { bytes: statSync(p.outPath).size, lengthMs: Math.round(d * 1000) };
  }
}
