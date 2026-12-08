import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { compileExpert } from '../src/expert/script.js';
import { P29_REPRO_PLAN } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { retimeEpisode } from '../src/production/retime.js';
import { repairVisualLayout, visualLayoutProblems } from '../src/qc/visualLayout.js';
import { renderStillFrame, renderVideo } from '../src/video/render.js';
import { applyLook } from '../src/video/engine/lookFit.js';
import { writeFileSync } from 'node:fs';
import { itemRefs, repairSemanticSync, semanticSyncProblems } from '../src/expert/semantic.js';

/** CF-07.3: контрольные кадры ролика (по три на сцену) и контактный лист для сравнения «до/после». Бесплатно, без облака. */
const dir = process.argv[2] ?? 'out/cf073/frames';
mkdirSync(dir, { recursive: true });
const source = compileExpert(planToScript(P29_REPRO_PLAN, 'p29-repro'), undefined, { direct: true });
// производственный образ (GENNADY_LOOK по умолчанию — chibi): подгонка кадра под него — часть штатного конвейера
const look = (process.env.GENNADY_LOOK ?? 'chibi') as 'classic' | 'chibi' | 'expressive' | 'caricature';
const base = repairVisualLayout(applyLook(source, look).episode);
const timings = base.scenes.flatMap((scene, si) => scene.lines.map((line, li) => ({ scene: si, line: li, durationSec: line.d })));
const episode = repairVisualLayout(retimeEpisode(base, timings).episode);
const problems = visualLayoutProblems(episode);
if (problems.length) console.warn(`замечания компоновки: ${problems.join('; ')}`);
const files: string[] = [];
let start = 0;
for (const [i, scene] of episode.scenes.entries()) {
  for (const k of [0.15, 0.5, 0.85]) {
    const frame = Math.round((start + scene.duration * k) * 30);
    const out = path.join(dir, `s${String(i + 1).padStart(2, '0')}-${Math.round(k * 100)}.png`);
    await renderStillFrame({ id: 'Episode', props: { episode, platform: 'youtube' }, frame, out, scale: 0.35 });
    files.push(out);
  }
  start += scene.duration;
}
// контактный лист: строки — сцены, три кадра в строке
const cols = 3;
const rows = Math.ceil(files.length / cols);
execFileSync('ffmpeg', ['-v', 'error', '-y', ...files.flatMap((f) => ['-i', f]), '-filter_complex', `${files.map((_, i) => `[${i}:v]`).join('')}xstack=inputs=${files.length}:layout=${files.map((_, i) => `${(i % cols) * 378}_${Math.floor(i / cols) * 672}`).join('|')}`, '-frames:v', '1', path.join(dir, 'sheet.png')]);
// доказательство смысловой автопривязки: пункты проверки письма до/после (речь не меняется)
const broken = structuredClone(episode);
for (const sc of broken.scenes) for (const b of sc.blocks) if (b.type === 'checklist') b.items.forEach((it) => (it.t = b.t + 0.05));
const fixed = repairSemanticSync(broken);
writeFileSync(path.join(dir, 'semantic-proof.json'), JSON.stringify({ before: { problems: semanticSyncProblems(broken), items: itemRefs(broken) }, repaired: fixed.changes, after: { problems: semanticSyncProblems(fixed.episode), items: itemRefs(fixed.episode) }, speechUnchanged: JSON.stringify(broken.scenes.map((s) => s.lines)) === JSON.stringify(fixed.episode.scenes.map((s) => s.lines)) }, null, 2));
if (process.env.RENDER_MP4) {
  const r = await renderVideo({ id: 'Episode', props: { episode, platform: 'youtube' }, out: path.join(dir, 'p29-repro-silent.mp4') });
  console.log(`MP4 ${r.file}: ${r.frames} кадров, ${(r.ms / 1000).toFixed(0)} с`);
}
console.log(`${episode.scenes.length} сцен, ${rows} строк → ${path.join(dir, 'sheet.png')}`);
