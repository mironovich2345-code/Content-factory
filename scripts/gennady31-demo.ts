import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/config/env.js';
import { compileExpert } from '../src/expert/script.js';
import { withDemoGags } from '../src/video/gallery/demo31.js';
import { GENNADY_LOOKS, type LookId } from '../src/video/characters/specs.js';
import { renderVideo } from '../src/video/render.js';

/**
 * GENNADY 3.1: демо на эталоне «ИИ: больше работы, а не денег» — те же текст и сцены, плюс гиперболы и комедийные
 * переходы; по ролику на каждый вариант образа (немые, бесплатный локальный рендер) — для согласования владельцем.
 *   npx tsx scripts/gennady31-demo.ts [look ...]
 */
{
  const out = path.join(PROJECT_ROOT, 'out', 'gennady31');
  mkdirSync(out, { recursive: true });
  const looks = (process.argv.slice(2).length ? process.argv.slice(2) : GENNADY_LOOKS.filter((l) => l !== 'classic')) as LookId[];
  for (const look of looks) {
    const episode = { ...compileExpert(withDemoGags()), look };
    writeFileSync(path.join(out, `demo-${look}.json`), JSON.stringify(episode));
    const file = path.join(out, `demo-${look}.mp4`);
    const r = await renderVideo({ id: 'Episode', props: { episode, platform: 'youtube', chatplaceConfirmed: [] }, out: file });
    console.log(`✓ ${file} ${(r.ms / 1000).toFixed(0)} с`);
  }
}
