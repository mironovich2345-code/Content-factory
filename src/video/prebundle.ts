import path from 'node:path';
import { getBundle } from './render.js';

/**
 * Сборка бандла Remotion заранее — на этапе сборки Docker-образа, а не во время рендера на сервере.
 *   node dist/video/prebundle.js /app/remotion-bundle
 */
const out = path.resolve(process.argv[2] ?? 'remotion-bundle');
const started = Date.now();
const dir = await getBundle({ usePrebuilt: false, outDir: out });
console.log(`Бандл Remotion: ${dir} (${((Date.now() - started) / 1000).toFixed(1)} с)`);
