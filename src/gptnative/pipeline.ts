import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Env } from '../config/env.js';
import { modelFor } from '../adapters/openaiModels.js';
import { extractFrames, jpegDataUrl } from '../qc/frames.js';
import { buildVoiceTrack } from '../production/mix.js';
import { safeZoneBrief } from '../video/engine/safeZones.js';
import { ExperimentBudget, MAX_FIX_ITERATIONS, planCosts, worstCaseRub, type CostPlan } from './budget.js';
import { CRITIC_INSTRUCTIONS, DIRECTOR_INSTRUCTIONS, EDITOR_INSTRUCTIONS, criticInput, directorInput, editorInput } from './prompts.js';
import { CRITIQUE_JSON_SCHEMA, CritiqueSchema, SCENE_PACKAGE_JSON_SCHEMA, ScenePackageSchema, type Critique, type Materials, type SceneDef } from './types.js';
import { validateComponent } from './validate.js';

const execFileP = promisify(execFile);

export interface LlmCall { task: 'native' | 'native_aux'; instructions: string; input: string; images?: string[]; jsonSchema: { name: string; schema: Record<string, unknown> }; maxOutputTokens: number; operation: string }
export interface LlmResult { text: string; costRub: number; inputTokens?: number; outputTokens?: number; reasoningTokens?: number }
export interface Llm { generate(c: LlmCall): Promise<LlmResult> }

export interface RenderPort {
  stills(m: Materials, scenes: SceneDef[], frames: { frame: number; name: string }[]): Promise<{ ok: boolean; files: string[]; error?: string }>;
  video(m: Materials, scenes: SceneDef[], out: string): Promise<{ ok: boolean; error?: string }>;
}

export interface VersionRecord { v: number; kind: 'director' | 'fix'; scenes: SceneDef[]; critique?: Critique; stage: 'preview' | 'final'; video?: string; note?: string }
export interface ExperimentResult {
  accepted: boolean;
  verdict: string;
  best?: { v: number; file?: string; score?: number };
  versions: Omit<VersionRecord, 'scenes'>[];
  spentRub: number;
  capRub: number;
  calls: ExperimentBudget['log'];
  stoppedBecause?: string;
  plan: CostPlan;
  notes: string[];
}

export interface RunOptions {
  env: Env;
  materials: Materials;
  llm: Llm;
  render: RenderPort;
  outDir: string;
  budget: ExperimentBudget;
  /** Корень каталога материалов (для озвучки). */
  materialsDir?: string;
  referenceImage?: string;
  log?: (s: string) => void;
}

const scenePick = (scenes: SceneDef[], ids: string[]) => scenes.filter((s) => ids.includes(s.id));
const blocking = (d: Critique['defects'][number]) => d.severity !== 'minor';

/** Покрытие и тайминги: сцены подряд, без разрывов, от 0 до totalSec; тексты — из материалов. Исправляется бесплатно, без запроса. */
export function normalizeScenes(m: Materials, scenes: SceneDef[]): { scenes: SceneDef[]; notes: string[] } {
  const notes: string[] = [];
  const sorted = [...scenes].sort((a, b) => a.startSec - b.startSec);
  const out = sorted.map((s, i) => {
    const start = i === 0 ? 0 : sorted[i - 1]!.startSec + sorted[i - 1]!.durationSec;
    const end = i + 1 < sorted.length ? sorted[i + 1]!.startSec : m.totalSec;
    const dur = Math.max(0.5, Math.round((end - start) * 1000) / 1000);
    if (Math.abs(start - s.startSec) > 0.02 || Math.abs(dur - s.durationSec) > 0.02) notes.push(`${s.id}: тайминг ${s.startSec.toFixed(2)}+${s.durationSec.toFixed(2)} → ${start.toFixed(2)}+${dur.toFixed(2)}`);
    return { ...s, startSec: Math.round(start * 1000) / 1000, durationSec: dur };
  });
  return { scenes: out, notes };
}

export function framesFor(m: Materials, scenes: SceneDef[]): { frame: number; name: string; t: number; sceneId: string }[] {
  const out: { frame: number; name: string; t: number; sceneId: string }[] = [];
  for (const s of scenes) {
    const marks = s.durationSec > 5 ? [0.3, 0.75] : [0.55];
    for (const k of marks) {
      const t = Math.min(m.totalSec - 0.05, s.startSec + s.durationSec * k);
      out.push({ frame: Math.round(t * m.fps), name: `${s.id}-${Math.round(k * 100)}`, t, sceneId: s.id });
    }
  }
  return out;
}

export async function pngToDataUrl(png: string): Promise<string> {
  const jpg = png.replace(/\.png$/, '.jpg');
  if (!existsSync(jpg)) await execFileP('ffmpeg', ['-v', 'error', '-y', '-i', png, '-vf', 'scale=540:-2', '-q:v', '5', jpg], { timeout: 60_000 });
  return `data:image/jpeg;base64,${readFileSync(jpg).toString('base64')}`;
}

export async function runExperiment(o: RunOptions): Promise<ExperimentResult> {
  const { env, materials: m, llm, render, budget } = o;
  const log = o.log ?? (() => {});
  mkdirSync(o.outDir, { recursive: true });
  const notes: string[] = [];
  const directorIn = directorInput(m, o.referenceImage ? 'К запросу приложено изображение: лист персонажей библиотеки (ориентир стиля).' : undefined);
  const transcript = m.lines.map((l) => l.text).join(' ');
  const geometry = safeZoneBrief();
  const plan = planCosts(env, {
    directorInTokens: Math.ceil((DIRECTOR_INSTRUCTIONS.length + directorIn.length + JSON.stringify(SCENE_PACKAGE_JSON_SCHEMA).length) / 2) + (o.referenceImage ? 200 : 0),
    editorInTokens: Math.ceil(EDITOR_INSTRUCTIONS.length / 2) + 4000,
    criticInTokens: Math.ceil((CRITIC_INSTRUCTIONS.length + criticInput(m, [], transcript, geometry).length) / 2) + 400,
    imagesPerCritic: 14, imageTokens: env.QC_IMAGE_INPUT_TOKENS ?? 300, nScenes: Math.max(6, Math.round(m.totalSec / 5)),
  });
  notes.push(...plan.notes);
  const animTask = 'native' as const; // режиссёр и редактор — всегда Astra; подмены нет
  const versions: VersionRecord[] = [];
  const result = (extra: Partial<ExperimentResult>): ExperimentResult => {
    const scored = versions.filter((v) => v.critique && v.stage === 'final');
    const accepted = scored.filter((v) => v.critique!.verdict === 'accept' && v.critique!.score >= 88 && !v.critique!.defects.some(blocking));
    const bestV = (accepted.length ? accepted : scored).sort((a, b) => b.critique!.score - a.critique!.score)[0];
    const ok = accepted.length > 0;
    return {
      accepted: ok, verdict: ok ? 'accepted' : bestV ? 'not_accepted' : 'no_result',
      ...(bestV ? { best: { v: bestV.v, file: bestV.video, score: bestV.critique!.score } } : {}),
      versions: versions.map(({ scenes: _s, ...r }) => r), spentRub: budget.spent, capRub: budget.cap, calls: budget.log, plan, notes, ...extra,
    };
  };
  const stop = (why: string): ExperimentResult => { log(`СТОП: ${why}`); return result({ stoppedBecause: why }); };
  if (!plan.fits || !Number.isFinite(plan.worstTotalRub)) return stop(`смета: Astra не укладывается в потолок ${budget.cap} ₽ или цена неизвестна — платных запросов нет; решение о другой конфигурации — за владельцем`);

  const call = async (c: LlmCall, worstChars: number, imageTokens: number, reserveAfter = 0): Promise<LlmResult | string> => {
    const model = modelFor(env, c.task);
    const worst = worstCaseRub(env, model, worstChars, c.maxOutputTokens, imageTokens);
    if (!budget.canAfford(worst, reserveAfter)) return `бюджет: запрос «${c.operation}» (${model}) в худшем случае ${Number.isFinite(worst) ? worst.toFixed(2) + ' ₽' : 'цена неизвестна'}, остаток ${budget.remaining().toFixed(2)} ₽ из ${budget.cap} ₽`;
    try {
      const r = await llm.generate(c);
      budget.add(c.operation, r.costRub, { model, inTok: r.inputTokens, outTok: r.outputTokens, reasoningTok: r.reasoningTokens });
      return r;
    } catch (e) {
      const cost = (e as { costRub?: number }).costRub;
      if (typeof cost === 'number') budget.add(`${c.operation} (ошибка)`, cost, { model });
      return `запрос «${c.operation}» не удался: ${(e as Error).message.slice(0, 200)}`;
    }
  };

  const criticWorstReserve = (n: number) => worstCaseRub(env, modelFor(env, 'native_aux'), CRITIC_INSTRUCTIONS.length + 3000, plan.criticOutCap, 14 * (env.QC_IMAGE_INPUT_TOKENS ?? 300)) * n;

  // 1) режиссёр
  const images0 = o.referenceImage ? [o.referenceImage] : undefined;
  const d = await call({ task: animTask, instructions: DIRECTOR_INSTRUCTIONS, input: directorIn, images: images0, jsonSchema: { name: 'scene_package', schema: SCENE_PACKAGE_JSON_SCHEMA }, maxOutputTokens: plan.directorOutCap, operation: 'cf09.director' },
    DIRECTOR_INSTRUCTIONS.length + directorIn.length + 6000, o.referenceImage ? 300 : 0, criticWorstReserve(1));
  if (typeof d === 'string') return stop(d);
  let pkg;
  try { pkg = ScenePackageSchema.parse(JSON.parse(d.text)); } catch (e) { return stop(`ответ режиссёра не разобран (оплачено ${d.costRub.toFixed(2)} ₽): ${(e as Error).message.slice(0, 150)}`); }
  const norm = normalizeScenes(m, pkg.scenes);
  let scenes = norm.scenes;
  notes.push(...norm.notes.map((n) => `нормализация: ${n}`));
  let v = 1;
  versions.push({ v, kind: 'director', scenes, stage: 'preview' });
  let iterations = 0;

  const astErrors = (ss: SceneDef[]): Record<string, string[]> => {
    const r: Record<string, string[]> = {};
    for (const s of ss) { const x = validateComponent(s.component); if (!x.ok) r[s.id] = x.errors; }
    return r;
  };
  const fix = async (ids: string[], defects: Critique['defects'], extra: Record<string, string[]>): Promise<string | undefined> => {
    const problem = scenePick(scenes, ids);
    if (!problem.length) return 'нет сцен для исправления';
    const input = editorInput(m, problem, defects, extra);
    const r = await call({ task: animTask, instructions: EDITOR_INSTRUCTIONS, input, jsonSchema: { name: 'scene_package', schema: SCENE_PACKAGE_JSON_SCHEMA }, maxOutputTokens: plan.editorOutCap, operation: `cf09.fix${iterations + 1}` },
      EDITOR_INSTRUCTIONS.length + input.length, 0, criticWorstReserve(1));
    if (typeof r === 'string') return r;
    iterations++;
    try {
      const back = ScenePackageSchema.parse(JSON.parse(r.text));
      const known = new Map(scenes.map((s) => [s.id, s]));
      scenes = scenes.map((s) => {
        const n = back.scenes.find((x) => x.id === s.id);
        // таймингам и тексту доверяем только материалам: берём из исходной сцены
        return n && ids.includes(s.id) ? { ...n, startSec: s.startSec, durationSec: s.durationSec, text: known.get(s.id)!.text } : s;
      });
      v++;
      versions.push({ v, kind: 'fix', scenes, stage: 'preview', note: `исправлены сцены: ${ids.join(', ')}` });
    } catch (e) {
      return `ответ редактора не разобран (оплачено ${r.costRub.toFixed(2)} ₽): ${(e as Error).message.slice(0, 120)}`;
    }
    return undefined;
  };

  const critique = async (frames: { dataUrl: string; t: number; sceneId: string }[]): Promise<Critique | string> => {
    const input = criticInput(m, frames, transcript, geometry);
    const r = await call({ task: 'native_aux', instructions: CRITIC_INSTRUCTIONS, input, images: frames.map((f) => f.dataUrl), jsonSchema: { name: 'critique', schema: CRITIQUE_JSON_SCHEMA }, maxOutputTokens: plan.criticOutCap, operation: 'cf09.critic' },
      CRITIC_INSTRUCTIONS.length + input.length, frames.length * (env.QC_IMAGE_INPUT_TOKENS ?? 300));
    if (typeof r === 'string') return r;
    try { return CritiqueSchema.parse(JSON.parse(r.text)); } catch (e) { return `ответ критика не разобран: ${(e as Error).message.slice(0, 120)}`; }
  };

  // 2) предварительная проверка: AST → контрольные кадры → критик (до полного рендера)
  const previewDir = path.join(o.outDir, 'preview');
  for (let round = 0; round <= MAX_FIX_ITERATIONS; round++) {
    const errs = astErrors(scenes);
    let defects: Critique['defects'] = [];
    let renderErrs: Record<string, string[]> = { ...errs };
    if (!Object.keys(errs).length) {
      const fr = framesFor(m, scenes);
      const st = await render.stills(m, scenes, fr);
      if (!st.ok) renderErrs = { [scenes[0]!.id]: [`рендер контрольных кадров не удался: ${st.error?.slice(-400) ?? '?'}`] };
      else {
        const frames = await Promise.all(fr.map(async (f, i) => ({ dataUrl: await pngToDataUrl(st.files[i]!), t: f.t, sceneId: f.sceneId })));
        mkdirSync(previewDir, { recursive: true });
        writeFileSync(path.join(previewDir, `v${v}.json`), JSON.stringify(fr.map((f, i) => ({ ...f, file: st.files[i] }))));
        const c = await critique(frames);
        if (typeof c === 'string') { notes.push(`предпросмотр: критик недоступен — ${c}`); break; }
        versions[versions.length - 1]!.critique = c;
        defects = c.defects.filter(blocking);
        if (!defects.length) break;
      }
    }
    const bad = [...new Set([...defects.map((x) => x.sceneId), ...Object.keys(renderErrs)])];
    if (!bad.length) break;
    if (iterations >= MAX_FIX_ITERATIONS) { notes.push('предпросмотр: дефекты остались, исчерпаны доработки'); break; }
    const why = await fix(bad, defects, renderErrs);
    if (why) { notes.push(`предпросмотр: доработка не выполнена — ${why}`); break; }
  }
  if (Object.keys(astErrors(scenes)).length) return stop(`код сцен не прошёл проверку: ${Object.entries(astErrors(scenes)).map(([k, e]) => `${k}: ${e[0]}`).join('; ')}`);

  // 3) полный рендер + озвучка → кадры итогового MP4 → критик → при необходимости доработка и повтор
  const buildFinal = async (): Promise<{ file?: string; error?: string }> => {
    const raw = path.join(o.outDir, `v${v}-silent.mp4`);
    const r = await render.video(m, scenes, raw);
    if (!r.ok) return { error: r.error?.slice(-500) ?? 'рендер не удался' };
    const final = path.join(o.outDir, `v${v}.mp4`);
    const voices = m.lines.filter((l) => l.audio && o.materialsDir && existsSync(path.join(o.materialsDir, l.audio))).map((l) => ({ file: path.join(o.materialsDir!, l.audio!), atSec: l.startSec }));
    if (voices.length) {
      const track = await buildVoiceTrack(voices, m.totalSec, path.join(o.outDir, `voice-v${v}`));
      await execFileP('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-i', track, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', final], { timeout: 120_000 });
    } else {
      await execFileP('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-c', 'copy', final], { timeout: 60_000 });
      notes.push('озвучка не подмешана (нет аудиофайлов в материалах): MP4 без звука');
    }
    return { file: final };
  };

  for (let guard = 0; guard < 4; guard++) {
    const built = await buildFinal();
    if (!built.file) {
      if (iterations >= MAX_FIX_ITERATIONS) return stop(`полный рендер не удался: ${built.error}`);
      const why = await fix([scenes[0]!.id], [], { [scenes[0]!.id]: [`полный рендер не удался: ${built.error}`] });
      if (why) return stop(`полный рендер не удался и доработка невозможна: ${why}`);
      continue;
    }
    const times = framesFor(m, scenes).map((f) => ({ t: f.t, reason: f.sceneId }));
    const fs = await extractFrames(built.file, times, path.join(o.outDir, `frames-v${v}`));
    const c = await critique(fs.map((f, i) => ({ dataUrl: jpegDataUrl(f), t: f.t, sceneId: times[i]!.reason })));
    const rec = versions[versions.length - 1]!;
    rec.stage = 'final';
    rec.video = built.file;
    if (typeof c === 'string') { notes.push(`итоговая проверка недоступна — ${c}`); return result({ stoppedBecause: c }); }
    rec.critique = c;
    const defects = c.defects.filter(blocking);
    const ok = c.verdict === 'accept' && c.score >= 88 && !defects.length;
    log(`v${v}: оценка ${c.score}, ${ok ? 'допуск' : `${defects.length} дефектов`}, потрачено ${budget.spent.toFixed(2)} ₽`);
    if (ok) return result({});
    if (iterations >= MAX_FIX_ITERATIONS) { notes.push('итог: доработки исчерпаны'); return result({ stoppedBecause: 'исчерпаны две доработки' }); }
    const why = await fix([...new Set(defects.map((x) => x.sceneId))], defects, {});
    if (why) return result({ stoppedBecause: why });
  }
  return result({ stoppedBecause: 'превышено число циклов сборки' });
}
