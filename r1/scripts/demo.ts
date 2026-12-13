/**
 * R1: сборка доказательных артефактов. Без сети и платных API: персонажи из описаний внешности, озвучка espeak-ng (локально),
 * виземы по звуку, рендер Remotion (Chromium), сведение звука FFmpeg. Замеры времени пишутся в out/metrics.json.
 *   npx tsx r1/scripts/demo.ts [out-dir]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { buildCharacter } from '../engine/builder.js';
import { visemesFromAudio } from '../engine/lipsync.js';
import { Rig, type ActionsIn as Actions, type Prop } from '../engine/motion.js';
import { CharacterSchema, EMOTIONS, type Character, type Viseme } from '../engine/schema.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, 'r1-out'));
const BROWSER = process.env.R1_BROWSER ?? (existsSync('/opt/pw-browsers/chromium-1243/chrome-linux64/chrome') ? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' : null);
const ONLY = process.env.R1_ONLY?.split(',');
mkdirSync(OUT, { recursive: true });
const metrics: Record<string, unknown> = { startedAt: new Date().toISOString() };

// ---------- 1. Персонажи из описаний (автоматически) ----------
const IDS = ['nika', 'fox', 'spore'] as const;
const chars: Record<string, Character> = {};
const buildMs: Record<string, number> = {};
for (const id of IDS) {
  const ap = JSON.parse(readFileSync(path.join(ROOT, 'r1/characters', `${id}.appearance.json`), 'utf8'));
  const t0 = performance.now(); chars[id] = buildCharacter(ap); buildMs[id] = Math.round((performance.now() - t0) * 10) / 10;
  writeFileSync(path.join(ROOT, 'r1/characters', `${id}.character.json`), JSON.stringify(chars[id], null, 1));
}
metrics.buildMs = buildMs;
metrics.characterJsonBytes = Object.fromEntries(IDS.map((id) => [id, JSON.stringify(chars[id]).length]));
// внешний (импортированный) персонаж из autorig, если он уже построен
for (const f of ['autorig-person.character.json']) {
  const p = path.join(ROOT, 'r1/characters', f);
  if (existsSync(p)) chars[f.replace('.character.json', '')] = CharacterSchema.parse(JSON.parse(readFileSync(p, 'utf8')));
}

// ---------- 2. Озвучка и виземы (локально, бесплатно) ----------
const LINES: Record<string, [string, string]> = {
  nika: ['Привет! Я Ника, и сегодня я покажу, как это работает.', 'Кофе остыл, но настроение — отличное!'],
  fox: ['Здравствуйте, я лис Фил. Хвост настоящий, проверял.', 'Ой! А кто взял мою чашку?'],
  spore: ['Я Спора, дух леса. Говорю медленно, но уверенно.', 'Тише… грибы слушают.'],
  'autorig-person': ['Меня собрали из картинки автоматически.', 'Скелет, моргание и губы — без дизайнера.'],
};
const VOICES: Record<string, string[]> = { nika: ['-v', 'ru+f3', '-s', '150', '-p', '60'], fox: ['-v', 'ru+m3', '-s', '160', '-p', '45'], spore: ['-v', 'ru+m7', '-s', '120', '-p', '25'], 'autorig-person': ['-v', 'ru+f2', '-s', '150'] };
const audio: Record<string, { file: string; dur: number; vis: { t: number; v: Viseme }[] }[]> = {};
const tts0 = performance.now();
for (const id of Object.keys(chars)) {
  audio[id] = LINES[id]!.map((text, i) => {
    const file = path.join(OUT, `${id}-line${i + 1}.wav`);
    execFileSync('espeak-ng', [...VOICES[id]!, '-w', file, text]);
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());
    return { file, dur, vis: visemesFromAudio(file) };
  });
}
metrics.ttsAndVisemesMs = Math.round(performance.now() - tts0);
metrics.visemeCounts = Object.fromEntries(Object.entries(audio).map(([k, v]) => [k, v.map((x) => x.vis.length)]));

// ---------- 3. Сценарий действий: один и тот же для любого персонажа ----------
/** Строит сценарий из «режиссёрских» намерений; все размеры выводятся из пропорций персонажа, а не задаются вручную. */
function script(c: Character, x0: number, tableX: number, lines: typeof audio[string]): { actions: Actions; seat: { x: number; y: number }; prop: Prop; dur: number } {
  const rig = new Rig(c);
  const knee = c.bones.find((b) => b.id === 'shinB')!.joint.y; // высота колена = высота сиденья
  const seat = { x: x0, y: Math.round(knee * 1.02) };
  const tableY = Math.round(-rig.legLen * 1.02);
  const prop: Prop = { id: `cup-${c.id}`, x: tableX, y: tableY, w: 32, h: 34, draw: 'cup' };
  const reach = rig.armLen * 0.62 + c.proportions.shoulders * c.proportions.height * 0.5;
  const L1 = lines[0]!; const L2 = lines[1]!;
  const tW = 2.0 + L1.dur; // после приветствия
  const walkDur = Math.abs(tableX - reach - x0) / (rig.legLen * 1.35);
  const tPick = tW + 1.2 + walkDur + 0.1;
  const tBack = tPick + 1.6;
  const backDur = Math.abs(tableX - reach - x0) / (rig.legLen * 1.35);
  const tSit = tBack + backDur + 0.15;
  const tSay2 = tSit + 1.4;
  const tStand = tSay2 + L2.dur + 1.4;
  const acts: Actions['actions'] = [
    { do: 'emote', t: 0.2, emotion: 'happy', dur: 0.3 },
    { do: 'gesture', t: 0.4, name: 'wave', dur: 1.7, hand: 'B' },
    { do: 'say', t: 0.9, visemes: L1.vis },
    { do: 'gesture', t: 0.9 + L1.dur * 0.55, name: 'explain', dur: Math.max(1.2, L1.dur * 0.45), hand: 'A' },
    { do: 'emote', t: tW - 0.4, emotion: 'thinking', dur: 0.3 },
    { do: 'turnHead', t: tW - 0.3, turn: 0.9, tilt: -4, dur: 0.35 },
    { do: 'look', t: tW - 0.25, x: 1, y: 0, dur: 0.12 },
    { do: 'look', t: tW + 0.45, x: 0.2, y: 0.7, dur: 0.15 },
    { do: 'turnHead', t: tW + 0.7, turn: 0, tilt: 0, dur: 0.35 },
    { do: 'look', t: tW + 0.75, x: 0, y: 0, dur: 0.15 },
    { do: 'emote', t: tW + 0.9, emotion: 'neutral', dur: 0.3 },
    { do: 'walk', t: tW + 1.2, to: tableX - reach, speed: 1 },
    { do: 'pickUp', t: tPick, prop: prop.id, hand: 'B', dur: 1.4 },
    { do: 'emote', t: tPick + 1.0, emotion: 'happy', dur: 0.3 },
    { do: 'walk', t: tBack, to: x0, speed: 1 },
    { do: 'face', t: tBack + backDur + 0.05, dir: 1 },
    { do: 'sit', t: tSit, seat },
    { do: 'emote', t: tSit + 0.8, emotion: 'surprised', dur: 0.2 },
    { do: 'blink', t: tSit + 1.1 },
    { do: 'say', t: tSay2, visemes: L2.vis },
    { do: 'emote', t: tSay2 + L2.dur * 0.5, emotion: 'embarrassed', dur: 0.4 },
    { do: 'emote', t: tStand - 0.6, emotion: 'sad', dur: 0.4 },
    { do: 'stand', t: tStand },
    { do: 'emote', t: tStand + 0.7, emotion: 'angry', dur: 0.3 },
    { do: 'gesture', t: tStand + 0.8, name: 'shrug', dur: 1.3, hand: 'both' },
    { do: 'emote', t: tStand + 2.0, emotion: 'scared', dur: 0.25 },
    { do: 'gesture', t: tStand + 2.2, name: 'point', dur: 1.2, hand: 'B' },
    { do: 'emote', t: tStand + 3.2, emotion: 'happy', dur: 0.3 },
  ];
  return { actions: { schema: 'cf-actions/1', start: { x: x0, dir: 1 }, actions: acts }, seat, prop, dur: tStand + 4.0 };
}

// ---------- 4. Рендер ----------
const entry = path.join(ROOT, 'r1/remotion/index.ts');
const t0 = performance.now();
const serveUrl = await bundle({
  entryPoint: entry, outDir: path.join(OUT, 'bundle'),
  webpackOverride: (c) => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
});
metrics.bundleMs = Math.round(performance.now() - t0);
const renders: Record<string, unknown> = {};
async function render(name: string, props: Record<string, unknown>, audios: { file: string; at: number }[]): Promise<string> {
  const comp = await selectComposition({ serveUrl, id: 'R1Scene', inputProps: props, browserExecutable: BROWSER });
  const silent = path.join(OUT, `${name}.silent.mp4`);
  const t = performance.now();
  if (!(process.env.R1_REUSE === '1' && existsSync(silent))) await renderMedia({ composition: comp, serveUrl, codec: 'h264', crf: 20, pixelFormat: 'yuv420p', outputLocation: silent, inputProps: props, concurrency: 4, browserExecutable: BROWSER });
  const renderMs = Math.round(performance.now() - t);
  if (process.env.R1_REUSE === '1' && renderMs < 1000) { const prev = (JSON.parse(existsSync(path.join(OUT, 'metrics.json')) ? readFileSync(path.join(OUT, 'metrics.json'), 'utf8') : '{}') as { renders?: Record<string, unknown> }).renders?.[name]; if (prev) { renders[name] = prev; } }
  const out = path.join(OUT, `${name}.mp4`);
  if (audios.length) {
    const args = ['-v', 'error', '-y', '-i', silent];
    audios.forEach((a) => args.push('-i', a.file));
    const fl = audios.map((a, i) => `[${i + 1}:a]adelay=${Math.round(a.at * 1000)}|${Math.round(a.at * 1000)}[a${i}]`).join(';');
    args.push('-filter_complex', `${fl};${audios.map((_, i) => `[a${i}]`).join('')}amix=inputs=${audios.length}:normalize=0:duration=longest,apad[aout]`, '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', out);
    execFileSync('ffmpeg', args);
  } else execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', silent, '-c', 'copy', out]);
  if (!renders[name]) renders[name] = { renderMs, frames: comp.durationInFrames, sec: comp.durationInFrames / 30, msPerFrame: Math.round(renderMs / comp.durationInFrames) };
  console.log(`${name}: ${comp.durationInFrames} кадров за ${(renderMs / 1000).toFixed(1)} с`);
  return out;
}
async function still(name: string, props: Record<string, unknown>, frames: number[]): Promise<string[]> {
  const comp = await selectComposition({ serveUrl, id: 'R1Scene', inputProps: props, browserExecutable: BROWSER });
  const files: string[] = [];
  for (const fr of frames) { const f = path.join(OUT, `${name}-f${fr}.png`); await renderStill({ composition: comp, serveUrl, output: f, frame: Math.min(fr, comp.durationInFrames - 1), inputProps: props, browserExecutable: BROWSER, scale: 0.5 }); files.push(f); }
  return files;
}

// 4a. Каждый персонаж — полный сценарий со звуком (10 обязательных действий)
for (const id of Object.keys(chars)) {
  if (ONLY && !ONLY.includes(id)) continue;
  const c = chars[id]!;
  const s = script(c, 330, 940, audio[id]!);
  const props = { cast: [{ character: c, actions: s.actions }], props: [s.prop], seats: [s.seat], durationSec: s.dur, title: c.name };
  writeFileSync(path.join(OUT, `${id}.actions.json`), JSON.stringify(s.actions, null, 1));
  const say = s.actions.actions.filter((a) => a.do === 'say');
  await render(`demo-${id}`, props, audio[id]!.map((a, i) => ({ file: a.file, at: say[i]!.t })));
}

// 4b. Один сценарий — разные персонажи одновременно (доказательство «один движок»)
async function lineup(name: string, ids: string[], title: string, withAudio: boolean): Promise<void> {
  const xs = ids.length === 3 ? [230, 640, 1050] : ids.map((_, i) => Math.round(1280 / (ids.length + 1) * (i + 1)));
  const cast = ids.map((id, i) => {
    const c = chars[id]!;
    const knee = Math.round(c.bones.find((b) => b.id === 'shinB')!.joint.y * 1.02);
    const vis = audio[id]?.[1]?.vis ?? audio['autorig-person']![1]!.vis;
    const acts: Actions['actions'] = [
      { do: 'emote', t: 0.3, emotion: 'happy' }, { do: 'gesture', t: 0.5, name: 'wave', dur: 1.6, hand: 'B' },
      { do: 'turnHead', t: 2.3, turn: -0.8, tilt: 3 }, { do: 'look', t: 2.3, x: -1, y: 0 }, { do: 'turnHead', t: 3.2, turn: 0.8, tilt: -3 }, { do: 'look', t: 3.2, x: 1, y: 0 },
      { do: 'turnHead', t: 4.1, turn: 0 }, { do: 'look', t: 4.1, x: 0, y: 0 },
      { do: 'walk', t: 4.6, to: xs[i]! + 110 }, { do: 'walk', t: 6.6, to: xs[i]! }, { do: 'face', t: 8.3, dir: 1 },
      { do: 'sit', t: 8.6, seat: { x: xs[i]!, y: knee } },
      { do: 'say', t: 9.6, visemes: vis },
      ...EMOTIONS.map((e, k) => ({ do: 'emote' as const, t: 9.6 + k * 0.55, emotion: e })),
      { do: 'stand', t: 14.4 }, { do: 'gesture', t: 15.2, name: 'shrug', dur: 1.3, hand: 'both' }, { do: 'emote', t: 15.2, emotion: 'happy' },
    ];
    return { character: c, actions: { schema: 'cf-actions/1', start: { x: xs[i]!, dir: 1 }, actions: acts } as Actions, label: c.name.split(' (')[0]!.replace(/^Авториг /, '') };
  });
  const seats = ids.map((id, i) => ({ x: xs[i]!, y: Math.round(chars[id]!.bones.find((b) => b.id === 'shinB')!.joint.y * 1.02) }));
  const props = { cast, props: [], seats, durationSec: 17, title };
  const a0 = audio[ids[0]!]?.[1];
  await render(name, props, withAudio && a0 ? [{ file: a0.file, at: 9.6 }] : []);
  await still(name, props, [30, 75, 100, 150, 175, 270, 290, 320, 345, 395, 470]);
}
if (!ONLY || ONLY.includes('lineup')) await lineup('lineup', [...IDS], 'Один движок, один сценарий — три разных персонажа', true);
const AUTO_DIR = process.env.R1_AUTORIG_DIR;
if (AUTO_DIR && (!ONLY || ONLY.includes('autolineup'))) {
  const pick = ['autorig-1f9cd', 'autorig-1f9cd-200d-2642-fe0f', 'autorig-1f9cd-1f3ff-200d-2640-fe0f', 'autorig-1f9cd-1f3fb-200d-2642-fe0f'];
  for (const id of pick) { const p = path.join(AUTO_DIR, `${id}.character.json`); if (existsSync(p)) chars[id] = CharacterSchema.parse(JSON.parse(readFileSync(p, 'utf8'))); }
  await lineup('autorig-lineup', pick.filter((id) => chars[id]), 'Автоматический риг из картинок Twemoji (CC-BY 4.0) — без дизайнера', true);
}

// 4c. Раскадровка эмоций и визем (одна картинка на персонажа)
if (!ONLY || ONLY.includes('sheets')) {
  for (const id of IDS) {
    const c = chars[id]!;
    const acts: Actions['actions'] = EMOTIONS.map((e, k) => ({ do: 'emote' as const, t: k * 1.0, emotion: e, dur: 0.01 }));
    const props = { cast: [{ character: c, actions: { schema: 'cf-actions/1', start: { x: 640, dir: 1 }, actions: acts } }], props: [], seats: [], durationSec: EMOTIONS.length, title: `${c.name}: эмоции` };
    await still(`emotions-${id}`, props, EMOTIONS.map((_, k) => k * 30 + 20));
  }
}

metrics.renders = renders;
metrics.finishedAt = new Date().toISOString();
writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 1));
console.log(JSON.stringify(metrics, null, 1));
