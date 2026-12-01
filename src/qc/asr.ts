import type { EpisodeT } from '../video/engine/schema.js';
import { type Activity, lineWindows, WINDOW_SEC } from './audio.js';
import type { QcCheck, QcIssue } from './types.js';

/**
 * Распознавание фактической речи и сверка с утверждённым сценарием (CF-03.4).
 * Распознавание даёт ТРАНСКРИПЦИЮ с таймкодами слов: по ней видны пропуски, посторонние фразы, вероятные ошибки
 * произношения и сдвиг субтитров. Это не прослушивание: естественность интонаций транскрипция не оценивает.
 */

export interface Word {
  word: string;
  start: number;
  end: number;
}

export interface Recognizer {
  readonly name: string;
  /** Оценка стоимости, ₽ (NaN — неизвестна, запуск блокируется). */
  estimateRub(seconds: number): number;
  transcribe(o: { file: string; seconds: number; idempotencyKey: string; videoId?: string }): Promise<{ words: Word[]; costRub: number }>;
}

/**
 * Имитация распознавания для бесплатных тестов: слова сценария ставятся ТОЛЬКО туда, где в фактической дорожке
 * обнаружена речь (по окнам speechActivity), с её фактическим началом. Пропавшая озвучка даёт пустую транскрипцию,
 * сдвинутая — сдвинутые таймкоды. Можно добавить искажения (missing / extra / misheard) для проверки сверки.
 */
export class SimulatedRecognizer implements Recognizer {
  readonly name = 'simulated-asr';
  constructor(
    private readonly ep: EpisodeT,
    private readonly activity: Activity,
    private readonly distort: { missing?: string[]; extra?: { at: number; text: string }[]; misheard?: Record<string, string> } = {},
  ) {}
  estimateRub(): number {
    return 0;
  }
  async transcribe(): Promise<{ words: Word[]; costRub: number }> {
    const a = this.activity;
    const words: Word[] = [];
    for (const l of lineWindows(this.ep)) {
      const from = Math.max(0, Math.round((l.start - 0.8) / WINDOW_SEC));
      const to = Math.min(a.active.length, Math.round((l.end + 0.8) / WINDOW_SEC));
      const act = a.active.slice(from, to);
      if (act.filter(Boolean).length < Math.max(3, (l.end - l.start) / WINDOW_SEC * 0.3)) continue;
      // фактическое начало речи — первое активное окно не раньше 0,8 с до реплики
      const first = from + act.findIndex(Boolean);
      const start = first * WINDOW_SEC;
      const len = l.end - l.start;
      const ws = l.text.split(/\s+/).filter(Boolean);
      ws.forEach((w, i) => {
        const clean = w.replace(/[.,!?:;«»"—…]/g, '');
        if (!clean || this.distort.missing?.includes(clean.toLowerCase())) return;
        const s = start + (i / ws.length) * len;
        words.push({ word: this.distort.misheard?.[clean.toLowerCase()] ?? clean, start: s, end: s + len / ws.length });
      });
    }
    for (const e of this.distort.extra ?? []) e.text.split(/\s+/).forEach((w, i) => words.push({ word: w, start: e.at + i * 0.3, end: e.at + i * 0.3 + 0.3 }));
    return { words: words.sort((x, y) => x.start - y.start), costRub: 0 };
  }
}

const norm = (w: string) => w.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');

function lev(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

interface Expected {
  word: string;
  line: number;
  at: number;
}

/** Сверка транскрипции со сценарием: выравнивание слов (наибольшая общая подпоследовательность). */
export function compareTranscript(ep: EpisodeT, words: Word[], durationSec: number): { checks: QcCheck[]; issues: QcIssue[]; metrics: Record<string, number> } {
  const lines = lineWindows(ep);
  const exp: Expected[] = lines.flatMap((l, li) => l.text.split(/\s+/).map(norm).filter(Boolean).map((w, k, arr) => ({ word: w, line: li, at: l.start + (k / arr.length) * (l.end - l.start) })));
  const rec = words.map((w) => ({ ...w, n: norm(w.word) })).filter((w) => w.n);
  // LCS
  const n = exp.length;
  const m = rec.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = exp[i]!.word === rec[j]!.n ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const matchedExp = new Map<number, number>();
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (exp[i]!.word === rec[j]!.n) {
      matchedExp.set(i, j);
      i++;
      j++;
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) i++;
    else j++;
  }
  const matchedRec = new Set(matchedExp.values());
  const issues: QcIssue[] = [];
  const issue = (i: Omit<QcIssue, 'method'>) => issues.push({ ...i, method: 'ai-transcript' });
  const missingIdx = exp.map((_, i) => i).filter((i) => !matchedExp.has(i));
  const extraIdx = rec.map((_, j) => j).filter((j) => !matchedRec.has(j));
  // ошибки произношения: пропущенное слово сценария рядом с похожим «лишним» распознанным
  const usedExtra = new Set<number>();
  const misheard: { e: Expected; r: (typeof rec)[number] }[] = [];
  for (const i of missingIdx) {
    const e = exp[i]!;
    const cand = extraIdx.filter((j) => !usedExtra.has(j) && Math.abs(rec[j]!.start - e.at) < 2.5).map((j) => ({ j, d: lev(e.word, rec[j]!.n) / Math.max(e.word.length, rec[j]!.n.length) }));
    const best = cand.sort((a, b) => a.d - b.d)[0];
    if (best && best.d <= 0.5) {
      usedExtra.add(best.j);
      // то же слово рядом, но вне порядка выравнивания (перекрытие реплик) — это совпадение, а не ошибка
      if (best.d === 0) matchedExp.set(i, best.j);
      else misheard.push({ e, r: rec[best.j]! });
    }
  }
  const trulyMissing = missingIdx.filter((i) => !matchedExp.has(i) && !misheard.some((x) => x.e === exp[i]));
  // пропуски — группами по репликам
  const byLine = new Map<number, Expected[]>();
  for (const i of trulyMissing) (byLine.get(exp[i]!.line) ?? byLine.set(exp[i]!.line, []).get(exp[i]!.line)!).push(exp[i]!);
  for (const [li, ws] of byLine) {
    const all = lines[li]!.text.split(/\s+/).filter(Boolean).length;
    issue({ at: lines[li]!.start, until: lines[li]!.end, check: 'transcript', area: 'voice', severity: ws.length >= all * 0.6 ? 'major' : 'minor', problem: `в речи не распознаны слова: «${ws.map((w) => w.word).slice(0, 6).join(' ')}»${ws.length >= all * 0.6 ? ' (почти вся реплика)' : ''}`, fix: 'проверить озвучку реплики; при необходимости заменить слово или ударение (ре-синтез только этой реплики)' });
  }
  for (const x of misheard.slice(0, 6)) issue({ at: x.r.start, check: 'pronunciation', area: 'voice', severity: 'minor', problem: `возможна ошибка произношения: «${x.e.word}» распознано как «${x.r.word}»`, fix: 'проверить ударение и написание слова в тексте (например, «ё», числа словами)' });
  // посторонние фразы — подряд идущие лишние слова
  const extra = extraIdx.filter((j) => !usedExtra.has(j));
  for (let k = 0; k < extra.length; ) {
    let e = k;
    while (e + 1 < extra.length && extra[e + 1] === extra[e]! + 1) e++;
    const ws = extra.slice(k, e + 1).map((j) => rec[j]!);
    if (ws.length >= 2) issue({ at: ws[0]!.start, until: ws.at(-1)!.end, check: 'transcript', area: 'voice', severity: 'major', problem: `посторонняя фраза в речи: «${ws.map((w) => w.word).join(' ')}»`, fix: 'проверить склейку озвучки и сведение в этом месте' });
    k = e + 1;
  }
  const recall = n ? matchedExp.size / n : 0;
  // CTA: слова финального призыва распознаны
  const ctaLine = lines.findIndex((l) => l.cta);
  const ctaExp = exp.map((e, i) => ({ e, i })).filter((x) => x.e.line === ctaLine);
  const ctaRecall = ctaExp.length ? ctaExp.filter((x) => matchedExp.has(x.i)).length / ctaExp.length : 1;
  if (ctaLine >= 0 && ctaRecall < 0.7) issue({ at: lines[ctaLine]!.start, check: 'cta-transcript', area: 'voice', severity: 'critical', problem: `призыв в финале не распознан в речи (${Math.round(ctaRecall * 100)} % слов)`, fix: 'проверить озвучку и полноту финала' });
  // сдвиг субтитров по таймкодам первых слов реплик
  const offs: number[] = [];
  lines.forEach((l, li) => {
    const i = exp.findIndex((e) => e.line === li);
    const j = i >= 0 ? matchedExp.get(i) : undefined;
    if (j !== undefined) offs.push(rec[j]!.start - l.start);
  });
  const so = [...offs].sort((a, b) => a - b);
  const medianOffset = so.length ? so[Math.floor(so.length / 2)]! : 0;
  const ok = recall >= 0.85 && !issues.some((i) => i.severity !== 'minor');
  return {
    checks: [
      {
        id: 'transcript',
        title: 'Речь соответствует сценарию (распознавание)',
        method: 'ai-transcript',
        mandatory: true,
        status: ok ? 'passed' : 'failed',
        metrics: { recall: Math.round(recall * 100) / 100, expectedWords: n, recognizedWords: m, ctaRecall: Math.round(ctaRecall * 100) / 100, medianOffsetSec: Math.round(medianOffset * 100) / 100, durationSec },
      },
    ],
    issues,
    metrics: { recall, medianOffset, ctaRecall },
  };
}
