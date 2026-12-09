import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Env } from '../config/env.js';
import type { SpeechKitAdapter } from '../adapters/speechkit/speechkit.js';
import type { Project } from '../bot/types.js';
import { syncVoiced } from '../production/produce.js';
import type { EpisodeT } from '../video/engine/schema.js';
import { MaterialsSchema, type Materials } from './types.js';

/**
 * CF-09: контролируемый экспорт материалов ролика для эксперимента — сценарий, РЕАЛЬНЫЕ тайминги и оплаченная озвучка из кеша.
 * Только чтение: новых платных запросов нет (cachedVoiceOnly), production-данные не изменяются, секреты в экспорт не попадают.
 * Если хотя бы одной реплики нет в кеше — экспорт отказывает (недостающую озвучку пришлось бы оплачивать).
 */
export async function exportMaterials(o: { env: Env; project: Pick<Project, 'id' | 'title' | 'versions' | 'approvedVersion'>; speechkit: Pick<SpeechKitAdapter, 'synthesize' | 'cacheKeyFor' | 'cache'>; dataDir: string; outDir: string; episode?: EpisodeT }): Promise<Materials> {
  const ver = o.project.versions.find((v) => v.v === o.project.approvedVersion) ?? o.project.versions.at(-1);
  const source = o.episode ?? ver?.episode;
  if (!source) throw new Error('у проекта нет утверждённой версии сценария');
  const sync = await syncVoiced({ env: o.env, episode: source, projectId: o.project.id, dataDir: o.dataDir, speechkit: o.speechkit, cachedVoiceOnly: true, budget: { remainingRub: () => 0, spend: async () => {} } });
  mkdirSync(path.join(o.outDir, 'audio'), { recursive: true });
  const ep = sync.episode;
  const lines = sync.timeline.map((t, i) => {
    const line = ep.scenes[t.scene]!.lines[t.line]!;
    const id = `l${String(i + 1).padStart(2, '0')}`;
    const v = sync.voiced.lines[i]!;
    copyFileSync(v.file, path.join(o.outDir, 'audio', `${id}.wav`));
    return { id, text: line.text, actor: line.actor, startSec: Math.round(t.startSec * 1000) / 1000, durSec: Math.round(t.durationSec * 1000) / 1000, ...(t.phrases?.length ? { phrases: t.phrases } : {}), audio: `audio/${id}.wav` };
  });
  const totalSec = Math.round(ep.scenes.reduce((a, s) => a + s.duration, 0) * 100) / 100;
  const m = MaterialsSchema.parse({ title: o.project.title, fps: 30, look: ep.look ?? 'chibi', totalSec, lines });
  writeFileSync(path.join(o.outDir, 'materials.json'), JSON.stringify(m, null, 2));
  return m;
}
