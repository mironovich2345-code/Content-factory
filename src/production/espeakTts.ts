import { execFile } from 'node:child_process';
import { statSync, unlinkSync } from 'node:fs';
import { promisify } from 'node:util';
import type { SpeechKitTransport, SynthesisOutcome, SynthesisParams } from '../adapters/speechkit/transport.js';
import { probeDurationSec } from '../core/audio.js';

const execFileP = promisify(execFile);

/**
 * Локальный бесплатный синтез espeak-ng (открытое ПО, без сети) — ТОЛЬКО для демонстрационного прогона разработчика:
 * настоящие слова и паузы позволяют проверить выравнивание субтитров и визуала без оплаты SpeechKit.
 * Звучит роботизированно; в производстве и в боте не используется.
 */
export class EspeakTtsTransport implements SpeechKitTransport {
  readonly name = 'espeak-local';
  calls: SynthesisParams[] = [];

  async selftest() {
    return { ok: true, sdkVersion: 'espeak-ng' };
  }

  async synthesize(p: SynthesisParams): Promise<SynthesisOutcome> {
    this.calls.push(p);
    const wav = `${p.outPath}.espeak.wav`;
    await execFileP('espeak-ng', ['-v', 'ru', '-s', '165', '-p', '35', '-g', '4', '-w', wav, p.text], { timeout: 60_000 });
    await execFileP('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-ar', '48000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', p.outPath], { timeout: 60_000 });
    unlinkSync(wav);
    const d = (await probeDurationSec(p.outPath)) ?? 1;
    return { bytes: statSync(p.outPath).size, lengthMs: Math.round(d * 1000) };
  }
}
