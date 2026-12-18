import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../../config/env.js';
import { CfError, TimeoutError } from '../../core/errors.js';
import { redact } from '../../core/redact.js';
import type { SpeechKitTransport, SynthesisOutcome, SynthesisParams } from './transport.js';

/**
 * Транспорт через официальный Python SDK yandex-ai-studio-sdk (python/speechkit_worker.py).
 * Ключ передаётся дочернему процессу только через env, не через argv.
 */

export function defaultPythonBin(explicit?: string): string {
  if (explicit) return explicit;
  const venvWin = path.join(PROJECT_ROOT, 'python', '.venv', 'Scripts', 'python.exe');
  const venvNix = path.join(PROJECT_ROOT, 'python', '.venv', 'bin', 'python');
  if (process.platform === 'win32' && existsSync(venvWin)) return venvWin;
  if (existsSync(venvNix)) return venvNix;
  return process.platform === 'win32' ? 'python' : 'python3';
}

export class PythonSdkTransport implements SpeechKitTransport {
  readonly name = 'yandex-ai-studio-sdk (python)';
  private readonly worker = path.join(PROJECT_ROOT, 'python', 'speechkit_worker.py');

  constructor(
    private readonly opts: { pythonBin?: string; apiKey?: string; folderId?: string },
  ) {}

  private run(payload: Record<string, unknown>, timeoutMs: number, withSecrets = true): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const env: NodeJS.ProcessEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
      delete env.YANDEX_SPEECHKIT_API_KEY;
      delete env.YANDEX_FOLDER_ID;
      if (withSecrets && this.opts.apiKey) env.YANDEX_SPEECHKIT_API_KEY = this.opts.apiKey;
      if (withSecrets && this.opts.folderId) env.YANDEX_FOLDER_ID = this.opts.folderId;
      const child = spawn(defaultPythonBin(this.opts.pythonBin), ['-I', this.worker], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new TimeoutError('SpeechKit (python worker)', timeoutMs));
      }, timeoutMs);
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new CfError(`не удалось запустить Python: ${e.message}`, 'PYTHON_SPAWN'));
      });
      child.on('close', () => {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(out));
        } catch {
          reject(new CfError(`некорректный ответ воркера: ${redact((out + err).slice(0, 400))}`, 'PYTHON_BAD_OUTPUT'));
        }
      });
      child.stdin.end(JSON.stringify(payload));
    });
  }

  async selftest() {
    try {
      const r = await this.run({ cmd: 'selftest' }, 30_000, false);
      return {
        ok: r.ok === true,
        sdkVersion: r.sdk_version as string | undefined,
        python: r.python as string | undefined,
        error: r.error ? redact(String(r.error)) : undefined,
      };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async buildRequest(p: Omit<SynthesisParams, 'outPath' | 'timeoutMs'>): Promise<Record<string, unknown>> {
    // Ключ не передаётся: запрос собирается кодом SDK и перехватывается до сети.
    const r = await this.run({ cmd: 'build_request', text: p.text, model: p.model, voice: p.voice, role: p.role, speed: p.speed }, 30_000, false);
    if (r.ok !== true) throw new CfError(`SpeechKit: ${r.error_type ?? 'Error'}: ${redact(String(r.error ?? ''))}`, 'SPEECHKIT_ERROR');
    return r.request as Record<string, unknown>;
  }

  async synthesize(p: SynthesisParams): Promise<SynthesisOutcome> {
    const r = await this.run(
      {
        cmd: 'synthesize',
        text: p.text,
        model: p.model,
        voice: p.voice,
        role: p.role,
        speed: p.speed,
        out_path: p.outPath,
        timeout_s: Math.ceil(p.timeoutMs / 1000),
      },
      p.timeoutMs + 15_000,
    );
    if (r.ok !== true) {
      throw new CfError(`SpeechKit: ${r.error_type ?? 'Error'}: ${redact(String(r.error ?? ''))}`, 'SPEECHKIT_ERROR');
    }
    return { bytes: Number(r.bytes ?? 0), lengthMs: (r.length_ms as number | null) ?? null };
  }
}
