import path from 'node:path';
import { PROJECT_ROOT } from '../src/config/env.js';
import { renderSmokeFrame } from '../src/video/render.js';

/** Smoke-проверка Remotion: сборка и рендер одного кадра в PNG (бесплатно). */
const r = await renderSmokeFrame(path.join(PROJECT_ROOT, 'out', 'smoke'));
console.log(`Remotion OK: ${path.relative(PROJECT_ROOT, r.file)} (${r.bytes} байт, ${r.ms} мс)`);
