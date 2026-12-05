import path from 'node:path';
import { repairVisualLayout, visualLayoutProblems } from '../src/qc/visualLayout.js';
import { retimeEpisode } from '../src/production/retime.js';
import { renderStillFrame } from '../src/video/render.js';
import { ap4LayoutFixture } from '../tests/fixtures/ap4Layout.js';

const { episode: source, samples } = ap4LayoutFixture();
const beforeVoice = repairVisualLayout(source);
const timings = beforeVoice.scenes.flatMap((scene, si) =>
  scene.lines.map((line, li) => ({ scene: si, line: li, durationSec: line.d })));
const episode = repairVisualLayout(retimeEpisode(beforeVoice, timings).episode);
const problems = visualLayoutProblems(episode);
if (problems.length) throw new Error(problems.join('\n'));
const dir = process.argv[2] ?? 'out/ap4-layout';
for (const { index, id } of samples) {
  const sceneStart = episode.scenes.slice(0, index).reduce((sum, scene) => sum + Math.round(scene.duration * 30), 0);
  const frame = sceneStart + 36;
  const out = await renderStillFrame({ id: 'Episode', props: { episode, platform: 'youtube' }, frame, out: path.join(dir, `${id}.png`) });
  console.log(out);
}
