import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/config/env.js';
import { GENNADY_LOOKS } from '../src/video/characters/specs.js';
import { renderStillFrame } from '../src/video/render.js';

/**
 * GENNADY 3.1: материалы на согласование владельцу (бесплатно, локальный рендер):
 * обзор образов, лист каждого варианта (полный рост + 6 эмоций), лист гипербол.
 *   npx tsx scripts/gennady31-sheets.ts [выходной каталог]
 */
const out = process.argv[2] ?? path.join(PROJECT_ROOT, 'out', 'gennady31');
mkdirSync(out, { recursive: true });
const still = async (file: string, props: Record<string, unknown>, frame = 12) => {
  await renderStillFrame({ id: 'Sheet', props, frame, out: path.join(out, file), scale: 0.6 });
  console.log(`✓ ${file}`);
};
await still('00-looks-overview.png', { mode: 'looks' });
for (const [i, look] of GENNADY_LOOKS.entries()) await still(`0${i + 1}-look-${look}.png`, { mode: 'look', look });
await still('10-gags.png', { mode: 'gags' });
for (const look of ['chibi', 'expressive', 'caricature']) await still(`11-gags-${look}.png`, { mode: 'gags', look });
