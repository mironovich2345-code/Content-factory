import { classifyVisionIssues, geometryBrief, measureSubtitles } from './geometryCheck.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import type { Env } from '../config/env.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { speechActivity, speechChecks, type Activity } from './audio.js';
import { compareTranscript, type Recognizer } from './asr.js';
import { extractFrames, ocrChecks, sampleTimes } from './frames.js';
import { technicalCheck } from './technical.js';
import { type FixArea, QC_CRITERIA_VERSION, type QcCheck, type QcIssue, type QcReport, type QcScores, type Verdict } from './types.js';
import { type VisionReviewer, VisionIncompleteError, VisionResponseError, retryTokens, visionPrompt } from './vision.js';

const execFileP = promisify(execFile);

/**
 * Независимый ИИ-редактор GENNADY 3.0 (CF-03.4): проверяет ФАКТИЧЕСКИЙ MP4 перед отправкой владельцу.
 *
 * Порядок: бесплатные проверки (FFprobe/FFmpeg, речь по дорожке, OCR) → при критической технической ошибке платный
 * анализ НЕ запускается → платные ИИ-проверки (выборка кадров, распознавание речи) только при включённом
 * QC_AI_ENABLED, известной цене, подтверждённой поддержке изображений и в пределах бюджета → вердикт.
 * Результат кешируется по sha256 файла, версии критериев и моделям: повторная проверка того же файла бесплатна.
 * Финальную приёмку по-прежнему делает владелец; автоматический цикл доработки выключен (QC_AUTO_REWORK).
 */

export interface QcBudget {
  remainingRub(): number;
  spend(rub: number): Promise<void>;
}

export interface QcInput {
  visualLayout?: string[];
  env: Env;
  file: string;
  sha256: string;
  /** Утверждённая раскадровка ПОСЛЕ синхронизации с озвучкой (тайминги реплик и сцен). */
  episode: EpisodeT;
  expectedSha256?: string;
  workDir: string;
  cacheDir: string;
  vision?: VisionReviewer;
  /** Распознавание речи; фабрика получает фактическую речевую активность (нужна имитации). */
  recognizer?: Recognizer | ((a: Activity) => Recognizer);
  budget?: QcBudget;
  videoId?: string;
  now?: () => Date;
  /** CF-07.2: начальный лимит выходных токенов ИИ-редактора (повторная проверка после остановки по лимиту); по умолчанию QC_MAX_OUTPUT_TOKENS. */
  visionMaxTokens?: number;
  /** CF-07.2: явный повтор владельцем — защита от двойной оплаты идентичного запроса снимается. */
  repeat?: boolean;
}

export function cacheKey(sha256: string, models: { vision?: string; asr?: string }, floor = 85): string {
  return createHash('sha256').update(JSON.stringify({ v: QC_CRITERIA_VERSION, sha256, models, ...(floor > 85 ? { floor } : {}) })).digest('hex').slice(0, 24);
}

/** minAccept — минимальная оценка допуска (CF-07: порог GPT-контроля QC_MIN_SCORE_FLOOR = 88; ниже 85 не бывает). */
export function verdictOf(checks: QcCheck[], issues: QcIssue[], score: number | undefined, minAccept = 85): Verdict {
  if (issues.some((i) => i.severity === 'critical')) return 'blocked';
  if (checks.some((c) => c.mandatory && (c.status === 'not_run' || c.status === 'skipped')) || score === undefined) return 'incomplete';
  if (score < 70) return 'reject';
  if (score < Math.max(85, minAccept) || checks.some((c) => c.mandatory && c.status === 'failed') || issues.some((i) => i.severity === 'major')) return 'rework';
  return 'accept';
}

export function reworkPlan(issues: QcIssue[]): Record<FixArea, string[]> {
  const plan: Record<FixArea, string[]> = { script: [], visual: [], voice: [], edit: [] };
  const order = { critical: 0, major: 1, minor: 2 } as const;
  for (const i of [...issues].sort((a, b) => order[a.severity] - order[b.severity] || (a.at ?? 0) - (b.at ?? 0))) {
    plan[i.area].push(`${i.at !== undefined ? `${fmtTc(i.at)} — ` : ''}${i.problem} → ${i.fix}`);
  }
  return plan;
}

export const fmtTc = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export async function runQc(q: QcInput): Promise<QcReport> {
  const env = q.env;
  const now = q.now ?? (() => new Date());
  const visionOn = !!q.vision && env.QC_AI_ENABLED && env.QC_VISION_CONFIRMED;
  const asrOn = !!q.recognizer && env.QC_AI_ENABLED;
  const recName = typeof q.recognizer === 'function' ? 'simulated-asr' : q.recognizer?.name;
  const models = { ...(visionOn ? { vision: q.vision!.name } : {}), ...(asrOn ? { asr: recName } : {}) };
  mkdirSync(q.cacheDir, { recursive: true });
  const cached = path.join(q.cacheDir, `${cacheKey(q.sha256, models, env.QC_MIN_SCORE_FLOOR)}-${createHash('sha256').update(JSON.stringify([q.visualLayout ?? null, env.QC_FRAMES_MAX])).digest('hex').slice(0, 12)}.json`);
  const complete = (r: QcReport) => r.verdict !== 'incomplete' && !r.checks.some((c) => c.mandatory && (c.status === 'not_run' || c.status === 'skipped'));
  if (existsSync(cached)) {
    const r = JSON.parse(readFileSync(cached, 'utf8')) as QcReport;
    if (complete(r)) return { ...r, costRub: 0, notes: [...r.notes, 'результат взят из кеша проверки (тот же файл, критерии и модели) — без оплаты'] };
  }
  mkdirSync(q.workDir, { recursive: true });
  const checks: QcCheck[] = [];
  const issues: QcIssue[] = [];
  const notes: string[] = [];
  let cost = 0;

  // 1. техника (бесплатно)
  const tech = await technicalCheck(q.file, q.sha256, q.episode, { expectedSha256: q.expectedSha256 });
  checks.push(...tech.checks);
  issues.push(...tech.issues);
  const dur = tech.info.durationSec;

  // 2. речь по фактической дорожке (бесплатно)
  let activity: Activity | undefined;
  if (tech.info.hasAudio) {
    activity = await speechActivity(q.file, path.join(q.workDir, 'speech.raw'));
    const sp = speechChecks(activity, q.episode, dur);
    checks.push(...sp.checks);
    issues.push(...sp.issues);
  }

  const layout = q.visualLayout ?? [];
  if (q.visualLayout !== undefined) checks.push({ id: 'visual-layout', title: 'Геометрия финальной раскадровки', method: 'instrumental', mandatory: true,
    status: q.visualLayout === undefined ? 'not_run' : layout.length ? 'failed' : 'passed' });
  for (const problem of layout) issues.push({ check: 'visual-layout', severity: 'critical', area: 'visual',
    method: 'instrumental', problem, fix: 'переразместить элементы перед повторным рендером' });

  // 3. выборка кадров и OCR (бесплатно)
  const times = tech.info.hasVideo ? sampleTimes(q.episode, dur, tech.freezes, env.QC_FRAMES_MAX) : [];
  const frames = times.length ? await extractFrames(q.file, times, path.join(q.workDir, 'frames')) : [];
  const ocr = await ocrChecks(frames);
  checks.push(ocr.check);
  issues.push(...ocr.issues);

  const critical = issues.some((i) => i.severity === 'critical');
  const skipReason = 'найдена критическая техническая ошибка — платный ИИ-анализ не запускался';

  // 4. распознавание речи (платно)
  let transcript: string | undefined;
  const asrCheck = (status: QcCheck['status'], reason?: string): QcCheck => ({ id: 'transcript', title: 'Речь соответствует сценарию (распознавание)', method: 'ai-transcript', mandatory: true, status, reason });
  if (critical) checks.push(asrCheck('skipped', skipReason));
  else if (!asrOn) checks.push(asrCheck('not_run', q.recognizer ? 'ИИ-проверки выключены (QC_AI_ENABLED=false)' : 'распознавание речи не подключено (QC_ASR_PROVIDER=none)'));
  else {
    const rec = typeof q.recognizer === 'function' ? q.recognizer(activity!) : q.recognizer!;
    const asrKey = createHash('sha256').update(JSON.stringify([q.sha256, rec.name, 'ru-word-v1'])).digest('hex');
    const asrFile = path.join(q.cacheDir, `asr-${asrKey}.json`);
    const words = existsSync(asrFile) ? JSON.parse(readFileSync(asrFile, 'utf8')) as Awaited<ReturnType<Recognizer['transcribe']>>['words'] : undefined;
    const est = words ? 0 : rec.estimateRub(dur);
    const left = q.budget?.remainingRub() ?? env.QC_BUDGET_RUB;
    if (!Number.isFinite(est)) checks.push(asrCheck('not_run', 'цена распознавания неизвестна (QC_ASR_USD_PER_MIN) — неизвестная цена не считается нулевой'));
    else if (est > Math.min(left, env.QC_BUDGET_RUB) + 1e-9) checks.push(asrCheck('not_run', `оценка ${est.toFixed(2)} ₽ больше бюджета проверки`));
    else {
      let r = { words: words ?? [], costRub: 0 };
      if (!words) {
        const mp3 = path.join(q.workDir, 'speech.mp3');
        await execFileP('ffmpeg', ['-v', 'error', '-y', '-i', q.file, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', mp3], { timeout: 120_000 });
        r = await rec.transcribe({ file: mp3, seconds: dur, idempotencyKey: `qc-asr-${q.sha256}`, videoId: q.videoId });
        writeFileSync(`${asrFile}.tmp`, JSON.stringify(r.words));
        renameSync(`${asrFile}.tmp`, asrFile);
        cost += r.costRub;
        if (r.costRub > 0) await q.budget?.spend(r.costRub);
      }
      transcript = r.words.map((w) => w.word).join(' ');
      const c = compareTranscript(q.episode, r.words, dur);
      checks.push(...c.checks.map((x) => ({ ...x, costRub: r.costRub })));
      issues.push(...c.issues);
    }
  }
  // естественность интонаций аудиомоделью — не подключена: честно отмечаем, не выдаём транскрипцию за прослушивание
  checks.push({ id: 'intonation', title: 'Естественность интонаций (аудиомодель)', method: 'ai-transcript', mandatory: false, status: 'not_run', reason: 'аудиомодель не подключена; транскрипция не оценивает интонации — решение о подключении после проверки тарифа и качества' });

  // 5. ИИ-редактор по выборке кадров (платно)
  let scores: QcScores | undefined;
  const visCheck = (status: QcCheck['status'], reason?: string, costRub?: number): QcCheck => ({ id: 'vision', title: `Визуальная и редакторская оценка (выборка ${frames.length} кадров)`, method: 'ai-frames', mandatory: true, status, reason, ...(costRub !== undefined ? { costRub } : {}) });
  if (critical) checks.push(visCheck('skipped', skipReason));
  else if (!q.vision) checks.push(visCheck('not_run', 'ИИ-редактор не подключён'));
  else if (!env.QC_AI_ENABLED) checks.push(visCheck('not_run', 'ИИ-проверки выключены (QC_AI_ENABLED=false)'));
  else if (!env.QC_VISION_CONFIRMED) checks.push(visCheck('not_run', 'поддержка изображений моделью не подтверждена (QC_VISION_CONFIRMED=false)'));
  else {
    const meas = measureSubtitles(q.episode, frames.map((f) => f.t));
    const input = { frames, episode: q.episode, transcript, instrumental: issues, geometry: geometryBrief(meas) };
    const promptLen = visionPrompt(input).length;
    let limit = q.visionMaxTokens ?? env.QC_MAX_OUTPUT_TOKENS;
    const est = q.vision.estimateRub(frames.length, promptLen, limit);
    const room = () => Math.min(q.budget?.remainingRub() ?? env.QC_BUDGET_RUB, env.QC_BUDGET_RUB - cost);
    if (!Number.isFinite(est)) checks.push(visCheck('not_run', 'цена анализа кадров неизвестна (тариф модели или QC_IMAGE_INPUT_TOKENS) — неизвестная цена не считается нулевой'));
    else if (est > room() + 1e-9) checks.push(visCheck('not_run', `оценка ${est.toFixed(2)} ₽ (лимит ответа ${limit} токенов) больше остатка бюджета проверки ${room().toFixed(2)} ₽`));
    else {
      let r: Awaited<ReturnType<typeof q.vision.review>> | undefined;
      let visionCost = 0;
      let retried = false;
      for (let attempt = 1; attempt <= 2 && !r; attempt++) {
        try {
          r = await q.vision.review(input, { videoId: q.videoId, maxOutputTokens: limit, repeat: q.repeat || attempt > 1 });
        } catch (e) {
          if (!(e instanceof VisionResponseError)) throw e;
          cost += e.costRub;
          visionCost += e.costRub;
          if (e.costRub > 0) await q.budget?.spend(e.costRub);
          if (e instanceof VisionIncompleteError) {
            // Остановка по лимиту токенов: одна контролируемая повторная проверка с увеличенным лимитом, если позволяет бюджет.
            let why = '';
            if (e.byTokens && attempt === 1) {
              const next = retryTokens(limit);
              const estNext = q.vision.estimateRub(frames.length, promptLen, next);
              if (next > limit && Number.isFinite(estNext) && estNext <= room() + 1e-9) {
                notes.push(`ИИ-проверка остановлена по лимиту ${limit} токенов (оплачено ${e.costRub.toFixed(2)} ₽); повтор с лимитом ${next}`);
                limit = next;
                retried = true;
                continue;
              }
              why = `; повтор с лимитом ${next} не выполнен: ${next <= limit ? 'достигнут предел лимита' : `оценка ${Number.isFinite(estNext) ? estNext.toFixed(2) + ' ₽' : 'неизвестна'} больше остатка бюджета ${room().toFixed(2)} ₽`}`;
            }
            const c = visCheck('not_run', `${e.message}${retried ? '; повтор с увеличенным лимитом тоже остановлен' : ''}${why}`, visionCost);
            c.stop = { ...e.stop, retried };
            checks.push(c);
            break;
          }
          checks.push(visCheck('failed', e.message, visionCost));
          issues.push({ check: 'vision:invalid_response', area: 'edit', severity: 'major', problem: e.message, fix: 'повторить ИИ-проверку: ответ не принят как результат', method: 'ai-frames' });
          break;
        }
      }
      if (r) {
        cost += r.costRub;
        visionCost += r.costRub;
        if (r.costRub > 0) await q.budget?.spend(r.costRub);
        scores = r.scores;
        issues.push(...classifyVisionIssues(r.issues, meas));
        checks.push(visCheck(r.issues.some((i) => i.severity !== 'minor') ? 'failed' : 'passed', undefined, visionCost));
        notes.push(`ИИ-редактор видел ${frames.length} кадров выборки, а не непрерывное видео: ${r.summary}`);
      }
    }
  }
  const score = scores ? Object.values(scores).reduce((a, b) => a + b, 0) : undefined;
  const verdict = verdictOf(checks, issues, score, q.env.QC_MIN_SCORE_FLOOR);
  if (!transcript) notes.push('Распознавание речи не выполнялось — речь проверена инструментально (где звучит голос), без сверки слов.');
  const report: QcReport = {
    version: QC_CRITERIA_VERSION,
    sha256: q.sha256,
    durationSec: Math.round(dur * 100) / 100,
    verdict,
    ...(score !== undefined ? { score, scores } : {}),
    checks,
    issues: issues.sort((a, b) => (a.at ?? 0) - (b.at ?? 0)),
    framesSent: visionOn && scores ? frames.map((f) => f.t) : [],
    costRub: Math.round(cost * 100) / 100,
    models,
    createdAt: now().toISOString(),
    notes,
    rework: reworkPlan(issues),
  };
  if (complete(report)) {
    const tmp = `${cached}.tmp`;
    writeFileSync(tmp, JSON.stringify(report, null, 2));
    renameSync(tmp, cached);
  }
  return report;
}
