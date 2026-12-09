import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { P29_REPRO_PLAN } from '../src/expert/fixtures.js';
import { planToScript } from '../src/expert/plan.js';
import { compileExpert } from '../src/expert/script.js';
import { sceneStarts } from '../src/video/engine/sample.js';
import { MaterialsSchema } from '../src/gptnative/types.js';

/** CF-09: ПРОКСИ-материалы (сценарий фикстуры P29, тайминги из раскадровки) для сметы и пробного запуска без production-данных. Реальный p34 — через cf09:export. */
const out = path.resolve(process.argv[2] ?? 'out/cf09/p34-proxy');
mkdirSync(out, { recursive: true });
const ep = compileExpert(planToScript(P29_REPRO_PLAN, 'proxy'), undefined, { direct: false });
const starts = sceneStarts(ep);
const lines = ep.scenes.flatMap((s, si) => s.lines.map((l, li) => ({ id: `l${String(si * 10 + li + 1).padStart(2, '0')}`, text: l.text, actor: l.actor, startSec: Math.round((starts[si]! + l.t) * 1000) / 1000, durSec: Math.round(l.d * 1000) / 1000 })));
const total = Math.round(ep.scenes.reduce((a, s) => a + s.duration, 0) * 100) / 100;
const m = MaterialsSchema.parse({ title: `${ep.title} (прокси)`, fps: 30, look: 'chibi', totalSec: Math.min(90, total), lines });
writeFileSync(path.join(out, 'materials.json'), JSON.stringify(m, null, 2));
console.log(`${m.title}: ${m.lines.length} реплик, ${m.totalSec} с → ${out}`);
