import {prepareOverlays} from '../../r3/prepare.js';
import {FrameAudit,jointQC} from '../../r3/qc.js';
import {readJson} from '../../r2/mg/read-json.js';
// Рендер сцены cf-scene/1: озвучка (RHVoice или espeak-ng, локально и бесплатно) → тайминг слов → привязки "@слово" →
// виземы → Remotion (9:16) → сведение речи и шумов (ffmpeg). Без платных запросов.
//   npx tsx r1/scripts/scene.ts <scene.json> <out-dir> [stills: t1,t2,...] [--universe <выход импорта>]
// С --universe: "environment": "@id" берётся из universe.json, предметы {"from": "<id>", …} — из каталога,
// персонажи — из <выход>/characters, картинки — из <выход>/public (publicDir бандла).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { SceneSchema, estimateWords, resolveCues } from '../engine/scene.js';
import { visemesFromAudio } from '../engine/lipsync.js';

const argv = process.argv.slice(2); const ui = argv.indexOf('--universe'); const UNI = ui >= 0 ? path.resolve(argv.splice(ui, 2)[1]!) : undefined;
const [file, OUT, stillsArg] = argv;
if (!file || !OUT) throw new Error('usage: scene.ts <scene.json> <out-dir> [t1,t2]');
mkdirSync(OUT, { recursive: true });
const BROWSER = process.env.R1_BROWSER ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const raw = readJson(file) as { id: string; duration: number; narration?: { text: string; voice?: string; at?: number; speaker?: string }; cast?: { id: string; character: string; actions: unknown[] }[]; audio?: { t: number | string; sfx: string; gain?: number }[] };
const universe = UNI ? JSON.parse(readFileSync(path.join(UNI, 'universe.json'), 'utf8')) as { environments: Record<string, unknown>; props: Record<string, Record<string, unknown>> } : undefined;
if (universe) {
  const r = raw as unknown as { environment: unknown; props?: Record<string, unknown>[] };
  if (typeof r.environment === 'string' && r.environment.startsWith('@')) { const e = universe.environments[r.environment.slice(1)]; if (!e) throw new Error(`нет окружения ${r.environment} во вселенной`); r.environment = e; }
  r.props = (r.props ?? []).map((p) => { const from = p.from as string | undefined; if (!from) return p; const base = universe.props[from]; if (!base) throw new Error(`нет предмета ${from} во вселенной`); const { from: _f, ...rest } = p; void _f; return { ...base, ...rest }; });
}
const id = raw.id;
if (typeof id !== 'string' || !id || /[\\/]/.test(id) || id.includes(String.fromCharCode(0))) throw Error('Invalid scene id');
const t0 = Date.now(); const metrics: Record<string, unknown> = {};

// 1. Озвучка и тайминг слов: паузы между фразами находит silencedetect, внутри фразы слова — по слогам.
let words: { w: string; t0: number; t1: number }[] = []; let wav: string | undefined; let vis: { t: number; v: string }[] = [];
if (raw.narration) {
  const at = raw.narration.at ?? 0; wav = path.join(OUT, `${id}-voice.wav`);
  // R1_TTS=rhvoice:<голос> — локальный RHVoice (бесплатно, офлайн; голоса anna/elena/irina/aleksandr — LGPL-2.1+), иначе espeak-ng
  const tts = process.env.R1_TTS ?? 'espeak'; let detect = { src: wav, noise: '-35dB', d: '0.18' };
  if (tts.startsWith('rhvoice')) {
    const voice = tts.split(':')[1] ?? 'anna'; const tmp = `${wav}.raw.wav`;
    execFileSync('RHVoice-test', ['-p', voice, '-r', process.env.R1_TTS_RATE ?? '100', '-t', process.env.R1_TTS_PITCH ?? '100', '-o', tmp], { input: raw.narration.text });
    // нормализация громкости, 44.1 кГц моно; мягкая компрессия — речь ровнее на телефоне
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-af', 'highpass=f=70,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,loudnorm=I=-16:TP=-1.5:LRA=9', '-ar', '44100', '-ac', '1', wav]);
    metrics.tts = `RHVoice ${voice} (LGPL), темп ${process.env.R1_TTS_RATE ?? '100'} %`;
    detect = { src: tmp, noise: '-40dB', d: '0.08' }; // паузы RHVoice между фразами короче (0.1–0.16 с), ищем по сырому сигналу
  } else { execFileSync('espeak-ng', ['-v', raw.narration.voice ?? 'ru', '-s', process.env.R1_TTS_SPEED ?? '135', '-p', '45', '-g', '4', '-w', wav, raw.narration.text]); metrics.tts = 'espeak-ng'; }
  const probe=spawnSync('ffmpeg',['-hide_banner','-i',detect.src,'-af',`silencedetect=noise=${detect.noise}:d=${detect.d}`,'-f','null','-'],{encoding:'utf8'});
  if(probe.status!==0)throw probe.error??Error(probe.stderr);
  const stderr=probe.stderr;
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' }));
  const starts = [...stderr.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1])); const ends = [...stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  // речевые отрезки = дополнение тишины
  const segs: [number, number][] = []; let cur = 0;
  for (let i = 0; i < starts.length; i++) { if (starts[i]! - cur > 0.15) segs.push([cur, starts[i]!]); cur = ends[i] ?? dur; }
  if (dur - cur > 0.15) segs.push([cur, dur]);
  // единицы речи — куски между знаками, на которых синтезатор делает паузу
  const phrases = raw.narration.text.split(/(?<=[.!?:,—])\s+/).filter(Boolean);
  while (phrases.length > segs.length && phrases.length > 1) { let bi = 0; let bl = 1e9; for (let i = 0; i + 1 < phrases.length; i++) { const l = phrases[i]!.length + phrases[i + 1]!.length; if (l < bl) { bl = l; bi = i; } } phrases.splice(bi, 2, `${phrases[bi]} ${phrases[bi + 1]}`); }
  // лишние паузы внутри фраз: склеиваем соседние отрезки с самым коротким промежутком
  while (segs.length > phrases.length) { let bi = 0; let bg = 1e9; for (let i = 0; i + 1 < segs.length; i++) { const g = segs[i + 1]![0] - segs[i]![1]; if (g < bg) { bg = g; bi = i; } } segs.splice(bi, 2, [segs[bi]![0], segs[bi + 1]![1]]); }
  if (segs.length === phrases.length) phrases.forEach((p, i) => { words.push(...estimateWords(p, segs[i]![0] + at, segs[i]![1] + at)); });
  else { const a = segs[0]?.[0] ?? 0; const b = segs.at(-1)?.[1] ?? dur; words = estimateWords(raw.narration.text, a + at, b + at); metrics.wordTiming = `оценка по всей речи (фраз ${phrases.length}, отрезков ${segs.length})`; }
  metrics.wordTiming ??= `по фразам: ${segs.length} отрезков речи`;
  vis = visemesFromAudio(wav).map((x) => ({ t: Math.round((x.t + at) * 1000) / 1000, v: x.v }));
  metrics.voiceSec = dur;
}

// 2. Привязки к словам и речь персонажа
const resolved = resolveCues(raw, words, raw.duration) as typeof raw & { narration?: { words?: unknown } };
if (resolved.narration) (resolved.narration as { words: unknown }).words = words;
const speaker = raw.narration?.speaker; if (speaker && vis.length) { const c = resolved.cast?.find((x) => x.id === speaker); c?.actions.push({ do: 'say', t: 0, visemes: vis }); }
const scene = SceneSchema.parse(resolved);
const layers = prepareOverlays(scene);
const audit=new FrameAudit();
metrics.resolveMs=Date.now()-t0;
writeFileSync(path.join(OUT, `${id}.resolved.json`), JSON.stringify(scene, null, 1));

// 3. Персонажи из библиотеки
const chars: Record<string, unknown> = {};
for (const c of scene.cast) { const u = UNI ? path.join(UNI, 'characters', `${c.character}.character.json`) : ''; const p = u && existsSync(u) ? u : path.resolve('r1/characters', `${c.character}.character.json`); chars[c.character] = JSON.parse(readFileSync(p, 'utf8')); }

// 4. Рендер
const serveUrl = await bundle({ entryPoint: path.resolve('r1/remotion/index.ts'), outDir: path.join(OUT, 'bundle'), ...(UNI ? { publicDir: path.join(UNI, 'public') } : {}), webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }) });
const inputProps = { scene, characters: chars, layers };
const comp = await selectComposition({ serveUrl, id: 'R1Scene916', inputProps, browserExecutable: BROWSER });
const silent = path.join(OUT, `${id}.silent.mp4`); const r0 = Date.now();
metrics.prepareMs=r0-t0;
const STILLS_ONLY = process.env.R1_STILLS_ONLY === '1'; // быстрая проверка кадров без полного видео
if (!STILLS_ONLY) await renderMedia({
  composition: comp, serveUrl, codec: 'h264', crf: 19, pixelFormat: 'yuv420p',
  outputLocation: silent, inputProps, browserExecutable: BROWSER,
  onBrowserLog: log => audit.log(log.text),
  // Use one browser timeline and one encoder thread for repeatable integrated exports.
  concurrency: layers.length ? 1 : 4,
  ffmpegOverride: layers.length ? ({ args, type }) => {
    if (type !== 'pre-stitcher') return args;
    return [...args.slice(0, -1), '-threads:v', '1', args.at(-1)!];
  } : undefined,
});
metrics.renderMs = Date.now() - r0; metrics.frames = comp.durationInFrames; metrics.msPerFrame = Math.round((Date.now() - r0) / comp.durationInFrames);

// 5. Звук: речь + шумы (синтез ffmpeg, без сторонних файлов)
const SFX: Record<string, string> = {
  whoosh: 'anoisesrc=d=0.35:c=pink:a=0.5,highpass=f=500,lowpass=f=4000,afade=t=in:d=0.12,afade=t=out:st=0.15:d=0.2',
  pop: 'sine=f=520:d=0.12,volume=0.9,afade=t=out:st=0.02:d=0.1',
  click: 'sine=f=1800:d=0.03,afade=t=out:d=0.03',
  type: 'aevalsrc=\'0.5*sin(2*PI*2200*t)*exp(-60*mod(t\\,0.085))\':d=1.2,lowpass=f=5000',
  ding: 'sine=f=1320:d=0.9,afade=t=out:st=0.05:d=0.85,volume=0.6',
};
const inputs: string[] = []; const parts: string[] = []; let n = 0;
if (wav) { inputs.push('-i', wav); parts.push(`[${n + 1}:a]adelay=${Math.round((scene.narration?.at ?? 0) * 1000)}:all=1,volume=1.0[a${n}]`); n++; }
for (const a of scene.audio) { inputs.push('-f', 'lavfi', '-i', SFX[a.sfx]!); parts.push(`[${n + 1}:a]aformat=sample_rates=44100:channel_layouts=mono,adelay=${Math.round(a.t * 1000)}:all=1,volume=${a.gain}[a${n}]`); n++; }
const final = path.join(OUT, `${id}.mp4`);
if (STILLS_ONLY) { /* без видео — без сведения */ } else if (n) {
  const mix = `${parts.join(';')};${Array.from({ length: n }, (_, i) => `[a${i}]`).join('')}amix=inputs=${n}:normalize=0:duration=longest,apad[aout]`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', silent, ...inputs, '-filter_complex', mix, '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-shortest', final]);
} else execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', silent, '-c', 'copy', final]);

// 6. Кадры для проверки (без кадрирования: целый кадр 9:16)
const stills = (stillsArg ?? '').split(',').filter(Boolean).map(Number);
for (const s of stills) await renderStill({ onBrowserLog: log=>{if(log.text.startsWith("R3FRAME "))console.log(log.text);}, composition: comp, serveUrl, output: path.join(OUT, `${id}-t${s}.png`), inputProps, frame: Math.min(comp.durationInFrames - 1, Math.round(s * comp.fps)), browserExecutable: BROWSER });
if(layers.length&&!STILLS_ONLY){
 const report=jointQC(scene,layers,audit,final,OUT);
 metrics.qcMs=report.qcMs;metrics.qc=report.status;
 if(report.status==='FAIL')process.exitCode=1;
}
metrics.totalMs = Date.now() - t0; metrics.words = words.length; metrics.shots = scene.shots.map((x) => ({ t: x.t, dur: x.dur, frame: x.camera.frame, target: x.camera.target, transition: x.transition }));
writeFileSync(path.join(OUT, `${id}.metrics.json`), JSON.stringify(metrics, null, 1));
console.log(JSON.stringify(metrics));
