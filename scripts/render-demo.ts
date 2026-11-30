import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/config/env.js';
import { episodeDurationSec, parseEpisode } from '../src/video/engine/schema.js';
import { renderStillFrame, renderVideo } from '../src/video/render.js';
import { parseChatplacePlatforms } from '../src/video/engine/cta.js';

const chatplaceConfirmed = parseChatplacePlatforms(process.env.CHATPLACE_CONFIRMED_PLATFORMS);

/**
 * Рендер демонстрационного мультфильма.
 *   npx tsx scripts/render-demo.ts frames 2.5 9 …   — кадры по секундам (out/demo/frames)
 *   npx tsx scripts/render-demo.ts video [platform]  — полный MP4 (out/demo/<episode>-<platform>.mp4)
 * Эпизод выбирается переменной DEMO_EPISODE (по умолчанию ai-replacement).
 */
const [mode = 'frames', ...rest] = process.argv.slice(2);
const episodeId = process.env.DEMO_EPISODE ?? 'ai-replacement';
if (!/^[a-z0-9-]+$/.test(episodeId)) throw new Error('DEMO_EPISODE: только a-z, 0-9 и дефис');
const ep = parseEpisode(JSON.parse(readFileSync(path.join(PROJECT_ROOT, 'src/video/episodes', `${episodeId}.json`), 'utf8')));
const out = path.join(PROJECT_ROOT, 'out', 'demo');

if (mode === 'frames') {
  const times = rest.length ? rest.map(Number) : [1, 3.5];
  for (const s of times) {
    const f = await renderStillFrame({ id: 'Episode', props: { episode: ep, platform: 'youtube', chatplaceConfirmed }, frame: Math.round(s * 30), out: path.join(out, 'frames', `${episodeId}-t${String(s).replace('.', '_')}.png`), scale: 0.5 });
    console.log(f);
  }
} else {
  const platform = rest[0] ?? 'youtube';
  const file = path.join(out, `${episodeId}-${platform}.mp4`);
  let last = -1;
  const r = await renderVideo({
    id: 'Episode',
    props: { episode: ep, platform, chatplaceConfirmed },
    out: file,
    onProgress: (p) => {
      const pct = Math.floor(p * 10) * 10;
      if (pct !== last) {
        last = pct;
        console.log(`progress ${pct}%`);
      }
    },
  });
  const summary = { file: path.relative(PROJECT_ROOT, r.file), renderMs: r.ms, frames: r.frames, expectedSec: episodeDurationSec(ep) };
  writeFileSync(path.join(out, `render-${episodeId}-${platform}.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
}
